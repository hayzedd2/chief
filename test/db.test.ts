import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { ChiefDatabase, openDatabase, resolveDbPath } from '../src/db.js';
import type { UiEvent } from '../src/events.js';

let root: string;
let dbPath: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-db-'));
  dbPath = path.join(root, 'nested', 'chief.db');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function timestampClock(): () => string {
  let tick = 0;
  return () => {
    tick += 1;
    const seconds = String(tick).padStart(2, '0');
    return `2026-12-20T00:00:${seconds}.000Z`;
  };
}

describe('ChiefDatabase migrations', () => {
  it('creates the schema with WAL, foreign keys, and a recorded user_version', () => {
    const db = new ChiefDatabase(dbPath);
    try {
      expect(db.getSchemaVersion()).toBe(4);
      expect(db.connection.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.connection.pragma('foreign_keys', { simple: true })).toBe(1);

      const tables = db.connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>;
      expect(tables.map((table) => table.name)).toEqual([
        'events',
        'messages',
        'model_calls',
        'sessions',
        'settings',
      ]);
    } finally {
      db.close();
    }
  });

  it('keeps existing data when reopening without rerunning migrations', () => {
    const first = new ChiefDatabase(dbPath);
    const session = first.createSession('Saved');
    first.appendEvent(session.id, { type: 'user_message', text: 'hello' });
    first.close();

    const second = new ChiefDatabase(dbPath);
    try {
      expect(second.getSchemaVersion()).toBe(4);
      expect(second.getSession(session.id)).toMatchObject({
        id: session.id,
        title: 'Saved',
        created_at: session.created_at,
      });
      expect(second.getSession(session.id)!.updated_at >= session.updated_at).toBe(true);
      expect(second.listEvents(session.id)).toEqual([
        { type: 'user_message', text: 'hello' },
      ]);
    } finally {
      second.close();
    }
  });

  it('migrates version 1 databases to project-scoped sessions and settings', async () => {
    await mkdir(path.dirname(dbPath), { recursive: true });
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO sessions (id, title, created_at, updated_at)
      VALUES ('legacy-session', 'Old chat', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
    `);
    legacy.pragma('user_version = 1');
    legacy.close();

    const db = openDatabase(dbPath);
    try {
      expect(db.getSchemaVersion()).toBe(4);
      expect(db.getSession('legacy-session')).toMatchObject({
        id: 'legacy-session',
        title: 'Old chat',
        project_root: path.resolve(process.cwd(), 'workspace'),
      });
      db.setSetting('activeProject', '/tmp/project');
      expect(db.getSetting('activeProject')).toBe('/tmp/project');
    } finally {
      db.close();
    }
  });

  it('migrates version 2 databases with completed titles and model call tracking', async () => {
    await mkdir(path.dirname(dbPath), { recursive: true });
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        project_root TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO sessions (id, title, created_at, updated_at, project_root)
      VALUES ('legacy', 'Old chat', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z', '/tmp/p');
    `);
    legacy.pragma('user_version = 2');
    legacy.close();

    const db = openDatabase(dbPath);
    try {
      expect(db.getSchemaVersion()).toBe(4);
      expect(db.getSession('legacy')).toMatchObject({
        title: 'Old chat',
        title_status: 'done',
        title_source: 'fallback',
      });
      const modelCalls = db.connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'model_calls'")
        .get() as { name: string } | undefined;
      expect(modelCalls?.name).toBe('model_calls');
    } finally {
      db.close();
    }
  });

  it('migrates version 3 model calls to add detail storage', async () => {
    await mkdir(path.dirname(dbPath), { recursive: true });
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE model_calls (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        kind TEXT NOT NULL DEFAULT 'run',
        created_at TEXT NOT NULL,
        duration_ms INTEGER,
        outcome TEXT
      );
      INSERT INTO model_calls (id, session_id, kind, created_at, duration_ms, outcome)
      VALUES ('call-1', 'legacy-session', 'run', '2026-12-20T00:00:00.000Z', 12, 'finished');
    `);
    legacy.pragma('user_version = 3');
    legacy.close();

    const db = openDatabase(dbPath);
    try {
      expect(db.getSchemaVersion()).toBe(4);
      const columns = db.connection.prepare('PRAGMA table_info(model_calls)').all() as Array<{
        name: string;
      }>;
      expect(columns.map((column) => column.name)).toContain('detail');
      expect(db.listModelCalls('legacy-session')).toMatchObject([
        { id: 'call-1', detail: null, outcome: 'finished' },
      ]);
    } finally {
      db.close();
    }
  });

  it('rejects opening a database from a newer schema version', () => {
    const first = new ChiefDatabase(dbPath);
    first.connection.pragma('user_version = 99');
    first.close();

    expect(() => openDatabase(dbPath)).toThrow(/newer than supported/);
  });

  it('resolves an explicit or environment path and preserves :memory:', () => {
    const previous = process.env.CHIEF_DB_PATH;
    try {
      process.env.CHIEF_DB_PATH = path.join(root, 'from-env.db');
      expect(resolveDbPath()).toBe(path.join(root, 'from-env.db'));
      expect(resolveDbPath(path.join(root, 'explicit.db'))).toBe(
        path.join(root, 'explicit.db'),
      );
      expect(resolveDbPath(':memory:')).toBe(':memory:');

      delete process.env.CHIEF_DB_PATH;
      expect(resolveDbPath()).toBe(path.resolve('./data/chief.db'));
    } finally {
      if (previous === undefined) delete process.env.CHIEF_DB_PATH;
      else process.env.CHIEF_DB_PATH = previous;
    }
  });
});

describe('ChiefDatabase sessions, events, and messages', () => {
  it('creates sessions and lists them newest-updated first', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const first = db.createSession('First', '/tmp/project-one');
      const second = db.createSession('Second', '/tmp/project-two');
      const third = db.createSession('Third');
      expect(db.getSession(first.id)?.project_root).toBe('/tmp/project-one');
      expect(db.getSession(third.id)?.project_root).toBe('');

      expect(db.listSessions().map((session) => session.id)).toEqual([
        third.id,
        second.id,
        first.id,
      ]);

      db.appendEvent(first.id, { type: 'user_message', text: 'wake up' });
      expect(db.listSessions().map((session) => session.id)).toEqual([
        first.id,
        third.id,
        second.id,
      ]);

      const updated = db.listSessions()[0]!;
      expect(updated).not.toHaveProperty('created_at');
      expect(updated).toEqual({
        id: first.id,
        title: 'First',
        title_status: 'done',
        updated_at: db.getSession(first.id)!.updated_at,
      });
    } finally {
      db.close();
    }
  });

  it('starts new sessions pending with a placeholder title', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const first = db.createSession();
      const titled = db.createSession('Saved title');
      const second = db.createSession('   ');

      expect(first).toMatchObject({
        title: 'New chat',
        title_status: 'pending',
        title_source: 'placeholder',
      });
      expect(titled).toMatchObject({
        title: 'Saved title',
        title_status: 'done',
        title_source: 'fallback',
      });
      expect(second).toMatchObject({
        title: 'New chat',
        title_status: 'pending',
        title_source: 'placeholder',
      });
      expect(db.listSessions().find((session) => session.id === first.id)).toMatchObject({
        title: 'New chat',
        title_status: 'pending',
      });
      expect(db.pendingTitles()).toEqual([first.id, second.id]);
    } finally {
      db.close();
    }
  });

  it('finishes titles with compare-and-set without bumping updated_at', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const session = db.createSession();
      db.appendStep(session.id, {
        events: [{ type: 'user_message', text: 'first' }],
        messages: [
          { role: 'user', content: 'first' },
          { role: 'assistant', content: 'reply' },
        ],
      });
      const before = db.getSession(session.id)!;
      const listBefore = db.listSessions();

      expect(db.finishTitle(session.id, 'Generated title', 'generated')).toBe(true);
      const after = db.getSession(session.id)!;
      expect(after).toMatchObject({
        title: 'Generated title',
        title_status: 'done',
        title_source: 'generated',
        updated_at: before.updated_at,
      });
      expect(db.listSessions()).toEqual(
        listBefore.map((item) =>
          item.id === session.id
            ? { ...item, title: 'Generated title', title_status: 'done' }
            : item,
        ),
      );

      expect(db.finishTitle(session.id, 'Overwrite attempt', 'fallback')).toBe(false);
      expect(db.getSession(session.id)!.title).toBe('Generated title');
      expect(db.finishTitle('missing', 'Nope', 'fallback')).toBe(false);
    } finally {
      db.close();
    }
  });

  it('reads title input from the first user message and first assistant reply', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const session = db.createSession();
      expect(db.titleInput(session.id)).toBeUndefined();

      db.appendStep(session.id, {
        messages: [
          { role: 'user', content: 'first message' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [
              { function: { name: 'list_dir', arguments: { path: '.' } } },
            ],
          },
          { role: 'tool', tool_name: 'list_dir', content: '[]' },
          { role: 'assistant', content: 'older reply' },
          { role: 'user', content: 'follow up' },
          { role: 'assistant', content: 'final reply' },
          { role: 'assistant', content: '' },
        ],
      });

      expect(db.titleInput(session.id)).toEqual({
        first: 'first message',
        reply: 'older reply',
        attempts: 0,
      });
      db.recordTitleAttempt(session.id);
      db.recordTitleAttempt(session.id);
      expect(db.titleInput(session.id)?.attempts).toBe(2);

      db.finishTitle(session.id, 'Done', 'fallback');
      expect(db.titleInput(session.id)).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('includes up to three distinct files touched before the first done event', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const session = db.createSession();
      db.appendStep(session.id, {
        events: [
          { type: 'tool_start', id: '1', name: 'read_file', args: { path: 'src/a.ts' } },
          { type: 'tool_start', id: '2', name: 'write_file', args: { path: 'src/b.ts' } },
          { type: 'tool_start', id: '3', name: 'read_file', args: { path: 'src/a.ts' } },
          { type: 'tool_start', id: '4', name: 'shell', args: { command: 'ls' } },
          { type: 'tool_start', id: '5', name: 'edit_file', args: { path: 'src/c.ts' } },
          { type: 'done' },
          { type: 'tool_start', id: '6', name: 'read_file', args: { path: 'src/later.ts' } },
        ],
        messages: [
          { role: 'user', content: 'Fix the parser crash' },
          { role: 'assistant', content: 'Fixed.' },
        ],
      });

      expect(db.titleInput(session.id)).toEqual({
        files: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
        first: 'Fix the parser crash',
        reply: 'Fixed.',
        attempts: 0,
      });
    } finally {
      db.close();
    }
  });

  it('records model calls with detail and lists them newest first per session', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      db.recordModelCall('session-1', 'run', 123, 'finished', {
        promptTokens: 2048,
        cachedPromptTokens: 0,
      });
      db.recordModelCall('session-1', 'title', 45, 'generated', { attempt: 1 });
      db.recordModelCall('session-2', 'run', 10, 'failed');

      const rows = db.listModelCalls('session-1');
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        session_id: 'session-1',
        kind: 'title',
        duration_ms: 45,
        outcome: 'generated',
      });
      expect(JSON.parse(rows[0]!.detail!)).toEqual({ attempt: 1 });
      expect(rows[1]).toMatchObject({
        session_id: 'session-1',
        kind: 'run',
        duration_ms: 123,
        outcome: 'finished',
      });
      expect(JSON.parse(rows[1]!.detail!)).toEqual({
        promptTokens: 2048,
        cachedPromptTokens: 0,
      });

      const other = db.listModelCalls('session-2');
      expect(other).toMatchObject([{ kind: 'run', outcome: 'failed', detail: null }]);
      expect(db.listModelCalls('missing')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('renames sessions as user titles and deletes sessions', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const session = db.createSession();
      expect(db.pendingTitles()).toEqual([session.id]);
      const renamed = db.renameSession(session.id, 'Fix the tests');
      expect(renamed).toMatchObject({
        id: session.id,
        title: 'Fix the tests',
        title_status: 'done',
        title_source: 'user',
        created_at: session.created_at,
        updated_at: session.updated_at,
      });
      expect(db.getSession(session.id)).toEqual(renamed);
      expect(db.pendingTitles()).toEqual([]);
      expect(db.finishTitle(session.id, 'Late generated title', 'generated')).toBe(false);
      expect(db.getSession(session.id)?.title).toBe('Fix the tests');
      expect(db.renameSession('missing', 'Nope')).toBeUndefined();

      expect(db.deleteSession(session.id)).toBe(true);
      expect(db.deleteSession(session.id)).toBe(false);
      expect(db.getSession(session.id)).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('queues title regeneration only for sessions with a user message', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const empty = db.createSession('Saved manual title');
      expect(db.queueTitleRegeneration(empty.id)).toBeUndefined();
      expect(db.getSession(empty.id)).toMatchObject({
        title: 'Saved manual title',
        title_status: 'done',
        title_source: 'fallback',
      });

      const session = db.createSession();
      db.appendStep(session.id, {
        messages: [
          { role: 'user', content: 'Regenerate this title' },
          { role: 'assistant', content: 'Done.' },
        ],
      });
      expect(db.finishTitle(session.id, 'Old generated title', 'generated')).toBe(true);
      const before = db.getSession(session.id)!;
      db.recordTitleAttempt(session.id);
      db.recordTitleAttempt(session.id);

      expect(db.queueTitleRegeneration(session.id)).toMatchObject({
        id: session.id,
        title: 'New chat',
        title_status: 'pending',
        title_source: 'placeholder',
        created_at: before.created_at,
        updated_at: before.updated_at,
      });
      expect(db.titleInput(session.id)?.attempts).toBe(0);
      expect(db.pendingTitles()).toContain(session.id);
      expect(db.finishTitle(session.id, 'Fresh generated title', 'generated')).toBe(true);
      expect(db.getSession(session.id)).toMatchObject({
        title: 'Fresh generated title',
        title_status: 'done',
        title_source: 'generated',
      });
    } finally {
      db.close();
    }
  });

  it('appends events and messages with per-session sequences and JSON payloads', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const session = db.createSession('Seq');
      const other = db.createSession('Other');

      const firstEvent: UiEvent = { type: 'user_message', text: 'hi' };
      const secondEvent: UiEvent = {
        type: 'permission_decision',
        id: 'call-1',
        decision: 'allow_always',
      };
      const firstMessage = { role: 'user', content: 'hi' };
      const secondMessage = {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            function: {
              name: 'list_dir',
              arguments: { path: '.' },
            },
          },
        ],
      };

      const step = db.appendStep(session.id, {
        events: [firstEvent, secondEvent],
        messages: [firstMessage, secondMessage],
      });
      expect(step).toEqual({ eventSeqs: [1, 2], messageSeqs: [1, 2] });

      expect(db.appendEvent(session.id, { type: 'done' })).toBe(3);
      expect(db.appendMessage(session.id, { role: 'assistant', content: 'hello' })).toBe(3);
      expect(db.appendEvent(other.id, { type: 'user_message', text: 'other' })).toBe(1);

      expect(db.countEvents(session.id)).toBe(3);
      expect(db.countMessages(session.id)).toBe(3);
      expect(db.countEvents(other.id)).toBe(1);

      const rows = db.listEventRows(session.id);
      expect(rows.map((row) => [row.seq, row.type, row.payload])).toEqual([
        [1, 'user_message', { text: 'hi' }],
        [2, 'permission_decision', { id: 'call-1', decision: 'allow_always' }],
        [3, 'done', {}],
      ]);
      expect(db.listEvents(session.id)).toEqual([
        firstEvent,
        secondEvent,
        { type: 'done' },
      ]);
      expect(db.listMessageRows(session.id).map((row) => [row.seq, row.role])).toEqual([
        [1, 'user'],
        [2, 'assistant'],
        [3, 'assistant'],
      ]);
      expect(db.listMessages(session.id)).toEqual([
        firstMessage,
        secondMessage,
        { role: 'assistant', content: 'hello' },
      ]);
    } finally {
      db.close();
    }
  });

  it('rolls back events and messages together when a step fails', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const session = db.createSession('Atomic');
      db.appendStep(session.id, {
        events: [{ type: 'user_message', text: 'one' }],
        messages: [{ role: 'user', content: 'one' }],
      });
      const before = db.getSession(session.id)!;

      expect(() =>
        db.appendStep(session.id, {
          events: [{ type: 'assistant_text', text: 'should roll back' }],
          messages: [{ role: null as unknown as string, content: 'bad' }],
        }),
      ).toThrow();

      expect(db.listEvents(session.id)).toEqual([
        { type: 'user_message', text: 'one' },
      ]);
      expect(db.listMessages(session.id)).toEqual([{ role: 'user', content: 'one' }]);
      expect(db.getSession(session.id)!.updated_at).toBe(before.updated_at);
    } finally {
      db.close();
    }
  });

  it('cascades deletes to events and messages without touching other sessions', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      const doomed = db.createSession('Doomed');
      const kept = db.createSession('Kept');
      for (const session of [doomed, kept]) {
        db.appendStep(session.id, {
          events: [{ type: 'user_message', text: session.title }],
          messages: [{ role: 'user', content: session.title }],
        });
      }

      expect(db.deleteSession(doomed.id)).toBe(true);
      expect(db.countEvents(doomed.id)).toBe(0);
      expect(db.countMessages(doomed.id)).toBe(0);
      expect(db.listEventRows(doomed.id)).toEqual([]);
      expect(db.listMessageRows(doomed.id)).toEqual([]);
      expect(db.countEvents(kept.id)).toBe(1);
      expect(db.countMessages(kept.id)).toBe(1);
      expect(db.getSession(kept.id)).toBeDefined();
    } finally {
      db.close();
    }
  });

  it('enforces foreign keys when appending to an unknown session', () => {
    const db = new ChiefDatabase(':memory:', { now: timestampClock() });
    try {
      expect(() =>
        db.appendEvent('missing', { type: 'user_message', text: 'ghost' }),
      ).toThrow(/FOREIGN KEY/i);
      expect(() =>
        db.appendMessage('missing', { role: 'user', content: 'ghost' }),
      ).toThrow(/FOREIGN KEY/i);
    } finally {
      db.close();
    }
  });
});
