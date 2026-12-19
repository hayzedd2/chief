import { AssistantMessage } from '@/components/AssistantMessage';
import { UserMessage } from '@/components/UserMessage';
import { Alert } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import { groupLabel, isGroupRunning } from '@/lib/grouping';
import type { DisplayItem } from '@/lib/types';
import { cn } from '@/lib/utils';

interface TranscriptProps {
  items: DisplayItem[];
  active: boolean;
}

function itemSpacing(type: DisplayItem['type']): string {
  return type === 'user' || type === 'divider' ? 'mt-9' : 'mt-5';
}

export function Transcript({ items, active }: TranscriptProps) {
  return (
    <div className="flex flex-col">
      {items.map((item, index) => {
        const wrapperClass = cn(index > 0 && itemSpacing(item.type));

        switch (item.type) {
          case 'user':
            return (
              <div key={item.id} className={wrapperClass}>
                <UserMessage text={item.text} />
              </div>
            );
          case 'assistant':
            return (
              <div key={item.id} className={wrapperClass}>
                <AssistantMessage text={item.text} />
              </div>
            );
          case 'toolGroup':
            return (
              <div key={item.id} className={cn(wrapperClass, 'text-sm text-muted-foreground')}>
                {isGroupRunning(item) ? 'Using...' : groupLabel(item.calls)}
              </div>
            );
          case 'error':
            return (
              <div key={item.id} className={wrapperClass}>
                <Alert variant="destructive">{item.message}</Alert>
              </div>
            );
          case 'divider':
            return (
              <div key={item.id} className={cn(wrapperClass, 'flex items-center gap-3')}>
                <Separator className="flex-1" />
                <span className="text-xs font-medium text-muted-foreground">{item.label}</span>
                <Separator className="flex-1" />
              </div>
            );
        }
      })}

      {active ? (
        <div
          className={cn(
            'flex items-center gap-2 text-xs text-muted-foreground',
            items.length > 0 && 'mt-5',
          )}
          role="status"
        >
          <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground" aria-hidden="true" />
          Working...
        </div>
      ) : null}
    </div>
  );
}
