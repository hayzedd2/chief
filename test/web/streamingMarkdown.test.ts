import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { noteStreamDebugRender } = vi.hoisted(() => ({
  noteStreamDebugRender: vi.fn(),
}));

vi.mock('../../src/web/lib/streamDebug', () => ({
  noteStreamDebugRender,
  STREAM_DEBUG_ENABLED: false,
}));

import { StreamingMarkdown } from '../../src/web/components/StreamingMarkdown';

function markdownBlockRenders(): number {
  return noteStreamDebugRender.mock.calls.filter(([name]) => name === 'MarkdownBlock').length;
}

function renderHtml(text: string, streaming: boolean): string {
  return renderToStaticMarkup(
    React.createElement(StreamingMarkdown, { streaming }, text),
  );
}

describe('StreamingMarkdown', () => {
  let renderer: ReactTestRenderer | null = null;

  beforeEach(() => {
    noteStreamDebugRender.mockClear();
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  function renderText(text: string, streaming = true): void {
    act(() => {
      if (!renderer) {
        renderer = create(
          React.createElement(StreamingMarkdown, { streaming }, text),
        );
      } else {
        renderer.update(React.createElement(StreamingMarkdown, { streaming }, text));
      }
    });
  }

  it('renders each completed block exactly once across ~2000 streamed chunks', () => {
    const blockCount = 2000;
    let text = '';
    for (let index = 0; index < blockCount; index += 1) {
      text += `Block ${index} with **bold** text.\n\n`;
      renderText(text);
    }

    expect(markdownBlockRenders()).toBe(blockCount);
  }, 30_000);

  it('heals the open block without rerendering completed blocks', () => {
    renderText('First paragraph.\n\n');
    const firstRenderCount = markdownBlockRenders();
    expect(firstRenderCount).toBe(1);

    renderText('First paragraph.\n\n**bold');
    expect(markdownBlockRenders()).toBe(firstRenderCount + 1);

    // The healed preview is identical once the closing marker arrives.
    renderText('First paragraph.\n\n**bold**');
    expect(markdownBlockRenders()).toBe(firstRenderCount + 1);

    renderText('First paragraph.\n\n**bold** text');
    expect(markdownBlockRenders()).toBe(firstRenderCount + 2);
  });

  it('holds an open code fence behind a shimmering language placeholder', () => {
    const open = 'Intro.\n\n```ts\nconst answer = 42;';
    const streamed = renderHtml(open, true);
    expect(streamed).toContain('data-streaming-placeholder="code"');
    expect(streamed).toContain('Writing code...');
    expect(streamed).toContain('TypeScript');
    expect(streamed).toContain('shimmer-text');
    expect(streamed).not.toContain('<pre');
    expect(streamed).not.toContain('const answer');

    const closed = renderHtml(`${open}\n\`\`\`\n`, true);
    expect(closed).not.toContain('Writing code...');
    expect(closed).not.toContain('data-streaming-placeholder');
    expect(closed).toContain('<pre');
    expect(closed).toContain('answer');
    expect(closed).toContain('TypeScript');
  });

  it('holds an open table behind a shimmering placeholder until it settles', () => {
    const openTable = 'Before.\n\n| Name | Value |\n| --- | --- |\n| alpha | 1 |';
    const streamed = renderHtml(openTable, true);
    expect(streamed).toContain('data-streaming-placeholder="table"');
    expect(streamed).toContain('Building table...');
    expect(streamed).toContain('shimmer-text');
    expect(streamed).not.toContain('<table');
    expect(streamed).not.toContain('alpha');

    const closed = renderHtml(`${openTable}\n\nAfter.`, true);
    expect(closed).not.toContain('Building table...');
    expect(closed).toContain('<table');
    expect(closed).toContain('alpha');
    expect(closed).toContain('After.');
  });

  it('renders held-back blocks normally when the stream ends', () => {
    const fence = 'Intro.\n\n```py\nprint("hi")';
    const streamedFence = renderHtml(fence, true);
    const finishedFence = renderHtml(fence, false);
    expect(streamedFence).toContain('Writing code...');
    expect(streamedFence).not.toContain('<pre');
    expect(finishedFence).not.toContain('Writing code...');
    expect(finishedFence).toContain('<pre');
    expect(finishedFence).toContain('Python');
    expect(finishedFence).toContain('print');

    const table = '| A | B |\n| --- | --- |\n| x |';
    const streamedTable = renderHtml(table, true);
    const finishedTable = renderHtml(table, false);
    expect(streamedTable).toContain('Building table...');
    expect(streamedTable).not.toContain('<table');
    expect(finishedTable).not.toContain('Building table...');
    expect(finishedTable).toContain('<table');
    expect(finishedTable).toContain('x');
  });

  it('matches finished and history rendering at the end of a stream', () => {
    const doc = `Here is **bold** and *italic* with \`inline\`.

| Name | Value |
| --- | --- |
| one | 1 |

\`\`\`ts
const first = 1;
\`\`\`

Final paragraph with [a link](https://example.com).

\`\`\`python
def greet(name):
    return name
\`\`\`
`;
    expect(renderHtml(doc, true)).toBe(renderHtml(doc, false));
  });

  it('only swaps held-back blocks between the last streamed frame and finished render', () => {
    const settled = 'Intro with **bold**.\n\nTail remains.\n\n';
    const prefix = `${settled}\`\`\`ts\nconst second = 2;`;
    const completedOnly = renderHtml(settled, true);
    const completedInner = completedOnly.slice(0, -'</div>'.length);
    const lastFrame = renderHtml(prefix, true);
    const finished = renderHtml(prefix, false);

    expect(lastFrame.startsWith(completedInner)).toBe(true);
    expect(finished.startsWith(completedInner)).toBe(true);
    expect(lastFrame.slice(completedInner.length)).toContain('Writing code...');
    expect(finished.slice(completedInner.length)).toContain('<pre');
  });

  it('does not heal the trailing text block after streaming ends', () => {
    const doc = 'Ends with 2 *';
    expect(renderHtml(doc, true)).not.toContain('2 *');
    expect(renderHtml(doc, false)).toContain('2 *');
  });
});
