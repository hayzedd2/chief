import { ChevronDown } from 'lucide-react';
import { memo, useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { formatDuration } from '@/lib/messageMetrics';
import { noteStreamDebugRender } from '@/lib/streamDebug';
import { cn } from '@/lib/utils';

function thoughtDuration(durationMs: number): string {
  return formatDuration(durationMs).replace(/\.0s$/, 's');
}

export const ThinkingBlock = memo(function ThinkingBlock({
  text,
  durationMs,
  streaming = false,
}: {
  text: string;
  durationMs?: number;
  streaming?: boolean;
}) {
  noteStreamDebugRender('ThinkingBlock');
  const [open, setOpen] = useState(streaming);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="group/thought -ml-1 inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[13px] text-[#d4d4d4] outline-none hover:bg-[#1e1e1e] focus-visible:bg-[#1e1e1e]"
        >
          <span className="font-medium">{streaming ? 'Thinking' : 'Thought'}</span>
          {typeof durationMs === 'number' && durationMs > 0 ? (
            <span className="text-muted-foreground tabular-nums">
              {thoughtDuration(durationMs)}
            </span>
          ) : null}
          <ChevronDown
            className={cn(
              'size-3 text-muted-foreground transition-transform',
              open && 'rotate-180',
            )}
            aria-hidden="true"
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 ml-1 border-l border-[#2e2e2e] pl-3 text-[13px] leading-6 whitespace-pre-wrap text-[#a8a8a8]">
          {text}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
});
