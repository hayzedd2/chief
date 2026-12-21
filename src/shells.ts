import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

/** Maximum characters kept in memory for a shell's output ring buffer. */
export const SHELL_OUTPUT_BUFFER_LIMIT = 1_048_576;
/** Maximum characters returned to the model for a single shell result. */
export const SHELL_OUTPUT_LIMIT = 12_000;
/** Head portion kept when model-facing output is truncated. */
export const SHELL_OUTPUT_HEAD_CHARS = 2_000;
/** Tail portion kept when model-facing output is truncated. */
export const SHELL_OUTPUT_TAIL_CHARS = 10_000;
/** Maximum characters exposed in ShellInfo.output (API tail). */
export const SHELL_OUTPUT_INFO_TAIL_CHARS = 12_000;

/** Output idle time that returns control while a process keeps running. */
export const IDLE_RETURN_MS = 1_500;
/** Minimum total wait before an idle return can happen. */
export const IDLE_MIN_WAIT_MS = 1_000;

/** Default foreground yield for shell commands. */
export const SHELL_DEFAULT_YIELD_MS = 10_000;
/** Hard upper bound accepted from the model for yield_ms. */
export const SHELL_MAX_YIELD_MS = 120_000;
/** Default timeout for a ready check. */
export const READY_DEFAULT_TIMEOUT_MS = 30_000;
/** Hard upper bound accepted from the model for ready.timeout_ms. */
export const READY_MAX_TIMEOUT_MS = 120_000;

/** Maximum lifetime for a managed shell before it is auto-stopped. */
export const SHELL_MAX_LIFETIME_MS = 30 * 60_000;
/** Maximum running shells per session. */
export const SHELL_MAX_RUNNING_PER_SESSION = 3;
/** Maximum running shells globally. */
export const SHELL_MAX_RUNNING_GLOBAL = 5;
/** How long to wait for stdout/stderr to drain after process exit. */
export const SHELL_EXIT_DRAIN_MS = 200;
/** SIGTERM -> SIGKILL escalation for stops. */
export const SHELL_STOP_ESCALATION_MS = 3_000;
/** Maximum time shell_stop waits for the process to finish. */
export const SHELL_STOP_WAIT_MS = 5_000;
/** How long finished shells stay visible to the UI for status notices. */
export const SHELL_FINISHED_RETENTION_MS = 120_000;

// Old pattern-detection constants retained until step 4 removes the helper code.
/** @deprecated Use yield_ms / ready instead. */
export const SHELL_DEFAULT_TIMEOUT_MS = 120_000;
/** @deprecated Use yield_ms / ready instead. */
export const SHELL_MAX_TIMEOUT_MS = 600_000;
/** @deprecated Ready is now explicit. */
export const SHELL_SERVER_START_TIMEOUT_MS = 12_000;
/** @deprecated Ready is now explicit. */
export const SHELL_SERVER_READY_SETTLE_MS = 250;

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
  detached: boolean;
  sessionId?: string;
  callId?: string;
  stopReason?: ShellStopReason;
  output: string;
  totalChars: number;
  droppedChars: number;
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
  maxLifetimeMs?: number;
  bufferLimit?: number;
}

export interface ShellManagerOptions {
  maxLifetimeMs?: number;
  maxRunningPerSession?: number;
  maxRunningGlobal?: number;
  retentionMs?: number;
  bufferLimit?: number;
}

export interface OutputRead {
  text: string;
  cursor: number;
  /** Number of characters the reader missed because they were dropped. */
  droppedBefore: number;
  droppedChars: number;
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

/**
 * Bounded ring buffer of cleaned shell output.
 *
 * Keeps the last `limit` characters, tracks absolute character offsets, and
 * supports readers at arbitrary cursors. A cursor that points behind the kept
 * data is advanced to the oldest kept character with a dropped notice.
 */
export class OutputBuffer {
  readonly limit: number;
  private chunks: string[] = [];
  private length = 0;
  private total = 0;
  private dropped = 0;

  constructor(limit = SHELL_OUTPUT_BUFFER_LIMIT) {
    this.limit = Math.max(1, limit);
  }

  get totalChars(): number {
    return this.total;
  }

  get droppedChars(): number {
    return this.dropped;
  }

  get keptChars(): number {
    return this.length;
  }

  get isEmpty(): boolean {
    return this.length === 0;
  }

  append(text: string): void {
    if (text === '') return;
    this.total += text.length;

    if (text.length >= this.limit) {
      const excess = text.length - this.limit;
      this.dropped += this.length + excess;
      this.chunks = [text.slice(excess)];
      this.length = this.limit;
      return;
    }

    this.chunks.push(text);
    this.length += text.length;
    let excess = this.length - this.limit;
    if (excess <= 0) return;

    while (excess > 0 && this.chunks.length > 0) {
      const head = this.chunks[0]!;
      if (head.length <= excess) {
        this.chunks.shift();
        this.length -= head.length;
        this.dropped += head.length;
        excess -= head.length;
      } else {
        this.chunks[0] = head.slice(excess);
        this.length -= excess;
        this.dropped += excess;
        excess = 0;
      }
    }
  }

  toString(): string {
    return this.chunks.join('');
  }

  /** Return the last `maxChars` characters of the kept output. */
  tail(maxChars: number): string {
    if (maxChars <= 0) return '';
    const text = this.toString();
    if (text.length <= maxChars) return text;
    return text.slice(text.length - maxChars);
  }

  /**
   * Read from an absolute cursor through the end of the kept buffer.
   * Cursors pointing into dropped data are moved to the oldest kept character
   * and report how many characters were missed.
   */
  readFrom(cursor: number): OutputRead {
    const oldest = this.dropped;
    const normalized = Math.max(0, Math.min(cursor, this.total));
    const droppedBefore = normalized < oldest ? oldest - normalized : 0;
    const start = normalized < oldest ? oldest : normalized;
    const skip = start - oldest;
    const text = this.sliceFrom(skip);
    return {
      text,
      cursor: this.total,
      droppedBefore,
      droppedChars: this.dropped,
    };
  }

  private sliceFrom(offset: number): string {
    let remaining = Math.max(0, offset);
    if (remaining >= this.length) return '';
    let result = '';
    for (let index = 0; index < this.chunks.length; index += 1) {
      const chunk = this.chunks[index]!;
      if (remaining >= chunk.length) {
        remaining -= chunk.length;
        continue;
      }
      result += index === 0 && remaining === 0 ? this.chunks.join('') : chunk.slice(remaining);
      if (remaining > 0) {
        for (let rest = index + 1; rest < this.chunks.length; rest += 1) {
          result += this.chunks[rest]!;
        }
      }
      break;
    }
    return result;
  }
}

/**
 * Format output for the model: at most the first 2,000 characters, an omitted
 * marker, and the last 10,000 characters. `extraOmitted` accounts for output
 * that was already dropped from the ring buffer.
 */
export function formatModelOutput(
  text: string,
  extraOmitted = 0,
): string {
  const total = text.length + extraOmitted;
  if (total <= SHELL_OUTPUT_LIMIT) return text;

  if (text.length <= SHELL_OUTPUT_LIMIT) {
    return `...(${extraOmitted} characters omitted)...\n${text}`;
  }

  const head = text.slice(0, SHELL_OUTPUT_HEAD_CHARS);
  const tail = text.slice(text.length - SHELL_OUTPUT_TAIL_CHARS);
  const omitted = extraOmitted + (text.length - head.length - tail.length);
  const separator = '\n';
  return `${head}${separator}...(${omitted} characters omitted)...${separator}${tail}`;
}

/** Incremental ANSI escape sequence stripper that tolerates split chunks. */
class AnsiStripper {
  private pending = '';

  push(chunk: string): string {
    const input = this.pending + chunk;
    this.pending = '';
    let out = '';
    let index = 0;

    while (index < input.length) {
      const char = input[index]!;
      if (char !== '\x1b') {
        out += char;
        index += 1;
        continue;
      }

      if (index + 1 >= input.length) {
        this.pending = input.slice(index);
        break;
      }

      const next = input[index + 1]!;
      if (next === '[') {
        let cursor = index + 2;
        let found = false;
        while (cursor < input.length) {
          const code = input.charCodeAt(cursor);
          if (code >= 0x40 && code <= 0x7e) {
            found = true;
            cursor += 1;
            break;
          }
          cursor += 1;
        }
        if (!found) {
          this.pending = input.slice(index);
          break;
        }
        index = cursor;
        continue;
      }

      if (next === ']' || next === 'P' || next === 'X' || next === '^' || next === '_') {
        let cursor = index + 2;
        let found = false;
        while (cursor < input.length) {
          if (next === ']' && input[cursor] === '\x07') {
            found = true;
            cursor += 1;
            break;
          }
          if (input[cursor] === '\x1b' && input[cursor + 1] === '\\') {
            found = true;
            cursor += 2;
            break;
          }
          cursor += 1;
        }
        if (!found) {
          this.pending = input.slice(index);
          break;
        }
        index = cursor;
        continue;
      }

      if ('()*+-./'.includes(next)) {
        if (index + 2 >= input.length) {
          this.pending = input.slice(index);
          break;
        }
        index += 3;
        continue;
      }

      // Two-character escape sequence.
      index += 2;
    }

    return out;
  }

  finish(): void {
    this.pending = '';
  }
}

/** Cleans ANSI escapes and carriage-return progress before buffering. */
class OutputCleaner {
  private readonly stripper = new AnsiStripper();
  private partial = '';
  private readonly maxPartial = 64_000;

  constructor(private readonly buffer: OutputBuffer) {}

  push(chunk: string): void {
    const clean = this.stripper.push(chunk);
    if (clean === '') return;
    this.consume(clean);
  }

  finish(): void {
    this.stripper.finish();
    if (this.partial === '') return;
    const line = this.normalizeLine(this.partial);
    this.partial = '';
    if (line !== '') this.buffer.append(line);
  }

  private consume(text: string): void {
    this.partial += text;
    let newlineIndex = this.partial.indexOf('\n');
    while (newlineIndex !== -1) {
      const rawLine = this.partial.slice(0, newlineIndex);
      this.partial = this.partial.slice(newlineIndex + 1);
      this.buffer.append(`${this.normalizeLine(rawLine)}\n`);
      newlineIndex = this.partial.indexOf('\n');
    }

    // A carriage return not at the end collapses the progress line to the
    // text after the most recent carriage return.
    if (this.partial.includes('\r') && !this.partial.endsWith('\r')) {
      this.partial = this.partial.slice(this.partial.lastIndexOf('\r') + 1);
    }

    if (this.partial.length > this.maxPartial) {
      this.buffer.append(this.partial);
      this.partial = '';
    }
  }

  private normalizeLine(line: string): string {
    let value = line;
    if (value.endsWith('\r')) value = value.slice(0, -1);
    const lastCr = value.lastIndexOf('\r');
    if (lastCr >= 0) value = value.slice(lastCr + 1);
    return value;
  }
}

function isGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH' && code !== 'EPERM') {
      // Ignore signals to an already-dead group.
    }
  }
}

function countGroupMembers(pgid: number, excludePid: number | null): number {
  if (process.platform === 'win32') return 0;
  try {
    const output = execFileSync('ps', ['-A', '-o', 'pid=,pgid='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let count = 0;
    for (const line of output.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 2) continue;
      const pid = Number(parts[0]);
      const group = Number(parts[1]);
      if (group === pgid && pid !== excludePid) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    void promise.then(finish, finish);
  });
}

async function waitForGroupDeath(pgid: number, timeoutMs: number): Promise<boolean> {
  if (process.platform === 'win32') return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isGroupAlive(pgid)) return true;
    await delay(15);
  }
  return !isGroupAlive(pgid);
}

/** A single spawned shell command. */
export class ManagedShell {
  readonly id: string;
  readonly command: string;
  readonly cwd: string;
  readonly startedAt: string;
  readonly sessionId?: string;
  readonly callId?: string;

  private readonly child: ChildProcess;
  private readonly pid: number | null;
  private readonly pgid: number | null;
  private readonly output: OutputBuffer;
  private readonly cleaner: OutputCleaner;
  private readonly outputListeners = new Set<() => void>();
  private readonly exitPromise: Promise<ShellExit>;
  private resolveExit!: (exit: ShellExit) => void;
  private readonly maxLifetimeMs: number;

  private status: ShellStatus = 'running';
  private endedAt: string | null = null;
  private exitCode: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;
  private stopReason: ShellStopReason | undefined;
  private detached = false;
  private settled = false;
  private finalized = false;
  private exitReceived = false;
  private rawExitCode: number | null = null;
  private rawExitSignal: NodeJS.Signals | null = null;
  private drainTimer: NodeJS.Timeout | undefined;
  private lifetimeTimer: NodeJS.Timeout | undefined;
  private escalationTimer: NodeJS.Timeout | undefined;
  private groupPollTimer: NodeJS.Timeout | undefined;
  private leftoverKillTimer: NodeJS.Timeout | undefined;
  private leftoverCount = 0;
  private _leftoverNote = '';

  constructor(options: ShellStartOptions) {
    this.id = `sh_${randomUUID().slice(0, 8)}`;
    this.command = options.command;
    this.cwd = options.cwd;
    this.startedAt = new Date().toISOString();
    this.sessionId = options.sessionId;
    this.callId = options.callId;
    this.maxLifetimeMs = options.maxLifetimeMs ?? SHELL_MAX_LIFETIME_MS;
    this.output = new OutputBuffer(options.bufferLimit ?? SHELL_OUTPUT_BUFFER_LIMIT);
    this.cleaner = new OutputCleaner(this.output);

    const isWindows = process.platform === 'win32';
    const executable = isWindows ? 'cmd.exe' : '/bin/sh';
    const shellArgs = isWindows ? ['/d', '/s', '/c', options.command] : ['-c', options.command];
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('CHIEF_')) continue;
      env[key] = value;
    }
    env.NO_COLOR = '1';
    env.FORCE_COLOR = '0';
    env.TERM = 'dumb';
    env.PYTHONUNBUFFERED = '1';

    this.child = spawn(executable, shellArgs, {
      cwd: options.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWindows,
    });
    this.pid = this.child.pid ?? null;
    this.pgid = !isWindows && this.child.pid ? this.child.pid : null;

    this.child.stdout?.setEncoding('utf8');
    this.child.stderr?.setEncoding('utf8');
    this.child.stdout?.on('data', (chunk: string) => this.handleData(chunk));
    this.child.stderr?.on('data', (chunk: string) => this.handleData(chunk));

    this.exitPromise = new Promise<ShellExit>((resolve) => {
      this.resolveExit = resolve;
    });

    this.child.once('error', (error) => {
      this.handleData(`Could not run command: ${error.message}\n`);
      if (!this.exitReceived) {
        this.exitReceived = true;
        this.rawExitCode = null;
        this.rawExitSignal = null;
      }
      if (this.drainTimer) {
        clearTimeout(this.drainTimer);
        this.drainTimer = undefined;
      }
      void this.finalize(null, null);
    });

    this.child.once('exit', (code, signal) => {
      this.handleExit(code, signal);
    });

    this.child.once('close', (code, signal) => {
      if (this.drainTimer) {
        clearTimeout(this.drainTimer);
        this.drainTimer = undefined;
      }
      const finalCode = this.exitReceived ? this.rawExitCode : code;
      const finalSignal = this.exitReceived ? this.rawExitSignal : signal;
      if (!this.exitReceived) {
        this.exitReceived = true;
        this.rawExitCode = finalCode;
        this.rawExitSignal = finalSignal;
        this.startLeftoverCleanup();
      }
      void this.finalize(finalCode, finalSignal);
    });

    if (this.maxLifetimeMs > 0) {
      this.lifetimeTimer = setTimeout(() => {
        if (this.status === 'running') this.kill('timeout');
      }, this.maxLifetimeMs);
      this.lifetimeTimer.unref?.();
    }
  }

  get currentStatus(): ShellStatus {
    return this.status;
  }

  get currentOutput(): string {
    return this.output.toString();
  }

  get currentStopReason(): ShellStopReason | undefined {
    return this.stopReason;
  }

  get currentDetached(): boolean {
    return this.detached;
  }

  /** True once the OS process has exited, even if pipes are still draining. */
  get processExited(): boolean {
    return this.exitReceived;
  }

  get leftoverNote(): string {
    return this._leftoverNote;
  }

  get totalChars(): number {
    return this.output.totalChars;
  }

  get droppedChars(): number {
    return this.output.droppedChars;
  }

  /** Register a callback fired whenever a raw output chunk arrives. */
  onOutput(listener: () => void): () => void {
    if (this.settled) return () => {};
    this.outputListeners.add(listener);
    return () => this.outputListeners.delete(listener);
  }

  waitForExit(): Promise<ShellExit> {
    return this.exitPromise;
  }

  /** Mark the shell as detached once a tool call has yielded. */
  markDetached(): void {
    this.detached = true;
  }

  /** Backwards-compatible alias for markDetached. */
  markBackground(): void {
    this.markDetached();
  }

  /** Stop the process group (and any leftover members); the first reason wins. */
  kill(reason: ShellStopReason): void {
    if (this.finalized) return;
    if (this.stopReason === undefined) this.stopReason = reason;
    if (this.pgid !== null && !isGroupAlive(this.pgid)) {
      this.clearEscalation();
      return;
    }
    if (this.pgid === null) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // Already dead.
      }
      if (!this.escalationTimer) {
        this.escalationTimer = setTimeout(() => {
          this.escalationTimer = undefined;
          try {
            this.child.kill('SIGKILL');
          } catch {
            // Already dead.
          }
        }, SHELL_STOP_ESCALATION_MS);
        this.escalationTimer.unref?.();
      }
      return;
    }

    signalGroup(this.pgid, 'SIGTERM');
    this.startEscalationTimer();
    this.pollGroupDeath();
  }

  /** Read output from an absolute cursor. */
  readOutput(cursor: number): OutputRead {
    return this.output.readFrom(cursor);
  }

  /** Last `maxChars` characters of kept output. */
  tailOutput(maxChars = SHELL_OUTPUT_INFO_TAIL_CHARS): string {
    return this.output.tail(maxChars);
  }

  /** Model-facing capped output (head + omitted marker + tail). */
  modelOutput(): string {
    return formatModelOutput(this.output.toString(), this.output.droppedChars);
  }

  /**
   * Wait until output past `cursor` arrives, the shell finishes, or waitMs
   * elapses. Returns true if new output or a finished state is available.
   */
  waitForOutput(cursor: number, waitMs: number): Promise<boolean> {
    if (this.settled || this.output.totalChars > cursor || this.status !== 'running') {
      return Promise.resolve(true);
    }
    if (waitMs <= 0) return Promise.resolve(false);

    return new Promise<boolean>((resolve) => {
      let done = false;
      let unsubscribe: () => void = () => {};
      let graceTimer: NodeJS.Timeout | undefined;
      const timer = setTimeout(() => finish(false), waitMs);
      timer.unref?.();

      const finish = (value: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (graceTimer) clearTimeout(graceTimer);
        unsubscribe();
        resolve(value);
      };

      const sawOutput = () => {
        if (this.output.totalChars <= cursor) return;
        // Give a process that just printed its final line a brief moment to
        // exit so callers can see the final status in the same read.
        if (!graceTimer) {
          graceTimer = setTimeout(() => {
            graceTimer = undefined;
            finish(true);
          }, 40);
          graceTimer.unref?.();
        }
      };

      unsubscribe = this.onOutput(sawOutput);
      void this.exitPromise.then(() => finish(true));
      sawOutput();
    });
  }

  /** Combined kept output, capped for model/tool messages. */
  formattedOutput(): string {
    const cleaned = this.output.toString().replace(/\r?\n$/, '');
    return formatModelOutput(cleaned, this.output.droppedChars);
  }

  info(): ShellInfo {
    return {
      id: this.id,
      command: this.command,
      pid: this.pid,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      status: this.status,
      exitCode: this.exitCode,
      exitSignal: this.exitSignal,
      background: this.detached,
      detached: this.detached,
      ...(this.sessionId ? { sessionId: this.sessionId } : {}),
      ...(this.callId ? { callId: this.callId } : {}),
      ...(this.stopReason ? { stopReason: this.stopReason } : {}),
      output: this.output.tail(SHELL_OUTPUT_INFO_TAIL_CHARS),
      totalChars: this.output.totalChars,
      droppedChars: this.output.droppedChars,
    };
  }

  private handleData(chunk: string): void {
    if (this.settled) return;
    this.cleaner.push(chunk);
    for (const listener of [...this.outputListeners]) listener();
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitReceived) return;
    this.exitReceived = true;
    this.rawExitCode = code;
    this.rawExitSignal = signal;
    if (this.lifetimeTimer) {
      clearTimeout(this.lifetimeTimer);
      this.lifetimeTimer = undefined;
    }
    this.startLeftoverCleanup();
    this.drainTimer = setTimeout(() => {
      this.drainTimer = undefined;
      this.child.stdout?.destroy();
      this.child.stderr?.destroy();
      void this.finalize(code, signal);
    }, SHELL_EXIT_DRAIN_MS);
    this.drainTimer.unref?.();
  }

  private startLeftoverCleanup(): void {
    const pgid = this.pgid;
    if (pgid === null || process.platform === 'win32') return;
    if (!isGroupAlive(pgid)) return;

    const count = countGroupMembers(pgid, this.pid);
    this.leftoverCount = Math.max(this.leftoverCount, count > 0 ? count : 1);
    signalGroup(pgid, 'SIGTERM');
    if (!this.leftoverKillTimer) {
      this.leftoverKillTimer = setTimeout(() => {
        this.leftoverKillTimer = undefined;
        if (this.pgid !== null && isGroupAlive(this.pgid)) {
          signalGroup(this.pgid, 'SIGKILL');
        }
      }, 300);
      this.leftoverKillTimer.unref?.();
    }
  }

  private startEscalationTimer(): void {
    if (this.escalationTimer) return;
    this.escalationTimer = setTimeout(() => {
      this.escalationTimer = undefined;
      if (this.pgid !== null && isGroupAlive(this.pgid)) {
        signalGroup(this.pgid, 'SIGKILL');
      }
      this.pollGroupDeath();
    }, SHELL_STOP_ESCALATION_MS);
    this.escalationTimer.unref?.();
  }

  private pollGroupDeath(): void {
    if (this.groupPollTimer) return;
    this.groupPollTimer = setInterval(() => {
      if (this.pgid === null || !isGroupAlive(this.pgid)) {
        this.clearEscalation();
      }
    }, 25);
    this.groupPollTimer.unref?.();
  }

  private clearEscalation(): void {
    if (this.escalationTimer) {
      clearTimeout(this.escalationTimer);
      this.escalationTimer = undefined;
    }
    if (this.groupPollTimer) {
      clearInterval(this.groupPollTimer);
      this.groupPollTimer = undefined;
    }
  }

  private clearTimers(): void {
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = undefined;
    }
    if (this.lifetimeTimer) {
      clearTimeout(this.lifetimeTimer);
      this.lifetimeTimer = undefined;
    }
    if (this.leftoverKillTimer) {
      clearTimeout(this.leftoverKillTimer);
      this.leftoverKillTimer = undefined;
    }
    this.clearEscalation();
  }

  private async finalize(code: number | null, signal: NodeJS.Signals | null): Promise<void> {
    if (this.finalized) return;
    this.finalized = true;
    if (this.lifetimeTimer) {
      clearTimeout(this.lifetimeTimer);
      this.lifetimeTimer = undefined;
    }

    if (this.pgid !== null && process.platform !== 'win32' && isGroupAlive(this.pgid)) {
      if (this.leftoverCount === 0) {
        this.leftoverCount = Math.max(1, countGroupMembers(this.pgid, this.pid));
      }
      signalGroup(this.pgid, 'SIGTERM');
      let dead = await waitForGroupDeath(this.pgid, 200);
      if (!dead) {
        signalGroup(this.pgid, 'SIGKILL');
        dead = await waitForGroupDeath(this.pgid, 500);
      }
    }

    if (this.leftoverCount > 0 && this._leftoverNote === '') {
      this._leftoverNote = `terminated ${this.leftoverCount} leftover background processes`;
    }

    this.clearTimers();
    this.cleaner.finish();
    this.exitCode = code;
    this.exitSignal = signal;
    this.endedAt = new Date().toISOString();
    if (this.stopReason !== undefined) {
      this.status = 'stopped';
    } else if (code === 0) {
      this.status = 'finished';
    } else {
      this.status = 'failed';
    }
    this.settled = true;
    this.outputListeners.clear();
    this.resolveExit({ code, signal });
  }
}

/** Tracks shell processes across agent runs so the UI can inspect and stop them. */
export class ShellManager {
  private readonly shells = new Map<string, ManagedShell>();
  private readonly cleanupTimers = new Map<string, NodeJS.Timeout>();
  private readonly maxLifetimeMs: number;
  private readonly maxRunningPerSession: number;
  private readonly maxRunningGlobal: number;
  private readonly retentionMs: number;
  private readonly bufferLimit: number | undefined;

  constructor(options: ShellManagerOptions = {}) {
    this.maxLifetimeMs = options.maxLifetimeMs ?? SHELL_MAX_LIFETIME_MS;
    this.maxRunningPerSession = options.maxRunningPerSession ?? SHELL_MAX_RUNNING_PER_SESSION;
    this.maxRunningGlobal = options.maxRunningGlobal ?? SHELL_MAX_RUNNING_GLOBAL;
    this.retentionMs = options.retentionMs ?? SHELL_FINISHED_RETENTION_MS;
    this.bufferLimit = options.bufferLimit;
  }

  start(options: ShellStartOptions): ManagedShell {
    const running = [...this.shells.values()].filter(
      (shell) => shell.currentStatus === 'running',
    );
    const sameSession = running.filter(
      (shell) => (shell.sessionId ?? undefined) === (options.sessionId ?? undefined),
    );
    if (sameSession.length >= this.maxRunningPerSession) {
      throw new Error(
        `Too many running shells in this session (max ${this.maxRunningPerSession}). Stop one with shell_stop before starting another.`,
      );
    }
    if (running.length >= this.maxRunningGlobal) {
      throw new Error(
        `Too many running shells (max ${this.maxRunningGlobal}). Stop one with shell_stop before starting another.`,
      );
    }

    const shell = new ManagedShell({
      ...options,
      maxLifetimeMs: options.maxLifetimeMs ?? this.maxLifetimeMs,
      ...(options.bufferLimit !== undefined
        ? { bufferLimit: options.bufferLimit }
        : this.bufferLimit !== undefined
          ? { bufferLimit: this.bufferLimit }
          : {}),
    });
    this.shells.set(shell.id, shell);
    void shell.waitForExit().then(() => {
      const timer = setTimeout(() => {
        const current = this.shells.get(shell.id);
        if (current === shell && current.currentStatus !== 'running') {
          this.shells.delete(shell.id);
          this.cleanupTimers.delete(shell.id);
        }
      }, this.retentionMs);
      timer.unref?.();
      this.cleanupTimers.set(shell.id, timer);
    });
    return shell;
  }

  get(id: string): ManagedShell | undefined {
    return this.shells.get(id);
  }

  /** Look up a shell only when it belongs to the given session (undefined matches CLI runs). */
  getForSession(id: string, sessionId: string | undefined): ManagedShell | undefined {
    const shell = this.shells.get(id);
    if (!shell) return undefined;
    if ((shell.sessionId ?? undefined) !== (sessionId ?? undefined)) return undefined;
    return shell;
  }

  /** Shell ids owned by a session, for helpful scoping errors. */
  idsForSession(sessionId: string | undefined): string[] {
    return [...this.shells.values()]
      .filter((shell) => (shell.sessionId ?? undefined) === (sessionId ?? undefined))
      .map((shell) => shell.id);
  }

  list(sessionId?: string): ShellInfo[] {
    return [...this.shells.values()]
      .filter((shell) => sessionId === undefined || shell.sessionId === sessionId)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .map((shell) => shell.info());
  }

  runningCount(sessionId?: string): number {
    return [...this.shells.values()].filter(
      (shell) =>
        shell.currentStatus === 'running' &&
        (sessionId === undefined || shell.sessionId === sessionId),
    ).length;
  }

  stop(id: string): boolean {
    const shell = this.shells.get(id);
    if (!shell || shell.currentStatus !== 'running') return false;
    shell.kill('manual');
    return true;
  }

  async stopSession(sessionId: string, reason: ShellStopReason = 'shutdown'): Promise<void> {
    const shells = [...this.shells.values()].filter(
      (shell) => shell.sessionId === sessionId && shell.currentStatus === 'running',
    );
    if (shells.length === 0) return;
    for (const shell of shells) shell.kill(reason);
    await waitWithTimeout(
      Promise.all(shells.map((shell) => shell.waitForExit())),
      SHELL_STOP_WAIT_MS,
    );
  }

  /** Stop every managed process, e.g. when the server shuts down. */
  dispose(): Promise<void> {
    for (const timer of this.cleanupTimers.values()) clearTimeout(timer);
    this.cleanupTimers.clear();
    const all = [...this.shells.values()];
    this.shells.clear();
    const active = all.filter((shell) => shell.currentStatus === 'running');
    for (const shell of active) shell.kill('shutdown');
    if (active.length === 0) return Promise.resolve();
    return waitWithTimeout(
      Promise.all(active.map((shell) => shell.waitForExit())),
      SHELL_STOP_WAIT_MS,
    );
  }
}
