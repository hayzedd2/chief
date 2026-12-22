import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatRequest, ChatResponse, Message, ToolCall } from 'ollama';
import { Agent, type ChatClient, type ChatStream } from '../src/agent.js';
import { openDatabase, type ChiefDatabase } from '../src/db.js';
import {
  INTERRUPTED_TOOL_OUTPUT,
  type AgentEvent,
  type UiEvent,
} from '../src/events.js';
import type { PermissionDecision } from '../src/events.js';
import {
  repairAllSessions,
  repairInterruptedSession,
} from '../src/sessions.js';
import { groupEvents } from '../src/web/lib/grouping.js';

interface ScriptToolCall {
  name: string;
  arguments?: unknown;
}

interface ScriptResponse {
  content?: string;
  tool_calls?: ScriptToolCall[];
}

type ScriptItem = ScriptResponse | Error;

class FakeClient implements ChatClient {
  readonly requests: ChatRequest[] = [];
  private readonly script: ScriptItem[];
  private readonly onRequest?: (index: number, request: ChatRequest) => void;

  constructor(
    script: ScriptItem[],
    onRequest?: (index: number, request: ChatRequest) => void,
  ) {
    this.script = [...script];
    this.onRequest = onRequest;
  }

  chat(request: ChatRequest & { stream: true }): Promise<ChatStream>;
  chat(request: ChatRequest & { stream?: false }): Promise<ChatResponse>;
  async chat(request: ChatRequest): Promise<ChatResponse | ChatStream> {
    const index = this.requests.length;
    this.onRequest?.(index, structuredClone(request));
    this.requests.push(structuredClone(request));
    const next = this.script.shift();
    if (!next) throw new Error('FakeClient: no scripted response left');
    if (next instanceof Error) throw next;

    const toolCalls = next.tool_calls?.map(
      (call): ToolCall => ({
        function: {
          name: call.name,
          arguments: (call.arguments ?? {}) as Record<string, unknown>,
        },
      }),
    );

    const response: ChatResponse = {
      model: request.model,
      created_at: new Date('2026-12-20T00:00:00.000Z'),
      message: {
        role: 'assistant',
        content: next.content ?? '',
        ...(toolCalls ? { tool_calls: toolCalls } : {}),
      },
      done: true,
      done_reason: 'stop',
      total_duration: 0,
      load_duration: 0,
      prompt_eval_count: 0,
      prompt_eval_duration: 0,
      eval_count: 0,
      eval_duration: 0,
    };

    if (!request.stream) return response;
    return (async function* () {
      yield response;
    })();
  }
}

let root: string;
let workspace: string;
let logDir: string;
let dbPath: string;
let db: ChiefDatabase;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-session-'));
  workspace = path.join(root, 'workspace');
  logDir = path.join(root, 'logs');
  dbPath = path.join(root, 'data', 'chief.db');
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'hello.ts'), "console.log('hello');\n");
  db = openDatabase(dbPath);
});

afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

function makeAgent(client: FakeClient): Agent {
  return new Agent({ projectRoot: workspace, logDir, client, think: false });
}

async function collectSession(
  agent: Agent,
  sessionId: string,
  prompt: string,
  onPermission?: (event: Extract<AgentEvent, { type: 'permission_request' }>) => PermissionDecision,
): Promise<{ liveEvents: UiEvent[]; yielded: AgentEvent[] }> {
  const liveEvents: UiEvent[] = [];
  const yielded: AgentEvent[] = [];
  for await (const event of agent.run(prompt, {
    session: { db, sessionId },
  })) {
    yielded.push(event);
    liveEvents.push(event);
    if (event.type === 'permission_request') {
      if (!onPermission) throw new Error(`Unexpected permission request for ${event.name}`);
      const decision = onPermission(event);
      const resolved = agent.permissions.decide(event.id, decision);
      if (!resolved) throw new Error('Permission request was no longer pending');
      liveEvents.push({ type: 'permission_decision', id: event.id, decision });
    }
  }
  return { liveEvents, yielded };
}

describe('Agent session persistence', () => {
  it('persists every event and message incrementally in matching transactions', async () => {
    const session = db.createSession('Persist incrementally');
    const snapshots: Array<{ events: number; messages: number }> = [];
    const client = new FakeClient(
      [
        { tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }] },
        { content: 'I listed the files.' },
      ],
      (index, request) => {
        snapshots.push({
          events: db.countEvents(session.id),
          messages: db.countMessages(session.id),
        });
        if (index === 0) {
          expect(request.messages.map((message) => message.role)).toEqual(['system', 'user']);
        }
        if (index === 1) {
          expect(request.messages.map((message) => message.role)).toEqual([
            'system',
            'user',
            'assistant',
            'tool',
          ]);
        }
      },
    );
    const agent = makeAgent(client);
    // The callback runs while the run is in progress: the first request already
    // sees the persisted system/user messages and user_message event.
    const events: AgentEvent[] = [];
    for await (const event of agent.run('What files are here?', {
      session: { db, sessionId: session.id },
    })) {
      events.push(event);
    }

    expect(snapshots[0]).toEqual({ events: 1, messages: 2 });
    expect(snapshots[1]).toEqual({ events: 3, messages: 4 });

    const storedEvents = db.listEvents(session.id);
    expect(storedEvents.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
      'assistant_text',
      'done',
    ]);
    expect(storedEvents).toEqual(events);

    const rows = db.listMessageRows(session.id);
    expect(rows.map((row) => [row.seq, row.role, row.tool_name])).toEqual([
      [1, 'system', null],
      [2, 'user', null],
      [3, 'assistant', null],
      [4, 'tool', 'list_dir'],
      [5, 'assistant', null],
    ]);
    expect(rows[2]!.tool_calls?.[0]?.function.name).toBe('list_dir');
    expect(rows[3]!.content).toContain('hello.ts');
  });

  it('persists visible plan updates in order with their tool results', async () => {
    const session = db.createSession('Plan persistence');
    const steps = [
      { step: 'Inspect repository', status: 'in_progress' as const },
      { step: 'Run tests', status: 'pending' as const },
    ];
    const client = new FakeClient([
      { tool_calls: [{ name: 'update_plan', arguments: { steps } }] },
      { content: 'Plan created.' },
    ]);
    const agent = makeAgent(client);
    const { liveEvents, yielded } = await collectSession(
      agent,
      session.id,
      'Work through the task',
    );

    const storedEvents = db.listEvents(session.id);
    expect(storedEvents.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
      'plan',
      'assistant_text',
      'done',
    ]);
    expect(storedEvents).toEqual(yielded);
    expect(storedEvents[3]).toMatchObject({ type: 'plan', steps });
    expect(groupEvents(storedEvents)).toEqual(groupEvents(liveEvents));
    expect(groupEvents(storedEvents).map((item) => item.type)).toEqual([
      'user',
      'plan',
      'assistant',
    ]);
  });

  it('resumes earlier turns, tool calls, and tool results after a DB reopen', async () => {
    const session = db.createSession('Resume');
    const firstClient = new FakeClient([
      { tool_calls: [{ name: 'write_file', arguments: { path: 'notes.txt', content: 'hello' } }] },
      { content: 'Created notes.txt.' },
    ]);
    const firstAgent = makeAgent(firstClient);
    const first = await collectSession(
      firstAgent,
      session.id,
      'Create notes.txt',
      () => 'allow_once',
    );
    expect(await readFile(path.join(workspace, 'notes.txt'), 'utf8')).toBe('hello');

    const persistedEvents = db.listEvents(session.id);
    expect(persistedEvents.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'permission_request',
      'permission_decision',
      'tool_result',
      'assistant_text',
      'done',
    ]);
    expect(persistedEvents.find((event) => event.type === 'permission_decision')).toMatchObject({
      id: expect.stringMatching(/^call_/),
      decision: 'allow_once',
    });

    // Replaying the persisted stream produces the same display items as the live stream.
    expect(groupEvents(persistedEvents)).toEqual(groupEvents(first.liveEvents));

    const firstMessageCount = db.countMessages(session.id);
    db.close();

    db = openDatabase(dbPath);
    const secondClient = new FakeClient([{ content: 'The file says hello.' }]);
    const secondAgent = makeAgent(secondClient);
    await collectSession(secondAgent, session.id, 'What did you write in notes.txt?');

    expect(secondClient.requests).toHaveLength(1);
    const messages = secondClient.requests[0]!.messages!;
    expect(messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'assistant',
      'user',
    ]);
    expect(messages[1]).toMatchObject({ role: 'user', content: 'Create notes.txt' });
    expect(messages[2]!.tool_calls?.[0]?.function).toMatchObject({
      name: 'write_file',
      arguments: { path: 'notes.txt', content: 'hello' },
    });
    expect(messages[3]).toMatchObject({ role: 'tool', tool_name: 'write_file' });
    expect(messages[3]!.content).toContain('notes.txt');
    expect(messages[4]).toMatchObject({ role: 'assistant', content: 'Created notes.txt.' });
    expect(messages[5]).toMatchObject({
      role: 'user',
      content: 'What did you write in notes.txt?',
    });

    expect(db.countMessages(session.id)).toBeGreaterThan(firstMessageCount);
    const stored = db.listMessages(session.id);
    expect(stored.at(-1)).toMatchObject({
      role: 'assistant',
      content: 'The file says hello.',
    });
    const eventSeqs = db.listEventRows(session.id).map((row) => row.seq);
    expect(eventSeqs).toEqual(eventSeqs.map((_, index) => index + 1));
  });

  it('keeps the system prompt stable without injecting project files', async () => {
    const session = db.createSession('Cache warm');
    const firstClient = new FakeClient([{ content: 'First reply.' }]);
    const firstAgent = makeAgent(firstClient);
    await collectSession(firstAgent, session.id, 'First question');

    // Changing files updates what a fresh snapshot would contain.
    await writeFile(path.join(workspace, 'added-later.ts'), 'export const value = 1;\n');

    const secondClient = new FakeClient([{ content: 'Second reply.' }]);
    const secondAgent = makeAgent(secondClient);
    await collectSession(secondAgent, session.id, 'Second question');

    const firstSystem = firstClient.requests[0]!.messages![0]!.content;
    const secondSystem = secondClient.requests[0]!.messages![0]!.content;
    expect(firstSystem).not.toContain('hello.ts');
    expect(firstSystem).not.toContain(workspace);
    expect(secondSystem).toBe(firstSystem);
    expect(secondSystem).not.toContain('added-later.ts');
  });

  it('repairs unfinished tool calls and permission requests, and is idempotent', async () => {
    const session = db.createSession('Interrupted');
    db.appendStep(session.id, {
      events: [
        { type: 'user_message', text: 'Write a file' },
        { type: 'tool_start', id: 'call_cut', name: 'write_file', args: { path: 'broken.txt' } },
        {
          type: 'permission_request',
          id: 'call_cut',
          name: 'write_file',
          preview: 'Write broken.txt\n+ x',
        },
      ],
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'Write a file' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              function: {
                name: 'write_file',
                arguments: { path: 'broken.txt', content: 'x' },
              },
            },
          ],
        },
      ],
    });

    const beforeEvents = db.countEvents(session.id);
    const beforeMessages = db.countMessages(session.id);
    expect(repairInterruptedSession(db, session.id)).toBe(true);
    expect(db.countEvents(session.id)).toBe(beforeEvents + 1);
    expect(db.countMessages(session.id)).toBe(beforeMessages + 1);

    const events = db.listEvents(session.id);
    expect(events.at(-1)).toEqual({
      type: 'tool_result',
      id: 'call_cut',
      ok: false,
      output: INTERRUPTED_TOOL_OUTPUT,
      interrupted: true,
    });
    expect(db.listMessages(session.id).at(-1)).toEqual({
      role: 'tool',
      tool_name: 'write_file',
      content: INTERRUPTED_TOOL_OUTPUT,
    });

    const repairedEvents = db.listEvents(session.id);
    const repairedMessages = db.listMessages(session.id);
    expect(repairInterruptedSession(db, session.id)).toBe(false);
    expect(db.listEvents(session.id)).toEqual(repairedEvents);
    expect(db.listMessages(session.id)).toEqual(repairedMessages);

    // Continuing the session sends a valid tool message for the interrupted call.
    const client = new FakeClient([{ content: 'Sorry, that was interrupted.' }]);
    const agent = makeAgent(client);
    await collectSession(agent, session.id, 'Please continue');
    expect(client.requests[0]!.messages!.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'user',
    ]);
    expect(client.requests[0]!.messages![3]).toMatchObject({
      role: 'tool',
      tool_name: 'write_file',
      content: INTERRUPTED_TOOL_OUTPUT,
    });
  });

  it('repairs an assistant tool call that crashed before its tool_start event', async () => {
    const session = db.createSession('Pre-start crash');
    db.appendStep(session.id, {
      events: [{ type: 'user_message', text: 'List files' }],
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'List files' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'list_dir', arguments: { path: '.' } } }],
        },
      ],
    });

    expect(repairInterruptedSession(db, session.id)).toBe(true);
    const events = db.listEvents(session.id);
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
    ]);
    const start = events[1]!;
    const result = events[2]!;
    expect(start.type === 'tool_start' && start.name).toBe('list_dir');
    expect(result).toMatchObject({
      type: 'tool_result',
      ok: false,
      interrupted: true,
      output: INTERRUPTED_TOOL_OUTPUT,
    });
    if (start.type === 'tool_start' && result.type === 'tool_result') {
      expect(result.id).toBe(start.id);
    }
    expect(db.listMessages(session.id).at(-1)).toEqual({
      role: 'tool',
      tool_name: 'list_dir',
      content: INTERRUPTED_TOOL_OUTPUT,
    });
  });

  it('repairs every interrupted session at startup', () => {
    const first = db.createSession('First broken');
    const second = db.createSession('Second broken');
    const healthy = db.createSession('Healthy');
    for (const session of [first, second]) {
      db.appendStep(session.id, {
        events: [
          { type: 'user_message', text: 'Go' },
          { type: 'tool_start', id: `call_${session.id}`, name: 'read_file', args: { path: 'x' } },
        ],
        messages: [
          { role: 'system', content: 'system' },
          { role: 'user', content: 'Go' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [{ function: { name: 'read_file', arguments: { path: 'x' } } }],
          },
        ],
      });
    }
    db.appendStep(healthy.id, {
      events: [
        { type: 'user_message', text: 'Hi' },
        { type: 'assistant_text', text: 'Hello' },
        { type: 'done' },
      ],
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
      ],
    });
    const healthyEvents = db.listEvents(healthy.id);

    expect(repairAllSessions(db)).toBe(2);
    expect(db.listEvents(first.id).at(-1)).toMatchObject({
      type: 'tool_result',
      interrupted: true,
    });
    expect(db.listEvents(second.id).at(-1)).toMatchObject({
      type: 'tool_result',
      interrupted: true,
    });
    expect(db.listEvents(healthy.id)).toEqual(healthyEvents);
    expect(repairAllSessions(db)).toBe(0);
  });
});
