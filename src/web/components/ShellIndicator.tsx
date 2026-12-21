import { ChevronDown, LoaderCircle, Square } from 'lucide-react';
import { Blocks } from 'loading-dev';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { ShellInfo } from '@/lib/types';
import { cn } from '@/lib/utils';

interface ShellIndicatorProps {
  shells: ShellInfo[];
  onStop: (id: string) => Promise<void>;
}

function formatElapsed(startedAt: string, now: number): string {
  const started = new Date(startedAt).getTime();
  if (Number.isNaN(started)) return '0s';
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function ShellIndicator({ shells, onStop }: ShellIndicatorProps) {
  const running = useMemo(
    () => shells.filter((shell) => shell.status === 'running'),
    [shells],
  );
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [stopping, setStopping] = useState<Set<string>>(() => new Set());
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (running.length === 0) setOpen(false);
  }, [running.length]);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: MouseEvent) {
      if (containerRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  // Clear "Stopping…" once the shell is no longer running.
  useEffect(() => {
    setStopping((previous) => {
      if (previous.size === 0) return previous;
      const next = new Set<string>();
      for (const id of previous) {
        if (running.some((shell) => shell.id === id)) next.add(id);
      }
      return next.size === previous.size ? previous : next;
    });
  }, [running]);

  if (running.length === 0) return null;

  async function stop(id: string): Promise<void> {
    setStopping((previous) => new Set(previous).add(id));
    try {
      await onStop(id);
    } finally {
      window.setTimeout(() => {
        setStopping((previous) => {
          if (!previous.has(id)) return previous;
          const next = new Set(previous);
          next.delete(id);
          return next;
        });
      }, 3000);
    }
  }

  return (
    <div
      ref={containerRef}
      className="absolute bottom-full left-0 z-30 mb-2 flex flex-col items-start gap-1.5"
    >
      {open ? (
        <div
          role="dialog"
          aria-label="Running shells"
          className="w-[min(620px,calc(100vw-2rem))] overflow-hidden rounded-lg border border-[#343434] bg-[#1b1b1b] shadow-xl"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[#2a2a2a] px-3 py-2">
            <span className="text-[12px] font-medium text-[#e4e4e4]">
              Running {running.length === 1 ? 'shell' : 'shells'}
            </span>
            <span className="text-[11px] text-muted-foreground">
              Stays alive after the response until stopped
            </span>
          </div>
          <div className="scrollbar-subtle max-h-[min(60vh,420px)] divide-y divide-[#2a2a2a] overflow-y-auto">
            {running.map((shell) => {
              const busy = stopping.has(shell.id);
              const output = shell.output.replace(/\s+$/, '');
              return (
                <div key={shell.id} className="space-y-2 px-3 py-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <pre className="scrollbar-subtle overflow-x-auto font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-[#e6e6e6]">
                        {shell.command}
                      </pre>
                      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                          running
                        </span>
                        <span>·</span>
                        <span>{formatElapsed(shell.startedAt, now)}</span>
                        {shell.pid ? (
                          <>
                            <span>·</span>
                            <span>pid {shell.pid}</span>
                          </>
                        ) : null}
                        <span>·</span>
                        <span className="font-mono">{shell.id}</span>
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void stop(shell.id)}
                      className="shrink-0 gap-1 text-[#e59393] hover:bg-destructive/15 hover:text-[#ff8a8a]"
                    >
                      <Square className="size-2.5 fill-current" aria-hidden="true" />
                      {busy ? 'Stopping…' : 'Stop'}
                    </Button>
                  </div>
                  <pre className="scrollbar-subtle max-h-36 overflow-auto rounded-md border border-[#2d2d2d] bg-[#151515] px-2.5 py-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[#bdbdbd]">
                    {output || 'No output yet.'}
                  </pre>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <div role="status" aria-live="polite" className="inline-flex">
        <button
          type="button"
          onClick={() => setOpen((previous) => !previous)}
          aria-expanded={open}
          aria-haspopup="dialog"
          title={open ? 'Hide running shells' : 'Show running shells'}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#343434] bg-[#1b1b1b] px-2.5 py-1.5 text-[12px] text-[#d4d4d4] shadow-sm transition-colors hover:border-[#555555] hover:text-white"
        >
          <Blocks className="text-muted-foreground" size={14} />
          <span>
            {running.length} {running.length === 1 ? 'shell' : 'shells'}
          </span>
          <ChevronDown
            className={cn(
              'size-3 text-muted-foreground transition-transform',
              open && 'rotate-180',
            )}
            aria-hidden="true"
          />
        </button>
      </div>
    </div>
  );
}
