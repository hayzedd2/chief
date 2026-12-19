import { Ban, Check, ChevronRight, CircleX, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ToolCallDetails } from '@/components/ToolCallDetails';
import { summarizeToolCall } from '@/components/toolRenderers';
import { toolDisplayName } from '@/lib/grouping';
import type { ToolCall, ToolStatus } from '@/lib/types';

function StatusIcon({ status }: { status: ToolStatus }) {
  if (status === 'running') {
    return (
      <span className="inline-flex shrink-0 text-muted-foreground" role="img" aria-label="Running">
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      </span>
    );
  }
  if (status === 'success') {
    return (
      <span className="inline-flex shrink-0 text-muted-foreground" role="img" aria-label="Completed">
        <Check className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (status === 'denied') {
    return (
      <span className="inline-flex shrink-0 text-destructive" role="img" aria-label="Denied">
        <Ban className="size-3.5" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 text-destructive" role="img" aria-label="Error">
      <CircleX className="size-3.5" aria-hidden="true" />
    </span>
  );
}

export function ToolCallRow({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState(false);
  const displayName = toolDisplayName(call.name);
  const summary = summarizeToolCall(call);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <CollapsibleTrigger className="group/call flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/50">
            <ChevronRight
              className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/call:rotate-90"
              aria-hidden="true"
            />
            <span className="shrink-0 font-medium text-foreground">{displayName}</span>
            {summary ? (
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                {summary}
              </span>
            ) : (
              <span className="min-w-0 flex-1" />
            )}
            <StatusIcon status={call.status} />
          </CollapsibleTrigger>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          align="start"
          className="max-w-md font-mono break-all"
        >
          {summary || displayName}
        </TooltipContent>
      </Tooltip>
      <CollapsibleContent>
        <div className="mt-1.5 mb-3 ml-5">
          <ToolCallDetails call={call} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
