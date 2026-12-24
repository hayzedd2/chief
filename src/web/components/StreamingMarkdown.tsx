import { memo } from 'react';
import { MARKDOWN_SURFACE_CLASS, MarkdownBlock } from '@/components/Markdown';
import { healInline } from '@/lib/healInline';
import { splitMarkdownBlocks } from '@/lib/markdownBlocks';
import { noteStreamDebugRender } from '@/lib/streamDebug';

interface StreamingMarkdownProps {
  children: string;
  streaming?: boolean;
}

/**
 * Renders assistant Markdown as fence-aware top-level blocks.
 *
 * Completed blocks are keyed by position and memoized by source, so each block
 * renders (and highlights code) once. Only the trailing, still-changing block
 * is healed and re-rendered as chunks arrive. Finished and history messages
 * use the same block structure, so the final output matches the last streamed
 * frame with held-back blocks rendered normally.
 */
export const StreamingMarkdown = memo(function StreamingMarkdown({
  children,
  streaming = false,
}: StreamingMarkdownProps) {
  noteStreamDebugRender('StreamingMarkdown');

  const { completed, open } = splitMarkdownBlocks(children);
  const openSource =
    open === null
      ? ''
      : open.kind === 'text'
        ? healInline(open.source)
        : open.source;
  const openRendered = openSource !== '' && (streaming ? open?.kind === 'text' : true);

  return (
    <div className={MARKDOWN_SURFACE_CLASS}>
      {completed.map((source, index) => (
        <MarkdownBlock key={`block-${index}`} source={source} />
      ))}
      {openRendered ? (
        <MarkdownBlock
          key={`open-${completed.length}`}
          source={openSource}
          streaming={streaming}
        />
      ) : null}
    </div>
  );
});
