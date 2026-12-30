import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatRequest, ChatResponse } from 'ollama';
import type { ChatClient, ChatStream } from '../src/agent.js';
import type { UiEvent } from '../src/events.js';
import { createChiefServer } from '../src/server.js';
import type { TitleChat } from '../src/titles.js';

interface SlowChunk {
  content: string;
  before: Promise<void>;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = 2_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${label}`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

class SlowStreamingClient implements ChatClient {
  constructor(private readonly chunks: readonly SlowChunk[]) {}

  chat(request: ChatRequest & { stream: true }): Promise<ChatStream>;
  chat(request: ChatRequest & { stream?: false }): Promise<ChatResponse>;
  async chat(request: ChatRequest): Promise<ChatResponse | ChatStream> {
    const build = (content: string, done: boolean): ChatResponse => ({
      model: request.model,
      created_at: '2026-12-24T00:00:00.000Z',
      message: { role: 'assistant', content },
      done,
      done_reason: done ? 'stop' : '',
      total_duration: 0,
      load_duration: 0,
      prompt_eval_count: 0,
      prompt_eval_duration: 0,
      eval_count: 0,
      eval_duration: 0,
    });
    if (!request.stream) return build('Slow stream', true);
    const chunks = this.chunks;
    return (async function* () {
      for (const chunk of chunks) {
        await chunk.before;
        yield build(chunk.content, false);
      }
      yield build('', true);
    })();
  }
}

function createSseReader(response: Response): {
  nextEvent: () => Promise<UiEvent>;
  cancel: () => Promise<void>;
} {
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

  return {
    nextEvent,
    cancel: () => reader.cancel(),
  };
}

let root: string;
let workspace: string;
const closers: Array<() => Promise<void> | void> = [];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-sse-'));
  workspace = path.join(root, 'workspace');
  await mkdir(workspace, { recursive: true });
});

afterEach(async () => {
  while (closers.length > 0) {
    await closers.pop()!();
  }
  await rm(root, { recursive: true, force: true });
});

async function startSlowServer(
  chunks: readonly SlowChunk[],
): Promise<{ baseUrl: string; client: SlowStreamingClient }> {
  const client = new SlowStreamingClient(chunks);
  const titleChat: TitleChat = async () =>
    ({
      model: 'title-model',
      created_at: '2026-12-24T00:00:00.000Z',
      message: { role: 'assistant', content: 'Slow stream' },
      done: true,
    }) as ChatResponse;
  const server = createChiefServer({
    projectRoot: workspace,
    dbPath: path.join(root, 'data', 'chief.db'),
    uiDir: path.join(root, 'ui'),
    client,
    titleChat,
    mcpConfig: false,
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP address');
  }
  closers.push(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });
  return { baseUrl: `http://127.0.0.1:${address.port}`, client };
}

async function createSession(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/sessions`, { method: 'POST' });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

describe('SSE streaming transport', () => {
  it('flushes SSE headers immediately and streams each delta without buffering', async () => {
    const gates = [deferred(), deferred(), deferred()];
    const { baseUrl } = await startSlowServer([
      { content: 'one ', before: gates[0]!.promise },
      { content: 'two ', before: gates[1]!.promise },
      { content: 'three', before: gates[2]!.promise },
    ]);
    const sessionId = await createSession(baseUrl);

    const responsePromise = fetch(`${baseUrl}/sessions/${sessionId}/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept-Encoding': 'gzip, br',
      },
      body: JSON.stringify({ prompt: 'Slow stream please' }),
    });

    // Headers resolve while the model is still blocked before its first token.
    const response = await withTimeout(responsePromise, 'SSE response headers');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/event-stream\b/i);
    expect(response.headers.get('cache-control')).toContain('no-cache');
    expect(response.headers.get('connection')).toBe('keep-alive');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(response.headers.get('content-encoding')).toBeNull();

    const reader = createSseReader(response);
    closers.push(() => reader.cancel());
    expect(await withTimeout(reader.nextEvent(), 'user message event')).toEqual({
      type: 'user_message',
      text: 'Slow stream please',
    });

    gates[0]!.resolve();
    expect(
      await withTimeout(reader.nextEvent(), 'first assistant delta'),
    ).toEqual({
      type: 'assistant_delta',
      text: 'one ',
    });

    // The second chunk is still gated when the first delta has already arrived.
    gates[1]!.resolve();
    expect(
      await withTimeout(reader.nextEvent(), 'second assistant delta'),
    ).toEqual({
      type: 'assistant_delta',
      text: 'two ',
    });

    gates[2]!.resolve();
    const tail: UiEvent[] = [];
    while (true) {
      const event = await withTimeout(reader.nextEvent(), 'remaining event');
      tail.push(event);
      if (event.type === 'done') break;
    }
    expect(tail.map((event) => event.type)).toEqual([
      'assistant_delta',
      'assistant_text',
      'usage',
      'done',
    ]);
    expect(tail[0]).toEqual({ type: 'assistant_delta', text: 'three' });
    expect(tail[1]).toEqual({ type: 'assistant_text', text: 'one two three' });
  });
});
