import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describe, expect, it } from 'vitest';
import { healInline } from '../../src/web/lib/healInline';
import { splitMarkdownBlocks } from '../../src/web/lib/markdownBlocks';

function renderMarkdown(markdown: string): string {
  return renderToStaticMarkup(
    React.createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, markdown),
  );
}

function renderParts(parts: string[]): string {
  return parts.map(renderMarkdown).join('');
}

function visibleText(html: string): string {
  return html
    .replace(/<pre[\s\S]*?<\/pre>/g, '')
    .replace(/<code[\s\S]*?<\/code>/g, '')
    .replace(/<[^>]+>/g, '');
}

function countCompletedFences(blocks: string[]): number {
  let count = 0;
  for (const block of blocks) {
    let open: { char: string; length: number } | null = null;
    for (const line of block.split('\n')) {
      if (!open) {
        const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (match && !(match[1]![0] === '`' && match[2]!.includes('`'))) {
          count += 1;
          open = { char: match[1]![0]!, length: match[1]!.length };
        }
      } else {
        const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
        if (match && match[1]![0] === open.char && match[1]!.length >= open.length) {
          open = null;
        }
      }
    }
  }
  return count;
}

function countCompletedTables(blocks: string[]): number {
  let count = 0;
  for (const block of blocks) {
    const lines = block.split('\n');
    for (let i = 0; i + 1 < lines.length; i += 1) {
      const delimiter = lines[i + 1]!;
      if (
        lines[i]!.includes('|') &&
        /^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/.test(
          delimiter,
        ) &&
        !/^ {0,3}[-+*][ \t]/.test(delimiter)
      ) {
        count += 1;
        i += 1;
      }
    }
  }
  return count;
}

function progressiveFrame(prefix: string) {
  const { completed, open } = splitMarkdownBlocks(prefix);
  const parts = [...completed];
  if (open?.kind === 'text') parts.push(healInline(open.source));
  const html = renderParts(parts);
  return { completed, open, parts, html };
}

const FIXTURES: Array<{ name: string; doc: string }> = [
  {
    name: 'long answer with formatting, table, and two code blocks',
    doc: `Here is **bold text** and *italic text* plus \`inline code\`.

A second paragraph with ~~struck~~ text and a [link](https://example.com/path).

- First bullet with **bold**
- Second bullet with \`code\`
- Third bullet

> A blockquote with *emphasis*.

### Heading

\`\`\`ts
const answer: number = 42;
console.log(answer);
\`\`\`

| Name | Value | Note |
| --- | :---: | ---: |
| alpha | 1 | first |
| beta | 2 | second |

Final paragraph with __strong__ and _em_ and a literal 2 * 3 and snake_case_name and __init__.py.

\`\`\`python
def greet(name):
    return f"hello {name}"
\`\`\`

Done.
`,
  },
  {
    name: 'inline edge cases, links, images, and loose lists',
    doc: `Paragraph with **bold**, *italic*, _under_, __strong__, ~~strike~~, and \`code **not bold**\`.

A link [docs](https://example.com/a_(b)) and an image ![logo](https://example.com/logo.png).

\`\`a\`b\`\` code and 2 * 3 and __init__.py.

- item one

- item two with **bold** and \`code\`

1. first
2. second

> quote with *em* and \`code\`

\`\`\`ts
const literal = "**not bold**";
\`\`\`

End.
`,
  },
  {
    name: 'table terminated by another block and paragraph before table',
    doc: `Intro line
a | b
--- | ---
c | d
Next row line

\`\`\`js
console.log("hello");
\`\`\`

| Key | Value |
| - | - |
| one | 1 |
| two | 2 |

Closing paragraph with **bold**.
`,
  },
];

describe('streaming prefix property', () => {
  it.each(FIXTURES)('$name: completed blocks stay stable and raw markers never leak', ({ doc }) => {
    let previousCompleted: string[] = [];

    for (let i = 0; i <= doc.length; i += 1) {
      const prefix = doc.slice(0, i);
      const { completed, open, html } = progressiveFrame(prefix);

      // Completed blocks must be a stable prefix as more text arrives.
      expect(completed.length).toBeGreaterThanOrEqual(previousCompleted.length);
      for (let k = 0; k < previousCompleted.length; k += 1) {
        expect(completed[k]).toBe(previousCompleted[k]);
      }
      previousCompleted = completed;

      const visible = visibleText(html);
      expect(visible, `raw ** at offset ${i}`).not.toContain('**');
      expect(visible, `raw __ at offset ${i}`).not.toContain('__');
      expect(visible, `raw ~~ at offset ${i}`).not.toContain('~~');
      expect(visible, `raw backtick at offset ${i}`).not.toContain('`');
      expect(visible, `raw fence at offset ${i}`).not.toContain('```');
      expect(visible, `raw table delimiter at offset ${i}`).not.toMatch(/\|\s*-{3,}/);

      const renderedPre = html.match(/<pre[\s>]/g)?.length ?? 0;
      expect(renderedPre, `unfinished fence rendered at offset ${i}`).toBe(
        countCompletedFences(completed),
      );
      const renderedTables = html.match(/<table[\s>]/g)?.length ?? 0;
      expect(renderedTables, `unfinished table rendered at offset ${i}`).toBe(
        countCompletedTables(completed),
      );

      if (open?.kind === 'fence') {
        expect(open.language).not.toContain('`');
      }
      if (open?.kind === 'table') {
        expect(partsLength(prefix)).toBe(completed.length);
      }
    }
  });

  it('never puts an unfinished fence or table into the renderable parts', () => {
    for (const { doc } of FIXTURES) {
      for (let i = 0; i <= doc.length; i += 1) {
        const { completed, open, parts } = progressiveFrame(doc.slice(0, i));
        if (open?.kind === 'fence' || open?.kind === 'table') {
          expect(parts).toEqual(completed);
        }
      }
    }
  });
});

function partsLength(prefix: string): number {
  const { completed, open } = splitMarkdownBlocks(prefix);
  return completed.length + (open?.kind === 'text' ? 1 : 0);
}
