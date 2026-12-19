import { Alert } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import { groupLabel, isGroupRunning } from '@/lib/grouping';
import type { DisplayItem } from '@/lib/types';

interface TranscriptProps {
  items: DisplayItem[];
  active: boolean;
}

/**
 * Temporary transcript scaffold for step 1. Message, tool-group, and
 * permission renderers replace these placeholders in the next steps.
 */
export function Transcript({ items, active }: TranscriptProps) {
  return (
    <div className="flex flex-col gap-6">
      {items.map((item) => {
        switch (item.type) {
          case 'user':
            return (
              <div key={item.id} className="flex justify-end">
                <div className="max-w-[80%] rounded-2xl bg-muted px-4 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap">
                  {item.text}
                </div>
              </div>
            );
          case 'assistant':
            return (
              <div key={item.id} className="text-sm leading-relaxed whitespace-pre-wrap">
                {item.text}
              </div>
            );
          case 'toolGroup':
            return (
              <div key={item.id} className="text-sm text-muted-foreground">
                {isGroupRunning(item) ? 'Using...' : groupLabel(item.calls)}
              </div>
            );
          case 'error':
            return (
              <Alert key={item.id} variant="destructive">
                {item.message}
              </Alert>
            );
          case 'divider':
            return (
              <div key={item.id} className="flex items-center gap-3">
                <Separator className="flex-1" />
                <span className="text-xs text-muted-foreground">{item.label}</span>
                <Separator className="flex-1" />
              </div>
            );
        }
      })}

      {active ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground" />
          Working...
        </div>
      ) : null}
    </div>
  );
}
