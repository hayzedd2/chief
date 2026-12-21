import { Ban, Check, ChevronRight, CircleX, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ToolCallDetails } from '@/components/ToolCallDetails';
import { PermissionCard } from '@/components/PermissionCard';
import { summarizeToolCall } from '@/components/toolRenderers';
import { toolDisplayName } from '@/lib/grouping';
import type { PermissionDecider, ShellInfo, ToolCall, ToolStatus } from '@/lib/types';
import { cn } from '@/lib/utils';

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
  if (status === 'interrupted') {
    return (
      <span className="inline-flex shrink-0 text-muted-foreground" role="img" aria-label="Interrupted">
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

export function ToolCallRow({
  call,
  onDecision,
  shells,
  shellsLoaded,
  onStopShell,
}: {
  call: ToolCall;
  onDecision: PermissionDecider;
  shells?: readonly ShellInfo[];
  shellsLoaded?: boolean;
  onStopShell?: (id: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const displayName = toolDisplayName(call.name);
  const summary = summarizeToolCall(call);
  const pending = call.permission?.state === 'pending' && call.status === 'running';
  const allowed = call.permission?.state === 'allowed';
  const denied = call.permission?.state === 'denied' || call.status === 'denied';
  const interrupted = call.status === 'interrupted';
  const isSimpleRead = call.name === 'read_file' && !pending;

  if (isSimpleRead) {
    return (
      <div className="flex w-full items-center gap-2 px-1.5 py-1 text-left text-[13px]">
        <span className="shrink-0 font-medium text-[#d4d4d4]">{displayName}</span>
        {summary ? (
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
            title={summary}
          >
            {summary}
          </span>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
        {call.status === 'error' ? (
          <span className="shrink-0 text-[11px] font-medium text-destructive">
            {call.result?.output || 'Error'}
          </span>
        ) : interrupted ? (
          <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
            Interrupted
          </span>
        ) : call.status === 'running' ? (
          <LoaderCircle
            className="size-3 shrink-0 animate-spin text-muted-foreground"
            aria-label="Running"
          />
        ) : null}
      </div>
    );
  }

  return (
    <Collapsible
      open={pending || open}
      onOpenChange={(next) => {
        if (!pending) setOpen(next);
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <CollapsibleTrigger
            className={cn(
              'group/call flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] outline-none transition-colors hover:bg-[#1e1e1e] focus-visible:bg-[#1e1e1e]',
              pending && 'bg-[#1e1e1e]',
            )}
          >
            <ChevronRight
              className="size-3 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/call:rotate-90"
              aria-hidden="true"
            />
            <span className="shrink-0 font-medium text-[#d4d4d4]">{displayName}</span>
            {summary ? (
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                {summary}
              </span>
            ) : (
              <span className="min-w-0 flex-1" />
            )}
            {interrupted ? (
              <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
                Interrupted
              </span>
            ) : allowed ? (
              <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
                Allowed
              </span>
            ) : denied ? (
              <span className="shrink-0 text-[11px] font-medium text-destructive">
                Denied
              </span>
            ) : null}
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
          {pending ? (
            <PermissionCard call={call} onDecision={onDecision} />
          ) : (
            <ToolCallDetails
              call={call}
              shells={shells}
              shellsLoaded={shellsLoaded}
              onStopShell={onStopShell}
            />
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
