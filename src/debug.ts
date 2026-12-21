/** Structured diagnostics for the server console. Payloads should contain metadata only. */
export type DebugDetails = Record<string, string | number | boolean | null>;
export type DebugLog = (event: string, details?: DebugDetails) => void;

export function debugEnabled(): boolean {
  return !['0', 'false', 'off', 'no'].includes((process.env.CHIEF_DEBUG ?? '').trim().toLowerCase());
}

export function createConsoleDebug(enabled = debugEnabled()): DebugLog {
  return (event, details = {}) => {
    if (!enabled) return;
    console.log(`${new Date().toISOString()} [chief] ${event} ${JSON.stringify(details)}`);
  };
}

/** Full request bodies can contain source code and secrets. Enable explicitly. */
export function logModelRequest(request: unknown): void {
  if (!['1', 'true', 'on', 'yes'].includes((process.env.CHIEF_LOG_REQUESTS ?? '').trim().toLowerCase())) return;
  console.log(`${new Date().toISOString()} [chief] model.request ${JSON.stringify(request)}`);
}

/** Report long waits even when the model or tool produces no output. */
export function startDebugActivity(
  debug: DebugLog | undefined,
  name: string,
  details: DebugDetails = {},
  progress: () => DebugDetails = () => ({}),
): () => void {
  if (!debug) return () => {};
  const started = Date.now();
  debug(`${name}.start`, details);
  const timer = setInterval(() => {
    debug(`${name}.waiting`, { ...details, ...progress(), elapsedMs: Date.now() - started });
  }, 10_000);
  timer.unref();
  return () => {
    clearInterval(timer);
    debug(`${name}.end`, { ...details, ...progress(), elapsedMs: Date.now() - started });
  };
}
