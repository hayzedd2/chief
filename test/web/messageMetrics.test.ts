import { describe, expect, it } from 'vitest';
import { formatDuration, formatTokensPerSecond } from '../../src/web/lib/messageMetrics';

describe('message metrics formatting', () => {
  it('formats durations across milliseconds, seconds, and minutes', () => {
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(-5)).toBe('0ms');
    expect(formatDuration(Number.NaN)).toBe('0ms');
    expect(formatDuration(450)).toBe('450ms');
    expect(formatDuration(1250)).toBe('1.3s');
    expect(formatDuration(29_406)).toBe('29.4s');
    expect(formatDuration(61_000)).toBe('1m 1s');
  });

  it('formats generation speed in tokens per second', () => {
    expect(formatTokensPerSecond(0)).toBe('0 tok/s');
    expect(formatTokensPerSecond(Number.POSITIVE_INFINITY)).toBe('0 tok/s');
    expect(formatTokensPerSecond(13.333)).toBe('13.3 tok/s');
  });
});
