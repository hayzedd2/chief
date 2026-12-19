import { useMemo } from 'react';
import { Composer } from '@/components/Composer';
import { Transcript } from '@/components/Transcript';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useMockChat } from '@/hooks/useMockChat';
import { groupEvents } from '@/lib/grouping';

export default function App() {
  const isMock = useMemo(
    () => new URLSearchParams(window.location.search).get('mock') === '1',
    [],
  );
  const chat = useMockChat(isMock);
  const items = useMemo(() => groupEvents(chat.events), [chat.events]);
  const isEmpty = items.length === 0;

  return (
    <TooltipProvider delayDuration={250}>
      <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
        {isEmpty ? (
          <main className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 pt-10 pb-20 sm:pb-28">
            <div className="flex w-full max-w-3xl flex-col items-center gap-8 sm:gap-10">
              <h1
                aria-label="Chief"
                className="text-foreground/[0.08] pointer-events-none text-center text-6xl font-semibold tracking-[-0.06em] select-none sm:text-8xl md:text-9xl"
              >
                Chief
              </h1>
              <Composer
                model={chat.model}
                active={chat.active}
                onSend={chat.send}
                autoFocus
              />
            </div>
          </main>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <ScrollArea className="min-h-0 flex-1">
              <div className="mx-auto w-full max-w-3xl px-4 pt-6 pb-8 sm:px-6 sm:pt-10">
                <Transcript items={items} active={chat.active} />
              </div>
            </ScrollArea>
            <div className="shrink-0 bg-background px-4 pt-2 pb-4 sm:px-6 sm:pb-6">
              <div className="mx-auto w-full max-w-3xl">
                <Composer model={chat.model} active={chat.active} onSend={chat.send} />
              </div>
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
