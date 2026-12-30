import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatRequest, ChatResponse, ToolCall } from 'ollama';
import type { ChatClient, ChatStream } from '../src/agent.js';
import { openDatabase } from '../src/db.js';
import { INTERRUPTED_TOOL_OUTPUT, type UiEvent } from '../src/events.js';
import type { McpConfig } from '../src/mcp.js';
import type { NativeFolderPickResult } from '../src/project.js';
import { createChiefServer } from '../src/server.js';
import {
  type TitleChat,
} from '../src/titles.js';
import { qualityFallback as fallbackTitle, QUALITY_SYSTEM as TITLE_SYSTEM } from '../src/titleQuality.js';

interface ScriptToolCall {
  name: string;
  arguments?: unknown;
}

interface ScriptChunk {
  content: string;
  before?: Promise<void>;
}

interface ScriptResponse {
  content?: string;
  tool_calls?: ScriptToolCall[];
  chunks?: Array<string | ScriptChunk>;
  total_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  prompt_eval_cached_count?: number;
  eval_count?: number;
  eval_duration?: number;
}

type ScriptItem = ScriptResponse | Error;

interface ScriptedClientOptions {
  waitBeforeFirstResponse?: Promise<void>;
  onChat?: (request: ChatRequest, index: number) => void;
}

class ScriptedClient implements ChatClient {
  readonly requests: ChatRequest[] = [];
  private readonly script: ScriptItem[];
  private readonly options: ScriptedClientOptions;
  private waited = false;

  constructor(script: ScriptItem[], options: ScriptedClientOptions = {}) {
    this.script = [...script];
    this.options = options;
  }

  chat(request: ChatRequest & { stream: true }): Promise<ChatStream>;
  chat(request: ChatRequest & { stream?: false }): Promise<ChatResponse>;
  async chat(request: ChatRequest): Promise<ChatResponse | ChatStream> {
    const index = this.requests.length;
    const snapshot = structuredClone(request);
    this.requests.push(snapshot);
    this.options.onChat?.(snapshot, index);

    if (!this.waited && this.options.waitBeforeFirstResponse) {
      this.waited = true;
      await this.options.waitBeforeFirstResponse;
    }

    const next = this.script.shift();
    if (!next) throw new Error('ScriptedClient: no scripted response left');
    if (next instanceof Error) throw next;

    const toolCalls = next.tool_calls?.map(
      (call): ToolCall => ({
        function: {
          name: call.name,
          arguments: (call.arguments ?? {}) as Record<string, unknown>,
        },
      }),
    );

    const build = (
      content: string,
      done: boolean,
    ): ChatResponse & { prompt_eval_cached_count?: number } => ({
      model: request.model,
      created_at: new Date('2026-12-20T00:00:00.000Z'),
      message: {
        role: 'assistant',
        content,
        ...(done && toolCalls ? { tool_calls: toolCalls } : {}),
      },
      done,
      done_reason: done ? 'stop' : '',
      total_duration: done ? (next.total_duration ?? 0) : 0,
      load_duration: 0,
      prompt_eval_count: done ? (next.prompt_eval_count ?? 0) : 0,
      prompt_eval_duration: done ? (next.prompt_eval_duration ?? 0) : 0,
      ...(done && next.prompt_eval_cached_count !== undefined
        ? { prompt_eval_cached_count: next.prompt_eval_cached_count }
        : {}),
      eval_count: done ? (next.eval_count ?? 0) : 0,
      eval_duration: done ? (next.eval_duration ?? 0) : 0,
    });

    if (!request.stream) return build(next.content ?? '', true);
    if (!next.chunks) {
      return (async function* () {
        yield build(next.content ?? '', true);
      })();
    }
    const chunks = next.chunks;
    return (async function* () {
      for (const entry of chunks) {
        const chunk = typeof entry === 'string' ? { content: entry } : entry;
        if (chunk.before) await chunk.before;
        yield build(chunk.content, false);
      }
      yield build('', true);
    })();
  }
}

interface TestServer {
  baseUrl: string;
  client: ScriptedClient;
  close: () => Promise<void>;
}

let root: string;
let workspace: string;
let dbPath: string;
const closers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-http-'));
  workspace = path.join(root, 'workspace');
  dbPath = path.join(root, 'data', 'chief.db');
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'hello.ts'), "console.log('hello');\n");
  closers.length = 0;
});

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop()!;
    await close();
  }
  await rm(root, { recursive: true, force: true });
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  check: () => Promise<boolean> | boolean,
  timeoutMs = 3_500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(20);
  }
  throw new Error('Timed out waiting for condition');
}

function titleResponse(content: string): ChatResponse {
  return {
    model: 'title-model',
    created_at: '2026-12-21T00:00:00.000Z',
    message: { role: 'assistant', content },
    done: true,
  } as ChatResponse;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function startServer(
  script: ScriptItem[],
  options: ScriptedClientOptions = {},
  serverOptions: {
    useSavedProject?: boolean;
    pickFolder?: () => Promise<NativeFolderPickResult>;
    titleChat?: TitleChat;
    mcpConfig?: McpConfig | false;
  } = {},
): Promise<TestServer> {
  const client = new ScriptedClient(script, options);
  const server = createChiefServer({
    ...(serverOptions.useSavedProject ? {} : { projectRoot: workspace }),
    ...(serverOptions.pickFolder ? { pickFolder: serverOptions.pickFolder } : {}),
    ...(serverOptions.titleChat ? { titleChat: serverOptions.titleChat } : {}),
    mcpConfig: serverOptions.mcpConfig ?? false,
    uiDir: path.join(root, 'ui'),
    dbPath,
    client,
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP server address');
  }
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await server.disposeMcp().catch(() => undefined);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  };
  closers.push(close);
  return { baseUrl: `http://127.0.0.1:${address.port}`, client, close };
}

async function readSse(
  response: Response,
  onEvent?: (event: UiEvent) => Promise<void> | void,
): Promise<UiEvent[]> {
  expect(response.status).toBe(200);
  if (!response.body) throw new Error('Response had no body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: UiEvent[] = [];

  const handlePart = async (part: string) => {
    for (const rawLine of part.split('\n')) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const json = line.slice(5).trim();
      if (!json) continue;
      const event = JSON.parse(json) as UiEvent;
      events.push(event);
      if (onEvent) await onEvent(event);
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) await handlePart(part);
  }
  if (buffer.trim()) await handlePart(buffer);
  return events;
}

async function createSession(baseUrl: string): Promise<{
  id: string;
  title: string;
  title_status: 'pending' | 'done';
  title_source: 'placeholder' | 'generated' | 'fallback' | 'user';
  created_at: string;
  updated_at: string;
}> {
  const response = await fetch(`${baseUrl}/sessions`, { method: 'POST' });
  expect(response.status).toBe(201);
  return (await response.json()) as {
    id: string;
    title: string;
    title_status: 'pending' | 'done';
    title_source: 'placeholder' | 'generated' | 'fallback' | 'user';
    created_at: string;
    updated_at: string;
  };
}

async function postChat(
  baseUrl: string,
  sessionId: string,
  prompt: string,
  onEvent?: (event: UiEvent) => Promise<void> | void,
): Promise<UiEvent[]> {
  const response = await fetch(`${baseUrl}/sessions/${sessionId}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt }),
  });
  return readSse(response, onEvent);
}

async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe('session API', () => {
  it('creates, lists, loads, and deletes pending sessions with persisted events', async () => {
    const { baseUrl, close } = await startServer([{ content: 'Hello there.' }]);
    const first = await createSession(baseUrl);
    expect(first.title).toBe('New chat');
    expect(first.title_status).toBe('pending');
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/);

    await sleep(5);
    const second = await createSession(baseUrl);

    const events = await postChat(
      baseUrl,
      first.id,
      '  Please   fix the bug in the parser and add tests for it  ',
    );
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'assistant_text',
      'usage',
      'done',
    ]);
    expect(events[0]).toEqual({
      type: 'user_message',
      text: 'Please   fix the bug in the parser and add tests for it',
    });

    const list = await fetch(`${baseUrl}/sessions`);
    expect(list.status).toBe(200);
    const sessions = await json<Array<Record<string, unknown>>>(list);
    expect(sessions.map((session) => session.id)).toEqual([first.id, second.id]);
    expect(sessions[0]).toEqual({
      id: first.id,
      title: 'New chat',
      title_status: 'pending',
      updated_at: expect.any(String),
    });
    expect(sessions[0]).not.toHaveProperty('created_at');

    const detailResponse = await fetch(`${baseUrl}/sessions/${first.id}`);
    expect(detailResponse.status).toBe(200);
    const detail = await json<Record<string, any>>(detailResponse);
    expect(detail).toMatchObject({
      id: first.id,
      title: sessions[0]!.title,
      title_status: 'pending',
      title_source: 'placeholder',
      created_at: first.created_at,
    });
    expect(detail.events).toEqual(events);

    const deleted = await fetch(`${baseUrl}/sessions/${first.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });

    expect((await fetch(`${baseUrl}/sessions/${first.id}`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/sessions/${first.id}`, { method: 'DELETE' })).status).toBe(404);
    expect(await json(await fetch(`${baseUrl}/sessions`))).toEqual([
      {
        id: second.id,
        title: 'New chat',
        title_status: 'pending',
        updated_at: second.updated_at,
      },
    ]);

    await close();
    const inspect = openDatabase(dbPath);
    try {
      expect(inspect.getSession(first.id)).toBeUndefined();
      expect(inspect.countEvents(first.id)).toBe(0);
      expect(inspect.countMessages(first.id)).toBe(0);
    } finally {
      inspect.close();
    }
  });

  it('persists server settings and exposes them through /settings and /config', async () => {
    const first = await startServer([]);
    const defaults = await json(await fetch(`${first.baseUrl}/settings`));
    expect(defaults).toMatchObject({
      permissionMode: 'safe',
      allowedTools: [],
      defaultThink: false,
      defaultModel: expect.any(String),
    });

    const invalid = await fetch(`${first.baseUrl}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissionMode: 'always' }),
    });
    expect(invalid.status).toBe(400);

    const updatedResponse = await fetch(`${first.baseUrl}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        permissionMode: 'ask',
        allowedTools: ['shell', 'edit_file', 'edit_file'],
        defaultModel: 'custom-model',
        defaultThink: true,
      }),
    });
    expect(updatedResponse.status).toBe(200);
    const updated = await json(updatedResponse);
    expect(updated).toEqual({
      permissionMode: 'ask',
      allowedTools: ['edit_file', 'shell'],
      defaultModel: 'custom-model',
      defaultThink: true,
    });

    const config = await json(await fetch(`${first.baseUrl}/config`));
    expect(config).toMatchObject({
      model: 'custom-model',
      think: true,
      settings: updated,
    });
    await first.close();

    const second = await startServer([]);
    expect(await json(await fetch(`${second.baseUrl}/settings`))).toEqual(updated);
    expect(await json(await fetch(`${second.baseUrl}/config`))).toMatchObject({
      model: 'custom-model',
      think: true,
    });
  });

  it('honors persistently allowed tools in approval decisions', async () => {
    const writeTurn = (file: string): ScriptItem[] => [
      { tool_calls: [{ name: 'write_file', arguments: { path: file, content: 'x' } }] },
      { content: `Wrote ${file}.` },
    ];
    const { baseUrl } = await startServer([
      ...writeTurn('allowed.txt'),
      ...writeTurn('prompted.txt'),
    ]);

    const patchSettings = async (allowedTools: string[]) => {
      const response = await fetch(`${baseUrl}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permissionMode: 'ask', allowedTools }),
      });
      expect(response.status).toBe(200);
    };

    await patchSettings(['write_file']);
    const session = await createSession(baseUrl);
    const allowedEvents = await postChat(baseUrl, session.id, 'Write allowed.txt');
    expect(allowedEvents.some((event) => event.type === 'permission_request')).toBe(false);
    expect(allowedEvents.find((event) => event.type === 'tool_result')).toMatchObject({
      type: 'tool_result',
      ok: true,
    });

    await patchSettings([]);
    const prompts: string[] = [];
    const promptedEvents = await postChat(
      baseUrl,
      session.id,
      'Write prompted.txt',
      async (event) => {
        if (event.type !== 'permission_request') return;
        prompts.push(event.id);
        const response = await fetch(`${baseUrl}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: event.id, decision: 'allow_once' }),
        });
        expect(response.status).toBe(200);
      },
    );
    expect(prompts).toHaveLength(1);
    expect(promptedEvents.some((event) => event.type === 'permission_request')).toBe(true);
  });

  it('returns MCP, skills, and diagnostics status', async () => {
    const { baseUrl } = await startServer([], {}, { mcpConfig: false });
    const response = await fetch(`${baseUrl}/settings/status`);
    expect(response.status).toBe(200);
    const status = await json<Record<string, any>>(response);
    expect(status).toMatchObject({
      version: '0.1.0',
      dbPath,
      protectedTools: expect.arrayContaining([
        'write_file',
        'edit_file',
        'delete_path',
        'shell',
      ]),
    });
    expect(status.projectRoot).toBe(await realpath(workspace));
    expect(typeof status.logsDir).toBe('string');
    expect(Array.isArray(status.mcpConfigPaths)).toBe(true);
    expect(status.mcpServers).toEqual([]);
    expect(Array.isArray(status.skills)).toBe(true);
    expect(status.skillDirectories).toHaveLength(2);
  });

  it('streams assistant deltas over SSE before the model finishes and persists only the final events', async () => {
    const gate = deferred<void>();
    const { baseUrl } = await startServer([
      {
        content: 'Hello world',
        chunks: ['Hello ', { content: 'world', before: gate.promise }],
        total_duration: 3_250_000_000,
        prompt_eval_count: 5,
        eval_count: 10,
        eval_duration: 2_000_000_000,
      },
    ]);
    const session = await createSession(baseUrl);

    const response = await fetch(`${baseUrl}/sessions/${session.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Stream please' }),
    });
    expect(response.status).toBe(200);
    if (!response.body) throw new Error('Response had no body');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const nextEvent = async (): Promise<UiEvent> => {
      while (true) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary >= 0) {
          const part = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const rawLine of part.split('\n')) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const json = line.slice(5).trim();
            if (json) return JSON.parse(json) as UiEvent;
          }
          continue;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('SSE ended before the expected event');
        buffer += decoder.decode(value, { stream: true });
      }
    };

    expect(await nextEvent()).toEqual({ type: 'user_message', text: 'Stream please' });
    // The first delta arrives while the second is still blocked behind the gate.
    expect(await nextEvent()).toEqual({ type: 'assistant_delta', text: 'Hello ' });

    gate.resolve();
    const remaining: UiEvent[] = [];
    while (true) {
      const event = await nextEvent();
      remaining.push(event);
      if (event.type === 'done') break;
    }
    expect(remaining.map((event) => event.type)).toEqual([
      'assistant_delta',
      'assistant_text',
      'usage',
      'done',
    ]);
    expect(remaining[0]).toEqual({ type: 'assistant_delta', text: 'world' });
    expect(remaining[1]).toEqual({ type: 'assistant_text', text: 'Hello world' });
    expect(remaining[2]).toEqual({
      type: 'usage',
      promptTokens: 5,
      evalTokens: 10,
      totalTokens: 15,
      durationMs: 3250,
      tokensPerSecond: 5,
    });

    const detail = await json<Record<string, any>>(
      await fetch(`${baseUrl}/sessions/${session.id}`),
    );
    expect(detail.events.map((event: UiEvent) => event.type)).toEqual([
      'user_message',
      'assistant_text',
      'usage',
      'done',
    ]);
    expect(detail.events.some((event: UiEvent) => event.type === 'assistant_delta')).toBe(false);
  });

  it('resumes a session after a server restart with earlier tool calls and results', async () => {
    const first = await startServer([
      { tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }] },
      { content: 'I listed the files.' },
    ]);
    const session = await createSession(first.baseUrl);
    const firstEvents = await postChat(first.baseUrl, session.id, 'List the files');
    expect(firstEvents.some((event) => event.type === 'tool_result')).toBe(true);
    await first.close();

    const second = await startServer([{ content: 'You have hello.ts.' }]);
    const secondEvents = await postChat(
      second.baseUrl,
      session.id,
      'What files are there?',
    );
    expect(secondEvents.map((event) => event.type)).toContain('assistant_text');
    expect(second.client.requests).toHaveLength(1);
    const messages = second.client.requests[0]!.messages!;
    expect(messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'assistant',
      'user',
    ]);
    expect(messages[1]).toMatchObject({ role: 'user', content: 'List the files' });
    expect(messages[2]!.tool_calls?.[0]?.function.name).toBe('list_dir');
    expect(messages[3]).toMatchObject({ role: 'tool', tool_name: 'list_dir' });
    expect(messages[3]!.content).toContain('hello.ts');
    expect(messages[4]).toMatchObject({
      role: 'assistant',
      content: 'I listed the files.',
    });
    expect(messages[5]).toMatchObject({
      role: 'user',
      content: 'What files are there?',
    });

    const detail = await json<Record<string, any>>(
      await fetch(`${second.baseUrl}/sessions/${session.id}`),
    );
    expect(detail.title).toBe('New chat');
    expect(detail.title_status).toBe('pending');
    expect(detail.events.filter((event: UiEvent) => event.type === 'user_message')).toEqual([
      { type: 'user_message', text: 'List the files' },
      { type: 'user_message', text: 'What files are there?' },
    ]);
    expect(detail.events.filter((event: UiEvent) => event.type === 'assistant_text')).toEqual([
      { type: 'assistant_text', text: 'I listed the files.' },
      { type: 'assistant_text', text: 'You have hello.ts.' },
    ]);
  });

  it('switches projects for new chats and keeps each existing session locked to its own folder', async () => {
    const otherRoot = path.join(await realpath(root), 'other-project');
    const realWorkspace = await realpath(workspace);
    await mkdir(otherRoot, { recursive: true });
    await writeFile(path.join(otherRoot, 'other.ts'), "console.log('other');\n");

    const { baseUrl, client } = await startServer([
      { tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }] },
      { content: 'Workspace reply.' },
      { tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }] },
      { content: 'Other reply.' },
    ]);

    const initialConfig = await json(await fetch(`${baseUrl}/config`));
    expect(initialConfig.projectRoot).toBe(realWorkspace);
    expect(initialConfig.projectName).toBe('workspace');
    expect(initialConfig.contextSize).toBe(16_384);
    expect((await json(await fetch(`${baseUrl}/files`))).files).toContain('hello.ts');

    const workspaceSession = await createSession(baseUrl);
    expect((await json(await fetch(`${baseUrl}/sessions/${workspaceSession.id}`))).project_root).toBe(
      realWorkspace,
    );

    const switched = await fetch(`${baseUrl}/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: otherRoot }),
    });
    expect(switched.status).toBe(200);
    expect(await switched.json()).toEqual({
      projectRoot: otherRoot,
      projectName: 'other-project',
    });
    expect((await json(await fetch(`${baseUrl}/config`))).projectRoot).toBe(otherRoot);
    const otherFiles = (await json(await fetch(`${baseUrl}/files`))).files;
    expect(otherFiles).toContain('other.ts');
    expect(otherFiles).not.toContain('hello.ts');

    // The session created before switching keeps its original project.
    const otherSession = await createSession(baseUrl);
    expect((await json(await fetch(`${baseUrl}/sessions/${otherSession.id}`))).project_root).toBe(
      otherRoot,
    );

    // Use the workspace session while the active draft project is elsewhere.
    await postChat(baseUrl, workspaceSession.id, 'List the project files.');
    expect(client.requests[0]!.messages?.[0]?.content).toContain(realWorkspace);
    expect(client.requests[1]!.messages?.at(-1)?.content).toContain('hello.ts');
    expect(client.requests[1]!.messages?.at(-1)?.content).not.toContain('other.ts');

    await postChat(baseUrl, otherSession.id, 'List the project files.');
    expect(client.requests[2]!.messages?.[0]?.content).toContain(otherRoot);
    expect(client.requests[3]!.messages?.at(-1)?.content).toContain('other.ts');

    // Switching the active project back and loading a session restores that session's project.
    await fetch(`${baseUrl}/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: realWorkspace }),
    });
    expect((await json(await fetch(`${baseUrl}/config`))).projectRoot).toBe(realWorkspace);
    await fetch(`${baseUrl}/sessions/${otherSession.id}`);
    expect((await json(await fetch(`${baseUrl}/config`))).projectRoot).toBe(otherRoot);
    expect((await json(await fetch(`${baseUrl}/files`))).files).toContain('other.ts');

    await fetch(`${baseUrl}/sessions/${workspaceSession.id}`);
    expect((await json(await fetch(`${baseUrl}/config`))).projectRoot).toBe(realWorkspace);

    const badPath = await fetch(`${baseUrl}/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path.join(root, 'missing-project') }),
    });
    expect(badPath.status).toBe(400);
    const notAFolder = await fetch(`${baseUrl}/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path.join(workspace, 'hello.ts') }),
    });
    expect(notAFolder.status).toBe(400);
    const missingPath = await fetch(`${baseUrl}/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(missingPath.status).toBe(400);
  });

  it('scopes project files and file reads to the requested session or draft project', async () => {
    const otherRoot = path.join(await realpath(root), 'other-project');
    const realWorkspace = await realpath(workspace);
    await mkdir(otherRoot, { recursive: true });
    await writeFile(path.join(otherRoot, 'other.ts'), "console.log('other');\n");

    const { baseUrl } = await startServer([]);
    const workspaceSession = await createSession(baseUrl);
    await fetch(`${baseUrl}/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: otherRoot }),
    });
    const otherSession = await createSession(baseUrl);

    // The active draft project is other-project, but each session still reads
    // its own locked workspace.
    const workspaceFiles = await json<{ files: string[]; projectRoot: string }>(
      await fetch(`${baseUrl}/files?sessionId=${workspaceSession.id}`),
    );
    expect(workspaceFiles.projectRoot).toBe(realWorkspace);
    expect(workspaceFiles.files).toContain('hello.ts');
    expect(workspaceFiles.files).not.toContain('other.ts');

    const otherFiles = await json<{ files: string[]; projectRoot: string }>(
      await fetch(`${baseUrl}/files?sessionId=${otherSession.id}`),
    );
    expect(otherFiles.projectRoot).toBe(otherRoot);
    expect(otherFiles.files).toContain('other.ts');
    expect(otherFiles.files).not.toContain('hello.ts');

    const draftFiles = await json<{ files: string[]; projectRoot: string }>(
      await fetch(`${baseUrl}/files?projectRoot=${encodeURIComponent(realWorkspace)}`),
    );
    expect(draftFiles.projectRoot).toBe(realWorkspace);
    expect(draftFiles.files).toContain('hello.ts');
    expect(draftFiles.files).not.toContain('other.ts');

    const workspaceFile = await fetch(
      `${baseUrl}/file?sessionId=${workspaceSession.id}&path=hello.ts`,
    );
    expect(workspaceFile.status).toBe(200);
    expect((await json<{ content: string }>(workspaceFile)).content).toContain('hello');

    const otherFile = await fetch(
      `${baseUrl}/file?sessionId=${otherSession.id}&path=other.ts`,
    );
    expect(otherFile.status).toBe(200);
    expect((await json<{ content: string }>(otherFile)).content).toContain('other');

    expect((await fetch(`${baseUrl}/files?sessionId=missing-session`)).status).toBe(404);
    expect(
      (await fetch(`${baseUrl}/file?sessionId=missing-session&path=hello.ts`)).status,
    ).toBe(404);
    expect(
      (
        await fetch(
          `${baseUrl}/files?projectRoot=${encodeURIComponent(path.join(root, 'missing'))}`,
        )
      ).status,
    ).toBe(400);

    // Creating a session from a draft can name its project explicitly, so a
    // stale active project cannot attach the new session to another workspace.
    const forcedResponse = await fetch(`${baseUrl}/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectRoot: realWorkspace }),
    });
    expect(forcedResponse.status).toBe(201);
    expect((await json<Record<string, any>>(forcedResponse)).project_root).toBe(realWorkspace);
  });

  it('adds a project from the native folder picker endpoint', async () => {
    const pickedRoot = path.join(await realpath(root), 'picked-project');
    await mkdir(pickedRoot, { recursive: true });
    let pickerCalls = 0;
    const { baseUrl } = await startServer([], {}, {
      pickFolder: async () => {
        pickerCalls += 1;
        return { canceled: false, path: pickedRoot };
      },
    });

    const response = await fetch(`${baseUrl}/project/pick`, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      canceled: false,
      projectRoot: pickedRoot,
      projectName: 'picked-project',
    });
    expect(pickerCalls).toBe(1);
    expect((await json(await fetch(`${baseUrl}/config`))).projectRoot).toBe(pickedRoot);
    expect((await json(await fetch(`${baseUrl}/files`))).files).toEqual([]);

    const session = await createSession(baseUrl);
    expect((await json(await fetch(`${baseUrl}/sessions/${session.id}`))).project_root).toBe(
      pickedRoot,
    );
  });

  it('keeps the current project when the native picker is canceled and reports picker failures', async () => {
    let mode: 'cancel' | 'fail' = 'cancel';
    const { baseUrl } = await startServer([], {}, {
      pickFolder: async () => {
        if (mode === 'cancel') return { canceled: true };
        throw new Error('picker unavailable');
      },
    });
    const before = await json(await fetch(`${baseUrl}/project`));

    const canceled = await fetch(`${baseUrl}/project/pick`, { method: 'POST' });
    expect(canceled.status).toBe(200);
    expect(await canceled.json()).toEqual({ canceled: true });
    expect(await json(await fetch(`${baseUrl}/project`))).toEqual(before);

    mode = 'fail';
    const failed = await fetch(`${baseUrl}/project/pick`, { method: 'POST' });
    expect(failed.status).toBe(500);
    expect((await json(failed)).error).toContain('picker unavailable');
    expect(await json(await fetch(`${baseUrl}/project`))).toEqual(before);
  });

  it('remembers the last selected project across server restarts', async () => {
    const otherRoot = path.join(await realpath(root), 'remembered-project');
    await mkdir(otherRoot, { recursive: true });

    const first = await startServer([]);
    const switched = await fetch(`${first.baseUrl}/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: otherRoot }),
    });
    expect(switched.status).toBe(200);
    await first.close();

    const second = await startServer([], {}, { useSavedProject: true });
    const config = await json(await fetch(`${second.baseUrl}/config`));
    expect(config.projectRoot).toBe(otherRoot);
    expect(config.projectName).toBe('remembered-project');
  });

  it('rejects concurrent runs with 409 both per session and globally', async () => {
    const gate = deferred<void>();
    const started = deferred<void>();
    const { baseUrl, client } = await startServer(
      [{ content: 'First done.' }, { content: 'Second done.' }],
      {
        waitBeforeFirstResponse: gate.promise,
        onChat: (_request, index) => {
          if (index === 0) started.resolve();
        },
      },
    );
    const firstSession = await createSession(baseUrl);
    const secondSession = await createSession(baseUrl);

    const firstResponsePromise = fetch(`${baseUrl}/sessions/${firstSession.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Start a long run' }),
    });
    await started.promise;

    const sameSession = await fetch(`${baseUrl}/sessions/${firstSession.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Overlap same session' }),
    });
    expect(sameSession.status).toBe(409);

    const otherSession = await fetch(`${baseUrl}/sessions/${secondSession.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Overlap other session' }),
    });
    expect(otherSession.status).toBe(409);

    gate.resolve();
    const firstEvents = await readSse(await firstResponsePromise);
    expect(firstEvents.at(-1)).toEqual({ type: 'done' });
    expect(client.requests).toHaveLength(1);

    const secondEvents = await postChat(baseUrl, secondSession.id, 'Now run this one');
    expect(secondEvents.some((event) => event.type === 'assistant_text')).toBe(true);
    expect(client.requests).toHaveLength(2);
  });

  it('keeps allow_always in memory per session, resets on reopen, and uses unique request ids', async () => {
    const writeTurn = (file: string): ScriptItem[] => [
      { tool_calls: [{ name: 'write_file', arguments: { path: file, content: 'x' } }] },
      { content: `Wrote ${file}.` },
    ];
    const { baseUrl } = await startServer([
      ...writeTurn('a.txt'),
      ...writeTurn('b.txt'),
      ...writeTurn('c.txt'),
      ...writeTurn('d.txt'),
    ]);
    const first = await createSession(baseUrl);
    const permissionIds: string[] = [];

    const approveAll = async (decision: 'allow_once' | 'allow_always') => {
      return async (event: UiEvent) => {
        if (event.type !== 'permission_request') return;
        permissionIds.push(event.id);
        const response = await fetch(`${baseUrl}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: event.id, decision }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
      };
    };

    const run1 = await postChat(baseUrl, first.id, 'Write a.txt', await approveAll('allow_always'));
    expect(permissionIds).toHaveLength(1);
    expect(run1.some((event) => event.type === 'permission_request')).toBe(true);

    // Same open session: allow_always suppresses the next prompt.
    const run2 = await postChat(baseUrl, first.id, 'Write b.txt');
    expect(permissionIds).toHaveLength(1);
    expect(run2.some((event) => event.type === 'permission_request')).toBe(false);
    const result2 = run2.find((event) => event.type === 'tool_result');
    expect(result2).toMatchObject({ type: 'tool_result', ok: true });

    // GET reopens the session, resetting in-memory permissions and showing history.
    const reopened = await json<Record<string, any>>(
      await fetch(`${baseUrl}/sessions/${first.id}`),
    );
    expect(
      reopened.events.some(
        (event: UiEvent) =>
          event.type === 'permission_decision' && event.decision === 'allow_always',
      ),
    ).toBe(true);

    const run3 = await postChat(baseUrl, first.id, 'Write c.txt', await approveAll('allow_once'));
    expect(permissionIds).toHaveLength(2);
    expect(run3.some((event) => event.type === 'permission_request')).toBe(true);

    const second = await createSession(baseUrl);
    await postChat(baseUrl, second.id, 'Write d.txt', await approveAll('deny'));
    expect(permissionIds).toHaveLength(3);
    expect(new Set(permissionIds).size).toBe(3);

    // The denied decision is persisted with its event id for history replay.
    const secondDetail = await json<Record<string, any>>(
      await fetch(`${baseUrl}/sessions/${second.id}`),
    );
    expect(
      secondDetail.events.find((event: UiEvent) => event.type === 'permission_decision'),
    ).toEqual({
      type: 'permission_decision',
      id: permissionIds[2],
      decision: 'deny',
    });
  });

  it('does not persist allow_always across a server restart', async () => {
    const writeTurn: ScriptItem[] = [
      { tool_calls: [{ name: 'write_file', arguments: { path: 'restart.txt', content: 'x' } }] },
      { content: 'Done.' },
    ];
    const first = await startServer([...writeTurn, ...writeTurn]);
    const session = await createSession(first.baseUrl);
    const permissionIds: string[] = [];
    const approveAlways = (baseUrl: string) => async (event: UiEvent) => {
      if (event.type !== 'permission_request') return;
      permissionIds.push(event.id);
      const response = await fetch(`${baseUrl}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: event.id, decision: 'allow_always' }),
      });
      expect(response.status).toBe(200);
    };
    await postChat(
      first.baseUrl,
      session.id,
      'Write restart.txt',
      approveAlways(first.baseUrl),
    );
    expect(permissionIds).toHaveLength(1);
    await first.close();

    const second = await startServer([...writeTurn, ...writeTurn]);
    await postChat(
      second.baseUrl,
      session.id,
      'Write restart.txt again',
      approveAlways(second.baseUrl),
    );
    expect(permissionIds).toHaveLength(2);
    expect(new Set(permissionIds).size).toBe(2);
  });

  it('repairs interrupted runs at server startup and when loading a session', async () => {
    const seed = openDatabase(dbPath);
    let brokenId = '';
    try {
      const broken = seed.createSession('Broken');
      brokenId = broken.id;
      seed.appendStep(broken.id, {
        events: [
          { type: 'user_message', text: 'Write it' },
          { type: 'tool_start', id: 'call_seed', name: 'write_file', args: { path: 'x' } },
        ],
        messages: [
          { role: 'system', content: 'system' },
          { role: 'user', content: 'Write it' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [{ function: { name: 'write_file', arguments: { path: 'x' } } }],
          },
        ],
      });
    } finally {
      seed.close();
    }

    const { baseUrl } = await startServer([]);
    const probe = openDatabase(dbPath);
    try {
      expect(probe.listEvents(brokenId).at(-1)).toEqual({
        type: 'tool_result',
        id: 'call_seed',
        ok: false,
        output: INTERRUPTED_TOOL_OUTPUT,
        interrupted: true,
      });
      expect(probe.listMessages(brokenId).at(-1)).toEqual({
        role: 'tool',
        tool_name: 'write_file',
        content: INTERRUPTED_TOOL_OUTPUT,
      });
    } finally {
      probe.close();
    }

    const loaded = await json<Record<string, any>>(
      await fetch(`${baseUrl}/sessions/${brokenId}`),
    );
    expect(loaded.events.at(-1)).toMatchObject({
      type: 'tool_result',
      interrupted: true,
    });

    // A session that becomes interrupted while the server is running is fixed
    // when it is next loaded.
    const created = await createSession(baseUrl);
    const writer = openDatabase(dbPath);
    try {
      writer.appendStep(created.id, {
        events: [
          { type: 'user_message', text: 'Load repair' },
          { type: 'tool_start', id: 'call_load', name: 'list_dir', args: { path: '.' } },
        ],
        messages: [
          { role: 'system', content: 'system' },
          { role: 'user', content: 'Load repair' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [{ function: { name: 'list_dir', arguments: { path: '.' } } }],
          },
        ],
      });
    } finally {
      writer.close();
    }
    const repaired = await json<Record<string, any>>(
      await fetch(`${baseUrl}/sessions/${created.id}`),
    );
    expect(repaired.events.at(-1)).toEqual({
      type: 'tool_result',
      id: 'call_load',
      ok: false,
      output: INTERRUPTED_TOOL_OUTPUT,
      interrupted: true,
    });
  });

  it('tracks background shells per session and stops them through the HTTP API', async () => {
    const command = `node -e "console.log('Local: http://localhost:4321/'); setInterval(() => {}, 1000)"`;
    const { baseUrl } = await startServer([
      { tool_calls: [{ name: 'shell', arguments: { command } }] },
      { content: 'The dev server is running at http://localhost:4321.' },
    ]);
    const session = await createSession(baseUrl);

    const events = await postChat(baseUrl, session.id, 'Start the dev server', async (event) => {
      if (event.type !== 'permission_request') return;
      const response = await fetch(`${baseUrl}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: event.id, decision: 'allow_once' }),
      });
      expect(response.status).toBe(200);
    });

    const result = events.find((event) => event.type === 'tool_result');
    expect(result).toMatchObject({ type: 'tool_result', ok: true });
    if (result?.type === 'tool_result') {
      expect(result.output).toContain('status: running');
      expect(result.output).toContain('http://localhost:4321');
    }
    expect(events.find((event) => event.type === 'assistant_text')).toMatchObject({
      type: 'assistant_text',
      text: 'The dev server is running at http://localhost:4321.',
    });
    expect(events.at(-1)).toEqual({ type: 'done' });

    const listResponse = await fetch(`${baseUrl}/sessions/${session.id}/shells`);
    expect(listResponse.status).toBe(200);
    const listed = await json<{ shells: Array<Record<string, any>> }>(listResponse);
    expect(listed.shells).toHaveLength(1);
    const shell = listed.shells[0]!;
    expect(shell).toMatchObject({
      command,
      status: 'running',
      background: true,
      detached: true,
      sessionId: session.id,
    });
    expect(shell.output).toContain('http://localhost:4321');
    expect(shell.totalChars).toBeGreaterThan(0);
    expect(shell.droppedChars).toBe(0);

    const otherSession = await createSession(baseUrl);
    expect(
      await json(await fetch(`${baseUrl}/sessions/${otherSession.id}/shells`)),
    ).toEqual({ shells: [] });
    expect((await fetch(`${baseUrl}/sessions/missing-session/shells`)).status).toBe(404);

    const unscopedStop = await fetch(`${baseUrl}/shells/${shell.id}/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(unscopedStop.status).toBe(400);
    const foreignStop = await fetch(`${baseUrl}/shells/${shell.id}/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: otherSession.id }),
    });
    expect(foreignStop.status).toBe(404);

    const stopResponse = await fetch(`${baseUrl}/shells/${shell.id}/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id }),
    });
    expect(stopResponse.status).toBe(200);
    expect(await stopResponse.json()).toEqual({ ok: true, stopped: true });

    let stopped: Record<string, any> | undefined;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const current = await json<{ shells: Array<Record<string, any>> }>(
        await fetch(`${baseUrl}/sessions/${session.id}/shells`),
      );
      stopped = current.shells.find((entry) => entry.id === shell.id);
      if (stopped?.status === 'stopped') break;
      await sleep(25);
    }
    expect(stopped).toMatchObject({
      id: shell.id,
      status: 'stopped',
      background: true,
      detached: true,
      stopReason: 'manual',
    });

    const missing = await fetch(`${baseUrl}/shells/sh_missing/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id }),
    });
    expect(missing.status).toBe(404);
  });

  it('stops a session’s running shells when the session is deleted', async () => {
    const marker = path.join(workspace, 'stopped.txt');
    const script = `const fs = require('node:fs'); process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(marker)}, 'stopped'); process.exit(0); }); console.log('running'); setInterval(() => {}, 1000);`;
    const command = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`;
    const { baseUrl } = await startServer([
      { tool_calls: [{ name: 'shell', arguments: { command } }] },
      { content: 'Started.' },
    ]);
    const session = await createSession(baseUrl);
    await postChat(baseUrl, session.id, 'Start it', async (event) => {
      if (event.type !== 'permission_request') return;
      await fetch(`${baseUrl}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: event.id, decision: 'allow_once' }),
      });
    });
    const listed = await json<{ shells: Array<Record<string, any>> }>(
      await fetch(`${baseUrl}/sessions/${session.id}/shells`),
    );
    const shell = listed.shells[0]!;
    expect(shell.status).toBe('running');
    const pid = shell.pid as number;

    const deleted = await fetch(`${baseUrl}/sessions/${session.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect((await fetch(`${baseUrl}/sessions/${session.id}/shells`)).status).toBe(404);

    let exists = false;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try {
        exists = (await readFile(marker, 'utf8')) === 'stopped';
      } catch {
        exists = false;
      }
      if (exists) break;
      await sleep(25);
    }
    expect(exists).toBe(true);
    let alive = true;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try {
        process.kill(pid, 0);
        alive = true;
      } catch {
        alive = false;
      }
      if (!alive) break;
      await sleep(25);
    }
    expect(alive).toBe(false);
  });

  it('generates a title in the background without touching session messages or events', async () => {
    const previousModel = process.env.CHIEF_TITLE_MODEL;
    process.env.CHIEF_TITLE_MODEL = 'title-model-override';
    try {
      const requests: ChatRequest[] = [];
      const titleChat: TitleChat = async (request) => {
        requests.push(structuredClone(request));
        return titleResponse('Fix session title generation');
      };
      const { baseUrl, client, close } = await startServer(
        [{ content: 'Done.' }],
        {},
        { titleChat },
      );
      const session = await createSession(baseUrl);
      const beforeEvents = await postChat(
        baseUrl,
        session.id,
        'Please fix the session title generation flow',
      );
      const pendingDetail = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${session.id}`),
      );
      expect(pendingDetail).toMatchObject({
        title: 'New chat',
        title_status: 'pending',
      });
      const inspectBefore = openDatabase(dbPath);
      const messagesBefore = inspectBefore.countMessages(session.id);
      inspectBefore.close();

      await waitFor(async () => {
        const detail = await json<Record<string, any>>(
          await fetch(`${baseUrl}/sessions/${session.id}`),
        );
        return detail.title_status === 'done';
      }, 4_000);
      const detail = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${session.id}`),
      );
      expect(detail).toMatchObject({
        title: 'Fix session title generation',
        title_status: 'done',
        title_source: 'generated',
        updated_at: pendingDetail.updated_at,
      });
      expect(detail.events).toEqual(beforeEvents);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        model: 'title-model-override',
        stream: false,
        think: false,
        keep_alive: '30m',
        options: { num_ctx: 16_384, temperature: 0.2, num_predict: 24 },
      });
      expect(requests[0]!.messages).toEqual([
        { role: 'system', content: TITLE_SYSTEM },
        {
          role: 'user',
          content:
            'Please fix the session title generation flow',
        },
      ]);
      expect(client.requests).toHaveLength(1);

      const inspectAfter = openDatabase(dbPath);
      try {
        expect(inspectAfter.countMessages(session.id)).toBe(messagesBefore);
        const titleCalls = inspectAfter.connection
          .prepare(
            "SELECT outcome FROM model_calls WHERE session_id = ? AND kind = 'title' ORDER BY rowid",
          )
          .all(session.id) as Array<{ outcome: string }>;
        expect(titleCalls).toEqual([{ outcome: 'generated' }]);
        const runCalls = inspectAfter.connection
          .prepare(
            "SELECT COUNT(*) AS count FROM model_calls WHERE session_id = ? AND kind = 'run'",
          )
          .get(session.id) as { count: number };
        expect(runCalls.count).toBeGreaterThan(0);
      } finally {
        inspectAfter.close();
      }
      await close();
    } finally {
      if (previousModel === undefined) delete process.env.CHIEF_TITLE_MODEL;
      else process.env.CHIEF_TITLE_MODEL = previousModel;
    }
  });

  it('returns recorded run and title model-call diagnostics for a session', async () => {
    const titleChat: TitleChat = async () => titleResponse('Fix parser crash');
    const { baseUrl, close } = await startServer(
      [
        {
          content: 'Fixed the parser.',
          total_duration: 2_500_000_000,
          prompt_eval_count: 2_048,
          prompt_eval_cached_count: 0,
          prompt_eval_duration: 120_000_000,
          eval_count: 20,
          eval_duration: 1_000_000_000,
        },
      ],
      {},
      { titleChat },
    );
    try {
      const session = await createSession(baseUrl);
      await postChat(baseUrl, session.id, 'Fix the parser crash');

      let calls: Array<Record<string, any>> = [];
      await waitFor(async () => {
        const response = await fetch(`${baseUrl}/sessions/${session.id}/model-calls`);
        expect(response.status).toBe(200);
        calls = await json<Array<Record<string, any>>>(response);
        return calls.some(
          (call) => call.kind === 'title' && call.outcome === 'generated',
        );
      }, 4_000);

      const runCall = calls.find((call) => call.kind === 'run');
      expect(runCall).toMatchObject({ outcome: 'finished' });
      expect(runCall!.duration_ms).toBeGreaterThan(0);
      expect(JSON.parse(runCall!.detail)).toMatchObject({
        promptTokens: 2_048,
        cachedPromptTokens: 0,
        promptEvalMs: 120,
      });

      const titleCall = calls.find((call) => call.kind === 'title');
      expect(titleCall).toMatchObject({ outcome: 'generated' });
      expect(JSON.parse(titleCall!.detail)).toMatchObject({
        variant: 'plain',
        raw: 'Fix parser crash',
        sanitized: 'Fix parser crash',
        reason: null,
        attempt: 1,
      });

      expect((await fetch(`${baseUrl}/sessions/missing/model-calls`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/sessions/%E0%A4%A/model-calls`)).status).toBe(400);
    } finally {
      await close();
    }
  });

  it('aborts an in-flight title request when a run starts and retries after the run', async () => {
    const signals: AbortSignal[] = [];
    let calls = 0;
    const titleChat: TitleChat = (_request, signal) => {
      calls += 1;
      signals.push(signal);
      if (calls === 1) return new Promise<ChatResponse>(() => {});
      return Promise.resolve(titleResponse('Title after rerun'));
    };
    const { baseUrl, client } = await startServer(
      [{ content: 'First answer.' }, { content: 'Second answer.' }],
      {},
      { titleChat },
    );
    const session = await createSession(baseUrl);
    await postChat(baseUrl, session.id, 'First question');
    await waitFor(() => calls === 1);
    expect(signals[0]!.aborted).toBe(false);

    let abortedAtRunStart: boolean | undefined;
    const secondEvents = await postChat(
      baseUrl,
      session.id,
      'Second question',
      (event) => {
        if (event.type === 'user_message' && abortedAtRunStart === undefined) {
          abortedAtRunStart = signals[0]!.aborted;
        }
      },
    );
    expect(secondEvents.some((event) => event.type === 'assistant_text')).toBe(true);
    expect(abortedAtRunStart).toBe(true);
    expect(signals[0]!.aborted).toBe(true);

    await waitFor(() => calls === 2);
    await waitFor(async () => {
      const detail = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${session.id}`),
      );
      return detail.title_status === 'done';
    });
    const detail = await json<Record<string, any>>(
      await fetch(`${baseUrl}/sessions/${session.id}`),
    );
    expect(detail).toMatchObject({
      title: 'Title after rerun',
      title_status: 'done',
      title_source: 'generated',
    });

    const inspect = openDatabase(dbPath);
    try {
      const titleCalls = inspect.connection
        .prepare(
          "SELECT outcome FROM model_calls WHERE session_id = ? AND kind = 'title' ORDER BY rowid",
        )
        .all(session.id) as Array<{ outcome: string }>;
      expect(titleCalls).toEqual([
        { outcome: 'preempted' },
        { outcome: 'generated' },
      ]);
    } finally {
      inspect.close();
    }
    expect(client.requests).toHaveLength(2);
  });

  it('uses the first-message fallback immediately when CHIEF_TITLES=first-message', async () => {
    const previous = process.env.CHIEF_TITLES;
    process.env.CHIEF_TITLES = 'first-message';
    try {
      let calls = 0;
      const titleChat: TitleChat = async () => {
        calls += 1;
        return titleResponse('Never used');
      };
      const { baseUrl } = await startServer(
        [{ content: 'Done.' }],
        {},
        { titleChat },
      );
      const session = await createSession(baseUrl);
      const prompt = 'Please fix the parser bug and add tests';
      await postChat(baseUrl, session.id, prompt);

      const detail = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${session.id}`),
      );
      expect(detail).toMatchObject({
        title: fallbackTitle(prompt),
        title_status: 'done',
        title_source: 'fallback',
      });
      expect(calls).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.CHIEF_TITLES;
      else process.env.CHIEF_TITLES = previous;
    }
  });

  it('re-queues pending titles when the server starts', async () => {
    const setup = openDatabase(dbPath);
    let sessionId: string;
    try {
      const session = setup.createSession('', workspace);
      sessionId = session.id;
      setup.appendStep(sessionId, {
        messages: [
          { role: 'user', content: 'Resume a pending title after restart' },
          { role: 'assistant', content: 'Restarted.' },
        ],
      });
    } finally {
      setup.close();
    }

    let calls = 0;
    const titleChat: TitleChat = async () => {
      calls += 1;
      return titleResponse('Pending title after restart');
    };
    const { baseUrl } = await startServer([], {}, { titleChat });
    await waitFor(async () => {
      const detail = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${sessionId}`),
      );
      return detail.title_status === 'done';
    }, 4_000);

    const detail = await json<Record<string, any>>(
      await fetch(`${baseUrl}/sessions/${sessionId}`),
    );
    expect(detail).toMatchObject({
      title: 'Pending title after restart',
      title_status: 'done',
      title_source: 'generated',
    });
    expect(calls).toBe(1);
  });

  it('renames sessions, validates titles, and preserves list order', async () => {
    const { baseUrl, close } = await startServer([]);
    try {
      const first = await createSession(baseUrl);
      await sleep(5);
      const second = await createSession(baseUrl);
      const before = await json<Array<Record<string, any>>>(
        await fetch(`${baseUrl}/sessions`),
      );
      expect(before.map((session) => session.id)).toEqual([second.id, first.id]);

      const renamed = await fetch(`${baseUrl}/sessions/${first.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '  Fix   login   bug  ' }),
      });
      expect(renamed.status).toBe(200);
      expect(await json<Record<string, any>>(renamed)).toMatchObject({
        id: first.id,
        title: 'Fix login bug',
        title_status: 'done',
        title_source: 'user',
        created_at: first.created_at,
        updated_at: first.updated_at,
      });

      const list = await json<Array<Record<string, any>>>(
        await fetch(`${baseUrl}/sessions`),
      );
      expect(list.map((session) => session.id)).toEqual([second.id, first.id]);
      expect(list[1]).toMatchObject({
        id: first.id,
        title: 'Fix login bug',
        title_status: 'done',
        updated_at: first.updated_at,
      });
      const detail = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${first.id}`),
      );
      expect(detail).toMatchObject({
        title: 'Fix login bug',
        title_status: 'done',
        title_source: 'user',
        updated_at: first.updated_at,
      });

      for (const body of [
        { title: '   ' },
        { title: 123 },
        {},
        { title: 'a'.repeat(101) },
      ]) {
        const invalid = await fetch(`${baseUrl}/sessions/${first.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(invalid.status).toBe(400);
      }
      expect(
        (
          await fetch(`${baseUrl}/sessions/missing`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: 'Valid title' }),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(`${baseUrl}/sessions/%E0%A4%A`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: 'Valid title' }),
          })
        ).status,
      ).toBe(400);
      const unchanged = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${first.id}`),
      );
      expect(unchanged.title).toBe('Fix login bug');
    } finally {
      await close();
    }
  });

  it('regenerates a session title on demand and validates the request', async () => {
    let calls = 0;
    const titleChat: TitleChat = async () => {
      calls += 1;
      return titleResponse(
        calls === 1 ? 'Original generated title' : 'Regenerated title',
      );
    };
    const { baseUrl, close } = await startServer(
      [{ content: 'First answer.' }],
      {},
      { titleChat },
    );
    try {
      const session = await createSession(baseUrl);
      await postChat(baseUrl, session.id, 'Fix the title regeneration endpoint');
      await waitFor(async () => {
        const detail = await json<Record<string, any>>(
          await fetch(`${baseUrl}/sessions/${session.id}`),
        );
        return detail.title_status === 'done';
      }, 4_000);
      const before = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${session.id}`),
      );
      expect(before).toMatchObject({
        title: 'Original generated title',
        title_status: 'done',
        title_source: 'generated',
      });

      const regenerate = await fetch(
        `${baseUrl}/sessions/${session.id}/regenerate-title`,
        { method: 'POST' },
      );
      expect(regenerate.status).toBe(200);
      expect(await json<Record<string, any>>(regenerate)).toMatchObject({
        id: session.id,
        title: 'New chat',
        title_status: 'pending',
        title_source: 'placeholder',
        updated_at: before.updated_at,
      });

      await waitFor(async () => {
        const detail = await json<Record<string, any>>(
          await fetch(`${baseUrl}/sessions/${session.id}`),
        );
        return detail.title_status === 'done';
      }, 4_000);
      const after = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${session.id}`),
      );
      expect(after).toMatchObject({
        title: 'Regenerated title',
        title_status: 'done',
        title_source: 'generated',
        updated_at: before.updated_at,
      });
      expect(calls).toBe(2);

      const empty = await createSession(baseUrl);
      expect(
        (
          await fetch(`${baseUrl}/sessions/${empty.id}/regenerate-title`, {
            method: 'POST',
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${baseUrl}/sessions/missing/regenerate-title`, {
            method: 'POST',
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(`${baseUrl}/sessions/%E0%A4%A/regenerate-title`, {
            method: 'POST',
          })
        ).status,
      ).toBe(400);
    } finally {
      await close();
    }
  });

  it('keeps a manual rename from being overwritten by pending title generation', async () => {
    let calls = 0;
    let signal: AbortSignal | undefined;
    const titleChat: TitleChat = (_request, requestSignal) => {
      calls += 1;
      signal = requestSignal;
      return new Promise<ChatResponse>((_resolve, reject) => {
        requestSignal.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      });
    };
    const { baseUrl, close } = await startServer(
      [{ content: 'Done.' }],
      {},
      { titleChat },
    );
    try {
      const session = await createSession(baseUrl);
      await postChat(baseUrl, session.id, 'Please fix the streaming title race');
      await waitFor(() => calls === 1);

      const response = await fetch(`${baseUrl}/sessions/${session.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Manual title' }),
      });
      expect(response.status).toBe(200);
      expect(await json<Record<string, any>>(response)).toMatchObject({
        title: 'Manual title',
        title_status: 'done',
        title_source: 'user',
      });
      await waitFor(() => signal?.aborted === true);
      await waitFor(async () => {
        const callsList = await json<Array<Record<string, any>>>(
          await fetch(`${baseUrl}/sessions/${session.id}/model-calls`),
        );
        return callsList.some(
          (call) => call.kind === 'title' && call.outcome === 'preempted',
        );
      }, 2_000);
      await sleep(30);
      expect(calls).toBe(1);
      const detail = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${session.id}`),
      );
      expect(detail).toMatchObject({
        title: 'Manual title',
        title_status: 'done',
        title_source: 'user',
      });
    } finally {
      await close();
    }
  });

  it('exports sessions as Markdown or JSON with optional thinking and tool details', async () => {
    const titleChat: TitleChat = async () => titleResponse('Read greeting file');
    const { baseUrl, close } = await startServer(
      [
        {
          tool_calls: [{ name: 'read_file', arguments: { path: 'hello.ts' } }],
        },
        { content: 'The file logs hello.' },
      ],
      {},
      { titleChat },
    );
    try {
      const session = await createSession(baseUrl);
      await postChat(baseUrl, session.id, 'What does hello.ts do?');
      const renamed = await fetch(`${baseUrl}/sessions/${session.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Explain hello script' }),
      });
      const before = await json<Record<string, any>>(renamed);

      const cleanResponse = await fetch(`${baseUrl}/sessions/${session.id}/export`);
      expect(cleanResponse.status).toBe(200);
      expect(cleanResponse.headers.get('content-type')).toBe(
        'text/markdown; charset=utf-8',
      );
      expect(cleanResponse.headers.get('content-disposition')).toBe(
        'attachment; filename="explain-hello-script.md"',
      );
      expect(cleanResponse.headers.get('cache-control')).toBe('no-store');
      const clean = await cleanResponse.text();
      expect(clean).toContain('# Explain hello script');
      expect(clean).toContain('## User\n\nWhat does hello.ts do?');
      expect(clean).toContain('## Assistant\n\nThe file logs hello.');
      expect(clean).not.toContain('### Tool: `read_file`');
      expect(clean).not.toContain("console.log('hello')");

      const fullMarkdown = await (
        await fetch(
          `${baseUrl}/sessions/${session.id}/export?format=md&include_thinking=1&include_tools=1`,
        )
      ).text();
      expect(fullMarkdown).toContain('### Tool: `read_file`');
      expect(fullMarkdown).toContain('"path": "hello.ts"');
      expect(fullMarkdown).toContain('**Result** (ok)');
      expect(fullMarkdown).toContain("console.log('hello')");

      const jsonResponse = await fetch(
        `${baseUrl}/sessions/${session.id}/export?format=json&include=tools`,
      );
      expect(jsonResponse.status).toBe(200);
      expect(jsonResponse.headers.get('content-type')).toBe(
        'application/json; charset=utf-8',
      );
      expect(jsonResponse.headers.get('content-disposition')).toBe(
        'attachment; filename="explain-hello-script.json"',
      );
      const exportedJson = JSON.parse(await jsonResponse.text());
      expect(exportedJson).toMatchObject({
        schema: 'chief.session.export',
        version: 1,
        session: {
          id: session.id,
          title: 'Explain hello script',
        },
        options: { include_thinking: false, include_tools: true },
      });
      expect(exportedJson.messages.map((entry: { role: string }) => entry.role)).toEqual([
        'user',
        'tool',
        'assistant',
      ]);
      expect(exportedJson.messages[1]).toMatchObject({
        role: 'tool',
        name: 'read_file',
        arguments: { path: 'hello.ts' },
        ok: true,
      });
      expect(exportedJson.messages[1].output).toContain("console.log('hello')");

      const after = await json<Record<string, any>>(
        await fetch(`${baseUrl}/sessions/${session.id}`),
      );
      expect(after.updated_at).toBe(before.updated_at);
      expect(after.title).toBe('Explain hello script');

      expect(
        (await fetch(`${baseUrl}/sessions/${session.id}/export?format=pdf`)).status,
      ).toBe(400);
      expect(
        (await fetch(`${baseUrl}/sessions/missing/export`)).status,
      ).toBe(404);
      expect(
        (await fetch(`${baseUrl}/sessions/%E0%A4%A/export`)).status,
      ).toBe(400);
    } finally {
      await close();
    }
  });

  it('rejects exporting a session while its run is active', async () => {
    const gate = deferred<void>();
    let started = 0;
    const titleChat: TitleChat = async () => titleResponse('Working on task');
    const { baseUrl, close } = await startServer(
      [{ content: 'Finished.' }],
      {
        waitBeforeFirstResponse: gate.promise,
        onChat: () => {
          started += 1;
        },
      },
      { titleChat },
    );
    try {
      const session = await createSession(baseUrl);
      const pending = postChat(baseUrl, session.id, 'Do the task');
      await waitFor(() => started === 1);

      const during = await fetch(`${baseUrl}/sessions/${session.id}/export`);
      expect(during.status).toBe(409);
      expect(await json(during)).toEqual({
        error: 'Cannot export a chat while a run is active.',
      });

      gate.resolve();
      await pending;
      const after = await fetch(`${baseUrl}/sessions/${session.id}/export`);
      expect(after.status).toBe(200);
      expect(await after.text()).toContain('## Assistant\n\nFinished.');
    } finally {
      await close();
    }
  });

  it('exposes MCP tools to runs, auto-allows read-only tools, and prompts for writes', async () => {
    const fixture = fileURLToPath(
      new URL('./fixtures/mcp-test-server.mjs', import.meta.url),
    );
    const titleChat: TitleChat = async () => titleResponse('MCP chat');
    const { baseUrl, client, close } = await startServer(
      [
        { content: 'Just chatting.' },
        { tool_calls: [{ name: 'test__echo', arguments: { text: 'hello', loud: true } }] },
        { content: 'Echoed HELLO.' },
        { tool_calls: [{ name: 'test__set_value', arguments: { value: 'saved' } }] },
        { content: 'Stored it.' },
      ],
      {},
      {
        titleChat,
        mcpConfig: {
          mcpServers: {
            test: {
              transport: 'stdio',
              command: process.execPath,
              args: [fixture],
              description: 'Echo test integration.',
              keywords: ['echo', 'value'],
            },
          },
        },
      },
    );
    try {
      const session = await createSession(baseUrl);
      const unrelatedEvents = await postChat(baseUrl, session.id, 'Hello there');
      expect(unrelatedEvents.find((event) => event.type === 'assistant_text')).toMatchObject({
        text: 'Just chatting.',
      });
      expect(
        client.requests[0]!.tools?.some((tool) => tool.function.name === 'test__echo'),
      ).toBe(false);
      expect(client.requests[0]!.messages?.[0]?.content).not.toContain('test__echo');
      expect(client.requests[0]!.messages?.[0]?.content).not.toContain('# MCP Servers');

      const readEvents = await postChat(baseUrl, session.id, 'Echo hello');
      expect(readEvents.some((event) => event.type === 'permission_request')).toBe(
        false,
      );
      expect(readEvents.find((event) => event.type === 'tool_start')).toMatchObject({
        type: 'tool_start',
        name: 'test__echo',
        args: { text: 'hello', loud: true },
      });
      expect(readEvents.find((event) => event.type === 'tool_result')).toMatchObject({
        type: 'tool_result',
        ok: true,
        output: 'HELLO',
      });

      const echoRequest = client.requests[1]!;
      const echoTool = echoRequest.tools?.find(
        (tool) => tool.function.name === 'test__echo',
      );
      expect(echoTool?.function.parameters).toMatchObject({
        type: 'object',
        properties: {
          text: { type: 'string' },
          loud: { type: 'boolean' },
        },
        required: ['text'],
        additionalProperties: false,
      });
      expect(echoRequest.messages?.[0]?.content).toContain('test__echo');
      expect(echoRequest.messages?.[0]?.content).toContain('# MCP Servers');

      const writeEvents: UiEvent[] = [];
      await postChat(baseUrl, session.id, 'Store a value', async (event) => {
        writeEvents.push(event);
        if (event.type !== 'permission_request') return;
        expect(event.name).toBe('test__set_value');
        expect(event.preview).toContain('MCP server "test" tool "set_value"');
        const approved = await fetch(`${baseUrl}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: event.id, decision: 'allow_once' }),
        });
        expect(approved.status).toBe(200);
      });
      expect(writeEvents.find((event) => event.type === 'permission_request')).toMatchObject({
        name: 'test__set_value',
      });
      expect(writeEvents.find((event) => event.type === 'tool_result')).toMatchObject({
        type: 'tool_result',
        ok: true,
        output: '{"stored":"saved"}',
      });
    } finally {
      await close();
    }
  });

  it('validates requests and rejects unknown sessions', async () => {
    const { baseUrl } = await startServer([]);
    const missing = await fetch(`${baseUrl}/sessions`, { method: 'POST' });
    expect(missing.status).toBe(201);
    const created = await missing.json();

    expect((await fetch(`${baseUrl}/sessions/nope`)).status).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/sessions/nope/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: 'hi' }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/sessions/${created.id}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: '   ' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'unknown', decision: 'deny' }),
        })
      ).status,
    ).toBe(404);
  });
});
