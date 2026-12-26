import { describe, expect, it } from 'vitest';
import {
  cleanTitle,
  buildTitleInput,
  extractTitle,
  isSmallTalkMessage,
  qualityFallback,
  qualityRequest,
  validateTitle,
} from '../src/titleQuality.js';

describe('title quality', () => {
  it('builds bounded input with distinct file names and replies for vague messages', () => {
    expect(
      buildTitleInput(
        '  hi  ',
        ['/src/a.ts', 'b.ts', 'a.ts', 'c.ts', 'd.ts'],
        ' Reply  here ',
      ),
    ).toBe('hi\nFiles: a.ts, b.ts, c.ts\nAssistant reply: Reply here');
    expect(buildTitleInput('Fix the parser crash on startup', [], 'ignored')).toBe(
      'Fix the parser crash on startup',
    );
    expect(buildTitleInput('x'.repeat(500)).length).toBe(300);
    expect(buildTitleInput('hi', [])).toBe('hi');
    expect(buildTitleInput('hi', ['src/a.ts', 'other/a.ts', 'b.ts'])).toBe(
      'hi\nFiles: a.ts, b.ts',
    );
    expect(buildTitleInput('help', [], ` ${'y'.repeat(300)} `)).toBe(
      `help\nAssistant reply: ${'y'.repeat(200)}`,
    );
  });

  it('cleans wrappers and whitespace from raw title output', () => {
    expect(cleanTitle('<think>plan</think>\n**Title: Fix parser crash.**')).toBe(
      'Fix parser crash',
    );
    expect(cleanTitle('\n\n  ### "Fix parser crash"  ')).toBe('Fix parser crash');
    expect(cleanTitle('  - Fix   parser   crash\nsecond line')).toBe('Fix parser crash');
    expect(cleanTitle('<think>plan</think>')).toBe('');
  });

  it('detects pure greetings and small talk without catching task messages', () => {
    for (const message of [
      'hi',
      'Hi!!',
      'hiii',
      'hello there',
      'Hey chief!',
      'good morning',
      'thanks!',
      'thank you so much',
      'how are you doing?',
    ]) {
      expect(isSmallTalkMessage(message), message).toBe(true);
    }
    for (const message of [
      'hi, fix the login bug',
      'hello can you update the parser?',
      'help',
      'fix this',
      'continue',
      'test',
      'thanks for fixing the build, now update the tests',
    ]) {
      expect(isSmallTalkMessage(message), message).toBe(false);
    }
  });

  it('rejects low quality outputs with reasons and accepts concise titles', () => {
    const cases = [
      ['', 'empty'],
      ['one two three four five six seven', 'too-many-words'],
      ['x'.repeat(41), 'too-long'],
      ["I'm sorry about that", 'filler'],
      ['Sure, here is a title', 'filler'],
      ['New chat', 'generic'],
      ['Untitled', 'generic'],
      ['Please fix the parser', 'copied'],
    ] as const;
    for (const [raw, reason] of cases) {
      expect(validateTitle(raw, 'Please fix the parser crash when loading files now')).toEqual({
        title: null,
        reason,
      });
    }
    expect(
      validateTitle('Fix parser crash', 'Please fix the parser crash when loading files now'),
    ).toEqual({ title: 'Fix parser crash', reason: null });
    expect(validateTitle('one two three four five six', '')).toEqual({
      title: 'one two three four five six',
      reason: null,
    });
    expect(validateTitle('x'.repeat(40), '')).toEqual({
      title: 'x'.repeat(40),
      reason: null,
    });
  });

  it('provides a deterministic fallback from the first message', () => {
    expect(qualityFallback('Please update main.go imports')).toBe(
      'Update main.go imports',
    );
    expect(qualityFallback('Could you fix getSessionTitle')).toBe(
      'Fix getSessionTitle',
    );
    expect(
      qualityFallback(
        'Can you investigate why the application starts slowly after install',
      ),
    ).toBe('Investigate why the application starts');
    expect(qualityFallback('main.go imports fail!!')).toBe('main.go imports fail');
    expect(qualityFallback('Run the unit tests for the parser')).toBe(
      'Run the unit tests for',
    );
    expect(qualityFallback('   ')).toBe('New chat');
  });

  it('builds plain and structured request variants with retry guidance', () => {
    const plain = qualityRequest('m', 'task', 'plain');
    expect(plain).toMatchObject({
      model: 'm',
      stream: false,
      think: false,
      keep_alive: '30m',
      options: { num_ctx: 16_384, temperature: 0.2, num_predict: 24 },
      messages: [
        { role: 'system', content: expect.stringContaining("Write a title describing") },
        { role: 'user', content: 'task' },
      ],
    });
    expect(plain.format).toBeUndefined();

    const structured = qualityRequest('m', 'task', 'structured', true);
    expect(structured.format).toEqual({
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    });
    expect(structured.messages[1]?.content).toBe(
      'task\nReturn only a specific 2–5 word task title.',
    );
  });

  it('extracts plain text or the structured title field', () => {
    expect(extractTitle('Fix parser crash', 'plain')).toBe('Fix parser crash');
    expect(extractTitle('{"title":"Fix parser crash"}', 'structured')).toBe(
      'Fix parser crash',
    );
    expect(extractTitle('bad json', 'structured')).toBe('');
    expect(extractTitle('{"title":42}', 'structured')).toBe('');
    expect(extractTitle('[]', 'structured')).toBe('');
    expect(extractTitle('"Fix parser crash"', 'structured')).toBe('');
  });
});
