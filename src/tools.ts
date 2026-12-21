import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import type { Tool as OllamaTool } from 'ollama';
import {
  SHELL_DEFAULT_TIMEOUT_MS,
  SHELL_MAX_TIMEOUT_MS,
  SHELL_OUTPUT_LIMIT,
  SHELL_SERVER_READY_SETTLE_MS,
  SHELL_SERVER_START_TIMEOUT_MS,
  ShellManager,
  isLikelyLongRunningCommand,
  looksLikeServerReady,
  type ManagedShell,
} from './shells.js';

export {
  SHELL_DEFAULT_TIMEOUT_MS,
  SHELL_MAX_TIMEOUT_MS,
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
}

export interface ToolDef<Args = any> {
  name: string;
  description: string;
  schema: z.ZodType<Args>;
  /** A valid call shown to the model when argument validation fails. */
  example: string;
  needsPermission(args: Args): boolean;
  preview(args: Args): string;
  run(args: Args, context?: ToolRunContext): Promise<ToolOutcome>;
}

export type ValidationResult =
  | { ok: true; tool: ToolDef; args: any }
  | { ok: false; output: string };

export const READ_LIMIT = 20_000;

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

function previewShell(args: { command: string; timeout_ms?: number }): string {
  const lines = ['Run shell command', `$ ${args.command}`];
  if (args.timeout_ms !== undefined) {
    lines.push(`Timeout: ${Math.round(args.timeout_ms / 1000)}s`);
  }
  return lines.join('\n');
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

export interface ToolRegistry {
  list(): ToolDef[];
  names(): string[];
  get(name: string): ToolDef | undefined;
  validate(name: string, rawArgs: unknown): ValidationResult;
  execute(name: string, rawArgs: unknown, context?: ToolRunContext): Promise<ToolOutcome>;
  runValidated(tool: ToolDef, args: any, context?: ToolRunContext): Promise<ToolOutcome>;
  toOllamaTools(): OllamaTool[];
}

export interface ToolRegistryOptions {
  /** Shared shell process manager; a private one is created when omitted. */
  shells?: ShellManager;
}

export function createToolRegistry(
  projectRoot: string,
  options: ToolRegistryOptions = {},
): ToolRegistry {
  const root = path.resolve(projectRoot);
  const shellManager = options.shells ?? new ShellManager();

  const relativePath = (description: string) =>
    z
      .string()
      .min(1)
      .describe(
        `${description} Relative to the project root, e.g. "src/index.ts".`,
      );

  const listDirSchema = z.object({
    path: relativePath('Directory to list.').default('.'),
  });

  const readFileSchema = z.object({
    path: relativePath('File to read.'),
  });

  const writeFileSchema = z.object({
    path: relativePath('File to write.'),
    content: z.string().describe('Complete file content.'),
  });

  const editFileSchema = z.object({
    path: relativePath('File to edit.'),
    old: z.string().min(1).describe('Exact text to replace; must occur once in the file.'),
    new: z.string().describe('Replacement text.'),
  });

  const deletePathSchema = z.object({
    path: relativePath('File or directory to delete.'),
  });

  const shellSchema = z.object({
    command: z
      .string()
      .min(1)
      .describe('Shell command to run in the project root, e.g. "npm test".'),
    timeout_ms: z
      .number()
      .int()
      .min(100)
      .max(SHELL_MAX_TIMEOUT_MS)
      .optional()
      .describe('Optional timeout in milliseconds (default 120000, max 600000).'),
  });

  const shellOutputSchema = z.object({
    id: z
      .string()
      .min(1)
      .optional()
      .describe('Shell id returned when a background command started, e.g. "sh_1a2b3c4d".'),
  });

  const shellStopSchema = z.object({
    id: z
      .string()
      .min(1)
      .describe('Shell id returned when a background command started, e.g. "sh_1a2b3c4d".'),
  });

  const canSeeShell = (shell: ManagedShell, sessionId?: string): boolean =>
    !shell.sessionId || !sessionId || shell.sessionId === sessionId;

  const findVisibleShell = (id: string, sessionId?: string): ManagedShell | undefined => {
    const shell = shellManager.get(id);
    if (!shell || !canSeeShell(shell, sessionId)) return undefined;
    return shell;
  };

  const tools: ToolDef[] = [
    {
      name: 'list_dir',
      description:
        'List files and folders in a project directory. Paths are relative to the current project; use "." for the root.',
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
          return ok(names.join('\n'));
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
      description:
        'Read a UTF-8 text file in the current project. Use a path like "src/index.ts". Output is truncated to 20,000 characters.',
      schema: readFileSchema,
      example: 'read_file({"path":"hello.ts"})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof readFileSchema>): Promise<ToolOutcome> => {
        try {
          const safe = await resolveInsideProject(root, args.path);
          if (!safe.ok) return { ok: false, output: safe.output };

          const content = await fs.readFile(safe.target, 'utf8');
          if (content.length <= READ_LIMIT) return ok(content);

          const notice = `\n...[truncated at ${READ_LIMIT} characters]`;
          return ok(content.slice(0, READ_LIMIT - notice.length) + notice);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'ENOENT') return fail(`File not found: ${args.path}`);
          if (code === 'EISDIR') return fail(`Not a file: ${args.path}`);
          return fail(`Could not read "${args.path}": ${errorMessage(error)}`);
        }
      },
    },
    {
      name: 'write_file',
      description:
        'Create or overwrite a UTF-8 text file in the current project. Use a path like "src/index.ts". Provide the complete file content.',
      schema: writeFileSchema,
      example: 'write_file({"path":"hello.ts","content":"console.log(\'hello\')\\n"})',
      needsPermission: () => true,
      preview: previewWrite,
      run: async (args: z.infer<typeof writeFileSchema>): Promise<ToolOutcome> => {
        try {
          const safe = await resolveInsideProject(root, args.path);
          if (!safe.ok) return { ok: false, output: safe.output };

          await fs.mkdir(path.dirname(safe.target), { recursive: true });
          await fs.writeFile(safe.target, args.content, 'utf8');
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
      description:
        'Replace an exact piece of text in a file in the current project. Use a path like "src/index.ts". old must match exactly once; read the file before editing.',
      schema: editFileSchema,
      example:
        'edit_file({"path":"hello.ts","old":"console.log(\'hello\')","new":"console.log(\'hello\', name)"})',
      needsPermission: () => true,
      preview: previewEdit,
      run: async (args: z.infer<typeof editFileSchema>): Promise<ToolOutcome> => {
        try {
          const safe = await resolveInsideProject(root, args.path);
          if (!safe.ok) return { ok: false, output: safe.output };

          let content: string;
          try {
            content = await fs.readFile(safe.target, 'utf8');
          } catch (error) {
            const code = errorCode(error);
            if (code === 'ENOENT') return fail(`File not found: ${args.path}`);
            if (code === 'EISDIR') return fail(`Not a file: ${args.path}`);
            throw error;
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
          return ok(`Edited ${args.path} (replaced 1 match).`);
        } catch (error) {
          return fail(`Could not edit "${args.path}": ${errorMessage(error)}`);
        }
      },
    },
    {
      name: 'delete_path',
      description:
        'Permanently delete a file or a directory and everything inside it from the current project. Use a relative path like "old-folder" or "hello.ts".',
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
      description:
        'Run a shell command with the project root as the working directory. Useful for tests, builds, git, and inspecting command output. Commands require user permission and can access files outside the project. Long-running server commands (for example "npm run dev") keep running in the background: the result returns their initial output and a shell id for shell_output and shell_stop.',
      schema: shellSchema,
      example: 'shell({"command":"npm test"})',
      needsPermission: () => true,
      preview: previewShell,
      run: async (
        args: z.infer<typeof shellSchema>,
        context?: ToolRunContext,
      ): Promise<ToolOutcome> => {
        const signal = context?.signal;
        if (signal?.aborted) return fail('Command canceled.');

        const timeoutMs = args.timeout_ms ?? SHELL_DEFAULT_TIMEOUT_MS;
        const longRunning = isLikelyLongRunningCommand(args.command);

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

        return await new Promise<ToolOutcome>((resolve) => {
          let settled = false;
          let timeoutTimer: NodeJS.Timeout | undefined;
          let readyTimer: NodeJS.Timeout | undefined;
          let startTimer: NodeJS.Timeout | undefined;
          let unsubscribeOutput: () => void = () => {};

          const cleanup = () => {
            if (timeoutTimer) clearTimeout(timeoutTimer);
            if (readyTimer) clearTimeout(readyTimer);
            if (startTimer) clearTimeout(startTimer);
            unsubscribeOutput();
            signal?.removeEventListener('abort', onAbort);
          };

          const finish = (outcome: ToolOutcome) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(outcome);
          };

          const background = () => {
            if (settled || shell.currentStatus !== 'running') return;
            shell.markBackground();
            const details = shell.formattedOutput();
            const lines = [
              `Command is still running in the background (shell ${shell.id}).`,
            ];
            if (details) lines.push(details);
            lines.push(
              'Do not wait for it to exit. The user can inspect or stop it from the Shell indicator in the UI, or you can stop it with shell_stop.',
            );
            finish(ok(lines.join('\n')));
          };

          const scheduleBackground = () => {
            if (settled || readyTimer || shell.currentStatus !== 'running') return;
            readyTimer = setTimeout(() => {
              background();
            }, SHELL_SERVER_READY_SETTLE_MS);
          };

          const onAbort = () => {
            if (settled) return;
            shell.kill('abort');
          };
          signal?.addEventListener('abort', onAbort, { once: true });

          unsubscribeOutput = shell.onOutput(() => {
            if (settled) return;
            if (shell.currentStatus === 'running' && looksLikeServerReady(shell.currentOutput)) {
              scheduleBackground();
            }
          });

          if (longRunning) {
            startTimer = setTimeout(() => {
              background();
            }, Math.min(SHELL_SERVER_START_TIMEOUT_MS, timeoutMs));
          }

          timeoutTimer = setTimeout(() => {
            if (settled) return;
            shell.kill('timeout');
          }, timeoutMs);

          // A server command may have printed a ready banner before we subscribed.
          if (looksLikeServerReady(shell.currentOutput)) {
            scheduleBackground();
          }

          void shell.waitForExit().then(() => {
            if (settled) return;
            const details = shell.formattedOutput();
            const withDetails = (prefix: string) => (details ? `${prefix}\n${details}` : prefix);

            if (shell.currentStopReason === 'abort') {
              finish(fail(withDetails('Command canceled.')));
              return;
            }
            if (shell.currentStopReason === 'timeout') {
              finish(fail(withDetails(`Command timed out after ${timeoutMs}ms.`)));
              return;
            }
            if (shell.currentStopReason === 'manual') {
              finish(fail(withDetails('Command stopped.')));
              return;
            }

            const info = shell.info();
            if (info.exitCode === 0) {
              finish(ok(details || 'Command exited with code 0.'));
              return;
            }
            const status =
              info.exitCode !== null
                ? `Command exited with code ${info.exitCode}.`
                : info.exitSignal
                  ? `Command terminated by signal ${info.exitSignal}.`
                  : 'Command failed to start.';
            finish(fail(withDetails(status)));
          });
        });
      },
    },
    {
      name: 'shell_output',
      description:
        'Read the output and status of a background shell started by the shell tool. Omit id to list running shells.',
      schema: shellOutputSchema,
      example: 'shell_output({"id":"sh_1a2b3c4d"})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof shellOutputSchema>, context?: ToolRunContext) => {
        if (!args.id) {
          const shells = shellManager
            .list(context?.sessionId)
            .filter(
              (shell) =>
                !context?.sessionId ||
                !shell.sessionId ||
                shell.sessionId === context.sessionId,
            );
          if (shells.length === 0) return ok('No shells have been started.');
          return ok(
            shells
              .map(
                (shell) =>
                  `${shell.id} [${shell.status}] ${shell.command} (started ${shell.startedAt})`,
              )
              .join('\n'),
          );
        }

        const shell = findVisibleShell(args.id, context?.sessionId);
        if (!shell) return fail(`Shell not found: ${args.id}`);

        const info = shell.info();
        const header = `${info.id} [${info.status}] ${info.command}`;
        return ok(info.output ? `${header}\n${info.output}` : `${header}\n(no output yet)`);
      },
    },
    {
      name: 'shell_stop',
      description: 'Stop a background shell started by the shell tool.',
      schema: shellStopSchema,
      example: 'shell_stop({"id":"sh_1a2b3c4d"})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args: z.infer<typeof shellStopSchema>, context?: ToolRunContext) => {
        const shell = findVisibleShell(args.id, context?.sessionId);
        if (!shell) return fail(`Shell not found: ${args.id}`);
        if (shell.currentStatus !== 'running') {
          return ok(`Shell ${args.id} is already ${shell.currentStatus}.`);
        }
        shell.kill('manual');
        await shell.waitForExit();
        return ok(`Stopped shell ${args.id} (${shell.command}).`);
      },
    },
  ];

  const byName = new Map(tools.map((tool) => [tool.name, tool]));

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
    validate,
    runValidated,
    execute: async (name, rawArgs, context) => {
      const result = validate(name, rawArgs);
      if (!result.ok) return fail(result.output);
      return runValidated(result.tool, result.args, context);
    },
    toOllamaTools: () =>
      tools.map((tool) => {
        const json = z.toJSONSchema(tool.schema, { io: 'input' }) as Record<string, unknown>;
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
