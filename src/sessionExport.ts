import type { ChiefDatabase, EventRow, MessageRow, SessionRecord } from './db.js';

export type SessionExportFormat = 'md' | 'json';

export interface SessionExportOptions {
  format: SessionExportFormat;
  includeThinking: boolean;
  includeTools: boolean;
}

export interface ParsedSessionExportQuery {
  ok: true;
  options: SessionExportOptions;
}

export interface InvalidSessionExportQuery {
  ok: false;
  error: string;
}

export interface SessionExportPlanStep {
  step: string;
  status: string;
}

export interface SessionExportQuestion {
  question: string;
  options: string[];
}

export interface SessionExportUserEntry {
  role: 'user';
  content: string;
  created_at: string;
}

export interface SessionExportAssistantEntry {
  role: 'assistant';
  content: string;
  created_at: string;
}

export interface SessionExportThinkingEntry {
  role: 'thinking';
  content: string;
  duration_ms?: number;
  created_at: string;
}

export interface SessionExportToolEntry {
  role: 'tool';
  tool_call_id: string;
  name: string;
  arguments: unknown;
  ok?: boolean;
  output?: string;
  completed_at?: string;
  interrupted?: boolean;
  plan?: SessionExportPlanStep[];
  question?: SessionExportQuestion;
  created_at: string;
}

export interface SessionExportErrorEntry {
  role: 'error';
  content: string;
  created_at: string;
}

export type SessionExportEntry =
  | SessionExportUserEntry
  | SessionExportAssistantEntry
  | SessionExportThinkingEntry
  | SessionExportToolEntry
  | SessionExportErrorEntry;

export interface SessionExportUsageEvent {
  prompt_tokens: number;
  eval_tokens: number;
  total_tokens: number;
  duration_ms?: number;
  tokens_per_second?: number;
  created_at: string;
}

export interface SessionExportUsage {
  totals: {
    prompt_tokens: number;
    eval_tokens: number;
    total_tokens: number;
  };
  events: SessionExportUsageEvent[];
}

export interface SessionExportFile {
  filename: string;
  contentType: string;
  content: string;
}

interface ExportEntrySource {
  type: string;
  payload: unknown;
  created_at: string;
}

interface ExportMessageSource {
  role: string;
  content: string;
  tool_calls?: MessageRow['tool_calls'];
  tool_name?: string | null;
  created_at?: string;
}

const EXPORT_CONTENT_TYPES: Record<SessionExportFormat, string> = {
  md: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function readNumber(source: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = finiteNumber(source[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function readBooleanFlag(value: string | null): boolean {
  if (value === null) return false;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function includeTokenSet(params: URLSearchParams): Set<string> {
  const raw = `${params.get('include') ?? ''},${params.get('includes') ?? ''}`;
  return new Set(
    raw
      .split(',')
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean),
  );
}

function queryFlag(
  params: URLSearchParams,
  names: readonly string[],
  includeTokens: ReadonlySet<string>,
  tokenNames: readonly string[],
): boolean {
  if (tokenNames.some((token) => includeTokens.has(token))) return true;
  return names.some((name) => readBooleanFlag(params.get(name)));
}

/**
 * Parse export query parameters. `format` defaults to `md`; thinking and tool
 * output are omitted unless explicitly requested via query flags or
 * `include=thinking,tools`.
 */
export function parseSessionExportQuery(
  params: URLSearchParams,
): ParsedSessionExportQuery | InvalidSessionExportQuery {
  const rawFormat = (params.get('format') ?? 'md').trim().toLowerCase();
  let format: SessionExportFormat;
  if (rawFormat === '' || rawFormat === 'md' || rawFormat === 'markdown') {
    format = 'md';
  } else if (rawFormat === 'json') {
    format = 'json';
  } else {
    return { ok: false, error: 'Expected format=md or format=json.' };
  }

  const includeTokens = includeTokenSet(params);
  const includeThinking = queryFlag(
    params,
    ['include_thinking', 'includeThinking', 'thinking', 'reasoning'],
    includeTokens,
    ['thinking', 'reasoning'],
  );
  const includeTools = queryFlag(
    params,
    ['include_tools', 'includeTools', 'tools', 'tool_calls', 'toolCalls'],
    includeTokens,
    ['tools', 'tool_calls', 'tool-calls', 'toolcalls'],
  );

  return {
    ok: true,
    options: { format, includeThinking, includeTools },
  };
}

function slugifyTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

/** Safe download filename (ASCII slug) for a session export. */
export function sessionExportFilename(
  session: Pick<SessionRecord, 'id' | 'title'>,
  format: SessionExportFormat,
): string {
  const base = slugifyTitle(session.title) || `chief-chat-${session.id.slice(0, 8)}`;
  return `${base}.${format}`;
}

function parsePlan(value: unknown): SessionExportPlanStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps: SessionExportPlanStep[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.step !== 'string') continue;
    steps.push({
      step: item.step,
      status: typeof item.status === 'string' ? item.status : 'pending',
    });
  }
  return steps.length > 0 ? steps : undefined;
}

function parseQuestion(
  payload: Record<string, unknown>,
): SessionExportQuestion | undefined {
  if (typeof payload.question !== 'string') return undefined;
  const options = Array.isArray(payload.options)
    ? payload.options.filter((option): option is string => typeof option === 'string')
    : [];
  return { question: payload.question, options };
}

function entriesFromEvents(
  rows: readonly ExportEntrySource[],
  options: SessionExportOptions,
): SessionExportEntry[] {
  const entries: SessionExportEntry[] = [];
  const toolsById = new Map<string, SessionExportToolEntry>();

  for (const row of rows) {
    const payload = isRecord(row.payload) ? row.payload : {};
    switch (row.type) {
      case 'user_message': {
        if (typeof payload.text === 'string') {
          entries.push({ role: 'user', content: payload.text, created_at: row.created_at });
        }
        break;
      }

      case 'assistant_text': {
        if (typeof payload.text === 'string') {
          entries.push({
            role: 'assistant',
            content: payload.text,
            created_at: row.created_at,
          });
        }
        break;
      }

      case 'thinking': {
        if (!options.includeThinking) break;
        if (typeof payload.text !== 'string' || payload.text.trim() === '') break;
        const durationMs = finiteNumber(payload.durationMs);
        entries.push({
          role: 'thinking',
          content: payload.text,
          created_at: row.created_at,
          ...(durationMs !== undefined && durationMs > 0
            ? { duration_ms: Math.round(durationMs) }
            : {}),
        });
        break;
      }

      case 'tool_start': {
        if (!options.includeTools) break;
        const id =
          typeof payload.id === 'string' && payload.id ? payload.id : `tool-${entries.length}`;
        const name =
          typeof payload.name === 'string' && payload.name ? payload.name : 'tool';
        const entry: SessionExportToolEntry = {
          role: 'tool',
          tool_call_id: id,
          name,
          arguments: payload.args ?? {},
          created_at: row.created_at,
        };
        toolsById.set(id, entry);
        entries.push(entry);
        break;
      }

      case 'tool_result': {
        if (!options.includeTools) break;
        const id = typeof payload.id === 'string' ? payload.id : '';
        const existing = id ? toolsById.get(id) : undefined;
        const ok = typeof payload.ok === 'boolean' ? payload.ok : true;
        const output = typeof payload.output === 'string' ? payload.output : '';
        const interrupted = payload.interrupted === true;
        if (existing) {
          existing.ok = ok;
          existing.output = output;
          existing.completed_at = row.created_at;
          if (interrupted) existing.interrupted = true;
        } else {
          const toolCallId = id || `tool-${entries.length}`;
          const entry: SessionExportToolEntry = {
            role: 'tool',
            tool_call_id: toolCallId,
            name: typeof payload.name === 'string' && payload.name ? payload.name : 'tool',
            arguments: {},
            ok,
            output,
            created_at: row.created_at,
            completed_at: row.created_at,
            ...(interrupted ? { interrupted: true } : {}),
          };
          if (id) toolsById.set(id, entry);
          entries.push(entry);
        }
        break;
      }

      case 'plan': {
        if (!options.includeTools) break;
        const id = typeof payload.id === 'string' ? payload.id : '';
        const tool = id ? toolsById.get(id) : undefined;
        const plan = parsePlan(payload.steps);
        if (tool && plan) tool.plan = plan;
        break;
      }

      case 'question': {
        if (!options.includeTools) break;
        const id = typeof payload.id === 'string' ? payload.id : '';
        const tool = id ? toolsById.get(id) : undefined;
        const question = parseQuestion(payload);
        if (tool && question) tool.question = question;
        break;
      }

      case 'error': {
        if (typeof payload.message === 'string' && payload.message) {
          entries.push({
            role: 'error',
            content: payload.message,
            created_at: row.created_at,
          });
        }
        break;
      }

      default:
        break;
    }
  }

  return entries;
}

function entriesFromMessages(
  rows: readonly ExportMessageSource[],
  options: SessionExportOptions,
): SessionExportEntry[] {
  const entries: SessionExportEntry[] = [];
  const pendingTools: SessionExportToolEntry[] = [];

  for (const row of rows) {
    const createdAt = row.created_at ?? '';
    if (row.role === 'user') {
      entries.push({ role: 'user', content: row.content, created_at: createdAt });
      continue;
    }
    if (row.role === 'assistant') {
      if (row.content !== '') {
        entries.push({ role: 'assistant', content: row.content, created_at: createdAt });
      }
      if (!options.includeTools || !row.tool_calls) continue;
      for (const call of row.tool_calls) {
        const name = call.function?.name || 'tool';
        const callId = (call as { id?: unknown }).id;
        const entry: SessionExportToolEntry = {
          role: 'tool',
          tool_call_id:
            typeof callId === 'string' && callId ? callId : `call-${entries.length}`,
          name,
          arguments: call.function?.arguments ?? {},
          created_at: createdAt,
        };
        entries.push(entry);
        pendingTools.push(entry);
      }
      continue;
    }
    if (row.role === 'tool' && options.includeTools) {
      const name = row.tool_name ?? 'tool';
      const pendingIndex = pendingTools.findIndex(
        (tool) => tool.name === name && tool.completed_at === undefined,
      );
      const pending = pendingIndex >= 0 ? pendingTools.splice(pendingIndex, 1)[0] : undefined;
      if (pending) {
        pending.ok = true;
        pending.output = row.content;
        pending.completed_at = createdAt;
      } else {
        entries.push({
          role: 'tool',
          tool_call_id: `tool-${entries.length}`,
          name,
          arguments: {},
          ok: true,
          output: row.content,
          created_at: createdAt,
          completed_at: createdAt,
        });
      }
    }
  }

  return entries;
}

function collectUsage(rows: readonly ExportEntrySource[]): SessionExportUsage {
  const events: SessionExportUsageEvent[] = [];
  const totals = { prompt_tokens: 0, eval_tokens: 0, total_tokens: 0 };

  for (const row of rows) {
    if (row.type !== 'usage' || !isRecord(row.payload)) continue;
    const payload = row.payload;
    const promptTokens = readNumber(payload, ['promptTokens', 'prompt_tokens']) ?? 0;
    const evalTokens = readNumber(payload, ['evalTokens', 'eval_tokens']) ?? 0;
    const totalTokens =
      readNumber(payload, ['totalTokens', 'total_tokens']) ?? promptTokens + evalTokens;
    const durationMs = readNumber(payload, ['durationMs', 'duration_ms']);
    const tokensPerSecond = readNumber(payload, ['tokensPerSecond', 'tokens_per_second']);
    totals.prompt_tokens += promptTokens;
    totals.eval_tokens += evalTokens;
    totals.total_tokens += totalTokens;
    events.push({
      prompt_tokens: promptTokens,
      eval_tokens: evalTokens,
      total_tokens: totalTokens,
      ...(durationMs !== undefined && durationMs > 0
        ? { duration_ms: Math.round(durationMs) }
        : {}),
      ...(tokensPerSecond !== undefined && tokensPerSecond > 0
        ? { tokens_per_second: tokensPerSecond }
        : {}),
      created_at: row.created_at,
    });
  }

  return { totals, events };
}

function longestBacktickRun(value: string): number {
  let longest = 0;
  for (const match of value.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  return longest;
}

function inlineCode(value: string): string {
  const run = longestBacktickRun(value);
  if (run === 0) return `\`${value}\``;
  const fence = '`'.repeat(run + 1);
  return `${fence} ${value} ${fence}`;
}

function codeBlock(value: string, language: string): string {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(value) + 1));
  return `${fence}${language}\n${value}\n${fence}`;
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1000) return `${durationMs} ms`;
  return `${(durationMs / 1000).toFixed(1)} s`;
}

function renderToolBlock(entry: SessionExportToolEntry): string {
  const lines: string[] = [`### Tool: ${inlineCode(entry.name)}`, '', '**Arguments**', ''];
  let args = '{}';
  try {
    args = JSON.stringify(entry.arguments ?? {}, null, 2) ?? '{}';
  } catch {
    args = String(entry.arguments);
  }
  lines.push(codeBlock(args, 'json'));

  if (entry.plan && entry.plan.length > 0) {
    lines.push('', '**Plan**', '');
    for (const step of entry.plan) {
      const mark = step.status === 'completed' ? 'x' : ' ';
      lines.push(`- [${mark}] ${step.step} (${step.status})`);
    }
  }

  if (entry.question) {
    lines.push('', `**Question:** ${entry.question.question}`);
    for (const option of entry.question.options) {
      lines.push(`- ${option}`);
    }
  }

  if (entry.output === undefined) {
    lines.push('', '**Result:** _Not recorded._');
  } else {
    const status = entry.interrupted ? 'interrupted' : entry.ok === false ? 'error' : 'ok';
    lines.push('', `**Result** (${status})`, '', codeBlock(entry.output, 'text'));
  }

  return lines.join('\n');
}

function renderMarkdownEntry(entry: SessionExportEntry): string {
  switch (entry.role) {
    case 'user':
      return ['## User', '', entry.content].join('\n');
    case 'assistant':
      return ['## Assistant', '', entry.content].join('\n');
    case 'thinking': {
      const label =
        entry.duration_ms !== undefined
          ? `Thinking (${formatDuration(entry.duration_ms)})`
          : 'Thinking';
      return ['<details>', `<summary>${label}</summary>`, '', entry.content, '', '</details>'].join(
        '\n',
      );
    }
    case 'tool':
      return renderToolBlock(entry);
    case 'error':
      return `> **Error:** ${entry.content.replace(/\n/g, '\n> ')}`;
  }
}

function serializeSessionExport(
  session: SessionRecord,
  entries: readonly SessionExportEntry[],
  usage: SessionExportUsage,
  options: SessionExportOptions,
  exportedAt: string,
): string {
  if (options.format === 'json') {
    const document = {
      schema: 'chief.session.export',
      version: 1,
      exported_at: exportedAt,
      session: {
        id: session.id,
        title: session.title,
        project_root: session.project_root,
        created_at: session.created_at,
        updated_at: session.updated_at,
      },
      options: {
        include_thinking: options.includeThinking,
        include_tools: options.includeTools,
      },
      messages: entries,
      usage,
    };
    return `${JSON.stringify(document, null, 2)}\n`;
  }

  const blocks: string[] = [
    [
      `# ${session.title || 'New chat'}`,
      '',
      `- **Session:** ${inlineCode(session.id)}`,
      ...(session.project_root
        ? [`- **Project:** ${inlineCode(session.project_root)}`]
        : []),
      `- **Created:** ${session.created_at}`,
      `- **Updated:** ${session.updated_at}`,
      `- **Exported:** ${exportedAt}`,
    ].join('\n'),
    ...entries.map(renderMarkdownEntry),
  ];

  if (entries.length === 0) {
    blocks.push('_No messages were recorded._');
  }

  return `${blocks.join('\n\n')}\n`;
}

/**
 * Build a Markdown transcript or structured JSON export for one stored
 * session. Exports are read-only and never mutate session timestamps.
 */
export function buildSessionExport(
  db: ChiefDatabase,
  sessionId: string,
  options: SessionExportOptions,
  exportedAt = new Date().toISOString(),
): SessionExportFile | undefined {
  const session = db.getSession(sessionId);
  if (!session) return undefined;

  const eventRows: EventRow[] = db.listEventRows(sessionId);
  let entries: SessionExportEntry[];
  if (eventRows.length > 0) {
    entries = entriesFromEvents(eventRows, options);
  } else {
    const messageRows: ExportMessageSource[] = db.listMessageRows(sessionId);
    entries = entriesFromMessages(messageRows, options);
  }
  const usage = collectUsage(eventRows);
  const content = serializeSessionExport(session, entries, usage, options, exportedAt);

  return {
    filename: sessionExportFilename(session, options.format),
    contentType: EXPORT_CONTENT_TYPES[options.format],
    content,
  };
}
