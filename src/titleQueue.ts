import type { ChiefDatabase } from './db.js';
import type { TitleChat } from './titles.js';
import {
  buildTitleInput,
  extractTitle,
  isSmallTalkMessage,
  qualityFallback,
  qualityRequest,
  validateTitle,
  type TitleVariant,
} from './titleQuality.js';

export type TitleMode = 'llm' | 'first-message';

export const DEFAULT_TITLE_GRACE_MS = 1_500;
export const DEFAULT_TITLE_TIMEOUT_MS = 20_000;
export const DEFAULT_TITLE_MAX_ATTEMPTS = 3;
const MAX_RETRIES_PER_JOB = 2;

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
  variant?: TitleVariant;
  graceMs?: number;
  timeoutMs?: number;
  maxAttempts?: number;
  isRunActive?: () => boolean;
}

interface ActiveJob {
  id: string;
  controller: AbortController;
  preempted: boolean;
}

function configuredVariant(): TitleVariant {
  return process.env.CHIEF_TITLE_VARIANT === 'structured' ? 'structured' : 'plain';
}

/**
 * Background scheduler for model-generated titles.
 *
 * It is deliberately separate from the chat run lock: title work never blocks a
 * run, and a run start preempts any in-flight title request. Only one title
 * request is active at a time, and a session is never queued twice. Invalid
 * model output is retried with a stronger prompt before falling back.
 */
export class TitleQueue {
  private paused = false;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private active?: ActiveJob;
  private readonly inFlight = new Set<string>();
  private readonly mode: TitleMode;
  private readonly variant: TitleVariant;
  private readonly graceMs: number;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;

  constructor(private readonly options: TitleQueueOptions) {
    this.mode = options.mode ?? 'llm';
    this.variant = options.variant ?? configuredVariant();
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

  /** Re-queue a session after its title was reset to pending for regeneration. */
  regenerate(id: string): void {
    if (this.closed) return;
    if (this.active?.id === id) {
      this.active.preempted = true;
      this.active.controller.abort();
    }
    this.schedule(0);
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

  private schedule(delay = this.mode === 'first-message' ? 0 : this.graceMs): void {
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
      db.finishTitle(id, qualityFallback(input.first), 'fallback');

    if (
      this.mode === 'first-message' ||
      input.attempts >= this.maxAttempts ||
      isSmallTalkMessage(input.first)
    ) {
      fallback();
      this.schedule(0);
      return;
    }

    const job: ActiveJob = {
      id,
      controller: new AbortController(),
      preempted: false,
    };
    this.active = job;
    this.inFlight.add(id);
    const titleInput = buildTitleInput(input.first, input.files, input.reply);
    const variant = this.variant;

    try {
      for (
        let retry = 0;
        retry < MAX_RETRIES_PER_JOB && input.attempts + retry < this.maxAttempts;
        retry += 1
      ) {
        if (job.preempted || this.closed) break;

        const controller = new AbortController();
        job.controller = controller;
        const timeout = setTimeout(() => {
          if (this.active === job && !job.preempted && !this.closed) {
            controller.abort();
          }
        }, this.timeoutMs);
        timeout.unref?.();

        db.recordTitleAttempt(id);
        const attempt = input.attempts + retry + 1;
        const callStarted = Date.now();
        let raw = '';
        let title: string | null = null;
        let reason: string | null = null;
        let error: string | undefined;
        let outcome = 'failed';
        let detachAbort = (): void => {};

        try {
          // Race even an injected client that ignores cancellation.
          const cancelled = new Promise<null>((resolve) => {
            if (controller.signal.aborted) {
              resolve(null);
              return;
            }
            const onAbort = (): void => resolve(null);
            controller.signal.addEventListener('abort', onAbort, { once: true });
            detachAbort = () => controller.signal.removeEventListener('abort', onAbort);
          });
          const response = await Promise.race([
            this.options.chat(
              qualityRequest(this.options.model(), titleInput, variant, retry > 0),
              controller.signal,
            ),
            cancelled,
          ]);
          if (!response || job.preempted || this.closed || controller.signal.aborted) {
            outcome = job.preempted || this.closed ? 'preempted' : 'timeout';
          } else {
            raw = response.message?.content ?? '';
            const result = validateTitle(extractTitle(raw, variant), input.first);
            title = result.title;
            reason = result.reason;
            outcome = title ? 'generated' : 'invalid';
          }
        } catch (cause) {
          if (job.preempted || this.closed) {
            outcome = 'preempted';
          } else if (controller.signal.aborted) {
            outcome = 'timeout';
          } else {
            outcome = 'failed';
            error = cause instanceof Error ? cause.message : String(cause);
          }
        } finally {
          detachAbort();
          clearTimeout(timeout);
        }

        if (title && !job.preempted && !this.closed) {
          outcome = db.finishTitle(id, title, 'generated') ? 'generated' : 'discarded';
        }
        try {
          db.recordModelCall(id, 'title', Date.now() - callStarted, outcome, {
            variant,
            raw,
            sanitized: title,
            reason,
            attempt,
            ...(error ? { error } : {}),
          });
        } catch {
          // Diagnostics must never affect title scheduling.
        }

        if (job.preempted || this.closed) return;
        if (title) return;
        if (outcome !== 'invalid') {
          fallback();
          return;
        }
      }
      if (!job.preempted && !this.closed) fallback();
    } finally {
      this.inFlight.delete(id);
      if (this.active === job) this.active = undefined;
      this.schedule(0);
    }
  }
}
