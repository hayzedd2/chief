import { ChevronDown, ExternalLink, LoaderCircle, Square, X } from 'lucide-react';
import { Blocks } from 'loading-dev';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  cleanShellText,
  findLocalhostUrl,
  formatShellUptime,
  lastLines,
} from '@/lib/shellOutput';
import type { ShellInfo } from '@/lib/types';
import { cn } from '@/lib/utils';

interface ShellIndicatorProps {
  shells: ShellInfo[];
  onStop: (id: string) => Promise<void>;
}

function ShellLog({ output }: { output: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const text = useMemo(() => lastLines(cleanShellText(output), 20), [output]);

  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text]);

  return (
    <pre
      ref={ref}
      className="scrollbar-subtle max-h-40 overflow-auto rounded-md border border-[#2d2d2d] bg-[#151515] px-2.5 py-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[#bdbdbd]"
    >
      {text || 'No output yet.'}
    </pre>
  );
}

function ShellRow({
  shell,
  now,
  busy,
  onStop,
  onDismiss,
}: {
  shell: ShellInfo;
  now: number;
  busy: boolean;
  onStop: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  const running = shell.status === 'running';
  const cleanOutput = cleanShellText(shell.output);
  const url = findLocalhostUrl(cleanOutput);
  const uptime = formatShellUptime(shell, now);
  const exitLabel = running
    ? 'running'
    : shell.exitCode !== null
      ? `Exited (code ${shell.exitCode})`
      : 'Exited';

  return (
    <div className="space-y-2 px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <span
              className={cn(
                'mt-1.5 size-2 shrink-0 rounded-full',
                running ? 'animate-pulse bg-[#4ade80]' : 'bg-destructive',
              )}
              aria-hidden="true"
            />
            <pre className="scrollbar-subtle min-w-0 flex-1 overflow-x-auto font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-[#e6e6e6]">
              {shell.command}
            </pre>
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-4 text-[11px] text-muted-foreground">
            {running ? (
              <span className="inline-flex items-center gap-1">
                <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                running
              </span>
            ) : (
              <span>{exitLabel}</span>
            )}
            <span>·</span>
            <span>{uptime}</span>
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
        <div className="flex shrink-0 items-center gap-1">
          {url ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
              className="gap-1"
            >
              <ExternalLink className="size-3" aria-hidden="true" />
              Open
            </Button>
          ) : null}
          {running ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() => onStop(shell.id)}
              className="gap-1 text-[#e59393] hover:bg-destructive/15 hover:text-[#ff8a8a]"
            >
              <Square className="size-2.5 fill-current" aria-hidden="true" />
              {busy ? 'Stopping…' : 'Stop'}
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              onClick={() => onDismiss(shell.id)}
              aria-label="Dismiss exited shell"
              title="Dismiss"
              className="text-muted-foreground hover:text-foreground"
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <ShellLog output={shell.output} />
    </div>
  );
}

export function ShellIndicator({ shells, onStop }: ShellIndicatorProps) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [stopping, setStopping] = useState<Set<string>>(() => new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());

  const running = useMemo(
    () => shells.filter((shell) => shell.status === 'running'),
    [shells],
  );
  const crashed = useMemo(
    () =>
      shells.filter(
        (shell) =>
          shell.status === 'failed' &&
          (shell.detached || shell.background) &&
          !dismissed.has(shell.id),
      ),
    [dismissed, shells],
  );
  const visible = running.length > 0 || crashed.length > 0;

  useEffect(() => {
    if (!visible) setOpen(false);
  }, [visible]);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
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

  if (!visible) return null;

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

  function dismiss(id: string): void {
    setDismissed((previous) => new Set(previous).add(id));
  }

  const pillLabel =
    running.length > 0
      ? `${running.length} ${running.length === 1 ? 'shell' : 'shells'} running${
          crashed.length > 0 ? ` · ${crashed.length} exited` : ''
        }`
      : `${crashed.length} ${crashed.length === 1 ? 'shell' : 'shells'} exited`;

  return (
    <div className="absolute bottom-full left-0 z-30 mb-2">
      <Popover open={open} onOpenChange={setOpen}>
        <div role="status" aria-live="polite" className="inline-flex">
          <PopoverTrigger asChild>
            <button
              type="button"
              title={open ? 'Hide shells' : 'Show shells'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#343434] bg-[#1b1b1b] px-2.5 py-1.5 text-[12px] text-[#d4d4d4] shadow-sm transition-colors hover:border-[#555555] hover:text-white"
            >
              <Blocks className="text-muted-foreground" size={14} />
              <span>{pillLabel}</span>
              <ChevronDown
                className={cn(
                  'size-3 text-muted-foreground transition-transform',
                  open && 'rotate-180',
                )}
                aria-hidden="true"
              />
            </button>
          </PopoverTrigger>
        </div>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={8}
          aria-label="Shells"
          className="w-[min(620px,calc(100vw-2rem))] gap-0 overflow-hidden border-[#343434] bg-[#1b1b1b] p-0 shadow-xl"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[#2a2a2a] px-3 py-2">
            <span className="text-[12px] font-medium text-[#e4e4e4]">
              {running.length > 0
                ? `Running ${running.length === 1 ? 'shell' : 'shells'}`
                : 'Exited shells'}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {crashed.length > 0
                ? 'Dismiss exited shells to clear them'
                : 'Stays alive after the response until stopped'}
            </span>
          </div>
          <div className="scrollbar-subtle max-h-[min(60vh,440px)] divide-y divide-[#2a2a2a] overflow-y-auto">
            {running.map((shell) => (
              <ShellRow
                key={shell.id}
                shell={shell}
                now={now}
                busy={stopping.has(shell.id)}
                onStop={(id) => void stop(id)}
                onDismiss={dismiss}
              />
            ))}
            {crashed.map((shell) => (
              <ShellRow
                key={shell.id}
                shell={shell}
                now={now}
                busy={false}
                onStop={(id) => void stop(id)}
                onDismiss={dismiss}
              />
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
