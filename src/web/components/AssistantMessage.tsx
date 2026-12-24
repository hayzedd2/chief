import { memo } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { StreamingMarkdown } from '@/components/StreamingMarkdown';
import { formatDuration, formatTokensPerSecond } from '@/lib/messageMetrics';
import { noteStreamDebugRender } from '@/lib/streamDebug';

interface AssistantMessageProps {
  text: string;
  durationMs?: number;
  tokensPerSecond?: number;
  streaming?: boolean;
}

export const AssistantMessage = memo(function AssistantMessage({
  text,
  durationMs,
  tokensPerSecond,
  streaming = false,
}: AssistantMessageProps) {
  noteStreamDebugRender('AssistantMessage');
  const hasMetrics =
    (typeof durationMs === 'number' && durationMs > 0) ||
    (typeof tokensPerSecond === 'number' && tokensPerSecond > 0);

  return (
    <div className="group/message">
      <StreamingMarkdown streaming={streaming}>{text}</StreamingMarkdown>
      <div className="mt-2 flex items-center gap-2.5" role="group" aria-label="Message actions">
        {hasMetrics ? (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
            {typeof durationMs === 'number' && durationMs > 0 ? (
              <span>{formatDuration(durationMs)}</span>
            ) : null}
            {typeof durationMs === 'number' &&
            durationMs > 0 &&
            typeof tokensPerSecond === 'number' &&
            tokensPerSecond > 0 ? (
              <span aria-hidden="true">·</span>
            ) : null}
            {typeof tokensPerSecond === 'number' && tokensPerSecond > 0 ? (
              <span>{formatTokensPerSecond(tokensPerSecond)}</span>
            ) : null}
          </span>
        ) : null}
        <CopyButton text={text} tooltip="Copy message" />
      </div>
    </div>
  );
});
