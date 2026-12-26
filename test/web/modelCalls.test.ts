import { describe, expect, it } from 'vitest';
import {
  isCacheMiss,
  isSlowCall,
  parseModelCallDetail,
  type ModelCallRow,
} from '../../src/web/lib/modelCalls';

function call(overrides: Partial<ModelCallRow> = {}): ModelCallRow {
  return {
    id: 'call-1',
    kind: 'run',
    created_at: '2026-12-20T00:00:00.000Z',
    duration_ms: 1_200,
    outcome: 'finished',
    detail: null,
    ...overrides,
  };
}

describe('model-call diagnostics UI helpers', () => {
  it('parses object detail payloads and ignores legacy or corrupt values', () => {
    expect(parseModelCallDetail(null)).toBeNull();
    expect(parseModelCallDetail('')).toBeNull();
    expect(parseModelCallDetail('not json')).toBeNull();
    expect(parseModelCallDetail('[1,2]')).toBeNull();
    expect(parseModelCallDetail('"text"')).toBeNull();
    expect(parseModelCallDetail('{"promptTokens":2048}')).toEqual({ promptTokens: 2048 });
  });

  it('flags large run prompts with an explicit zero cache count as cache misses', () => {
    expect(isCacheMiss(call(), { promptTokens: 2048, cachedPromptTokens: 0 })).toBe(true);
    expect(
      isCacheMiss(call({ kind: 'title' }), { promptTokens: 2048, cachedPromptTokens: 0 }),
    ).toBe(false);
    expect(isCacheMiss(call(), { promptTokens: 1024, cachedPromptTokens: 0 })).toBe(false);
    expect(isCacheMiss(call(), { promptTokens: 2048, cachedPromptTokens: null })).toBe(false);
    expect(isCacheMiss(call(), null)).toBe(false);
  });

  it('flags calls slower than the threshold', () => {
    expect(isSlowCall(call({ duration_ms: 10_000 }))).toBe(false);
    expect(isSlowCall(call({ duration_ms: 10_001 }))).toBe(true);
    expect(isSlowCall(call({ duration_ms: null }))).toBe(false);
    expect(isSlowCall(call({ duration_ms: 200 }), 100)).toBe(true);
  });
});
