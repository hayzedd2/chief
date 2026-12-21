import { ChevronRight, LoaderCircle } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { FileChangeList, isFileChangeCall } from '@/components/FileChangeList';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ToolCallRow } from '@/components/ToolCallRow';
import { groupLabel, hasPendingPermission, isGroupRunning } from '@/lib/grouping';
import type {
  PermissionDecider,
  ShellInfo,
  ToolCall,
  ToolGroupDisplayItem,
} from '@/lib/types';

interface ToolGroupProps {
  group: ToolGroupDisplayItem;
  onDecision: PermissionDecider;
  shells?: readonly ShellInfo[];
  shellsLoaded?: boolean;
  onStopShell?: (id: string) => Promise<void>;
}

function sameCall(a: ToolCall, b: ToolCall): boolean {
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.args !== b.args ||
    a.status !== b.status ||
    (a.result === null) !== (b.result === null) ||
    a.result?.ok !== b.result?.ok ||
    a.result?.output !== b.result?.output ||
    (a.permission === null) !== (b.permission === null) ||
    a.permission?.state !== b.permission?.state ||
    a.permission?.preview !== b.permission?.preview ||
    a.permission?.decision !== b.permission?.decision
  ) {
    return false;
  }
  return true;
}

function sameToolGroup(previous: ToolGroupProps, next: ToolGroupProps): boolean {
  if (
    previous.group.id !== next.group.id ||
    previous.group.calls.length !== next.group.calls.length ||
    previous.onDecision !== next.onDecision ||
    previous.onStopShell !== next.onStopShell ||
    previous.shellsLoaded !== next.shellsLoaded
  ) {
    return false;
  }
  const hasShell = next.group.calls.some((call) => call.name.startsWith('shell'));
  if (hasShell && previous.shells !== next.shells) return false;
  for (let index = 0; index < next.group.calls.length; index += 1) {
    if (!sameCall(previous.group.calls[index]!, next.group.calls[index]!)) return false;
  }
  return true;
}

export const ToolGroup = memo(function ToolGroup({
  group,
  onDecision,
  shells,
  shellsLoaded,
  onStopShell,
}: ToolGroupProps) {
  const [open, setOpen] = useState(false);

  const fileChanges = group.calls.filter(isFileChangeCall);
  const otherCalls = group.calls.filter((call) => !isFileChangeCall(call));

  const otherPending = otherCalls.some(
    (call) => call.status === 'running' && call.permission?.state === 'pending',
  );
  const otherRunning = otherCalls.some((call) => call.status === 'running');
  const anyPending = hasPendingPermission(group);
  const anyRunning = isGroupRunning(group);

  const summaryCalls = otherCalls.length > 0 ? otherCalls : group.calls;
  const label = groupLabel(summaryCalls);
  const detail = label.replace(/^Used\s+/, '');

  useEffect(() => {
    if (otherPending) setOpen(true);
  }, [otherPending]);

  // If every call is a write_file / edit_file, display the stacked file-change card directly
  if (otherCalls.length === 0 && fileChanges.length > 0) {
    return (
      <div className="space-y-1.5">
        {anyRunning && !anyPending ? (
          <div className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            <span>Editing files...</span>
          </div>
        ) : null}
        <FileChangeList calls={fileChanges} onDecision={onDecision} />
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <Collapsible
        open={open || otherPending}
        onOpenChange={(next) => {
          if (!otherPending) setOpen(next);
        }}
      >
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="group/group-trigger -ml-1.5 h-6 max-w-full justify-start gap-1.5 rounded-md px-1.5 text-[13px] font-normal text-muted-foreground hover:bg-[#1e1e1e] hover:text-foreground focus-visible:bg-[#1e1e1e]"
          >
            {otherRunning ? (
              <span className="inline-flex min-w-0 items-center gap-2">
                <LoaderCircle className="size-3 shrink-0 animate-spin" aria-hidden="true" />
                <span>Working on tools...</span>
              </span>
            ) : (
              <span className="min-w-0 truncate">
                <span className="text-muted-foreground">Used</span>{' '}
                <span className="font-medium text-[#d4d4d4]">{detail}</span>
              </span>
            )}
            <ChevronRight
              className="size-3 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/group-trigger:rotate-90"
              aria-hidden="true"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="mt-1.5 ml-1.5 border-l border-[#2e2e2e] pl-3">
            <div className="flex flex-col gap-0.5">
              {otherCalls.map((call) => (
                <ToolCallRow
                  key={call.id}
                  call={call}
                  onDecision={onDecision}
                  shells={shells}
                  shellsLoaded={shellsLoaded}
                  onStopShell={onStopShell}
                />
              ))}
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>

      {fileChanges.length > 0 ? (
        <FileChangeList calls={fileChanges} onDecision={onDecision} />
      ) : null}
    </div>
  );
}, sameToolGroup);
