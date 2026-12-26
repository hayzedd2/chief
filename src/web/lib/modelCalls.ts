export interface ModelCallRow {
  id: string;
  kind: 'run' | 'title';
  created_at: string;
  duration_ms: number | null;
  outcome: string | null;
  detail: string | null;
}

/** Parse a persisted model-call detail payload, ignoring legacy/corrupt rows. */
export function parseModelCallDetail(
  detail: string | null,
): Record<string, unknown> | null {
  if (!detail) return null;
  try {
    const value: unknown = JSON.parse(detail);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A run prompt over 1k tokens with an explicit zero cache count likely missed Ollama's cache. */
export function isCacheMiss(
  call: ModelCallRow,
  detail: Record<string, unknown> | null,
): boolean {
  if (call.kind !== 'run' || !detail) return false;
  return (
    typeof detail.promptTokens === 'number' &&
    detail.promptTokens > 1024 &&
    detail.cachedPromptTokens === 0
  );
}

export function isSlowCall(call: ModelCallRow, thresholdMs = 10_000): boolean {
  return typeof call.duration_ms === 'number' && call.duration_ms > thresholdMs;
}
