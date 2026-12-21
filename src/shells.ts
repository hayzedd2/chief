import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

/** Maximum characters kept from a shell command's combined output. */
export const SHELL_OUTPUT_LIMIT = 30_000;
/** Default foreground timeout for shell commands. */
export const SHELL_DEFAULT_TIMEOUT_MS = 120_000;
/** Hard upper bound accepted from the model for shell timeouts. */
export const SHELL_MAX_TIMEOUT_MS = 600_000;
/** How long to wait for a likely server command to print a ready message. */
export const SHELL_SERVER_START_TIMEOUT_MS = 12_000;
/** Small grace period after readiness output so the server can finish logging. */
export const SHELL_SERVER_READY_SETTLE_MS = 250;
/** How long finished shells stay visible to the UI for status notices. */
export const SHELL_FINISHED_RETENTION_MS = 120_000;

export type ShellStatus = 'running' | 'finished' | 'failed' | 'stopped';
export type ShellStopReason = 'manual' | 'timeout' | 'abort' | 'shutdown';

export interface ShellInfo {
  id: string;
  command: string;
  pid: number | null;
  startedAt: string;
  endedAt: string | null;
  status: ShellStatus;
  exitCode: number | null;
  exitSignal: string | null;
  background: boolean;
  sessionId?: string;
  callId?: string;
  stopReason?: ShellStopReason;
  output: string;
}

export interface ShellExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface ShellStartOptions {
  command: string;
  cwd: string;
  sessionId?: string;
  callId?: string;
}

const LONG_RUNNING_COMMANDS: RegExp[] = [
  /(?:^|[;&|]\s*)(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview)(?:\s|$)/i,
  /(?:^|[;&|]\s*)(?:npx\s+)?(?:vite|next\s+dev|nuxt\s+dev|astro\s+dev|remix\s+vite:dev|ng\s+serve|svelte-kit\s+dev)(?:\s|$)/i,
  /(?:^|[;&|]\s*)(?:python3?|py)\s+-m\s+http\.server\b/i,
  /(?:^|[;&|]\s*)(?:python3?|py)\s+manage\.py\s+runserver\b/i,
  /(?:^|[;&|]\s*)(?:flask\s+run|uvicorn|gunicorn|fastapi\s+dev|rails\s+(?:server|s)|php\s+-S|hugo\s+server|jekyll\s+serve|tail\s+-f|docker(?:-compose|\s+compose)\s+up)(?:\s|$)/i,
  /--watch\b/i,
];

const SERVER_READY_PATTERNS: RegExp[] = [
  /\bLocal:\s+https?:\/\//i,
  /\bNetwork:\s+https?:\/\//i,
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?/i,
  /\b(?:listening|running|serving|started|ready)\b[^\n]{0,48}\b(?:on|at)\b[^\n]{0,48}(?:https?:\/\/|localhost|port\s*\d+|\d{2,5})/i,
  /\bServing HTTP on\b/i,
  /\bUvicorn running on\b/i,
  /\bcompiled successfully\b/i,
  /\bwatching for file changes\b/i,
];

/** True when a command is commonly a server/watch process that should not block. */
export function isLikelyLongRunningCommand(command: string): boolean {
  return LONG_RUNNING_COMMANDS.some((pattern) => pattern.test(command));
}

/** True when command output looks like a server has started and is ready. */
export function looksLikeServerReady(output: string): boolean {
  return SERVER_READY_PATTERNS.some((pattern) => pattern.test(output));
}

function killProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') {
      child.kill('SIGTERM');
    } else {
      process.kill(-pid, 'SIGTERM');
    }
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // The process may already have exited.
    }
  }
  const timer = setTimeout(() => {
    if (child.exitCode !== null) return;
    try {
      if (process.platform === 'win32') child.kill('SIGKILL');
      else process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // The process may already have exited.
      }
    }
  }, 1000);
  timer.unref?.();
}

/** A single spawned shell command, whether foreground or backgrounded. */
export class ManagedShell {
  readonly id: string;
  readonly command: string;
  readonly startedAt: string;
  readonly sessionId?: string;
  readonly callId?: string;

  private readonly child: ChildProcess;
  private readonly outputListeners = new Set<() => void>();
  private readonly exitPromise: Promise<ShellExit>;
  private output = '';
  private truncated = false;
  private status: ShellStatus = 'running';
  private endedAt: string | null = null;
  private exitCode: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;
  private stopReason: ShellStopReason | undefined;
  private background = false;
  private settled = false;

  constructor(options: ShellStartOptions) {
    this.id = `sh_${randomUUID().slice(0, 8)}`;
    this.command = options.command;
    this.startedAt = new Date().toISOString();
    this.sessionId = options.sessionId;
    this.callId = options.callId;

    const isWindows = process.platform === 'win32';
    const executable = isWindows ? 'cmd.exe' : '/bin/sh';
    const shellArgs = isWindows ? ['/d', '/s', '/c', options.command] : ['-c', options.command];

    this.child = spawn(executable, shellArgs, {
      cwd: options.cwd,
      env: { ...process.env, TERM: process.env.TERM || 'dumb', PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWindows,
    });

    this.child.stdout?.setEncoding('utf8');
    this.child.stderr?.setEncoding('utf8');
    this.child.stdout?.on('data', (chunk: string) => this.append(chunk));
    this.child.stderr?.on('data', (chunk: string) => this.append(chunk));

    this.exitPromise = new Promise<ShellExit>((resolve) => {
      const settle = (code: number | null, signal: NodeJS.Signals | null) => {
        if (this.settled) return;
        this.settled = true;
        this.exitCode = code;
        this.exitSignal = signal;
        this.endedAt = new Date().toISOString();
        if (this.stopReason) {
          this.status = 'stopped';
        } else if (code === 0) {
          this.status = 'finished';
        } else {
          this.status = 'failed';
        }
        this.outputListeners.clear();
        resolve({ code, signal });
      };

      this.child.once('error', (error) => {
        this.append(`Could not run command: ${error.message}\n`);
        settle(null, null);
      });
      this.child.once('close', (code, signal) => settle(code, signal));
    });
  }

  get currentStatus(): ShellStatus {
    return this.status;
  }

  get currentOutput(): string {
    return this.output;
  }

  get currentStopReason(): ShellStopReason | undefined {
    return this.stopReason;
  }

  /** Register a callback fired whenever new output arrives. */
  onOutput(listener: () => void): () => void {
    if (this.settled) return () => {};
    this.outputListeners.add(listener);
    return () => this.outputListeners.delete(listener);
  }

  waitForExit(): Promise<ShellExit> {
    return this.exitPromise;
  }

  markBackground(): void {
    this.background = true;
  }

  /** Stop the process group; the first reason wins. */
  kill(reason: ShellStopReason): void {
    if (this.status !== 'running') return;
    if (!this.stopReason) this.stopReason = reason;
    killProcessGroup(this.child);
  }

  /** Combined output with a truncation marker, matching tool result formatting. */
  formattedOutput(): string {
    const cleaned = this.output.replace(/\r?\n$/, '');
    const notice = this.truncated
      ? `${cleaned ? '\n' : ''}...[output truncated at ${SHELL_OUTPUT_LIMIT} characters]`
      : '';
    return `${cleaned}${notice}`;
  }

  info(): ShellInfo {
    return {
      id: this.id,
      command: this.command,
      pid: this.child.pid ?? null,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      status: this.status,
      exitCode: this.exitCode,
      exitSignal: this.exitSignal,
      background: this.background,
      ...(this.sessionId ? { sessionId: this.sessionId } : {}),
      ...(this.callId ? { callId: this.callId } : {}),
      ...(this.stopReason ? { stopReason: this.stopReason } : {}),
      output: this.formattedOutput(),
    };
  }

  private append(chunk: string): void {
    if (this.truncated) return;
    this.output += chunk;
    if (this.output.length > SHELL_OUTPUT_LIMIT) {
      this.output = this.output.slice(0, SHELL_OUTPUT_LIMIT);
      this.truncated = true;
    }
    for (const listener of this.outputListeners) listener();
  }
}

/** Tracks shell processes across agent runs so the UI can inspect and stop them. */
export class ShellManager {
  private readonly shells = new Map<string, ManagedShell>();
  private readonly cleanupTimers = new Map<string, NodeJS.Timeout>();

  start(options: ShellStartOptions): ManagedShell {
    const shell = new ManagedShell(options);
    this.shells.set(shell.id, shell);
    void shell.waitForExit().then(() => {
      const timer = setTimeout(() => {
        const current = this.shells.get(shell.id);
        if (current === shell && current.currentStatus !== 'running') {
          this.shells.delete(shell.id);
          this.cleanupTimers.delete(shell.id);
        }
      }, SHELL_FINISHED_RETENTION_MS);
      timer.unref?.();
      this.cleanupTimers.set(shell.id, timer);
    });
    return shell;
  }

  get(id: string): ManagedShell | undefined {
    return this.shells.get(id);
  }

  list(sessionId?: string): ShellInfo[] {
    return [...this.shells.values()]
      .filter((shell) => sessionId === undefined || shell.sessionId === sessionId)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .map((shell) => shell.info());
  }

  stop(id: string): boolean {
    const shell = this.shells.get(id);
    if (!shell || shell.currentStatus !== 'running') return false;
    shell.kill('manual');
    return true;
  }

  /** Stop every managed process, e.g. when the server shuts down. */
  dispose(): void {
    for (const timer of this.cleanupTimers.values()) clearTimeout(timer);
    this.cleanupTimers.clear();
    for (const shell of this.shells.values()) {
      if (shell.currentStatus === 'running') shell.kill('shutdown');
    }
    this.shells.clear();
  }
}
