import { memo } from 'react';
import { MARKDOWN_SURFACE_CLASS, MarkdownBlock } from '@/components/Markdown';
import { healInline } from '@/lib/healInline';
import { normalizeLanguage } from '@/lib/language';
import { splitMarkdownBlocks } from '@/lib/markdownBlocks';
import { noteStreamDebugRender } from '@/lib/streamDebug';

interface StreamingMarkdownProps {
  children: string;
  streaming?: boolean;
}

function StreamingBlockPlaceholder({
  kind,
  language,
}: {
  kind: 'fence' | 'table';
  language: string;
}) {
  const isCode = kind === 'fence';

  return (
    <div
      role="status"
      data-streaming-placeholder={isCode ? 'code' : 'table'}
      className="my-4 overflow-hidden rounded-lg border border-border bg-[#171717]"
    >
      {isCode ? (
        <div className="flex h-8 items-center gap-2 border-b border-border bg-[#1d1d1d] px-3">
          <span className="font-mono text-[11px] font-medium tracking-wide text-muted-foreground">
            {normalizeLanguage(language).label}
          </span>
        </div>
      ) : null}
      <div className="flex items-center px-4 py-3.5">
        <span
          className={
            isCode
              ? 'shimmer-text font-mono text-[13px] leading-6'
              : 'shimmer-text text-sm'
          }
        >
          {isCode ? 'Writing code...' : 'Building table...'}
        </span>
      </div>
    </div>
  );
}

/**
 * Renders assistant Markdown as fence-aware top-level blocks.
 *
 * Completed blocks are keyed by position and memoized by source, so each block
 * renders (and highlights code) once. Only the trailing, still-changing block
 * is healed and re-rendered as chunks arrive. An open fence or table is held
 * back behind a placeholder until it closes or the stream ends. Finished and
 * history messages render the same blocks without healing or placeholders.
 */
export const StreamingMarkdown = memo(function StreamingMarkdown({
  children,
  streaming = false,
}: StreamingMarkdownProps) {
  noteStreamDebugRender('StreamingMarkdown');

  const { completed, open } = splitMarkdownBlocks(children);
  const openPlaceholder =
    streaming && open && (open.kind === 'fence' || open.kind === 'table')
      ? { kind: open.kind, language: open.language }
      : null;
  const openSource =
    open === null
      ? ''
      : streaming && open.kind === 'text'
        ? healInline(open.source)
        : open.source;
  const openRendered = openSource !== '' && !openPlaceholder;

  return (
    <div className={MARKDOWN_SURFACE_CLASS}>
      {completed.map((source, index) => (
        <MarkdownBlock key={`block-${index}`} source={source} />
      ))}
      {openPlaceholder ? (
        <StreamingBlockPlaceholder
          key={`placeholder-${completed.length}`}
          kind={openPlaceholder.kind}
          language={openPlaceholder.language}
        />
      ) : openRendered ? (
        <MarkdownBlock
          key={`open-${completed.length}`}
          source={openSource}
          streaming={streaming}
        />
      ) : null}
    </div>
  );
});
