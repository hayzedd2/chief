import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import Database from 'better-sqlite3';
import type { Message, ToolCall } from 'ollama';
import type { UiEvent } from './events.js';

export const DEFAULT_DB_PATH = './data/chief.db';

export interface SessionRecord {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  project_root: string;
  title_status: 'pending' | 'done';
  title_source: 'placeholder' | 'generated' | 'fallback' | 'user';
}

export interface SessionSummary {
  id: string;
  title: string;
  updated_at: string;
  title_status: 'pending' | 'done';
}

export interface ModelCallRow {
  detail: string | null;
  id: string;
  session_id: string | null;
  kind: 'run' | 'title';
  created_at: string;
  duration_ms: number | null;
  outcome: string | null;
}

export interface EventRow {
  id: number;
  session_id: string;
  seq: number;
  type: string;
  payload: unknown;
  created_at: string;
}

export interface MessageRow {
  id: number;
  session_id: string;
  seq: number;
  role: string;
  content: string;
  tool_calls: ToolCall[] | null;
  tool_name: string | null;
  created_at: string;
}

export interface StoredMessage {
  role: string;
  content: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
}

export interface StepEntries {
  events?: readonly UiEvent[];
  messages?: readonly StoredMessage[];
}

export interface StepResult {
  eventSeqs: number[];
  messageSeqs: number[];
}

export interface ChiefDatabaseOptions {
  now?: () => string;
}

type Migration = (db: Database.Database) => void;

const FILE_TOOL_NAMES = new Set(['read_file', 'write_file', 'edit_file', 'delete_path']);
const MAX_TITLE_FILES = 3;

const MIGRATIONS: Migration[] = [
  (db) => {
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE events (
        id INTEGER PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(session_id, seq)
      );

      CREATE INDEX idx_events_session_seq ON events(session_id, seq);

      CREATE TABLE messages (
        id INTEGER PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_calls TEXT,
        tool_name TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(session_id, seq)
      );

      CREATE INDEX idx_messages_session_seq ON messages(session_id, seq);
    `);
  },
  (db) => {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN project_root TEXT NOT NULL DEFAULT '';

      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Preserve continuity for sessions created before projects were selectable.
    const legacyRoot = path.resolve(process.cwd(), 'workspace');
    db.prepare("UPDATE sessions SET project_root = ? WHERE project_root = ''").run(
      legacyRoot,
    );
  },
  (db) => {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN title_status TEXT NOT NULL DEFAULT 'done';
      ALTER TABLE sessions ADD COLUMN title_source TEXT NOT NULL DEFAULT 'fallback';
      ALTER TABLE sessions ADD COLUMN title_attempts INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE model_calls (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        kind TEXT NOT NULL DEFAULT 'run',
        created_at TEXT NOT NULL,
        duration_ms INTEGER,
        outcome TEXT
      );
      CREATE INDEX idx_model_calls_session_created ON model_calls(session_id, created_at);
    `);
  },
  (db) => { db.exec('ALTER TABLE model_calls ADD COLUMN detail TEXT'); },
];

/** Resolve the SQLite path from an explicit path, CHIEF_DB_PATH, or the default. */
export function resolveDbPath(dbPath?: string): string {
  const configured = dbPath ?? process.env.CHIEF_DB_PATH ?? DEFAULT_DB_PATH;
  if (configured === ':memory:') return configured;
  return path.resolve(configured);
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function eventPayload(event: UiEvent): string {
  const record = { ...(event as unknown as Record<string, unknown>) };
  delete record.type;
  return JSON.stringify(record);
}

function rowToEvent(row: EventRow): UiEvent {
  const payload =
    typeof row.payload === 'object' && row.payload !== null && !Array.isArray(row.payload)
      ? (row.payload as Record<string, unknown>)
      : {};
  return { ...payload, type: row.type } as UiEvent;
}

function rowToMessage(row: MessageRow): Message {
  const message: Message = {
    role: row.role,
    content: row.content,
  };
  if (row.tool_calls) {
    message.tool_calls = row.tool_calls;
  }
  if (row.tool_name !== null) {
    message.tool_name = row.tool_name;
  }
  return message;
}

export class ChiefDatabase {
  readonly connection: Database.Database;
  readonly dbPath: string;
  private readonly now: () => string;

  constructor(dbPath?: string, options: ChiefDatabaseOptions = {}) {
    this.dbPath = resolveDbPath(dbPath);
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.now = options.now ?? (() => new Date().toISOString());
    this.connection = new Database(this.dbPath);
    this.connection.pragma('journal_mode = WAL');
    this.connection.pragma('foreign_keys = ON');
    this.runMigrations();
  }

  close(): void {
    if (this.connection.open) {
      this.connection.close();
    }
  }

  getSchemaVersion(): number {
    return Number(this.connection.pragma('user_version', { simple: true })) || 0;
  }

  private runMigrations(): void {
    const current = this.getSchemaVersion();
    if (current > MIGRATIONS.length) {
      throw new Error(
        `Database schema version ${current} is newer than supported version ${MIGRATIONS.length}.`,
      );
    }
    for (let version = current; version < MIGRATIONS.length; version += 1) {
      const apply = this.connection.transaction(() => {
        MIGRATIONS[version]!(this.connection);
        this.connection.pragma(`user_version = ${version + 1}`);
      });
      apply();
    }
  }

  createSession(title = '', projectRoot = ''): SessionRecord {
    const id = randomUUID();
    const timestamp = this.now();
    const hasTitle = title.trim().length > 0;
    const storedTitle = hasTitle ? title : 'New chat';
    const titleStatus = hasTitle ? 'done' : 'pending';
    const titleSource = hasTitle ? 'fallback' : 'placeholder';
    this.connection
      .prepare(
        `INSERT INTO sessions
         (id, title, created_at, updated_at, project_root, title_status, title_source)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, storedTitle, timestamp, timestamp, projectRoot, titleStatus, titleSource);
    return {
      id,
      title: storedTitle,
      created_at: timestamp,
      updated_at: timestamp,
      project_root: projectRoot,
      title_status: titleStatus,
      title_source: titleSource,
    };
  }

  getSession(id: string): SessionRecord | undefined {
    return this.connection
      .prepare(
        'SELECT id, title, created_at, updated_at, project_root, title_status, title_source FROM sessions WHERE id = ?',
      )
      .get(id) as SessionRecord | undefined;
  }

  getSetting(key: string): string | undefined {
    const row = this.connection
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row?.value;
  }

  setSetting(key: string, value: string): void {
    this.connection
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  listSessions(): SessionSummary[] {
    return this.connection
      .prepare(
        `SELECT id, title, updated_at, title_status
         FROM sessions
         ORDER BY updated_at DESC, created_at DESC, id DESC`,
      )
      .all() as SessionSummary[];
  }

  renameSession(id: string, title: string): SessionRecord | undefined {
    const result = this.connection
      .prepare(
        `UPDATE sessions
         SET title = ?, title_status = 'done', title_source = 'user'
         WHERE id = ?`,
      )
      .run(title, id);
    return result.changes > 0 ? this.getSession(id) : undefined;
  }

  queueTitleRegeneration(id: string): SessionRecord | undefined {
    const hasMessage = this.connection
      .prepare(
        `SELECT 1 FROM messages WHERE session_id = ? AND role = 'user' LIMIT 1`,
      )
      .get(id);
    if (!hasMessage) return undefined;
    const result = this.connection
      .prepare(
        `UPDATE sessions
         SET title = 'New chat', title_status = 'pending',
             title_source = 'placeholder', title_attempts = 0
         WHERE id = ?`,
      )
      .run(id);
    return result.changes > 0 ? this.getSession(id) : undefined;
  }

  finishTitle(id: string, title: string, source: 'generated' | 'fallback'): boolean {
    const result = this.connection
      .prepare(
        `UPDATE sessions
         SET title = ?, title_status = 'done', title_source = ?
         WHERE id = ? AND title_status = 'pending'`,
      )
      .run(title, source, id);
    return result.changes > 0;
  }

  pendingTitles(): string[] {
    const rows = this.connection
      .prepare(
        `SELECT id FROM sessions
         WHERE title_status = 'pending'
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  titleInput(
    id: string,
  ): { first: string; reply: string; attempts: number; files?: string[] } | undefined {
    const session = this.connection
      .prepare(
        `SELECT title_attempts FROM sessions
         WHERE id = ? AND title_status = 'pending'`,
      )
      .get(id) as { title_attempts: number } | undefined;
    if (!session) return undefined;

    const first = this.connection
      .prepare(
        `SELECT content FROM messages
         WHERE session_id = ? AND role = 'user'
         ORDER BY seq ASC LIMIT 1`,
      )
      .get(id) as { content: string } | undefined;
    if (!first) return undefined;

    const reply = this.connection
      .prepare(
        `SELECT content FROM messages
         WHERE session_id = ? AND role = 'assistant'
           AND (tool_calls IS NULL OR tool_calls = '[]')
           AND content != ''
         ORDER BY seq ASC LIMIT 1`,
      )
      .get(id) as { content: string } | undefined;

    const files = new Set<string>();
    const events = this.connection
      .prepare(
        `SELECT type, payload FROM events
         WHERE session_id = ? AND type IN ('tool_start', 'done')
         ORDER BY seq ASC`,
      )
      .all(id) as Array<{ type: string; payload: string }>;
    for (const event of events) {
      if (event.type === 'done') break;
      const payload = parseJson(event.payload) as
        | { name?: unknown; args?: { path?: unknown } }
        | null;
      const name = typeof payload?.name === 'string' ? payload.name : '';
      const filePath = payload?.args?.path;
      if (
        FILE_TOOL_NAMES.has(name) &&
        typeof filePath === 'string' &&
        filePath.trim() !== ''
      ) {
        files.add(filePath.trim());
        if (files.size === MAX_TITLE_FILES) break;
      }
    }
    return {
      ...(files.size > 0 ? { files: [...files] } : {}),
      first: first.content,
      reply: reply?.content ?? '',
      attempts: session.title_attempts,
    };
  }

  recordTitleAttempt(id: string): void {
    this.connection
      .prepare(
        `UPDATE sessions SET title_attempts = title_attempts + 1
         WHERE id = ? AND title_status = 'pending'`,
      )
      .run(id);
  }

  recordModelCall(
    sessionId: string,
    kind: 'run' | 'title',
    durationMs: number,
    outcome: string,
    detail?: Record<string, unknown>,
  ): void {
    this.connection
      .prepare(
        `INSERT INTO model_calls (id, session_id, kind, created_at, duration_ms, outcome, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), sessionId, kind, this.now(), durationMs, outcome, detail ? JSON.stringify(detail) : null);
  }

  listModelCalls(sessionId: string): ModelCallRow[] {
    return this.connection.prepare(
      'SELECT * FROM model_calls WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 200',
    ).all(sessionId) as ModelCallRow[];
  }

  deleteSession(id: string): boolean {
    const result = this.connection
      .prepare('DELETE FROM sessions WHERE id = ?')
      .run(id);
    return result.changes > 0;
  }

  private touchSession(sessionId: string, timestamp: string): void {
    this.connection
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(timestamp, sessionId);
  }

  private insertEvent(sessionId: string, event: UiEvent, timestamp: string): number {
    const seqRow = this.connection
      .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE session_id = ?')
      .get(sessionId) as { seq: number };
    const seq = seqRow.seq + 1;
    this.connection
      .prepare(
        'INSERT INTO events (session_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(sessionId, seq, event.type, eventPayload(event), timestamp);
    return seq;
  }

  private insertMessage(
    sessionId: string,
    message: StoredMessage,
    timestamp: string,
  ): number {
    const seqRow = this.connection
      .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE session_id = ?')
      .get(sessionId) as { seq: number };
    const seq = seqRow.seq + 1;
    this.connection
      .prepare(
        `INSERT INTO messages (session_id, seq, role, content, tool_calls, tool_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        seq,
        message.role,
        message.content,
        message.tool_calls ? JSON.stringify(message.tool_calls) : null,
        message.tool_name ?? null,
        timestamp,
      );
    return seq;
  }

  /**
   * Append events and/or messages for one step in a single transaction so the
   * UI event stream and model context can never drift apart.
   */
  appendStep(sessionId: string, entries: StepEntries): StepResult {
    const run = this.connection.transaction((): StepResult => {
      const timestamp = this.now();
      const eventSeqs = (entries.events ?? []).map((event) =>
        this.insertEvent(sessionId, event, timestamp),
      );
      const messageSeqs = (entries.messages ?? []).map((message) =>
        this.insertMessage(sessionId, message, timestamp),
      );
      this.touchSession(sessionId, timestamp);
      return { eventSeqs, messageSeqs };
    });
    return run();
  }

  appendEvent(sessionId: string, event: UiEvent): number {
    const result = this.appendStep(sessionId, { events: [event] });
    return result.eventSeqs[0]!;
  }

  appendMessage(sessionId: string, message: StoredMessage): number {
    const result = this.appendStep(sessionId, { messages: [message] });
    return result.messageSeqs[0]!;
  }

  listEventRows(sessionId: string): EventRow[] {
    const rows = this.connection
      .prepare(
        `SELECT id, session_id, seq, type, payload, created_at
         FROM events
         WHERE session_id = ?
         ORDER BY seq ASC`,
      )
      .all(sessionId) as Array<Omit<EventRow, 'payload'> & { payload: string }>;
    return rows.map((row) => ({ ...row, payload: parseJson(row.payload) }));
  }

  listEvents(sessionId: string): UiEvent[] {
    return this.listEventRows(sessionId).map(rowToEvent);
  }

  listMessageRows(sessionId: string): MessageRow[] {
    const rows = this.connection
      .prepare(
        `SELECT id, session_id, seq, role, content, tool_calls, tool_name, created_at
         FROM messages
         WHERE session_id = ?
         ORDER BY seq ASC`,
      )
      .all(sessionId) as Array<
      Omit<MessageRow, 'tool_calls'> & { tool_calls: string | null }
    >;
    return rows.map((row) => ({
      ...row,
      tool_calls: row.tool_calls ? (parseJson(row.tool_calls) as ToolCall[]) : null,
    }));
  }

  listMessages(sessionId: string): Message[] {
    return this.listMessageRows(sessionId).map(rowToMessage);
  }

  countEvents(sessionId: string): number {
    const row = this.connection
      .prepare('SELECT COUNT(*) AS count FROM events WHERE session_id = ?')
      .get(sessionId) as { count: number };
    return row.count;
  }

  countMessages(sessionId: string): number {
    const row = this.connection
      .prepare('SELECT COUNT(*) AS count FROM messages WHERE session_id = ?')
      .get(sessionId) as { count: number };
    return row.count;
  }
}

export function openDatabase(
  dbPath?: string,
  options?: ChiefDatabaseOptions,
): ChiefDatabase {
  return new ChiefDatabase(dbPath, options);
}
