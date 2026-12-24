/** Debug-only timing hooks for the model -> SSE streaming pipeline. */
export interface StreamDebugMeta {
  /** Monotonic chunk number within one Ollama stream. */
  seq: number;
  /** Wall-clock time (Date.now) when the chunk was received from Ollama. */
  receivedAt: number;
}

export const STREAM_DEBUG_META: unique symbol = Symbol('chiefStreamDebugMeta');

export interface StreamDebugEvent {
  [STREAM_DEBUG_META]?: StreamDebugMeta;
}

/**
 * Per-chunk stream diagnostics are opt-in even though regular server debug
 * logging defaults on, so normal runs do not emit hundreds of timing lines.
 */
export function serverStreamDebugEnabled(): boolean {
  return ['1', 'true', 'on', 'yes'].includes(
    (process.env.CHIEF_DEBUG ?? '').trim().toLowerCase(),
  );
}

export function logStreamDebug(
  event: string,
  details: Record<string, string | number | boolean | null>,
): void {
  if (!serverStreamDebugEnabled()) return;
  console.log(
    `${new Date().toISOString()} [chief] stream.${event} ${JSON.stringify(details)}`,
  );
}

export function attachStreamDebugMeta<T extends object>(
  event: T,
  meta: StreamDebugMeta | undefined,
): T {
  if (!meta) return event;
  Object.defineProperty(event, STREAM_DEBUG_META, {
    value: meta,
    enumerable: false,
    configurable: true,
  });
  return event;
}

export function getStreamDebugMeta(event: unknown): StreamDebugMeta | undefined {
  if (!event || typeof event !== 'object') return undefined;
  return (event as StreamDebugEvent)[STREAM_DEBUG_META];
}
