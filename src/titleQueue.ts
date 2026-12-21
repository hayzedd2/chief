import type { ChiefDatabase } from './db.js';
import { fallbackTitle, generateTitle, type TitleChat } from './titles.js';

export type TitleMode = 'llm' | 'first-message';

export const DEFAULT_TITLE_GRACE_MS = 1_500;
export const DEFAULT_TITLE_TIMEOUT_MS = 20_000;
export const DEFAULT_TITLE_MAX_ATTEMPTS = 3;

type TitleDatabase = Pick<
  ChiefDatabase,
  | 'pendingTitles'
  | 'titleInput'
  | 'recordTitleAttempt'
  | 'finishTitle'
  | 'recordModelCall'
>;

export interface TitleQueueOptions {
  db: TitleDatabase;
  chat: TitleChat;
  model: () => string;
  mode?: TitleMode;
  graceMs?: number;
  timeoutMs?: number;
  maxAttempts?: number;
  isRunActive?: () => boolean;
}

interface ActiveJob {
  id: string;
  controller: AbortController;
  preempted: boolean;
  timedOut: boolean;
}

/**
 * Background scheduler for model-generated titles.
 *
 * It is deliberately separate from the chat run lock: title work never blocks a
 * run, and a run start preempts any in-flight title request. Only one title
 * request is active at a time, and a session is never queued twice.
 */
export class TitleQueue {
  private paused = false;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private active?: ActiveJob;
  private readonly inFlight = new Set<string>();
  private readonly mode: TitleMode;
  private readonly graceMs: number;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;

  constructor(private readonly options: TitleQueueOptions) {
    this.mode = options.mode ?? 'llm';
    this.graceMs = options.graceMs ?? DEFAULT_TITLE_GRACE_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TITLE_TIMEOUT_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_TITLE_MAX_ATTEMPTS;
  }

  /** Called when a chat run starts. Aborts the active request and pauses scheduling. */
  pause(): void {
    this.paused = true;
    this.clearTimer();
    if (this.active) {
      this.active.preempted = true;
      this.active.controller.abort();
    }
  }

  /** Called when a chat run ends or at startup. Waits for the idle grace period. */
  resume(): void {
    if (this.closed) return;
    this.paused = false;
    this.schedule();
  }

  /** Stop any title work for a deleted session. */
  cancel(id: string): void {
    if (this.active?.id === id) {
      this.active.preempted = true;
      this.active.controller.abort();
    }
  }

  close(): void {
    this.closed = true;
    this.clearTimer();
    if (this.active) {
      this.active.preempted = true;
      this.active.controller.abort();
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private runActive(): boolean {
    return this.options.isRunActive?.() ?? false;
  }

  private nextSession():
    | { id: string; input: NonNullable<ReturnType<TitleDatabase['titleInput']>> }
    | undefined {
    for (const id of this.options.db.pendingTitles()) {
      if (this.inFlight.has(id)) continue;
      const input = this.options.db.titleInput(id);
      if (input) return { id, input };
    }
    return undefined;
  }

  private schedule(
    delay = this.mode === 'first-message' ? 0 : this.graceMs,
  ): void {
    if (
      this.closed ||
      this.paused ||
      this.runActive() ||
      this.timer ||
      this.active
    ) {
      return;
    }
    if (!this.nextSession()) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.work();
    }, delay);
    this.timer.unref?.();
  }

  private async work(): Promise<void> {
    if (this.closed || this.paused || this.runActive() || this.active) return;
    const next = this.nextSession();
    if (!next) return;

    const { db } = this.options;
    const { id, input } = next;
    const fallback = (): boolean =>
      db.finishTitle(id, fallbackTitle(input.first), 'fallback');

    if (this.mode === 'first-message' || input.attempts >= this.maxAttempts) {
      fallback();
      this.schedule(0);
      return;
    }

    const controller = new AbortController();
    const job: ActiveJob = {
      id,
      controller,
      preempted: false,
      timedOut: false,
    };
    this.active = job;
    this.inFlight.add(id);
    db.recordTitleAttempt(id);

    const started = Date.now();
    const timeout = setTimeout(() => {
      if (this.active === job && !job.preempted) {
        job.timedOut = true;
        controller.abort();
      }
    }, this.timeoutMs);
    timeout.unref?.();

    let outcome = 'failed';
    try {
      const title = await generateTitle(
        this.options.chat,
        this.options.model(),
        input.first,
        input.reply,
        controller.signal,
      );
      if (job.preempted || this.closed) {
        outcome = 'preempted';
      } else if (job.timedOut || controller.signal.aborted) {
        outcome = 'timeout';
        fallback();
      } else if (title) {
        outcome = db.finishTitle(id, title, 'generated')
          ? 'generated'
          : 'discarded';
      } else {
        outcome = 'invalid';
        fallback();
      }
    } catch {
      if (job.preempted || this.closed) {
        outcome = 'preempted';
      } else if (job.timedOut || controller.signal.aborted) {
        outcome = 'timeout';
        fallback();
      } else {
        outcome = 'failed';
        fallback();
      }
    } finally {
      clearTimeout(timeout);
      try {
        db.recordModelCall(id, 'title', Date.now() - started, outcome);
      } catch {
        // Metrics must never stop title scheduling.
      }
      this.inFlight.delete(id);
      if (this.active === job) this.active = undefined;
      this.schedule(0);
    }
  }
}
