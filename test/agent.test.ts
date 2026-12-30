import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatRequest, ChatResponse, Message, ToolCall } from 'ollama';
import {
  Agent,
  DENIED_MESSAGE,
  INCOMPLETE_CONTINUATION_PROMPT,
  KEEP_ALIVE,
  MAX_INCOMPLETE_CONTINUATIONS,
  MAX_ITERATIONS,
  NUM_CTX,
  TEMPERATURE,
  buildSystemPrompt,
  looksLikeIncompleteNarration,
  readThinkFlag,
  type AgentOptions,
  type ChatClient,
  type ChatStream,
} from '../src/agent.js';
import type { AgentEvent } from '../src/events.js';
import type { PermissionDecision } from '../src/events.js';
import { createEventBus } from '../src/extensions.js';

interface ScriptToolCall {
  name: string;
  arguments?: unknown;
}

interface ScriptResponse {
  content?: string;
  thinking?: string;
  tool_calls?: ScriptToolCall[];
  /** Optional streamed content increments (the final response gets the joined text). */
  chunks?: string[];
  total_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
  eval_duration?: number;
}

type ScriptItem = ScriptResponse | Error;

class FakeClient implements ChatClient {
  readonly requests: ChatRequest[] = [];
  private readonly script: ScriptItem[];

  constructor(script: ScriptItem[]) {
    this.script = [...script];
  }

  chat(request: ChatRequest & { stream: true }): Promise<ChatStream>;
  chat(request: ChatRequest & { stream?: false }): Promise<ChatResponse>;
  async chat(request: ChatRequest): Promise<ChatResponse | ChatStream> {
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

    const build = (content: string, done: boolean): ChatResponse => ({
      model: request.model,
      created_at: new Date('2026-12-19T00:00:00.000Z'),
      message: {
        role: 'assistant',
        content,
        ...(done && next.thinking !== undefined ? { thinking: next.thinking } : {}),
        ...(done && toolCalls ? { tool_calls: toolCalls } : {}),
      },
      done,
      done_reason: done ? 'stop' : '',
      total_duration: done ? (next.total_duration ?? 0) : 0,
      load_duration: 0,
      prompt_eval_count: done ? (next.prompt_eval_count ?? 0) : 0,
      prompt_eval_duration: 0,
      eval_count: done ? (next.eval_count ?? 0) : 0,
      eval_duration: done ? (next.eval_duration ?? 0) : 0,
    });

    if (!request.stream) return build(next.content ?? '', true);
    if (!next.chunks) {
      return (async function* () {
        yield build(next.content ?? '', true);
      })();
    }
    const { chunks } = next;
    return (async function* () {
      for (const chunk of chunks) {
        yield build(chunk, false);
      }
      yield build('', true);
    })();
  }
}

let root: string;
let workspace: string;
let logDir: string;
let savedEnv: { model: string | undefined; think: string | undefined };

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-agent-'));
  workspace = path.join(root, 'workspace');
  logDir = path.join(root, 'logs');
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'hello.ts'), "console.log('hello');\n");

  savedEnv = { model: process.env.OLLAMA_MODEL, think: process.env.CHIEF_THINK };
  delete process.env.OLLAMA_MODEL;
  delete process.env.CHIEF_THINK;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  if (savedEnv.model === undefined) delete process.env.OLLAMA_MODEL;
  else process.env.OLLAMA_MODEL = savedEnv.model;
  if (savedEnv.think === undefined) delete process.env.CHIEF_THINK;
  else process.env.CHIEF_THINK = savedEnv.think;
});

function makeAgent(
  script: ScriptItem[],
  options: Partial<AgentOptions> = {},
): { agent: Agent; client: FakeClient } {
  const client = new FakeClient(script);
  const agent = new Agent({
    projectRoot: workspace,
    logDir,
    client,
    think: false,
    ...options,
  });
  return { agent, client };
}

async function collect(
  agent: Agent,
  prompt: string,
  onPermission?: (event: Extract<AgentEvent, { type: 'permission_request' }>) => PermissionDecision,
): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of agent.run(prompt)) {
    events.push(event);
    if (event.type === 'permission_request') {
      if (!onPermission) throw new Error(`Unexpected permission request for ${event.name}`);
      const id = event.id;
      const decision = onPermission(event);
      agent.permissions.decide(id, decision);
    }
  }
  return events;
}

async function readLog(agent: Agent): Promise<any[]> {
  const text = await readFile(agent.sessionLogPath, 'utf8');
  return text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

describe('Agent configuration', () => {
  it('uses the default model, 16k context, temperature 0.7, and thinking off', async () => {
    const { agent, client } = makeAgent([{ content: 'All done.' }]);
    const events = await collect(agent, 'Do the thing');

    expect(events).toEqual([
      { type: 'user_message', text: 'Do the thing' },
      { type: 'assistant_text', text: 'All done.' },
      { type: 'done' },
    ]);

    expect(client.requests).toHaveLength(1);
    const request = client.requests[0]!;
    expect(request.model).toBe('qwen3.5:4b');
    expect(request.options).toEqual({ num_ctx: NUM_CTX, temperature: TEMPERATURE });
    expect(request.keep_alive).toBe(KEEP_ALIVE);
    expect(KEEP_ALIVE).toBe('30m');
    expect(NUM_CTX).toBe(16_384);
    expect(TEMPERATURE).toBe(0.7);
    expect(request.think).toBe(false);
    expect(request.stream).toBe(true);
    expect(request.tools?.map((tool) => tool.function.name)).toEqual([
      'update_plan',
      'list_dir',
      'read_file',
      'grep',
      'load_skill',
      'ask_user',
      'task',
      'write_file',
      'edit_file',
      'delete_path',
      'shell',
      'shell_output',
      'shell_stop',
    ]);

    const messages = request.messages!;
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).toContain(workspace);
    expect(messages[0]?.content).not.toContain('hello.ts');
    expect(messages[1]).toEqual({ role: 'user', content: 'Do the thing' });
    const prompt = buildSystemPrompt({ workingDirectory: workspace });
    expect(prompt).toContain('relative to the project root');
    expect(prompt).toContain('Do not recreate files you already wrote');
    expect(prompt).toContain('# Agency');
    expect(prompt).toContain('# Guardrails');
    expect(prompt).toContain('# Verification');
    expect(MAX_ITERATIONS).toBe(50);
  });

  it('streams assistant text deltas before the final assistant message', async () => {
    const { agent, client } = makeAgent([
      {
        content: 'Hello **world**',
        thinking: 'hidden chain',
        chunks: ['Hello ', '**wor', 'ld**'],
      },
    ]);

    const events = await collect(agent, 'Say hello');
    expect(events).toEqual([
      { type: 'user_message', text: 'Say hello' },
      { type: 'assistant_delta', text: 'Hello ' },
      { type: 'assistant_delta', text: '**wor' },
      { type: 'assistant_delta', text: 'ld**' },
      { type: 'thinking_delta', text: 'hidden chain' },
      expect.objectContaining({ type: 'thinking', text: 'hidden chain' }),
      { type: 'assistant_text', text: 'Hello **world**' },
      { type: 'done' },
    ]);
    expect(events.some((event) => event.type === 'assistant_delta' && event.text === 'hidden chain')).toBe(false);
    expect(client.requests[0]!.stream).toBe(true);

    const log = await readLog(agent);
    expect(log).toHaveLength(1);
    expect(log[0].response.message.content).toBe('Hello **world**');
    expect(log[0].response.message.thinking).toBe('hidden chain');
  });

  it('reports response duration and generation speed from Ollama usage metadata', async () => {
    const { agent } = makeAgent([
      {
        content: 'Hello **world**',
        chunks: ['Hello ', '**world**'],
        total_duration: 4_500_000_000,
        prompt_eval_count: 100,
        eval_count: 20,
        eval_duration: 2_000_000_000,
      },
    ]);
    const usages: unknown[] = [];
    const events: AgentEvent[] = [];
    for await (const event of agent.run('Say hello', {
      onUsage: (usage) => usages.push(usage),
    })) {
      events.push(event);
    }

    expect(usages).toEqual([
      {
        promptTokens: 100,
        evalTokens: 20,
        totalTokens: 120,
        durationMs: 4500,
        tokensPerSecond: 10,
      },
    ]);
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'assistant_delta',
      'assistant_delta',
      'assistant_text',
      'done',
    ]);

    const persisted = await readLog(agent);
    expect(persisted).toHaveLength(1);
  });

  it('reads OLLAMA_MODEL and CHIEF_THINK from the environment', () => {
    process.env.OLLAMA_MODEL = 'qwen3.5:9b';
    process.env.CHIEF_THINK = 'on';
    const agent = new Agent({
      client: new FakeClient([]),
      projectRoot: workspace,
      logDir,
    });

    expect(agent.model).toBe('qwen3.5:9b');
    expect(agent.think).toBe(true);
    expect(readThinkFlag(undefined)).toBe(false);
    expect(readThinkFlag('')).toBe(false);
    expect(readThinkFlag('off')).toBe(false);
    expect(readThinkFlag('false')).toBe(false);
    expect(readThinkFlag('1')).toBe(true);
    expect(readThinkFlag('TRUE')).toBe(true);
    expect(readThinkFlag('yes')).toBe(true);
  });

  it('passes think: true when CHIEF_THINK is enabled', async () => {
    const { agent, client } = makeAgent([{ content: 'ok' }], { think: true });
    await collect(agent, 'hi');
    expect(client.requests[0]!.think).toBe(true);
  });
});

describe('Agent tool loop', () => {
  it('uses the same system prompt and tools for greetings and coding requests', async () => {
    const { agent, client } = makeAgent([{ content: 'Hello!' }]);
    for await (const _event of agent.run('hi there!', {
      history: [
        { role: 'system', content: 'Old project snapshot' },
        { role: 'user', content: 'Inspect secret-project.ts' },
        { role: 'assistant', content: 'Done.' },
      ],
    })) {}
    expect(client.requests[0]?.tools).toHaveLength(13);
    expect(client.requests[0]?.messages).toEqual([
      { role: 'system', content: buildSystemPrompt({ workingDirectory: workspace }) },
      { role: 'user', content: 'Inspect secret-project.ts' },
      { role: 'assistant', content: 'Done.' },
      { role: 'user', content: 'hi there!' },
    ]);
  });

  it('emits a visible plan event and keeps the current plan in the system prompt', async () => {
    const steps = [
      { step: 'Inspect the repository', status: 'in_progress' as const },
      { step: 'Build the CLI', status: 'pending' as const },
    ];
    const { agent, client } = makeAgent([
      { tool_calls: [{ name: 'update_plan', arguments: { steps } }] },
      { content: 'Planned.' },
    ]);

    const events = await collect(agent, 'Build a CLI');
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
      'plan',
      'assistant_text',
      'done',
    ]);
    const planEvent = events.find((event) => event.type === 'plan');
    expect(planEvent).toMatchObject({ type: 'plan', steps });
    const result = events.find((event) => event.type === 'tool_result');
    expect(result).toMatchObject({
      type: 'tool_result',
      ok: true,
      output: 'Plan updated: 0/2 completed; in progress: Inspect the repository.',
    });

    expect(client.requests).toHaveLength(2);
    const secondSystem = client.requests[1]!.messages![0]!;
    expect(secondSystem.role).toBe('system');
    expect(secondSystem.content).toContain('# Current Plan');
    expect(secondSystem.content).toContain('1. [in_progress] Inspect the repository');
    expect(secondSystem.content).toContain('2. [pending] Build the CLI');
  });


  it('emits preamble assistant_text before a tool call when the model returns both together', async () => {
    const { agent } = makeAgent([
      {
        content: 'Let me check that folder:',
        tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }],
      },
      { content: 'Done checking.' },
    ]);
    const events = await collect(agent, 'Check the folder');
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'assistant_text',
      'tool_start',
      'tool_result',
      'assistant_text',
      'done',
    ]);
    expect(events.filter((event) => event.type === 'assistant_text')).toEqual([
      { type: 'assistant_text', text: 'Let me check that folder:' },
      { type: 'assistant_text', text: 'Done checking.' },
    ]);
  });

  it('emits a visible question event from ask_user, including descriptions', async () => {
    const { agent } = makeAgent([
      {
        tool_calls: [
          {
            name: 'ask_user',
            arguments: {
              question: 'Which approach?',
              options: ["I'll use OAuth", "I'll use JWT"],
              descriptions: ['Third-party sign-in provider', 'Signed tokens'],
            },
          },
        ],
      },
      { content: 'Waiting for your answer.' },
    ]);
    const events = await collect(agent, 'Add auth');
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
      'question',
      'assistant_text',
      'done',
    ]);
    expect(events.find((event) => event.type === 'question')).toEqual({
      type: 'question',
      id: expect.stringMatching(/^call_/),
      question: 'Which approach?',
      options: ["I'll use OAuth", "I'll use JWT"],
      descriptions: ['Third-party sign-in provider', 'Signed tokens'],
    });
  });

  it('adds discovered project verification gates to the system prompt', async () => {
    await writeFile(path.join(workspace, 'go.mod'), 'module example.com/demo\n\ngo 1.22\n');
    await writeFile(
      path.join(workspace, 'package.json'),
      JSON.stringify({
        scripts: {
          typecheck: 'tsc --noEmit',
          lint: 'eslint .',
          test: 'vitest run',
          build: 'vite build',
        },
      }),
    );
    const { agent, client } = makeAgent([{ content: 'ok' }]);
    await collect(agent, 'Verify the project');
    const prompt = client.requests[0]!.messages![0]!.content;
    expect(prompt).toContain('go test ./...');
    expect(prompt).toContain('go build ./...');
    expect(prompt).toContain('npm run typecheck');
    expect(prompt).toContain('npm run lint');
    expect(prompt).toContain('npm test');
    expect(prompt).toContain('npm run build');
  });

  it('keeps tools available for implicit project tasks', async () => {
    const { agent, client } = makeAgent([{ content: 'I can inspect the build.' }]);
    await collect(agent, 'Fix the build');
    expect(client.requests[0]?.tools?.some((tool) => tool.function.name === 'list_dir')).toBe(true);
  });

  it('runs a tool, emits matching events, pushes assistant and tool messages, and logs raw responses', async () => {
    const { agent, client } = makeAgent([
      { tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }] },
      { content: 'I listed the files.' },
    ]);

    const events = await collect(agent, 'What files are here?');
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
      'assistant_text',
      'done',
    ]);

    const start = events[1]!;
    const result = events[2]!;
    expect(start.type === 'tool_start' && start.name).toBe('list_dir');
    expect(start.type === 'tool_start' && start.id).toMatch(/^call_/);
    expect(start.type === 'tool_start' && start.args).toEqual({ path: '.' });
    expect(result).toMatchObject({ type: 'tool_result', ok: true });
    if (start.type === 'tool_start' && result.type === 'tool_result') {
      expect(result.id).toBe(start.id);
      expect(result.output).toContain('hello.ts');
    }
    expect(events[3]).toEqual({ type: 'assistant_text', text: 'I listed the files.' });

    expect(client.requests).toHaveLength(2);
    const second = client.requests[1]!;
    expect(second.messages!.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
    ]);
    const assistant = second.messages![2]!;
    expect(assistant.tool_calls?.[0]?.function.name).toBe('list_dir');
    const toolMessage = second.messages![3]!;
    expect(toolMessage.tool_name).toBe('list_dir');
    expect(toolMessage.content).toBe(result.type === 'tool_result' ? result.output : '');

    const log = await readLog(agent);
    expect(log).toHaveLength(2);
    expect(log[0].type).toBe('model_response');
    expect(log[0].iteration).toBe(0);
    expect(log[0].response.message.tool_calls[0].function.name).toBe('list_dir');
    expect(log[1].response.message.content).toBe('I listed the files.');
    expect(path.basename(agent.sessionLogPath)).toMatch(/^session-.*\.jsonl$/);
  });

  it('asks permission for writes, recovers from a denial, and pushes the denial as a tool result', async () => {
    const { agent, client } = makeAgent([
      { tool_calls: [{ name: 'write_file', arguments: { path: 'new.ts', content: 'x' } }] },
      { content: 'I could not create the file because permission was denied.' },
    ]);

    const events = await collect(agent, 'Create new.ts', () => 'deny');
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'permission_request',
      'tool_result',
      'assistant_text',
      'done',
    ]);

    const start = events[1]!;
    const permission = events[2]!;
    const result = events[3]!;
    expect(permission).toMatchObject({ type: 'permission_request', name: 'write_file' });
    if (permission.type === 'permission_request' && start.type === 'tool_start') {
      expect(permission.id).toBe(start.id);
      expect(permission.preview).toContain('Write new.ts');
      expect(permission.preview).toContain('+ x');
    }
    expect(result).toMatchObject({ type: 'tool_result', ok: false, output: DENIED_MESSAGE });
    await expect(readFile(path.join(workspace, 'new.ts'), 'utf8')).rejects.toThrow();

    const toolMessage = client.requests[1]!.messages!.at(-1)!;
    expect(toolMessage).toMatchObject({
      role: 'tool',
      tool_name: 'write_file',
      content: DENIED_MESSAGE,
    });
  });

  it('skips further prompts for a tool after allow_always', async () => {
    const { agent } = makeAgent([
      { tool_calls: [{ name: 'write_file', arguments: { path: 'first.txt', content: 'one' } }] },
      { tool_calls: [{ name: 'write_file', arguments: { path: 'second.txt', content: 'two' } }] },
      { content: 'Created both files.' },
    ]);

    const events = await collect(agent, 'Create two files', () => 'allow_always');
    expect(events.filter((event) => event.type === 'permission_request')).toHaveLength(1);
    const results = events.filter((event) => event.type === 'tool_result');
    expect(results).toHaveLength(2);
    expect(results.every((event) => event.type === 'tool_result' && event.ok)).toBe(true);
    expect(await readFile(path.join(workspace, 'first.txt'), 'utf8')).toBe('one');
    expect(await readFile(path.join(workspace, 'second.txt'), 'utf8')).toBe('two');
  });

  it('re-prompts after allow_once and lets the model recover after a later denial', async () => {
    const { agent } = makeAgent([
      { tool_calls: [{ name: 'write_file', arguments: { path: 'first.txt', content: 'one' } }] },
      { tool_calls: [{ name: 'write_file', arguments: { path: 'second.txt', content: 'two' } }] },
      { content: 'Only the first file was created.' },
    ]);

    let prompts = 0;
    const events = await collect(agent, 'Create two files', () => {
      prompts += 1;
      return prompts === 1 ? 'allow_once' : 'deny';
    });

    expect(prompts).toBe(2);
    expect(events.filter((event) => event.type === 'permission_request')).toHaveLength(2);
    const results = events.filter((event) => event.type === 'tool_result');
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[1]).toMatchObject({ ok: false, output: DENIED_MESSAGE });
    expect(await readFile(path.join(workspace, 'first.txt'), 'utf8')).toBe('one');
    await expect(readFile(path.join(workspace, 'second.txt'), 'utf8')).rejects.toThrow();
  });

  it('asks permission for shell commands and returns their output', async () => {
    const { agent, client } = makeAgent([
      { tool_calls: [{ name: 'shell', arguments: { command: "printf 'shell-ok\\n'" } }] },
      { content: 'The command succeeded.' },
    ]);

    const events = await collect(agent, 'Say shell-ok', (event) => {
      expect(event.name).toBe('shell');
      expect(event.preview).toContain('$ printf');
      return 'allow_once';
    });
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'permission_request',
      'tool_result',
      'assistant_text',
      'done',
    ]);
    const result = events.find((event) => event.type === 'tool_result');
    expect(result).toMatchObject({ type: 'tool_result', ok: true });
    if (result?.type === 'tool_result') {
      expect(result.output).toContain('status: exited');
      expect(result.output).toContain('exit_code: 0');
      expect(result.output).toContain('shell-ok');
    }
    const toolMessage = client.requests[1]!.messages!.at(-1)!;
    expect(toolMessage).toMatchObject({ role: 'tool', tool_name: 'shell' });
    expect(toolMessage.content).toContain('shell-ok');
  });

  it('returns validation examples and unknown-tool errors as tool results without prompting', async () => {
    const { agent, client } = makeAgent([
      { tool_calls: [{ name: 'write_file', arguments: { path: 'bad.ts' } }] },
      { tool_calls: [{ name: 'no_such_tool', arguments: {} }] },
      { content: 'Adjusted.' },
    ]);

    const events = await collect(agent, 'Try bad tools');
    expect(events.some((event) => event.type === 'permission_request')).toBe(false);

    const results = events.filter((event) => event.type === 'tool_result');
    expect(results).toHaveLength(2);
    if (results[0]?.type === 'tool_result' && results[1]?.type === 'tool_result') {
      expect(results[0].ok).toBe(false);
      expect(results[0].output).toContain('Invalid arguments for write_file');
      expect(results[0].output).toContain('Example: write_file(');
      expect(results[0].output).toContain('"content"');
      expect(results[1].ok).toBe(false);
      expect(results[1].output).toContain('Unknown tool "no_such_tool"');
    }
    await expect(readFile(path.join(workspace, 'bad.ts'), 'utf8')).rejects.toThrow();

    const toolMessages = client.requests[2]!.messages!.filter((message) => message.role === 'tool');
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages[0]!.content).toContain('Example: write_file(');
    expect(toolMessages[1]!.content).toContain('Unknown tool');
  });
});

describe('Agent guards and session log', () => {
  it('stops on the third identical consecutive tool call with a loop error', async () => {
    const { agent, client } = makeAgent([
      { tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }] },
      { tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }] },
      { tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }] },
      { content: 'Should never be reached.' },
    ]);

    const events = await collect(agent, 'List forever');
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
      'tool_start',
      'tool_result',
      'error',
      'done',
    ]);
    expect(events.filter((event) => event.type === 'tool_start')).toHaveLength(2);
    expect(events.filter((event) => event.type === 'tool_result')).toHaveLength(2);
    const error = events.find((event) => event.type === 'error');
    expect(error?.type === 'error' && error.message).toMatch(/Loop detected/);
    expect(error?.type === 'error' && error.message).toContain('list_dir');
    expect(client.requests).toHaveLength(3);
  });

  it('treats arguments with differently ordered keys as the same call', async () => {
    const { agent } = makeAgent([
      { tool_calls: [{ name: 'read_file', arguments: { path: 'hello.ts' } }] },
      {
        tool_calls: [
          {
            name: 'edit_file',
            arguments: { path: 'hello.ts', old: 'hello', new: 'hi' },
          },
        ],
      },
      {
        tool_calls: [
          {
            name: 'edit_file',
            arguments: { new: 'hi', old: 'hello', path: 'hello.ts' },
          },
        ],
      },
      {
        tool_calls: [
          {
            name: 'edit_file',
            arguments: { path: 'hello.ts', old: 'hello', new: 'hi' },
          },
        ],
      },
    ]);

    const events = await collect(agent, 'Edit forever', () => 'deny');
    expect(events.filter((event) => event.type === 'permission_request')).toHaveLength(2);
    expect(events.filter((event) => event.type === 'error')).toHaveLength(1);
    expect(events.find((event) => event.type === 'error')).toMatchObject({
      type: 'error',
      message: expect.stringMatching(/Loop detected/),
    });
  });

  it('resets the repeat count when a different call happens in between', async () => {
    const list = { tool_calls: [{ name: 'list_dir', arguments: { path: '.' } }] };
    const read = { tool_calls: [{ name: 'read_file', arguments: { path: 'hello.ts' } }] };
    const { agent } = makeAgent([list, list, read, list, list, { content: 'Done.' }]);

    const events = await collect(agent, 'Mix calls');
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.filter((event) => event.type === 'tool_result')).toHaveLength(5);
    expect(events.at(-2)).toEqual({ type: 'assistant_text', text: 'Done.' });
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('continues beyond ten iterations until the model finishes', async () => {
    const { agent, client } = makeAgent([
      ...Array.from({ length: 12 }, (_, index) => ({
        tool_calls: [{ name: 'list_dir', arguments: { path: `missing-${index}` } }],
      })),
      { content: 'Finished.' },
    ]);
    const events = await collect(agent, 'Keep working');
    expect(events.at(-2)).toEqual({ type: 'assistant_text', text: 'Finished.' });
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(client.requests).toHaveLength(13);
  });

  it('prunes older tool results before each model step', async () => {
    const firstContent = 'a'.repeat(6_000);
    const secondContent = 'b'.repeat(6_000);
    const thirdContent = 'c'.repeat(6_000);
    const { agent, client } = makeAgent([
      { tool_calls: [{ name: 'write_file', arguments: { path: 'a.txt', content: firstContent } }] },
      { tool_calls: [{ name: 'write_file', arguments: { path: 'b.txt', content: secondContent } }] },
      { tool_calls: [{ name: 'write_file', arguments: { path: 'c.txt', content: thirdContent } }] },
      { content: 'Done.' },
    ]);

    const events = await collect(agent, 'Create the files', () => 'allow_always');
    expect(events.at(-2)).toEqual({ type: 'assistant_text', text: 'Done.' });
    expect(client.requests).toHaveLength(4);
    const context = JSON.stringify(client.requests[3]!.messages);
    expect(context).not.toContain(firstContent);
    expect(context).toContain(secondContent);
    expect(context).toContain(thirdContent);
    const sizes = client.requests.map((request) => JSON.stringify(request.messages).length);
    expect(sizes[3]!).toBeLessThan(sizes[2]! + 4_000);
  });

  it('continues automatically when the model stops on unfinished narration', async () => {
    const { agent, client } = makeAgent([
      { content: 'Let me read the file first:', thinking: 'I should inspect hello.ts.' },
      { tool_calls: [{ name: 'read_file', arguments: { path: 'hello.ts' } }] },
      { content: 'The file logs hello.' },
    ]);

    const events = await collect(agent, 'Inspect hello.ts');
    expect(client.requests).toHaveLength(3);
    expect(events.filter((event) => event.type === 'user_message')).toHaveLength(1);
    expect(events.find((event) => event.type === 'tool_start')).toMatchObject({
      type: 'tool_start',
      name: 'read_file',
      args: { path: 'hello.ts' },
    });
    expect(events.at(-2)).toEqual({ type: 'assistant_text', text: 'The file logs hello.' });
    expect(events.at(-1)).toEqual({ type: 'done' });

    const secondMessages = client.requests[1]!.messages;
    expect(secondMessages.at(-1)).toMatchObject({ role: 'user', content: INCOMPLETE_CONTINUATION_PROMPT });
    expect(secondMessages.at(-2)).toMatchObject({
      role: 'assistant',
      content: 'Let me read the file first:',
    });
  });

  it('caps consecutive automatic continuations for narration-only replies', async () => {
    const { agent, client } = makeAgent(
      Array.from({ length: MAX_INCOMPLETE_CONTINUATIONS + 1 }, () => ({
        content: 'Let me think about it:',
      })),
    );
    const events = await collect(agent, 'Think');
    expect(client.requests).toHaveLength(MAX_INCOMPLETE_CONTINUATIONS + 1);
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('classifies incomplete narration without flagging normal final answers', () => {
    expect(looksLikeIncompleteNarration('Now let me run tests and build:')).toBe(true);
    expect(looksLikeIncompleteNarration('I need to add the proper import for rune decoding:')).toBe(
      true,
    );
    expect(looksLikeIncompleteNarration('Let me check the file.')).toBe(true);
    expect(looksLikeIncompleteNarration('The file now compiles and tests pass.')).toBe(false);
    expect(looksLikeIncompleteNarration('Let me know if you want me to continue.')).toBe(false);
    expect(looksLikeIncompleteNarration('Here are the results:\n- a\n- b')).toBe(false);
  });

  it('stops after the safety iteration limit without a final answer', async () => {
    const { agent, client } = makeAgent([
      ...Array.from({ length: 5 }, (_, index) => ({
        tool_calls: [{ name: 'list_dir', arguments: { path: `missing-${index}` } }],
      })),
    ], { maxIterations: 3 });
    const events = await collect(agent, 'Never finish');
    expect(events.at(-2)).toMatchObject({
      type: 'error',
      message: expect.stringContaining('3 iterations'),
    });
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(client.requests).toHaveLength(3);
  });

  it('keeps thinking out of assistant_text and logs it in the session file', async () => {
    const { agent } = makeAgent([
      { content: 'Final answer.', thinking: 'private reasoning that must stay hidden' },
    ]);

    const events = await collect(agent, 'Think quietly');
    expect(events.map((event) => event.type)).toEqual([
      'user_message',
      'thinking_delta',
      'thinking',
      'assistant_text',
      'done',
    ]);
    expect(events.find((event) => event.type === 'assistant_text')).toEqual({
      type: 'assistant_text',
      text: 'Final answer.',
    });
    expect(events.find((event) => event.type === 'thinking')).toMatchObject({
      type: 'thinking',
      text: 'private reasoning that must stay hidden',
    });
    expect(
      JSON.stringify(events.find((event) => event.type === 'assistant_text')),
    ).not.toContain('private reasoning');

    const log = await readLog(agent);
    expect(log).toHaveLength(1);
    expect(log[0].response.message.thinking).toBe('private reasoning that must stay hidden');
    expect(log[0].response.message.content).toBe('Final answer.');
  });

  it('emits an error and done when the Ollama request fails', async () => {
    const { agent } = makeAgent([new Error('connection refused')]);
    const events = await collect(agent, 'Hello');
    expect(events).toEqual([
      { type: 'user_message', text: 'Hello' },
      { type: 'error', message: 'Ollama request failed: connection refused' },
      { type: 'done' },
    ]);
  });
});

describe('task subagents', () => {
  it('delegates research to an isolated read-only explorer subagent', async () => {
    const { agent, client } = makeAgent([
      {
        tool_calls: [
          {
            name: 'task',
            arguments: { description: 'Find the files in this project.', subagent_type: 'explorer' },
          },
        ],
      },
      { content: 'Found hello.ts.' },
      { content: 'All done.' },
    ]);

    const events = await collect(agent, 'Research the project');
    const taskResult = events.find(
      (event) => event.type === 'tool_result' && event.output.includes('[Explorer: 1 steps]'),
    );
    expect(taskResult).toMatchObject({
      type: 'tool_result',
      ok: true,
      output: '[Explorer: 1 steps]\nFound hello.ts.',
    });
    expect(events.at(-2)).toEqual({ type: 'assistant_text', text: 'All done.' });
    expect(client.requests).toHaveLength(3);

    const explorerRequest = client.requests[1]!;
    expect(explorerRequest.tools?.map((tool) => tool.function.name)).toEqual([
      'list_dir',
      'read_file',
      'grep',
    ]);
    expect(explorerRequest.messages?.[0]?.content).toContain('explorer subagent');
    expect(explorerRequest.messages?.at(-1)).toEqual({
      role: 'user',
      content: 'Find the files in this project.',
    });
  });

  it('runs an executor subagent with shared permission prompts', async () => {
    const { agent, client } = makeAgent([
      {
        tool_calls: [
          {
            name: 'task',
            arguments: {
              description: 'Create notes.txt with hello.',
              subagent_type: 'executor',
            },
          },
        ],
      },
      {
        tool_calls: [
          {
            name: 'write_file',
            arguments: { path: 'notes.txt', content: 'hello' },
          },
        ],
      },
      { content: 'Created notes.txt.' },
      { content: 'Finished.' },
    ]);

    const events = await collect(agent, 'Implement the change', (event) => {
      expect(event.name).toBe('write_file');
      return 'allow_once';
    });
    expect(await readFile(path.join(workspace, 'notes.txt'), 'utf8')).toBe('hello');
    expect(
      events.find(
        (event) => event.type === 'tool_result' && event.output.includes('[Executor: 2 steps]'),
      ),
    ).toMatchObject({ ok: true, output: '[Executor: 2 steps]\nCreated notes.txt.' });
    expect(events.some((event) => event.type === 'permission_request' && event.name === 'write_file')).toBe(true);
    expect(events.at(-2)).toEqual({ type: 'assistant_text', text: 'Finished.' });
    expect(client.requests).toHaveLength(4);

    const executorRequest = client.requests[1]!;
    expect(executorRequest.tools?.map((tool) => tool.function.name)).toContain('write_file');
    expect(executorRequest.tools?.map((tool) => tool.function.name)).not.toContain('task');
    expect(executorRequest.messages?.[0]?.content).toContain('executor subagent');
  });
});

describe('extension hooks', () => {
  it('blocks a tool call through the event bus and returns the reason to the model', async () => {
    const events = createEventBus();
    events.on('tool_call', ({ toolName, input }) => {
      if (toolName === 'write_file' && String(input.path).endsWith('.env')) {
        return { block: true, reason: '.env is protected' };
      }
    });
    const { agent, client } = makeAgent([
      { tool_calls: [{ name: 'write_file', arguments: { path: '.env', content: 'SECRET=1' } }] },
      { content: 'I could not write .env.' },
    ], { events });

    const emitted: AgentEvent[] = [];
    for await (const event of agent.run('Create .env')) {
      emitted.push(event);
    }
    const result = emitted.find((event) => event.type === 'tool_result');
    expect(result).toMatchObject({
      type: 'tool_result',
      ok: false,
      output: 'Blocked by extension: .env is protected',
    });
    expect(emitted.some((event) => event.type === 'permission_request')).toBe(false);
    expect(client.requests[1]!.messages?.at(-1)).toMatchObject({
      role: 'tool',
      content: 'Blocked by extension: .env is protected',
    });
  });
});
