import type { ChatRequest, ChatResponse } from 'ollama';
import { afterEach, describe, expect, it } from 'vitest';
import { ChiefDatabase } from '../src/db.js';
import {
  DEFAULT_TITLE_GRACE_MS,
  DEFAULT_TITLE_MAX_ATTEMPTS,
  DEFAULT_TITLE_TIMEOUT_MS,
  TitleQueue,
} from '../src/titleQueue.js';
import type { TitleChat } from '../src/titles.js';
import { qualityFallback as fallbackTitle } from '../src/titleQuality.js';

const databases: ChiefDatabase[] = [];

afterEach(() => {
  while (databases.length > 0) {
    databases.pop()!.close();
  }
});

function createDb(): ChiefDatabase {
  const db = new ChiefDatabase(':memory:');
  databases.push(db);
  return db;
}

function titleResponse(content: string): ChatResponse {
  return {
    model: 'test-model',
    created_at: '2026-12-21T00:00:00.000Z',
    message: { role: 'assistant', content },
    done: true,
  } as ChatResponse;
}

function pendingSession(
  db: ChiefDatabase,
  first = 'Fix the session title generation logic',
  reply = 'I updated the title queue.',
): { id: string } {
  const session = db.createSession();
  db.appendStep(session.id, {
    events: [
      { type: 'user_message', text: first },
      { type: 'assistant_text', text: reply },
      { type: 'done' },
    ],
    messages: [
      { role: 'user', content: first },
      { role: 'assistant', content: reply },
    ],
  });
  return session;
}

function modelCalls(db: ChiefDatabase): Array<{
  session_id: string;
  kind: string;
  outcome: string;
}> {
  return db.connection
    .prepare('SELECT session_id, kind, outcome FROM model_calls ORDER BY rowid')
    .all() as Array<{ session_id: string; kind: string; outcome: string }>;
}

function titleAttempts(db: ChiefDatabase, id: string): number {
  return (
    db.connection
      .prepare('SELECT title_attempts FROM sessions WHERE id = ?')
      .get(id) as { title_attempts: number }
  ).title_attempts;
}

async function waitFor(check: () => boolean, timeoutMs = 1_500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for condition');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('TitleQueue', () => {
  it('uses the specified defaults for grace, timeout, and attempts', () => {
    expect(DEFAULT_TITLE_GRACE_MS).toBe(1_500);
    expect(DEFAULT_TITLE_TIMEOUT_MS).toBe(20_000);
    expect(DEFAULT_TITLE_MAX_ATTEMPTS).toBe(3);
  });

  it('waits for grace, generates one title, and leaves session history untouched', async () => {
    const db = createDb();
    const session = pendingSession(db, 'Fix title generation in the background', 'Done.');
    const before = db.getSession(session.id)!;
    const eventsBefore = db.listEvents(session.id);
    const messagesBefore = db.listMessages(session.id);
    const requests: Array<{ model: string; options?: Record<string, unknown> }> = [];

    const chat: TitleChat = async (request) => {
      requests.push({ model: request.model, options: request.options as Record<string, unknown> });
      return titleResponse('Fix background title generation');
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'title-model',
      graceMs: 20,
    });

    queue.resume();
    queue.resume();
    await sleep(10);
    expect(requests).toHaveLength(0);

    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      model: 'title-model',
      options: {
        num_ctx: 16_384,
        temperature: 0.2,
        num_predict: 24,
      },
    });
    expect(db.getSession(session.id)).toMatchObject({
      title: 'Fix background title generation',
      title_status: 'done',
      title_source: 'generated',
      updated_at: before.updated_at,
    });
    expect(db.listEvents(session.id)).toEqual(eventsBefore);
    expect(db.listMessages(session.id)).toEqual(messagesBefore);
    expect(modelCalls(db)).toEqual([
      { session_id: session.id, kind: 'title', outcome: 'generated' },
    ]);
    expect(titleAttempts(db, session.id)).toBe(1);
    queue.close();
  });

  it('regenerates a completed title without another resume call', async () => {
    const db = createDb();
    const session = pendingSession(db, 'Fix title regeneration scheduling', 'Done.');
    let calls = 0;
    const chat: TitleChat = async () => {
      calls += 1;
      return titleResponse(
        calls === 1 ? 'First generated title' : 'Second generated title',
      );
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 10,
    });

    queue.resume();
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(db.getSession(session.id)?.title).toBe('First generated title');

    const reset = db.queueTitleRegeneration(session.id);
    expect(reset).toMatchObject({
      title: 'New chat',
      title_status: 'pending',
      title_source: 'placeholder',
    });
    queue.regenerate(session.id);
    await waitFor(() => calls === 2);
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(db.getSession(session.id)).toMatchObject({
      title: 'Second generated title',
      title_status: 'done',
      title_source: 'generated',
    });
    expect(titleAttempts(db, session.id)).toBe(1);
    expect(modelCalls(db).map((call) => call.outcome)).toEqual([
      'generated',
      'generated',
    ]);
    queue.close();
  });

  it('uses the first-message fallback for greetings without calling the model', async () => {
    const db = createDb();
    const session = pendingSession(db, 'hi', 'Hello! How can I help you today?');
    let calls = 0;
    const chat: TitleChat = async () => {
      calls += 1;
      return titleResponse('Fix critical bug');
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 10,
    });

    queue.resume();
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(calls).toBe(0);
    expect(modelCalls(db)).toEqual([]);
    expect(titleAttempts(db, session.id)).toBe(0);
    expect(db.getSession(session.id)).toMatchObject({
      title: fallbackTitle('hi'),
      title_status: 'done',
      title_source: 'fallback',
    });
    queue.close();
  });

  it('does not schedule while paused and restarts the grace period after resume', async () => {
    const db = createDb();
    const session = pendingSession(db);
    let calls = 0;
    const chat: TitleChat = async () => {
      calls += 1;
      return titleResponse('Paused title queue');
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 20,
    });

    queue.pause();
    queue.resume();
    await sleep(8);
    queue.pause();
    await sleep(30);
    expect(calls).toBe(0);

    queue.resume();
    await sleep(10);
    expect(calls).toBe(0);
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(calls).toBe(1);
    expect(db.getSession(session.id)?.title).toBe('Paused title queue');
    queue.close();
  });

  it('aborts an in-flight title request when a run starts and retries after resume', async () => {
    const db = createDb();
    const session = pendingSession(db);
    let calls = 0;
    let firstSignal: AbortSignal | undefined;
    const chat: TitleChat = (_request, signal) => {
      calls += 1;
      if (calls === 1) {
        firstSignal = signal;
        return new Promise<ChatResponse>(() => {});
      }
      return Promise.resolve(titleResponse('Generated after preemption'));
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 10,
      timeoutMs: 1_000,
    });

    queue.resume();
    await waitFor(() => calls === 1);
    expect(firstSignal?.aborted).toBe(false);

    queue.pause();
    expect(firstSignal?.aborted).toBe(true);
    await waitFor(() => modelCalls(db).length === 1);
    expect(modelCalls(db)[0]).toMatchObject({ kind: 'title', outcome: 'preempted' });
    expect(db.getSession(session.id)).toMatchObject({
      title: 'New chat',
      title_status: 'pending',
    });
    expect(titleAttempts(db, session.id)).toBe(1);

    queue.resume();
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(calls).toBe(2);
    expect(db.getSession(session.id)).toMatchObject({
      title: 'Generated after preemption',
      title_source: 'generated',
    });
    expect(modelCalls(db).map((call) => call.outcome)).toEqual([
      'preempted',
      'generated',
    ]);
    expect(titleAttempts(db, session.id)).toBe(2);
    queue.close();
  });

  it('falls back after three preempted attempts', async () => {
    const db = createDb();
    const first =
      'Please fix the title generation fallback behavior after repeated runs';
    const session = pendingSession(db, first);
    let calls = 0;
    const signals: AbortSignal[] = [];
    const chat: TitleChat = (_request, signal) => {
      calls += 1;
      signals.push(signal);
      return new Promise<ChatResponse>(() => {});
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 10,
    });

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      queue.resume();
      await waitFor(() => calls === attempt);
      queue.pause();
      await waitFor(() => modelCalls(db).length === attempt);
    }

    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(titleAttempts(db, session.id)).toBe(3);
    expect(db.getSession(session.id)?.title_status).toBe('pending');

    queue.resume();
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(calls).toBe(3);
    expect(db.getSession(session.id)).toMatchObject({
      title: fallbackTitle(first),
      title_source: 'fallback',
    });
    expect(modelCalls(db).every((call) => call.outcome === 'preempted')).toBe(true);
    queue.close();
  });

  it('falls back when a title request times out', async () => {
    const db = createDb();
    const first = 'Investigate the slow title model request';
    const session = pendingSession(db, first);
    let signalSeen: AbortSignal | undefined;
    const chat: TitleChat = (_request, signal) => {
      signalSeen = signal;
      return new Promise<ChatResponse>(() => {});
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 10,
      timeoutMs: 25,
    });

    queue.resume();
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(signalSeen?.aborted).toBe(true);
    expect(db.getSession(session.id)).toMatchObject({
      title: fallbackTitle(first),
      title_source: 'fallback',
    });
    expect(modelCalls(db)).toEqual([
      { session_id: session.id, kind: 'title', outcome: 'timeout' },
    ]);
    queue.close();
  });

  it('falls back when the title call fails or returns invalid output', async () => {
    const db = createDb();
    const failing = pendingSession(db, 'Fix failing title request');
    const invalid = pendingSession(db, 'Fix invalid title output');
    let calls = 0;
    const chat: TitleChat = async () => {
      calls += 1;
      if (calls === 1) throw new Error('Ollama unavailable');
      return titleResponse('one two three four five six seven eight nine');
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 10,
    });

    queue.resume();
    await waitFor(
      () =>
        db.getSession(failing.id)?.title_status === 'done' &&
        db.getSession(invalid.id)?.title_status === 'done',
    );
    expect(db.getSession(failing.id)).toMatchObject({
      title: fallbackTitle('Fix failing title request'),
      title_source: 'fallback',
    });
    expect(db.getSession(invalid.id)).toMatchObject({
      title: fallbackTitle('Fix invalid title output'),
      title_source: 'fallback',
    });
    expect(modelCalls(db).map((call) => call.outcome)).toEqual(['failed', 'invalid', 'invalid']);
    const firstDetail = db.connection
      .prepare("SELECT detail FROM model_calls WHERE kind = 'title' ORDER BY rowid LIMIT 1")
      .get() as { detail: string };
    expect(JSON.parse(firstDetail.detail)).toMatchObject({
      attempt: 1,
      sanitized: null,
      reason: null,
      error: 'Ollama unavailable',
    });
    queue.close();
  });

  it('retries invalid structured titles and records diagnostics for both attempts', async () => {
    const db = createDb();
    const first = 'Fix the broken title validation';
    const session = pendingSession(db, first, 'Done.');
    const requests: ChatRequest[] = [];
    let calls = 0;
    const chat: TitleChat = async (request) => {
      requests.push(structuredClone(request));
      calls += 1;
      return calls === 1
        ? titleResponse(JSON.stringify({ title: 'one two three four five six seven' }))
        : titleResponse(JSON.stringify({ title: 'Fix broken title validation' }));
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      variant: 'structured',
      graceMs: 10,
    });

    queue.resume();
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');

    expect(requests).toHaveLength(2);
    expect(requests[0]!.format).toEqual({
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    });
    expect(requests[0]!.messages[1]?.content).toBe(first);
    expect(requests[1]!.messages[1]?.content).toBe(
      `${first}\nReturn only a specific 2–5 word task title.`,
    );
    expect(db.getSession(session.id)).toMatchObject({
      title: 'Fix broken title validation',
      title_source: 'generated',
    });
    expect(titleAttempts(db, session.id)).toBe(2);

    const rows = db.connection
      .prepare("SELECT outcome, detail FROM model_calls WHERE kind = 'title' ORDER BY rowid")
      .all() as Array<{ outcome: string; detail: string }>;
    expect(rows.map((row) => row.outcome)).toEqual(['invalid', 'generated']);
    expect(JSON.parse(rows[0]!.detail)).toMatchObject({
      variant: 'structured',
      raw: '{"title":"one two three four five six seven"}',
      sanitized: null,
      reason: 'too-many-words',
      attempt: 1,
    });
    expect(JSON.parse(rows[1]!.detail)).toMatchObject({
      variant: 'structured',
      sanitized: 'Fix broken title validation',
      reason: null,
      attempt: 2,
    });
    expect(JSON.parse(rows[1]!.detail)).not.toHaveProperty('error');
    queue.close();
  });

  it('reads the title variant from CHIEF_TITLE_VARIANT when no option is given', async () => {
    const previous = process.env.CHIEF_TITLE_VARIANT;
    process.env.CHIEF_TITLE_VARIANT = 'structured';
    try {
      const db = createDb();
      const session = pendingSession(db, 'Fix structured environment title');
      const requests: ChatRequest[] = [];
      const chat: TitleChat = async (request) => {
        requests.push(structuredClone(request));
        return titleResponse(JSON.stringify({ title: 'Fix environment title' }));
      };
      const queue = new TitleQueue({
        db,
        chat,
        model: () => 'm',
        graceMs: 10,
      });

      queue.resume();
      await waitFor(() => db.getSession(session.id)?.title_status === 'done');
      expect(requests[0]!.format).toMatchObject({ type: 'object' });
      expect(db.getSession(session.id)?.title).toBe('Fix environment title');
      queue.close();
    } finally {
      if (previous === undefined) delete process.env.CHIEF_TITLE_VARIANT;
      else process.env.CHIEF_TITLE_VARIANT = previous;
    }
  });

  it('gives each retry attempt its own timeout', async () => {
    const db = createDb();
    const session = pendingSession(db, 'Fix timeout reset between title attempts');
    let calls = 0;
    const chat: TitleChat = async () => {
      calls += 1;
      await sleep(350);
      return calls === 1
        ? titleResponse('one two three four five six seven')
        : titleResponse('Fix timeout retry');
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 10,
      timeoutMs: 600,
    });

    queue.resume();
    await waitFor(() => db.getSession(session.id)?.title_status === 'done', 2_500);
    expect(calls).toBe(2);
    expect(db.getSession(session.id)).toMatchObject({
      title: 'Fix timeout retry',
      title_source: 'generated',
    });
    expect(modelCalls(db).map((call) => call.outcome)).toEqual(['invalid', 'generated']);
    queue.close();
  });

  it('applies the first-message fallback without any model calls when configured', async () => {
    const db = createDb();
    const first = 'List the files in the project root';
    const session = pendingSession(db, first);
    let calls = 0;
    const chat: TitleChat = async () => {
      calls += 1;
      return titleResponse('Never used');
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      mode: 'first-message',
      graceMs: 10,
    });

    queue.resume();
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(calls).toBe(0);
    expect(db.getSession(session.id)).toMatchObject({
      title: fallbackTitle(first),
      title_source: 'fallback',
    });
    expect(modelCalls(db)).toEqual([]);
    queue.close();
  });

  it('re-queues pending sessions when a new queue starts up', async () => {
    const db = createDb();
    const session = pendingSession(db);
    const chat: TitleChat = async () => titleResponse('Requeued pending title');
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 10,
    });

    queue.resume();
    await waitFor(() => db.getSession(session.id)?.title_status === 'done');
    expect(db.getSession(session.id)?.title).toBe('Requeued pending title');
    queue.close();
  });

  it('cancels the in-flight job when its session is deleted and continues with others', async () => {
    const db = createDb();
    const doomed = pendingSession(db, 'First session to delete');
    const kept = pendingSession(db, 'Second session to keep');
    let calls = 0;
    let doomedSignal: AbortSignal | undefined;
    const chat: TitleChat = (_request, signal) => {
      calls += 1;
      if (calls === 1) {
        doomedSignal = signal;
        return new Promise<ChatResponse>(() => {});
      }
      return Promise.resolve(titleResponse('Kept session title'));
    };
    const queue = new TitleQueue({
      db,
      chat,
      model: () => 'm',
      graceMs: 10,
      timeoutMs: 1_000,
    });

    queue.resume();
    await waitFor(() => calls === 1);
    queue.cancel(doomed.id);
    db.deleteSession(doomed.id);
    expect(doomedSignal?.aborted).toBe(true);

    await waitFor(() => db.getSession(kept.id)?.title_status === 'done');
    expect(db.getSession(doomed.id)).toBeUndefined();
    expect(db.getSession(kept.id)?.title).toBe('Kept session title');
    expect(calls).toBe(2);
    expect(modelCalls(db).map((call) => [call.session_id, call.outcome])).toEqual([
      [doomed.id, 'preempted'],
      [kept.id, 'generated'],
    ]);
    queue.close();
  });
});
