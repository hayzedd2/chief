export type ContextLevel = 'normal' | 'warning' | 'critical';

export interface ContextUsage {
  /** Fill ratio from 0 to 1, clamped to the context window. */
  fraction: number;
  /** Whole-number percentage for labels and tooltips. */
  percent: number;
  level: ContextLevel;
}

/** How full the model's context window is for the latest response's token total. */
export function getContextUsage(tokens: number, contextSize: number): ContextUsage {
  const validSize = Number.isFinite(contextSize) && contextSize > 0 ? contextSize : 0;
  const safeTokens = Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
  const ratio = validSize > 0 ? safeTokens / validSize : 0;
  const level: ContextLevel = ratio >= 0.9 ? 'critical' : ratio >= 0.7 ? 'warning' : 'normal';
  return {
    fraction: Math.min(ratio, 1),
    percent: Math.round(Math.min(ratio, 1) * 100),
    level,
  };
}
