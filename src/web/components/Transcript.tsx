import { Check, CircleAlert, CircleX, Square } from 'lucide-react';
import { AssistantMessage } from '@/components/AssistantMessage';
import { PlanCard } from '@/components/PlanCard';
import { QuestionCard } from '@/components/QuestionCard';
import { ThinkingBlock } from '@/components/ThinkingBlock';
import { ToolGroup } from '@/components/ToolGroup';
import { UserMessage } from '@/components/UserMessage';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import {
  shellNoticeLabel,
  type DisplayItem,
  type PermissionDecider,
  type ShellInfo,
  type ShellNotice,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { Blocks } from "loading-dev";
import { noteStreamDebugRender } from '@/lib/streamDebug';


interface TranscriptProps {
  items: DisplayItem[];
  active: boolean;
  shellNotices: ShellNotice[];
  shells: readonly ShellInfo[];
  shellsLoaded: boolean;
  onStopShell: (id: string) => Promise<void>;
  onDecision: PermissionDecider;
  onAnswer: (text: string) => Promise<boolean>;
}

function itemSpacing(type: DisplayItem['type']): string {
  return type === 'user' || type === 'divider' ? 'mt-9' : 'mt-5';
}

export function Transcript({
  items,
  active,
  shellNotices,
  shells,
  shellsLoaded,
  onStopShell,
  onDecision,
  onAnswer,
}: TranscriptProps) {
  noteStreamDebugRender('Transcript');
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
          case 'thinking':
            return (
              <div key={item.id} className={wrapperClass}>
                <ThinkingBlock
                  text={item.text}
                  durationMs={item.durationMs}
                  streaming={item.streaming}
                />
              </div>
            );
          case 'assistant':
            return (
              <div key={item.id} className={wrapperClass}>
                <AssistantMessage
                  text={item.text}
                  durationMs={item.durationMs}
                  tokensPerSecond={item.tokensPerSecond}
                  streaming={item.streaming}
                />
              </div>
            );
          case 'plan':
            return (
              <div key={item.id} className={wrapperClass}>
                <PlanCard steps={item.steps} />
              </div>
            );
          case 'question': {
            const answered = items
              .slice(index + 1)
              .some((later) => later.type === 'user');
            return (
              <div key={item.id} className={wrapperClass}>
                <QuestionCard
                  question={item.question}
                  options={item.options}
                  descriptions={item.descriptions}
                  answered={answered}
                  active={active}
                  onAnswer={onAnswer}
                />
              </div>
            );
          }
          case 'toolGroup':
            return (
              <div key={item.id} className={wrapperClass}>
                <ToolGroup
                  group={item}
                  onDecision={onDecision}
                  shells={shells}
                  shellsLoaded={shellsLoaded}
                  onStopShell={onStopShell}
                />
              </div>
            );
          case 'error':
            return (
              <div key={item.id} className={wrapperClass}>
                <Alert variant="destructive">
                  <CircleAlert aria-hidden="true" />
                  <AlertTitle>Error</AlertTitle>
                  <AlertDescription className="break-words whitespace-pre-wrap">
                    {item.message}
                  </AlertDescription>
                </Alert>
              </div>
            );
          case 'divider':
            return (
              <div key={item.id} className={cn(wrapperClass, 'flex items-center gap-4')}>
                <Separator className="h-px flex-1 bg-[#2a2a2a]" />
                <span className="shrink-0 text-[12px] font-normal text-muted-foreground">
                  {item.label}
                </span>
                <Separator className="h-px flex-1 bg-[#2a2a2a]" />
              </div>
            );
        }
      })}

      {shellNotices.map((notice) => (
        <div
          key={`shell-notice-${notice.id}`}
          role="status"
          className={cn(
            'flex items-start gap-2 text-xs text-muted-foreground',
            items.length > 0 && 'mt-4',
          )}
        >
          <span className="mt-0.5 inline-flex shrink-0" aria-hidden="true">
            {notice.status === 'stopped' ? (
              <Square className="size-3 fill-current" />
            ) : notice.status === 'failed' ? (
              <CircleX className="size-3.5 text-destructive" />
            ) : (
              <Check className="size-3.5" />
            )}
          </span>
          <span className="min-w-0 break-words">{shellNoticeLabel(notice)}</span>
        </div>
      ))}

      {active ? (
        <div
          className={cn('flex items-center gap-1 text-xs', items.length > 0 && 'mt-5')}
          role="status"
        >
          <Blocks className="text-muted-foreground opacity-40" size={16} />
          <span className="shimmer-text">Working</span>
        </div>
      ) : null}
    </div>
  );
}
