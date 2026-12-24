import { describe, expect, it } from 'vitest';
import { splitMarkdownBlocks } from '../../src/web/lib/markdownBlocks';

describe('splitMarkdownBlocks', () => {
  it('returns no blocks for empty or whitespace-only input', () => {
    expect(splitMarkdownBlocks('')).toEqual({ completed: [], open: null });
    expect(splitMarkdownBlocks('  \n\t\n')).toEqual({ completed: [], open: null });
  });

  it('keeps the trailing paragraph open until a blank line settles it', () => {
    expect(splitMarkdownBlocks('hello')).toEqual({
      completed: [],
      open: { source: 'hello', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('hello\nworld')).toEqual({
      completed: [],
      open: { source: 'hello\nworld', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('hello\n\nworld')).toEqual({
      completed: ['hello'],
      open: { source: 'world', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('hello\n\n')).toEqual({
      completed: ['hello'],
      open: null,
    });
  });

  it('completes ATX and setext headings', () => {
    expect(splitMarkdownBlocks('# Head\n')).toEqual({
      completed: ['# Head'],
      open: null,
    });
    expect(splitMarkdownBlocks('# Head\ntext')).toEqual({
      completed: ['# Head'],
      open: { source: 'text', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('Title\n---\nnext')).toEqual({
      completed: ['Title\n---'],
      open: { source: 'next', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('Title\n===\n')).toEqual({
      completed: ['Title\n==='],
      open: null,
    });
  });

  it('completes thematic breaks but does not treat setext underlines as breaks', () => {
    expect(splitMarkdownBlocks('---\nnext')).toEqual({
      completed: ['---'],
      open: { source: 'next', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('Paragraph\n***\nnext')).toEqual({
      completed: ['Paragraph', '***'],
      open: { source: 'next', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('Paragraph\n---\nnext')).toEqual({
      completed: ['Paragraph\n---'],
      open: { source: 'next', kind: 'text', language: '' },
    });
  });

  it('tracks open fenced code blocks with their language', () => {
    expect(splitMarkdownBlocks('```ts\nconst a = 1;')).toEqual({
      completed: [],
      open: {
        source: '```ts\nconst a = 1;',
        kind: 'fence',
        language: 'ts',
      },
    });
    // A closing fence without a newline may still grow into a longer fence or
    // info text, so streaming keeps the block open until the line completes.
    expect(splitMarkdownBlocks('```ts\nconst a = 1;\n```')).toEqual({
      completed: [],
      open: {
        source: '```ts\nconst a = 1;\n```',
        kind: 'fence',
        language: 'ts',
      },
    });
    expect(splitMarkdownBlocks('```ts\nconst a = 1;\n```\nnext')).toEqual({
      completed: ['```ts\nconst a = 1;\n```'],
      open: { source: 'next', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('~~~python\nprint(1)\n~~~~\n')).toEqual({
      completed: ['~~~python\nprint(1)\n~~~~'],
      open: null,
    });
  });

  it('requires a matching closing fence and rejects backticks in a backtick info string', () => {
    expect(splitMarkdownBlocks('````ts\n```\ncode')).toEqual({
      completed: [],
      open: {
        source: '````ts\n```\ncode',
        kind: 'fence',
        language: 'ts',
      },
    });
    expect(splitMarkdownBlocks('```a`b\nplain text')).toEqual({
      completed: [],
      open: { source: '```a`b\nplain text', kind: 'text', language: '' },
    });
  });

  it('recognizes open tables from a header and a growing delimiter row', () => {
    expect(splitMarkdownBlocks('a | b\n| -')).toEqual({
      completed: [],
      open: { source: 'a | b\n| -', kind: 'table', language: '' },
    });
    expect(splitMarkdownBlocks('a | b\n--- | ---\nc | d\n')).toEqual({
      completed: [],
      open: {
        source: 'a | b\n--- | ---\nc | d',
        kind: 'table',
        language: '',
      },
    });
  });

  it('completes a table at a blank line or a new top-level block', () => {
    const table = '| Name | Value |\n| --- | --- |\n| a | 1 |';
    expect(splitMarkdownBlocks(`${table}\n\nnext`)).toEqual({
      completed: [table],
      open: { source: 'next', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks(`${table}\n# Next\n`)).toEqual({
      completed: [table, '# Next'],
      open: null,
    });
    expect(splitMarkdownBlocks(`${table}\n- item\n`)).toEqual({
      completed: [table],
      open: { source: '- item', kind: 'text', language: '' },
    });
  });

  it('treats a plain GFM row as part of the table, not as a terminator', () => {
    const prefix = 'a | b\n--- | ---\nc | d\nplain row';
    expect(splitMarkdownBlocks(prefix)).toEqual({
      completed: [],
      open: { source: prefix, kind: 'table', language: '' },
    });
    expect(splitMarkdownBlocks(`${prefix}\n\nnext`)).toEqual({
      completed: [prefix],
      open: { source: 'next', kind: 'text', language: '' },
    });
  });

  it('does not mistake a bullet list delimiter for a table', () => {
    expect(splitMarkdownBlocks('a | b\n- | -\nnext')).toEqual({
      completed: ['a | b'],
      open: { source: '- | -\nnext', kind: 'text', language: '' },
    });
  });

  it('splits a table header off the end of a preceding paragraph line', () => {
    expect(splitMarkdownBlocks('intro\na | b\n--- | ---\nc | d\n\nnext')).toEqual({
      completed: ['intro', 'a | b\n--- | ---\nc | d'],
      open: { source: 'next', kind: 'text', language: '' },
    });
  });

  it('keeps loose lists and nested fenced code together', () => {
    expect(splitMarkdownBlocks('- one\n\n- two\n\nnext')).toEqual({
      completed: ['- one\n\n- two'],
      open: { source: 'next', kind: 'text', language: '' },
    });
    expect(
      splitMarkdownBlocks('- one\n  ```ts\n  code\n  ```\n- two\n\nnext'),
    ).toEqual({
      completed: ['- one\n  ```ts\n  code\n  ```\n- two'],
      open: { source: 'next', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('- one\n- two')).toEqual({
      completed: [],
      open: { source: '- one\n- two', kind: 'text', language: '' },
    });
  });

  it('separates blocks that interrupt a paragraph without a blank line', () => {
    expect(splitMarkdownBlocks('para\n# heading\ntext')).toEqual({
      completed: ['para', '# heading'],
      open: { source: 'text', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('para\n```js\ncode')).toEqual({
      completed: ['para'],
      open: { source: '```js\ncode', kind: 'fence', language: 'js' },
    });
    // Ordered lists starting above 1 cannot interrupt a paragraph.
    expect(splitMarkdownBlocks('para\n2. item')).toEqual({
      completed: [],
      open: { source: 'para\n2. item', kind: 'text', language: '' },
    });
  });

  it('closes blockquotes at a blank line and keeps lazy continuation lines', () => {
    expect(splitMarkdownBlocks('> quote\ncontinued\n\nnext')).toEqual({
      completed: ['> quote\ncontinued'],
      open: { source: 'next', kind: 'text', language: '' },
    });
    expect(splitMarkdownBlocks('> quote\n# heading\n')).toEqual({
      completed: ['> quote', '# heading'],
      open: null,
    });
  });
});
