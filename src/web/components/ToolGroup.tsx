import { ChevronRight, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ToolCallRow } from '@/components/ToolCallRow';
import { groupLabel, isGroupRunning } from '@/lib/grouping';
import type { ToolGroupDisplayItem } from '@/lib/types';

export function ToolGroup({ group }: { group: ToolGroupDisplayItem }) {
  const [open, setOpen] = useState(false);
  const running = isGroupRunning(group);
  const label = groupLabel(group.calls);
  const detail = label.replace(/^Used\s+/, '');

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="group/group-trigger -ml-2 h-7 max-w-full justify-start gap-1.5 px-2 text-sm font-normal text-muted-foreground hover:bg-muted/40 hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <ChevronRight
            className="size-3.5 shrink-0 transition-transform group-data-[state=open]/group-trigger:rotate-90"
            aria-hidden="true"
          />
          {running ? (
            <span className="inline-flex min-w-0 items-center gap-2">
              <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
              <span>Using...</span>
            </span>
          ) : (
            <span className="min-w-0 truncate">
              <span className="text-muted-foreground">Used</span>{' '}
              <span className="font-medium text-foreground">{detail}</span>
            </span>
          )}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1 ml-2.5 border-l border-border pl-3">
          <div className="flex flex-col gap-0.5">
            {group.calls.map((call) => (
              <ToolCallRow key={call.id} call={call} />
            ))}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
