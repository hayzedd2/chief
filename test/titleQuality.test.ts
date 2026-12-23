import { describe, expect, it } from 'vitest';
import { buildTitleInput, cleanTitle, extractTitle, qualityFallback, qualityRequest, validateTitle } from '../src/titleQuality.js';

describe('title quality', () => {
  it('builds bounded input with distinct file names and replies for vague messages', () => {
    expect(buildTitleInput('  hi  ', ['/src/a.ts', 'b.ts', 'a.ts', 'c.ts', 'd.ts'], ' Reply  here '))
      .toBe('hi\nFiles: a.ts, b.ts, c.ts\nAssistant reply: Reply here');
    expect(buildTitleInput('Fix the parser crash on startup', [], 'ignored')).not.toContain('ignored');
    expect(buildTitleInput('x'.repeat(500)).length).toBe(300);
  });
  it('cleans wrappers and rejects low quality outputs with reasons', () => {
    expect(cleanTitle('<think>plan</think>\n**Title: Fix parser crash.**')).toBe('Fix parser crash');
    const cases = [
      ['', 'empty'], ['one two three four five six seven', 'too-many-words'],
      ['x'.repeat(41), 'too-long'], ["I'm sorry about that", 'filler'],
      ['Sure, here is a title', 'filler'], ['New chat', 'generic'],
      ['Please fix the parser', 'copied'],
    ] as const;
    for (const [raw, reason] of cases) {
      expect(validateTitle(raw, 'Please fix the parser crash when loading files now')).toEqual({ title: null, reason });
    }
    expect(validateTitle('Fix parser crash', 'Fix the parser crash when loading files now').title).toBe('Fix parser crash');
  });
  it('provides a deterministic fallback and both request variants', () => {
    expect(qualityFallback('Please update main.go imports')).toBe('Update main.go imports');
    expect(qualityFallback('Could you fix getSessionTitle')).toBe('Fix getSessionTitle');
    expect(qualityRequest('m', 'task', 'plain').format).toBeUndefined();
    expect(qualityRequest('m', 'task', 'structured').format).toMatchObject({ type: 'object' });
    expect(extractTitle('{"title":"Fix parser crash"}', 'structured')).toBe('Fix parser crash');
    expect(extractTitle('bad json', 'structured')).toBe('');
  });
});
