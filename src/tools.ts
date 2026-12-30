import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as path from 'node:path';
import { z } from 'zod';
import type { Tool as OllamaTool } from 'ollama';
import { SKILL_MAX_CHARS, type Skill } from './skills.js';
import {
  IDLE_MIN_WAIT_MS,
  IDLE_RETURN_MS,
  READY_DEFAULT_TIMEOUT_MS,
  READY_MAX_TIMEOUT_MS,
  SHELL_DEFAULT_YIELD_MS,
  SHELL_MAX_YIELD_MS,
  SHELL_OUTPUT_TAIL_CHARS,
  SHELL_STOP_WAIT_MS,
  ShellManager,
  formatModelOutput,
  type ManagedShell,
} from './shells.js';

export {
  IDLE_MIN_WAIT_MS,
  IDLE_RETURN_MS,
  READY_DEFAULT_TIMEOUT_MS,
  READY_MAX_TIMEOUT_MS,
  SHELL_DEFAULT_YIELD_MS,
  SHELL_MAX_YIELD_MS,
  SHELL_OUTPUT_LIMIT,
} from './shells.js';

export interface ToolOutcome {
  ok: boolean;
  output: string;
}

export interface ToolRunContext {
  signal?: AbortSignal;
  /** Tool-call id, so the UI can associate a running shell with its call. */
  callId?: string;
  /** Session that started the shell, so shells can be scoped per chat. */
  sessionId?: string;
  /** Run an isolated explorer or executor subagent for the task tool. */
  runSubagent?: (request: {
    role: 'explorer' | 'executor';
    description: string;
  }) => Promise<ToolOutcome>;
}

export interface ToolDef<Args = any> {
  name: string;
  description: string;
  schema: z.ZodType<Args>;
  /** Optional model-facing JSON Schema; defaults to converting `schema`. */
  jsonSchema?: Record<string, unknown>;
  /** Marks a tool as belonging to an external MCP server for per-turn routing. */
  mcp?: { server: string };
  /** A valid call shown to the model when argument validation fails. */
  example: string;
  needsPermission(args: Args): boolean;
  preview(args: Args): string;
  /** Optional precondition checked before asking permission; a result short-circuits the call. */
  precheck?(args: Args): Promise<ToolOutcome | null>;
  run(args: Args, context?: ToolRunContext): Promise<ToolOutcome>;
}

export interface ToolWrapHooks {
  beforeExecute?: (args: any, context?: ToolRunContext) => any | Promise<any>;
  afterExecute?: (outcome: ToolOutcome, context?: ToolRunContext) => ToolOutcome | Promise<ToolOutcome>;
}

/** Compose hooks around a tool without changing the base definition. */
export function wrapTool(base: ToolDef, hooks: ToolWrapHooks): ToolDef {
  return {
    ...base,
    run: async (args, context) => {
      const transformed = hooks.beforeExecute ? await hooks.beforeExecute(args, context) : args;
      const outcome = await base.run(transformed, context);
      return hooks.afterExecute ? await hooks.afterExecute(outcome, context) : outcome;
    },
  };
}

export type ValidationResult =
  | { ok: true; tool: ToolDef; args: any }
  | { ok: false; output: string };

export const READ_LIMIT = 500;
export const READ_CHAR_LIMIT = 20_000;
export const LIST_LIMIT = 200;
export const GREP_MATCH_LIMIT = 50;
const GREP_LINE_LIMIT = 240;
const GREP_IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', '.next']);

const PREVIEW_LINES = 15;
const DIFF_SIDE_LINES = 6;

function ok(output: string): ToolOutcome {
  return { ok: true, output };
}

function fail(output: string): ToolOutcome {
  return { ok: false, output };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

async function ensureRoot(root: string): Promise<string> {
  return fs.realpath(root);
}

type SafePath = { ok: true; target: string } | { ok: false; output: string };

/**
 * Resolve a user-supplied path to a real path inside the project.
 *
 * The lexical check catches `../` and outside absolute paths. Then the nearest
 * existing ancestor is resolved with realpath, which catches symlinks that
 * point outside the project (including broken and new-file symlink cases).
 */
async function resolveInsideProject(root: string, userPath: string): Promise<SafePath> {
  if (userPath.includes('\0')) {
    return { ok: false, output: 'Access denied: path contains a null byte.' };
  }

  const rootReal = await ensureRoot(root);
  const candidate = path.resolve(rootReal, userPath);
  if (!isInside(rootReal, candidate)) {
    return { ok: false, output: `Access denied: path is outside the project: ${userPath}` };
  }

  let existing = candidate;
  while (true) {
    try {
      await fs.lstat(existing);
      break;
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') {
        return { ok: false, output: `Cannot access path "${userPath}": ${errorMessage(error)}` };
      }
      const parent = path.dirname(existing);
      if (parent === existing) {
        return { ok: false, output: `Access denied: path is outside the project: ${userPath}` };
      }
      existing = parent;
    }
  }

  let realExisting: string;
  try {
    realExisting = await fs.realpath(existing);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return {
        ok: false,
        output: `Access denied: path goes through a broken symlink: ${userPath}`,
      };
    }
    return { ok: false, output: `Cannot access path "${userPath}": ${errorMessage(error)}` };
  }

  if (!isInside(rootReal, realExisting)) {
    return {
      ok: false,
      output: `Access denied: path escapes the project through a symlink: ${userPath}`,
    };
  }

  const suffix = path.relative(existing, candidate);
  const target = suffix ? path.resolve(realExisting, suffix) : realExisting;
  if (!isInside(rootReal, target)) {
    return { ok: false, output: `Access denied: path is outside the project: ${userPath}` };
  }

  return { ok: true, target };
}

function previewWrite(args: { path: string; content: string }): string {
  const lines = args.content === '' ? [] : args.content.replace(/\n$/, '').split('\n');
  const shown = lines.slice(0, PREVIEW_LINES);
  const header = `Write ${args.path} (${lines.length} ${lines.length === 1 ? 'line' : 'lines'})`;
  const body = shown.map((line) => `+ ${line}`);
  if (lines.length > PREVIEW_LINES) {
    body.push(`... (${lines.length - PREVIEW_LINES} more ${lines.length - PREVIEW_LINES === 1 ? 'line' : 'lines'})`);
  }
  return [header, ...body].join('\n');
}

function replaceDiffSide(text: string, prefix: '-' | '+'): string[] {
  const lines = text.split('\n');
  const shown = lines.slice(0, DIFF_SIDE_LINES).map((line) => `${prefix} ${line}`);
  if (lines.length > DIFF_SIDE_LINES) {
    shown.push(`${prefix} ... (${lines.length - DIFF_SIDE_LINES} more lines)`);
  }
  return shown;
}

function previewEdit(args: { path: string; old: string; new: string }): string {
  return [`Edit ${args.path}`, ...replaceDiffSide(args.old, '-'), ...replaceDiffSide(args.new, '+')].join(
    '\n',
  );
}

function previewDelete(args: { path: string }): string {
  return [
    `Delete ${args.path} (recursively)`,
    'This permanently removes the file or directory and everything inside it.',
  ].join('\n');
}

interface ShellReadyArgs {
  port?: number;
  match?: string;
  timeout_ms?: number;
}

function previewShell(
  root: string,
  args: { command: string; yield_ms?: number; ready?: ShellReadyArgs },
): string {
  const cwd = path.relative(root, root) || '.';
  const lines = ['Run shell command', `$ ${args.command}`, `cwd: ${cwd}`];
  if (args.ready?.port !== undefined) lines.push(`Ready port: ${args.ready.port}`);
  if (args.ready?.match !== undefined) lines.push(`Ready match: ${args.ready.match}`);
  if (args.ready?.timeout_ms !== undefined) {
    lines.push(`Ready timeout: ${formatSeconds(args.ready.timeout_ms)}`);
  } else if (args.yield_ms !== undefined && !args.ready) {
    lines.push(`Yield: ${formatSeconds(args.yield_ms)}`);
  }
  return lines.join('\n');
}

const MANUAL_BACKGROUND_PATTERN = /\b(?:nohup|disown|setsid)\b/;
const MANUAL_BACKGROUND_ERROR =
  "Don't background commands manually. The tool detaches automatically if the command is still running after yield_ms.";
const READY_VALIDATION_ERROR = 'ready needs exactly one of port or match. Prefer port for servers.';

export function rejectsManualBackgrounding(command: string): boolean {
  const trimmed = command.trim();
  if (trimmed.endsWith('&') && !trimmed.endsWith('&&')) return true;
  return MANUAL_BACKGROUND_PATTERN.test(trimmed);
}

function formatSeconds(ms: number): string {
  const seconds = ms / 1000;
  return Number.isInteger(seconds) ? `${seconds}s` : `${Number(seconds.toFixed(3))}s`;
}

function formatShellResult(result: {
  status: 'exited' | 'running' | 'ready' | 'stopped';
  exitCode?: number | null;
  shellId?: string;
  note?: string;
  output: string;
}): string {
  const lines = [`status: ${result.status}`];
  if (result.exitCode !== undefined && result.exitCode !== null) {
    lines.push(`exit_code: ${result.exitCode}`);
  }
  if (result.shellId) lines.push(`shell_id: ${result.shellId}`);
  if (result.note) lines.push(`note: ${result.note}`);
  const output = result.output.replace(/\r?\n$/, '');
  lines.push('output:');
  lines.push(output || '(no output)');
  return lines.join('\n');
}

function formatModelStatus(
  status: 'running' | 'finished' | 'failed' | 'stopped',
): 'running' | 'exited' | 'stopped' {
  if (status === 'finished' || status === 'failed') return 'exited';
  return status;
}

function formatShellState(info: {
  status: 'running' | 'finished' | 'failed' | 'stopped';
  exitCode: number | null;
  output: string;
  note?: string;
}): string {
  const lines = [`status: ${formatModelStatus(info.status)}`];
  if (info.exitCode !== null) lines.push(`exit_code: ${info.exitCode}`);
  if (info.note) lines.push(`note: ${info.note}`);
  const output = info.output.replace(/\r?\n$/, '');
  if (output !== '') {
    lines.push('output:');
    lines.push(output);
  } else {
    lines.push('No new output.');
  }
  return lines.join('\n');
}

async function waitForShellExit(shell: ManagedShell, timeoutMs: number): Promise<void> {
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    void shell.waitForExit().then(finish);
  });
}

function canConnect(host: string, port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(ready);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function isPortReady(port: number): Promise<boolean> {
  if (await canConnect('127.0.0.1', port)) return true;
  return canConnect('::1', port);
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = 0;
  while ((index = haystack.indexOf(needle, index)) !== -1) {
    count += 1;
    index += 1;
  }
  return count;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Convert a small shell-style glob (`*`, `**`, `?`, `{a,b}`) to a RegExp. */
function globToRegExp(glob: string): RegExp {
  const pattern = glob.replace(/\\/g, '/');
  let out = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else if (char === '{') {
      const end = pattern.indexOf('}', index);
      if (end > index) {
        const choices = pattern
          .slice(index + 1, end)
          .split(',')
          .map(escapeRegExp);
        out += `(?:${choices.join('|')})`;
        index = end;
      } else {
        out += '\\{';
      }
    } else {
      out += escapeRegExp(char);
    }
  }
  out += '$';
  return new RegExp(out);
}


const MISSING_SEARCH_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'coverage',
  '.turbo',
  '.cache',
]);

/** Find same-named files elsewhere in the project to help recover from a wrong root-relative path. */
async function suggestFilesByBasename(projectRoot: string, requestedPath: string): Promise<string[]> {
  const wanted = path.basename(requestedPath.replace(/\\/g, '/'));
  if (!wanted) return [];
  const rootReal = await ensureRoot(projectRoot);
  const matches: string[] = [];
  let visited = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8 || matches.length >= 5 || visited > 5000) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (matches.length >= 5 || visited > 5000) break;
      visited += 1;
      const target = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!MISSING_SEARCH_IGNORED_DIRS.has(entry.name)) await walk(target, depth + 1);
        continue;
      }
      if (entry.isFile() && entry.name === wanted) {
        const relative = path.relative(rootReal, target).split(path.sep).join('/');
        if (relative !== requestedPath.replace(/\\/g, '/') && !matches.includes(relative)) {
          matches.push(relative);
        }
      }
    }
  };
  await walk(rootReal, 0);
  return matches;
}

async function missingFileOutput(projectRoot: string, requestedPath: string): Promise<string> {
  const base = `File not found: ${requestedPath}. Paths are relative to the project root.`;
  const suggestions = await suggestFilesByBasename(projectRoot, requestedPath);
  if (suggestions.length > 0) {
    return `${base} Found files with the same name: ${suggestions.join(', ')}. Retry with the full relative path.`;
  }
  return `${base} Use list_dir to browse folders or grep to locate the file, then retry with the full relative path (for example "proxy/server.py").`;
}

export interface ToolRegistry {
  list(): ToolDef[];
  names(): string[];
  get(name: string): ToolDef | undefined;
  entries(): Array<[string, ToolDef]>;
  register(tool: ToolDef): void;
  unregister(name: string): boolean;
  validate(name: string, rawArgs: unknown): ValidationResult;
  execute(name: string, rawArgs: unknown, context?: ToolRunContext): Promise<ToolOutcome>;
  runValidated(tool: ToolDef, args: any, context?: ToolRunContext): Promise<ToolOutcome>;
  toOllamaTools(): OllamaTool[];
}

export interface ToolRegistryOptions {
  /** Shared shell process manager; a private one is created when omitted. */
  shells?: ShellManager;
  /** Discovered project/global skills available through load_skill. */
  skills?: readonly Skill[];
}

export function createToolRegistry(
  projectRoot: string,
  options: ToolRegistryOptions = {},
): ToolRegistry {
  const root = path.resolve(projectRoot);
  const shellManager = options.shells ?? new ShellManager();
  const skills = options.skills ?? [];
  const skillsByName = new Map(skills.map((skill) => [skill.name, skill]));

  const relativePath = (description: string) =>
    z
      .string()
      .min(1)
      .describe(
        `${description} Relative to the project root.`,
      );

  const listDirSchema = z.object({
    path: relativePath('Directory to list.').default('.'),
  });

  const readFileSchema = z.object({
    path: relativePath('File to read.'),
    offset: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('1-indexed start line.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(READ_LIMIT)
      .optional()
      .describe(`Max lines (default/max ${READ_LIMIT}).`),
  });

  const grepSchema = z.object({
    pattern: z.string().min(1).describe('Regex matched against file contents (not names).'),
    path: relativePath('Directory to search.').default('.'),
    glob: z
      .string()
      .min(1)
      .optional()
      .describe('Optional file glob filter, e.g. "*.ts".'),
  });

  const loadSkillSchema = z.object({
    name: z.string().min(1).describe('Skill name from # Skills.'),
  });

  const askUserSchema = z
    .object({
      question: z.string().min(1).describe('Clear question addressed to the user.'),
      options: z
        .array(z.string().min(1))
        .min(2)
        .max(4)
        .describe(
          "2-4 concrete answer choices written as the user's own reply (first person or direct request to the assistant), never as questions addressed back to the user.",
        ),
      descriptions: z
        .array(z.string().min(1))
        .min(2)
        .max(4)
        .describe('Required short descriptions aligned with options by index.'),
    })
    .refine(
      (value) => value.descriptions.length === value.options.length,
      {
        message: 'descriptions must have the same number of items as options.',
        path: ['descriptions'],
      },
    );

  const taskSchema = z.object({
    description: z
      .string()
      .min(1)
      .describe('Full subagent prompt: goal, scope, constraints, verification.'),
    subagent_type: z
      .enum(['explorer', 'executor'])
      .default('explorer')
      .describe('explorer (read-only) or executor (implementation).'),
  });

  const writeFileSchema = z.object({
    path: relativePath('File to write.'),
    content: z.string().describe('Complete final file content.'),
  });

  const editFileSchema = z.object({
    path: relativePath('File to edit.'),
    old: z.string().min(1).describe('Exact text to replace; must match once.'),
    new: z.string().describe('Replacement text.'),
  });

  const deletePathSchema = z.object({
    path: relativePath('File or directory to delete.'),
  });

  const readySchema = z
    .object({
      port: z
        .number()
        .int()
        .min(1)
        .max(65535)
        .optional()
        .describe('TCP port to wait for on localhost.'),
      match: z
        .string()
        .min(1)
        .optional()
        .describe('Plain text to wait for in output.'),
      timeout_ms: z
        .number()
        .int()
        .min(1)
        .max(READY_MAX_TIMEOUT_MS)
        .optional()
        .describe('Readiness timeout ms (default 30000, max 120000).'),
    })
    .superRefine((value, ctx) => {
      const hasPort = value.port !== undefined;
      const hasMatch = value.match !== undefined;
      if (hasPort === hasMatch) {
        ctx.addIssue({ code: 'custom', message: READY_VALIDATION_ERROR });
      }
    });

  const shellSchema = z.object({
    command: z
      .string()
      .min(1)
      .describe('Shell command to run in the project root.'),
    yield_ms: z
      .number()
      .int()
      .min(0)
      .max(SHELL_MAX_YIELD_MS)
      .optional()
      .describe('Wait before returning a running shell (default 10000, max 120000). Ignored with ready.'),
    ready: readySchema
      .optional()
      .describe('Optional readiness wait: port or match.'),
  });

  const shellOutputSchema = z.object({
    id: z
      .string()
      .min(1)
      .describe('Shell id from shell, e.g. "sh_1a2b3c4d".'),
    wait_ms: z
      .number()
      .int()
      .min(0)
      .max(30_000)
      .optional()
      .describe('Wait for new output/exit ms (max 30000).'),
  });

  const shellStopSchema = z.object({
    id: z
      .string()
      .min(1)
      .describe('Shell id from shell, e.g. "sh_1a2b3c4d".'),
  });

  const updatePlanSchema = z
    .object({
      steps: z
        .array(
          z.object({
            step: z
              .string()
              .min(1)
              .max(160)
              .describe('Short step description.'),
            status: z
              .enum(['pending', 'in_progress', 'completed'])
              .describe('pending | in_progress | completed (only one in_progress).'),
          }),
        )
        .min(1)
        .max(12)
        .describe('Full ordered plan; send every step each time.'),
    })
    .superRefine((value, ctx) => {
      const active = value.steps.filter((item) => item.status === 'in_progress').length;
      if (active > 1) {
        ctx.addIssue({
          code: 'custom',
          message: 'Only one step can be in_progress at a time.',
        });
      }
    });

  const outputCursors = new Map<string, number>();
  const readFiles = new Set<string>();

  const shellNotFound = (id: string, sessionId?: string): string => {
    const ids = shellManager.idsForSession(sessionId);
    return `Shell not found: ${id}. Shells in this session: ${ids.length > 0 ? ids.join(', ') : '(none)'}`;
  };

  const findVisibleShell = (id: string, sessionId?: string): ManagedShell | undefined =>
    shellManager.getForSession(id, sessionId);

  const tools: ToolDef[] = [
    {
      name: 'update_plan',
      description: `Create or update a visible task plan for multi-step work. Returns a short progress summary.

WHEN TO USE: tasks with 3+ steps, multiple files, or dependencies. Create before starting and update after each step.
WHEN NOT TO USE: simple questions, single-file fixes, one-step tasks.
DO NOT USE FOR: user status updates.

USAGE: Send the full ordered list of 1-12 short steps every time. Only one step may be in_progress; keep one in_progress while work remains.
EXAMPLES:
- update_plan({"steps":[{"step":"Inspect repo","status":"in_progress"},{"step":"Run tests","status":"pending"}]})
- update_plan({"steps":[{"step":"Inspect repo","status":"completed"},{"step":"Run tests","status":"in_progress"}]})`,
      schema: updatePlanSchema,
      example:
        'update_plan({"steps":[{"step":"Inspect the repository","status":"in_progress"},{"step":"Run tests","status":"pending"}]})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof updatePlanSchema>): Promise<ToolOutcome> => {
        const completed = args.steps.filter((item) => item.status === 'completed').length;
        const active = args.steps.find((item) => item.status === 'in_progress');
        return ok(
          `Plan updated: ${completed}/${args.steps.length} completed` +
            (active ? `; in progress: ${active.step}` : '') +
            '.',
        );
      },
    },
    {
      name: 'list_dir',
      description: `List files and folders in a project directory (one per line; folders end with /; max 200 entries).

WHEN TO USE: browsing folders or finding a file by name.
WHEN NOT TO USE: reading a file (read_file); searching text (grep).
DO NOT USE FOR: file contents, edits, or commands.

USAGE: path is relative to the project root (default "."). Pass a folder path back to list_dir to see its contents.
EXAMPLES:
- list_dir({"path":"."})
- list_dir({"path":"src"})`,
      schema: listDirSchema,
      example: 'list_dir({"path":"."})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof listDirSchema>): Promise<ToolOutcome> => {
        try {
          const safe = await resolveInsideProject(root, args.path);
          if (!safe.ok) return { ok: false, output: safe.output };

          const entries = await fs.readdir(safe.target, { withFileTypes: true });
          if (entries.length === 0) return ok('Directory is empty.');

          const names = entries
            .map((entry) => {
              if (entry.isDirectory()) return `${entry.name}/`;
              if (entry.isSymbolicLink()) return `${entry.name}@`;
              return entry.name;
            })
            .sort();
          if (names.length <= LIST_LIMIT) return ok(names.join('\n'));
          return ok(
            `${names.slice(0, LIST_LIMIT).join('\n')}\n...[truncated: showing first ${LIST_LIMIT} of ${names.length} entries]`,
          );
        } catch (error) {
          const code = errorCode(error);
          if (code === 'ENOENT') return fail(`Path not found: ${args.path}`);
          if (code === 'ENOTDIR') return fail(`Not a directory: ${args.path}`);
          return fail(`Could not list "${args.path}": ${errorMessage(error)}`);
        }
      },
    },
    {
      name: 'read_file',
      description: `Read a UTF-8 file from the project. Returns numbered lines (N: text); capped at 500 lines.

WHEN TO USE: viewing a file before editing, checking configs/source, or paginating with offset/limit.
WHEN NOT TO USE: listing folders (list_dir); searching across files (grep).
DO NOT USE FOR: edits, commands, searching code, or guessing contents.

USAGE: path relative to project root. offset is a 1-indexed start line; limit defaults to/max 500. Capped at 500 lines / 20,000 chars with notice. Line numbers are not part of edit_file text. Read before editing.
EXAMPLES:
- read_file({"path":"src/index.ts"})
- read_file({"path":"src/index.ts","offset":501,"limit":200})`,
      schema: readFileSchema,
      example: 'read_file({"path":"hello.ts"})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof readFileSchema>): Promise<ToolOutcome> => {
        try {
          const safe = await resolveInsideProject(root, args.path);
          if (!safe.ok) return { ok: false, output: safe.output };

          const content = await fs.readFile(safe.target, 'utf8');
          readFiles.add(safe.target);
          const splitLines = content.split('\n');
          const lines =
            content.endsWith('\n') && splitLines.length > 1
              ? splitLines.slice(0, -1)
              : splitLines;
          const start = (args.offset ?? 1) - 1;
          if (start > 0 && start >= lines.length) {
            return fail(`Offset ${args.offset} is beyond the end of ${args.path} (${lines.length} lines).`);
          }
          const maxLines = Math.min(args.limit ?? READ_LIMIT, READ_LIMIT);
          const selected = lines.slice(start, start + maxLines);
          const lastShown = start + selected.length;
          let output = selected
            .map((line, index) => `${start + index + 1}: ${line}`)
            .join('\n');
          const linesTruncated = lastShown < lines.length;
          if (output.length > READ_CHAR_LIMIT) {
            const notice = `\n...[truncated at ${READ_CHAR_LIMIT} characters; use offset/limit to continue]`;
            output = output.slice(0, READ_CHAR_LIMIT - notice.length) + notice;
          } else if (linesTruncated) {
            output += `\n... (truncated at ${maxLines} lines; showing lines ${start + 1}-${lastShown} of ${lines.length}; use offset to continue)`;
          }
          return ok(output);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'ENOENT') return fail(await missingFileOutput(root, args.path));
          if (code === 'EISDIR') return fail(`Not a file: ${args.path}`);
          return fail(`Could not read "${args.path}": ${errorMessage(error)}`);
        }
      },
    },
    {
      name: 'grep',
      description: `Search file CONTENTS with a regex (NOT file names). Returns "path:line: text"; capped at 50 matches.

WHEN TO USE: finding symbols, strings, or errors inside files; locating candidate files by a known text pattern.
WHEN NOT TO USE: finding a file by name (list_dir); reading a known file (read_file).
DO NOT USE FOR: commands, edits, filename matches, or dependency/build dirs (node_modules/.git/dist/coverage/.next skipped).

USAGE: pattern matches file contents. path is a directory relative to root (default "."). glob filters files (e.g. "*.ts","*.{ts,tsx}"). Stops after 50 matches.
EXAMPLES:
- grep({"pattern":"function\\s+analyze","glob":"*.ts"})
- grep({"path":"proxy","pattern":"BaseHTTPRequestHandler"})`,
      schema: grepSchema,
      example: 'grep({"pattern":"TODO","glob":"*.ts"})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof grepSchema>): Promise<ToolOutcome> => {
        let matcher: RegExp;
        try {
          matcher = new RegExp(args.pattern);
        } catch (error) {
          return fail(`Invalid regular expression: ${errorMessage(error)}`);
        }
        try {
          const safe = await resolveInsideProject(root, args.path);
          if (!safe.ok) return { ok: false, output: safe.output };
          const rootReal = await ensureRoot(root);

          let isDirectory = false;
          try {
            isDirectory = (await fs.stat(safe.target)).isDirectory();
          } catch (error) {
            if (errorCode(error) === 'ENOENT') return fail(`Path not found: ${args.path}`);
            throw error;
          }
          if (!isDirectory) return fail(`Not a directory: ${args.path}`);

          const matches: string[] = [];
          let totalMatches = 0;
          const globPattern = args.glob?.replace(/\\/g, '/');
          const globRegex = globPattern ? globToRegExp(globPattern) : null;
          const globMatchesPath = globPattern?.includes('/') ?? false;
          const walk = async (dir: string): Promise<void> => {
            const entries = await fs.readdir(dir, { withFileTypes: true });
            entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            for (const entry of entries) {
              const target = path.join(dir, entry.name);
              if (entry.isSymbolicLink()) continue;
              if (entry.isDirectory()) {
                if (GREP_IGNORED_DIRS.has(entry.name)) continue;
                await walk(target);
                continue;
              }
              if (!entry.isFile()) continue;
              const relative = path.relative(rootReal, target).split(path.sep).join('/');
              if (globRegex) {
                const candidate = globMatchesPath
                  ? relative
                  : relative.split('/').at(-1) ?? relative;
                if (!globRegex.test(candidate)) continue;
              }
              let content: string;
              try {
                content = await fs.readFile(target, 'utf8');
              } catch {
                continue;
              }
              const lines = content.split(/\r?\n/);
              for (let index = 0; index < lines.length; index += 1) {
                const line = lines[index]!;
                if (!matcher.test(line)) continue;
                totalMatches += 1;
                if (matches.length >= GREP_MATCH_LIMIT) continue;
                const clipped =
                  line.length > GREP_LINE_LIMIT ? `${line.slice(0, GREP_LINE_LIMIT)}…` : line;
                matches.push(`${relative}:${index + 1}: ${clipped}`);
              }
            }
          };
          await walk(safe.target);
          if (matches.length === 0) {
            return ok(
              'No matches found. grep searches file contents, not file names; use list_dir to browse folders for a file name.',
            );
          }
          if (totalMatches > matches.length) {
            matches.push(
              `...[truncated: showing first ${GREP_MATCH_LIMIT} of ${totalMatches} matches; narrow the pattern, path, or glob]`,
            );
          }
          return ok(matches.join('\n'));
        } catch (error) {
          return fail(`Could not search "${args.path}": ${errorMessage(error)}`);
        }
      },
    },
    {
      name: 'load_skill',
      description: `Load the full SKILL.md of an available skill (capped at 4,000 chars).

WHEN TO USE: task touches a skill listed in # Skills and you need full guidance.
WHEN NOT TO USE: unrelated tasks, unknown skills, or general file reads (read_file).
DO NOT USE FOR: guessing skill names or running commands.

USAGE: name must match a skill in # Skills; output truncates with a notice at 4,000 chars.
EXAMPLES:
- load_skill({"name":"auth-patterns"})`,
      schema: loadSkillSchema,
      example: 'load_skill({"name":"auth-patterns"})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof loadSkillSchema>): Promise<ToolOutcome> => {
        const skill = skillsByName.get(args.name);
        if (!skill) {
          return fail(
            `Unknown skill: ${args.name}. Available skills: ${
              skills.length ? skills.map((item) => item.name).join(', ') : '(none)'
            }.`,
          );
        }
        try {
          const content = await fs.readFile(skill.path, 'utf8');
          if (content.length <= SKILL_MAX_CHARS) return ok(content);
          return ok(
            `${content.slice(0, SKILL_MAX_CHARS)}\n... (truncated at ${SKILL_MAX_CHARS} chars)`,
          );
        } catch (error) {
          return fail(`Could not load skill "${args.name}": ${errorMessage(error)}`);
        }
      },
    },
    {
      name: 'ask_user',
      description: `Ask the user a multiple-choice question and return it formatted. Always call this tool instead of writing questions in assistant prose.

WHEN TO USE: scoping ambiguous tasks, choosing between approaches, resolving a missing detail before acting.
WHEN NOT TO USE: you have enough context; specific tasks with paths/lines/precise instructions.
DO NOT USE FOR: rhetorical questions, progress updates, or permission requests.

USAGE: one clear question addressed to the user; 2-4 options written as the user's own answer/reply (first person or direct request, e.g. "I'm working on...", "Show me..."), NEVER as questions from you to the user; REQUIRED descriptions array with one short explanation per option.
Returns "(Awaiting user response.)"; stop after asking and let the user reply next turn.
EXAMPLES:
- ask_user({"question":"How would you like to get started?","options":["I'm working on a specific task","Show me the project structure","I want a codebase overview","Just explore the project"],"descriptions":["Tell me what you're building so I can help with that task.","List the folders and key files in this project.","Walk through the main entry points and architecture.","Look around and summarize what is here."]})`,
      schema: askUserSchema,
      example:
        'ask_user({"question":"How would you like to get started?","options":["I\'m working on a specific task","Show me the project structure"],"descriptions":["Tell me what you are building.","List the project folders and key files."]})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof askUserSchema>): Promise<ToolOutcome> => {
        const formatted = args.options
          .map((option, index) => {
            const description = args.descriptions?.[index];
            return `${index + 1}. ${option}${description ? ` — ${description}` : ''}`;
          })
          .join('\n');
        return ok(`Asked: "${args.question}"\nOptions:\n${formatted}\n\n(Awaiting user response.)`);
      },
    },
    {
      name: 'task',
      description: `Delegate work to a focused subagent with isolated context.
Explorer (default): read-only read_file/grep/list_dir; research across files.
Executor: project file/shell tools with parent approval; focused implementation.

WHEN TO USE: multi-file research (explorer) or well-specified multi-file implementation (executor).
WHEN NOT TO USE: ambiguous needs (ask_user), architectural decisions, or single-step tasks.
DO NOT USE FOR: asking user questions, vague tasks, or work the parent can do directly.

USAGE: description is the subagent's full prompt: goal, files, constraints, verification. Subagents return a concise summary and cannot ask the user. Explorer: 5 steps; executor: 15.
EXAMPLES:
- task({"description":"Find all tool registry call sites and summarize.","subagent_type":"explorer"})
- task({"description":"Rename port to serverPort in src/config.ts, update imports, run npm test.","subagent_type":"executor"})`,
      schema: taskSchema,
      example:
        'task({"description":"Find all references to the old config name and summarize them.","subagent_type":"explorer"})',
      needsPermission: () => false,
      preview: () => '',
      run: async (
        args: z.infer<typeof taskSchema>,
        context?: ToolRunContext,
      ): Promise<ToolOutcome> => {
        if (!context?.runSubagent) {
          return fail('Subagents are not available in this context.');
        }
        return context.runSubagent({
          role: args.subagent_type,
          description: args.description,
        });
      },
    },
    {
      name: 'write_file',
      description: `Create a UTF-8 file, or replace an existing file intentionally. Returns character/line counts.

WHEN TO USE: creating a new file, or deliberately replacing a whole file.
WHEN NOT TO USE: small edits to existing files (edit_file); fixing an error in a file you wrote (read, then edit_file).
DO NOT USE FOR: small edits, repeated identical rewrites, or recreating files you already wrote.

USAGE: path relative to root; content is complete final content. Fails without writing if the file already has exactly this content. After a failed build/test, read and use edit_file.
EXAMPLES:
- write_file({"path":"notes.txt","content":"hello\\n"})
- write_file({"path":"src/main.ts","content":"export const ok = true;\\n"})`,
      schema: writeFileSchema,
      example: 'write_file({"path":"hello.ts","content":"console.log(\'hello\')\\n"})',
      needsPermission: () => true,
      preview: previewWrite,
      run: async (args: z.infer<typeof writeFileSchema>): Promise<ToolOutcome> => {
        try {
          const safe = await resolveInsideProject(root, args.path);
          if (!safe.ok) return { ok: false, output: safe.output };

          let existing: string | null = null;
          try {
            existing = await fs.readFile(safe.target, 'utf8');
          } catch {
            existing = null;
          }
          if (existing === args.content) {
            return fail(
              `File "${args.path}" already has exactly this content; nothing was written. Use read_file to inspect it and edit_file to make changes.`,
            );
          }

          await fs.mkdir(path.dirname(safe.target), { recursive: true });
          await fs.writeFile(safe.target, args.content, 'utf8');
          readFiles.add(safe.target);
          const lineCount = args.content === '' ? 0 : args.content.replace(/\n$/, '').split('\n').length;
          return ok(`Wrote ${args.content.length} characters to ${args.path} (${lineCount} lines).`);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'EISDIR') return fail(`Cannot write "${args.path}": path is a directory`);
          return fail(`Could not write "${args.path}": ${errorMessage(error)}`);
        }
      },
    },
    {
      name: 'edit_file',
      description: `Replace one exact piece of text in an existing UTF-8 file. Returns confirmation or an exact-match error.

WHEN TO USE: fixing build/test errors, small changes to existing files, updating text you have read or just wrote.
WHEN NOT TO USE: creating files (write_file); intentional full rewrites (write_file).
DO NOT USE FOR: blind rewrites, editing before reading, or guessing content.

USAGE: path relative to root. Read or create the file first; old must match exactly once (whitespace included) and new replaces it. Read again if changed elsewhere.
EXAMPLES:
- edit_file({"path":"src/main.ts","old":"const port = 3000;","new":"const port = 8080;"})
- edit_file({"path":"cmd/main.go","old":"import \\"fmt\\"","new":"import (\\n\\t\\"fmt\\"\\n)"})`,
      schema: editFileSchema,
      example:
        'edit_file({"path":"hello.ts","old":"console.log(\'hello\')","new":"console.log(\'hello\', name)"})',
      needsPermission: () => true,
      preview: previewEdit,
      precheck: async (args: z.infer<typeof editFileSchema>): Promise<ToolOutcome | null> => {
        const safe = await resolveInsideProject(root, args.path);
        if (!safe.ok) return { ok: false, output: safe.output };
        try {
          const stat = await fs.stat(safe.target);
          if (!stat.isFile()) return null;
        } catch {
          return null;
        }
        if (!readFiles.has(safe.target)) {
          return fail(`Read "${args.path}" with read_file before editing it.`);
        }
        return null;
      },
      run: async (args: z.infer<typeof editFileSchema>): Promise<ToolOutcome> => {
        try {
          const safe = await resolveInsideProject(root, args.path);
          if (!safe.ok) return { ok: false, output: safe.output };

          let content: string;
          try {
            content = await fs.readFile(safe.target, 'utf8');
          } catch (error) {
            const code = errorCode(error);
            if (code === 'ENOENT') return fail(await missingFileOutput(root, args.path));
            if (code === 'EISDIR') return fail(`Not a file: ${args.path}`);
            throw error;
          }

          if (!readFiles.has(safe.target)) {
            return fail(`Read "${args.path}" with read_file before editing it.`);
          }

          const count = countOccurrences(content, args.old);
          if (count === 0) {
            return fail(
              `old text was not found in ${args.path}. Read the file again with read_file, then retry with an exact match.`,
            );
          }
          if (count > 1) {
            return fail(
              `old text matched ${count} times in ${args.path}; it must match exactly once. Read the file again with read_file and include more surrounding text.`,
            );
          }

          const index = content.indexOf(args.old);
          const updated = content.slice(0, index) + args.new + content.slice(index + args.old.length);
          await fs.writeFile(safe.target, updated, 'utf8');
          readFiles.add(safe.target);
          return ok(`Edited ${args.path} (replaced 1 match).`);
        } catch (error) {
          return fail(`Could not edit "${args.path}": ${errorMessage(error)}`);
        }
      },
    },
    {
      name: 'delete_path',
      description: `Permanently delete a file or directory tree from the project. Returns confirmation.

WHEN TO USE: removing files/folders requested by the user or obsolete files you created.
WHEN NOT TO USE: undoing a mistake in a file (edit_file/write_file).
DO NOT USE FOR: project root, paths outside project, or unrelated files.

USAGE: path relative to root; directories are deleted recursively and cannot be recovered.
EXAMPLES:
- delete_path({"path":"hello.ts"})
- delete_path({"path":"tmp"})`,
      schema: deletePathSchema,
      example: 'delete_path({"path":"old-folder"})',
      needsPermission: () => true,
      preview: previewDelete,
      run: async (args: z.infer<typeof deletePathSchema>): Promise<ToolOutcome> => {
        try {
          const safe = await resolveInsideProject(root, args.path);
          if (!safe.ok) return { ok: false, output: safe.output };

          const rootReal = await ensureRoot(root);
          const candidate = path.resolve(rootReal, args.path);
          if (candidate === rootReal || safe.target === rootReal) {
            return fail('Refusing to delete the project root.');
          }
          if (!isInside(rootReal, candidate)) {
            return fail(`Access denied: path is outside the project: ${args.path}`);
          }

          let stat;
          try {
            stat = await fs.lstat(candidate);
          } catch (error) {
            if (errorCode(error) === 'ENOENT') return fail(`Path not found: ${args.path}`);
            throw error;
          }

          // Delete the project entry itself (so an internal symlink is unlinked
          // rather than deleting its target); resolveInsideProject above already
          // rejected symlinks that escape the project.
          await fs.rm(candidate, { recursive: true, force: false });
          return ok(
            stat.isDirectory()
              ? `Deleted directory ${args.path} and its contents.`
              : `Deleted ${args.path}.`,
          );
        } catch (error) {
          const code = errorCode(error);
          if (code === 'ENOENT') return fail(`Path not found: ${args.path}`);
          return fail(`Could not delete "${args.path}": ${errorMessage(error)}`);
        }
      },
    },
    {
      name: 'shell',
      description: `Run a shell command in the project root. Returns status, exit_code, shell_id, and output; long commands may return status "running".

WHEN TO USE: tests, builds, linters, git, scripts, installs when needed.
WHEN NOT TO USE: reading known files (read_file), listing folders (list_dir), editing files (edit_file/write_file).
DO NOT USE FOR: manual backgrounding with &, nohup, disown, or setsid; bypassing permissions; actions covered by file tools.

USAGE: starts in project root; yield_ms defaults 10s. If still running, use shell_output to read more or shell_stop to stop. For servers pass ready: {port}; ready.timeout_ms defaults 30s and yield_ms is ignored. Long output is capped to the last 5,000 chars. Never claim success unless the result shows it.
EXAMPLES:
- shell({"command":"npm test"})
- shell({"command":"go build ./..."})
- shell({"command":"npm run dev","ready":{"port":3000}})`,
      schema: shellSchema,
      example: 'shell({"command":"npm test"})',
      needsPermission: () => true,
      preview: (args) => previewShell(root, args),
      run: async (
        args: z.infer<typeof shellSchema>,
        context?: ToolRunContext,
      ): Promise<ToolOutcome> => {
        const signal = context?.signal;
        if (signal?.aborted) return fail('Command canceled.');

        if (rejectsManualBackgrounding(args.command)) {
          return fail(MANUAL_BACKGROUND_ERROR);
        }

        const ready = args.ready;
        if (ready && (ready.port === undefined) === (ready.match === undefined)) {
          return fail(READY_VALIDATION_ERROR);
        }

        let shell: ManagedShell;
        try {
          shell = shellManager.start({
            command: args.command,
            cwd: root,
            ...(context?.sessionId ? { sessionId: context.sessionId } : {}),
            ...(context?.callId ? { callId: context.callId } : {}),
          });
        } catch (error) {
          return fail(`Could not start shell: ${errorMessage(error)}`);
        }

        const startedAtMs = Date.now();
        const yieldMs = args.yield_ms ?? SHELL_DEFAULT_YIELD_MS;
        const readyTimeoutMs = ready?.timeout_ms ?? READY_DEFAULT_TIMEOUT_MS;

        return await new Promise<ToolOutcome>((resolve) => {
          let settled = false;
          let cancelled = false;
          let idleTimer: NodeJS.Timeout | undefined;
          let yieldTimer: NodeJS.Timeout | undefined;
          let readyTimer: NodeJS.Timeout | undefined;
          let portTimer: NodeJS.Timeout | undefined;
          let unsubscribeOutput: () => void = () => {};

          const cleanup = () => {
            cancelled = true;
            if (idleTimer) clearTimeout(idleTimer);
            if (yieldTimer) clearTimeout(yieldTimer);
            if (readyTimer) clearTimeout(readyTimer);
            if (portTimer) clearTimeout(portTimer);
            unsubscribeOutput();
            signal?.removeEventListener('abort', onAbort);
          };

          const finish = (outcome: ToolOutcome) => {
            if (settled) return;
            settled = true;
            cleanup();
            outputCursors.set(shell.id, shell.totalChars);
            resolve(outcome);
          };

          const yieldRunning = (note: string) => {
            if (settled) return;
            if (shell.processExited || shell.currentStatus !== 'running') return;
            shell.markDetached();
            finish(
              ok(
                formatShellResult({
                  status: 'running',
                  shellId: shell.id,
                  note,
                  output: shell.modelOutput(),
                }),
              ),
            );
          };

          const readyMet = () => {
            if (settled) return;
            if (shell.processExited || shell.currentStatus !== 'running') return;
            shell.markDetached();
            finish(
              ok(
                formatShellResult({
                  status: 'ready',
                  shellId: shell.id,
                  output: shell.modelOutput(),
                }),
              ),
            );
          };

          const exitedOutcome = (): ToolOutcome => {
            const info = shell.info();
            const output = shell.modelOutput();
            const reason = shell.currentStopReason;

            if (reason === 'abort') {
              return fail(
                formatShellResult({
                  status: 'stopped',
                  exitCode: info.exitCode,
                  note: 'canceled',
                  output,
                }),
              );
            }
            if (reason === 'timeout') {
              return fail(
                formatShellResult({
                  status: 'stopped',
                  exitCode: info.exitCode,
                  note: 'stopped after maximum lifetime',
                  output,
                }),
              );
            }
            if (reason === 'manual' || reason === 'shutdown') {
              return fail(
                formatShellResult({
                  status: 'stopped',
                  exitCode: info.exitCode,
                  note: 'stopped',
                  output,
                }),
              );
            }

            const notes: string[] = [];
            if (ready) notes.push('exited before ready');
            if (shell.leftoverNote) notes.push(shell.leftoverNote);
            return {
              ok: info.exitCode === 0 && !ready,
              output: formatShellResult({
                status: 'exited',
                exitCode: info.exitCode,
                ...(notes.length > 0 ? { note: notes.join('; ') } : {}),
                output,
              }),
            };
          };

          const scheduleIdle = () => {
            if (ready || settled) return;
            const now = Date.now();
            const deadline = Math.max(now + IDLE_RETURN_MS, startedAtMs + IDLE_MIN_WAIT_MS);
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
              idleTimer = undefined;
              yieldRunning('still running');
            }, Math.max(0, deadline - now));
          };

          const onAbort = () => {
            if (settled || shell.processExited) return;
            if (shell.currentDetached) return;
            shell.kill('abort');
          };
          signal?.addEventListener('abort', onAbort, { once: true });
          if (signal?.aborted) onAbort();

          unsubscribeOutput = shell.onOutput(() => {
            if (settled) return;
            if (ready) {
              if (ready.match !== undefined && shell.currentOutput.includes(ready.match)) {
                readyMet();
              }
              return;
            }
            scheduleIdle();
          });

          if (ready) {
            readyTimer = setTimeout(() => {
              readyTimer = undefined;
              if (settled || shell.processExited) return;
              yieldRunning(
                `not ready after ${formatSeconds(readyTimeoutMs)}; use shell_output to check logs or shell_stop to end it`,
              );
            }, readyTimeoutMs);

            if (ready.port !== undefined) {
              const port = ready.port;
              const poll = async () => {
                if (settled || cancelled || shell.processExited) return;
                const up = await isPortReady(port);
                if (settled || cancelled || shell.processExited) return;
                if (up) {
                  readyMet();
                  return;
                }
                portTimer = setTimeout(() => {
                  void poll();
                }, 100);
              };
              void poll();
            }

            if (ready.match !== undefined && shell.currentOutput.includes(ready.match)) {
              readyMet();
            }
          } else {
            yieldTimer = setTimeout(() => {
              yieldTimer = undefined;
              yieldRunning('still running');
            }, yieldMs);
          }

          void shell.waitForExit().then(() => {
            if (settled) return;
            finish(exitedOutcome());
          });
        });
      },
    },
    {
      name: 'shell_output',
      description: `Read unseen output from a shell started with shell. wait_ms waits up to 30000ms for output or exit.

WHEN TO USE: checking logs/progress of a running shell, or reading more after a "running" result.
WHEN NOT TO USE: starting a command (shell) or stopping one (shell_stop).
DO NOT USE FOR: reading files (read_file) or new commands.

USAGE: id is the shell_id from shell; only unseen output is returned. wait_ms max 30000.
EXAMPLES:
- shell_output({"id":"sh_1a2b3c4d"})
- shell_output({"id":"sh_1a2b3c4d","wait_ms":5000})`,
      schema: shellOutputSchema,
      example: 'shell_output({"id":"sh_1a2b3c4d"})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof shellOutputSchema>, context?: ToolRunContext) => {
        const shell = findVisibleShell(args.id, context?.sessionId);
        if (!shell) return fail(shellNotFound(args.id, context?.sessionId));

        const cursor = outputCursors.get(shell.id) ?? 0;
        const waitMs = args.wait_ms ?? 0;
        if (waitMs > 0 && shell.currentStatus === 'running' && shell.totalChars <= cursor) {
          await shell.waitForOutput(cursor, waitMs);
        }

        const read = shell.readOutput(cursor);
        outputCursors.set(shell.id, read.cursor);
        const info = shell.info();
        return ok(
          formatShellState({
            status: info.status,
            exitCode: info.exitCode,
            output: formatModelOutput(read.text, 0),
            ...(read.droppedBefore > 0
              ? { note: `${read.droppedBefore} earlier characters were dropped` }
              : {}),
          }),
        );
      },
    },
    {
      name: 'shell_stop',
      description: `Stop a shell started with shell and return final status/output.

WHEN TO USE: ending a dev server or long command you no longer need.
WHEN NOT TO USE: reading a shell that should keep running (shell_output).
DO NOT USE FOR: processes you did not start with this tool.

USAGE: id is the shell_id from shell; process is stopped and final recent output returned.
EXAMPLES:
- shell_stop({"id":"sh_1a2b3c4d"})`,
      schema: shellStopSchema,
      example: 'shell_stop({"id":"sh_1a2b3c4d"})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof shellStopSchema>, context?: ToolRunContext) => {
        const shell = findVisibleShell(args.id, context?.sessionId);
        if (!shell) return fail(shellNotFound(args.id, context?.sessionId));
        if (shell.currentStatus === 'running') {
          shell.kill('manual');
          await waitForShellExit(shell, SHELL_STOP_WAIT_MS);
        }

        const info = shell.info();
        const output = shell.tailOutput(SHELL_OUTPUT_TAIL_CHARS).replace(/\r?\n$/, '');
        const lines = [`status: ${formatModelStatus(info.status)}`];
        if (info.exitCode !== null) lines.push(`exit_code: ${info.exitCode}`);
        lines.push(`shell_id: ${info.id}`);
        lines.push('output:');
        lines.push(output || '(no output)');
        return { ok: info.status !== 'running', output: lines.join('\n') };
      },
    },
  ];

  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  function register(tool: ToolDef): void {
    const existingIndex = tools.findIndex((item) => item.name === tool.name);
    if (existingIndex >= 0) tools[existingIndex] = tool;
    else tools.push(tool);
    byName.set(tool.name, tool);
  }

  function unregister(name: string): boolean {
    const existingIndex = tools.findIndex((item) => item.name === name);
    if (existingIndex >= 0) tools.splice(existingIndex, 1);
    return byName.delete(name) || existingIndex >= 0;
  }

  function validate(name: string, rawArgs: unknown): ValidationResult {
    const tool = byName.get(name);
    if (!tool) {
      return {
        ok: false,
        output: `Unknown tool "${name}". Available tools: ${tools.map((t) => t.name).join(', ')}.`,
      };
    }

    let candidate = rawArgs === undefined ? {} : rawArgs;
    if (typeof candidate === 'string') {
      try {
        candidate = JSON.parse(candidate);
      } catch {
        // Leave the raw string in place so Zod reports a readable error.
      }
    }

    const parsed = tool.schema.safeParse(candidate);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => {
          const where = issue.path.map(String).join('.');
          return where ? `${where}: ${issue.message}` : issue.message;
        })
        .join('; ');
      return {
        ok: false,
        output: `Invalid arguments for ${tool.name}: ${details}. Example: ${tool.example}`,
      };
    }

    return { ok: true, tool, args: parsed.data };
  }

  async function runValidated(
    tool: ToolDef,
    args: any,
    context?: ToolRunContext,
  ): Promise<ToolOutcome> {
    try {
      return await tool.run(args, context);
    } catch (error) {
      return fail(`${tool.name} failed: ${errorMessage(error)}`);
    }
  }

  return {
    list: () => [...tools],
    names: () => tools.map((tool) => tool.name),
    get: (name) => byName.get(name),
    entries: () => tools.map((tool) => [tool.name, tool] as [string, ToolDef]),
    register,
    unregister,
    validate,
    runValidated,
    execute: async (name, rawArgs, context) => {
      const result = validate(name, rawArgs);
      if (!result.ok) return fail(result.output);
      if (result.tool.precheck) {
        try {
          const prechecked = await result.tool.precheck(result.args);
          if (prechecked) return prechecked;
        } catch (error) {
          return fail(`${result.tool.name} failed: ${errorMessage(error)}`);
        }
      }
      return runValidated(result.tool, result.args, context);
    },
    toOllamaTools: () =>
      tools.map((tool) => {
        const json = tool.jsonSchema
          ? (structuredClone(tool.jsonSchema) as Record<string, unknown>)
          : (z.toJSONSchema(tool.schema, { io: 'input' }) as Record<string, unknown>);
        delete json.$schema;
        return {
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: json as OllamaTool['function']['parameters'],
          },
        };
      }),
  };
}
