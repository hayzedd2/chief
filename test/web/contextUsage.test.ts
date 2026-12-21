import { describe, expect, it } from 'vitest';
import { getContextUsage } from '../../src/web/lib/contextUsage';

describe('getContextUsage', () => {
  it('measures the latest token total against the context window', () => {
    expect(getContextUsage(4096, 16384)).toEqual({ fraction: 0.25, percent: 25, level: 'normal' });
    expect(getContextUsage(8000, 16000)).toEqual({ fraction: 0.5, percent: 50, level: 'normal' });
  });

  it('flags warning and critical levels near the limit', () => {
    expect(getContextUsage(12000, 16000)).toEqual({
      fraction: 0.75,
      percent: 75,
      level: 'warning',
    });
    expect(getContextUsage(15000, 16000)).toEqual({
      fraction: 0.9375,
      percent: 94,
      level: 'critical',
    });
  });

  it('clamps overflow and handles empty or invalid input', () => {
    expect(getContextUsage(20000, 16000)).toEqual({ fraction: 1, percent: 100, level: 'critical' });
    expect(getContextUsage(0, 16384)).toEqual({ fraction: 0, percent: 0, level: 'normal' });
    expect(getContextUsage(-5, 16384)).toEqual({ fraction: 0, percent: 0, level: 'normal' });
    expect(getContextUsage(100, 0)).toEqual({ fraction: 0, percent: 0, level: 'normal' });
    expect(getContextUsage(Number.NaN, 16384)).toEqual({
      fraction: 0,
      percent: 0,
      level: 'normal',
    });
  });
});
