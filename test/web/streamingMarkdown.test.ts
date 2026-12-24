import React from 'react';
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
});
