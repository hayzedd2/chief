import { describe, expect, it } from 'vitest';
import { healInline } from '../../src/web/lib/healInline';

describe('healInline', () => {
  it('leaves balanced inline markdown unchanged', () => {
    for (const input of [
      'plain text',
      '**bold**',
      '*italic*',
      '_italic_',
      '__strong__',
      '~~struck~~',
      '`inline code`',
      '**bold *and italic***',
      '__bold _and italic___',
      '**bold** and *italic* and `code`',
      'a **bold** b ~~strike~~ c',
      '[label](https://example.com)',
      '![alt](https://example.com/a.png)',
    ]) {
      expect(healInline(input)).toBe(input);
    }
  });

  it('auto-closes unmatched emphasis, strikethrough, and code marks', () => {
    expect(healInline('**bold')).toBe('**bold**');
    expect(healInline('*italic')).toBe('*italic*');
    expect(healInline('_italic')).toBe('_italic_');
    expect(healInline('__strong')).toBe('__strong__');
    expect(healInline('~~strike')).toBe('~~strike~~');
    expect(healInline('`code')).toBe('`code`');
    expect(healInline('``code')).toBe('``code``');
    expect(healInline('``a`b')).toBe('``a`b``');
    expect(healInline('**bold *ital')).toBe('**bold *ital***');
    expect(healInline('__bold _ital')).toBe('__bold _ital___');
  });

  it('holds back trailing marker runs that are still arriving', () => {
    expect(healInline('hello *')).toBe('hello ');
    expect(healInline('hello **')).toBe('hello ');
    expect(healInline('hello _')).toBe('hello ');
    expect(healInline('hello __')).toBe('hello ');
    expect(healInline('hello ~')).toBe('hello ');
    expect(healInline('hello ~~')).toBe('hello ');
    expect(healInline('hello `')).toBe('hello ');
    expect(healInline('hello ``')).toBe('hello ');
    expect(healInline('2 *')).toBe('2 ');
    expect(healInline('snake_case_')).toBe('snake_case');
  });

  it('keeps trailing whitespace visible when auto-closing emphasis', () => {
    expect(healInline('**bold ')).toBe('**bold** ');
    expect(healInline('**bold *ital ')).toBe('**bold *ital*** ');
    expect(healInline('**bold\n')).toBe('**bold**\n');
  });

  it('keeps literal markers in paths, identifiers, math, and bullets', () => {
    expect(healInline('2 * 3')).toBe('2 * 3');
    expect(healInline('src/**/*.ts')).toBe('src/**/*.ts');
    expect(healInline('snake_case_name')).toBe('snake_case_name');
    expect(healInline('__init__.py')).toBe('__init__.py');
    expect(healInline('a_b_c')).toBe('a_b_c');
    expect(healInline('foo * bar')).toBe('foo * bar');
    expect(healInline('* bullet item')).toBe('* bullet item');
    expect(healInline('- bullet item')).toBe('- bullet item');
    expect(healInline('x / y')).toBe('x / y');
  });

  it('leaves markers in completed code spans and escapes untouched', () => {
    expect(healInline('`**not bold**`')).toBe('`**not bold**`');
    expect(healInline('a `snake_case` b')).toBe('a `snake_case` b');
    expect(healInline('a `*literal*` b')).toBe('a `*literal*` b');
    expect(healInline('`unclosed **bold')).toBe('`unclosed **bold`');
    expect(healInline('\\*escaped\\*')).toBe('\\*escaped\\*');
  });

  it('renders only the label of an incomplete link', () => {
    expect(healInline('[label](url')).toBe('label');
    expect(healInline('[label](')).toBe('label');
    expect(healInline('[**bold** label](https://example.com')).toBe('**bold** label');
    expect(healInline('**see [label](url')).toBe('**see label**');
    expect(healInline("[label](https://x.test/a 'title")).toBe('label');
  });

  it('hides incomplete images until their syntax is complete', () => {
    expect(healInline('![')).toBe('');
    expect(healInline('![alt')).toBe('');
    expect(healInline('![alt]')).toBe('');
    expect(healInline('![alt](')).toBe('');
    expect(healInline('![alt](url')).toBe('');
    expect(healInline('before ![alt](url')).toBe('before ');
    expect(healInline('![alt](url)')).toBe('![alt](url)');
    expect(healInline('![alt](url "title") after')).toBe('![alt](url "title") after');
    expect(healInline('**bold ![alt](url')).toBe('**bold** ');
  });

  it('handles multiline open blocks and embedded fenced code', () => {
    expect(healInline('**bold\nmore')).toBe('**bold\nmore**');
    expect(healInline('- item\n  ```ts\n  code')).toBe('- item');
    const completedListFence = '- item\n  ```ts\n  **not bold**\n  ```';
    expect(healInline(completedListFence)).toBe(completedListFence);
  });
});
