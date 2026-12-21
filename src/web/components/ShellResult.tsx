import { LoaderCircle, Square } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cleanShellText, parseShellResult, resolveShellBadge } from '@/lib/shellOutput';
import type { ShellInfo, ToolCall } from '@/lib/types';
import { cn } from '@/lib/utils';

interface ShellResultProps {
  call: ToolCall;
  shells?: readonly ShellInfo[];
  shellsLoaded?: boolean;
  onStopShell?: (id: string) => Promise<void>;
}

const TONE_CLASSES: Record<string, string> = {
  running: 'border-[#2f4a3a] bg-[#16241d] text-[#8fd6ad]',
  success: 'border-[#2e3b31] bg-[#18201a] text-[#9bcfaa]',
  failure: 'border-[#4a2b2b] bg-[#1e1616] text-[#e59393]',
  stopped: 'border-[#3a3a3a] bg-[#202020] text-[#bdbdbd]',
  neutral: 'border-[#3a3a3a] bg-[#1c1c1c] text-[#9a9a9a]',
};

export function ShellResult({
  call,
  shells,
  shellsLoaded = false,
  onStopShell,
}: ShellResultProps) {
  const [stopping, setStopping] = useState(false);
  const raw = call.result?.output ?? '';
  const parsed = parseShellResult(raw);

  if (!parsed) {
    const failed =
      call.status === 'error' ||
      call.status === 'denied' ||
      call.result?.ok === false;
    return (
      <pre
        className={cn(
          'scrollbar-subtle max-h-72 overflow-auto rounded-md border border-border bg-[#171717] px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap',
          failed ? 'text-[#e59393]' : 'text-[#bdbdbd]',
        )}
      >
        {cleanShellText(raw) || 'No output.'}
      </pre>
    );
  }

  const badge = resolveShellBadge(parsed, shells, shellsLoaded);
  const shellId = parsed.shellId;
  const canStop =
    badge.tone === 'running' && shellId !== null && onStopShell !== undefined;
  const output = cleanShellText(parsed.output);

  function stop(): void {
    if (!shellId || !onStopShell) return;
    setStopping(true);
    void Promise.resolve(onStopShell(shellId)).finally(() => setStopping(false));
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant="outline"
          className={cn('gap-1', TONE_CLASSES[badge.tone])}
        >
          {badge.tone === 'running' ? (
            <LoaderCircle className="size-2.5 animate-spin" aria-hidden="true" />
          ) : null}
          {badge.label}
        </Badge>
        {shellId ? (
          <span className="font-mono text-[11px] text-muted-foreground">{shellId}</span>
        ) : null}
        {canStop ? (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={stopping}
            onClick={stop}
            className="ml-auto gap-1 text-[#e59393] hover:bg-destructive/15 hover:text-[#ff8a8a]"
          >
            <Square className="size-2.5 fill-current" aria-hidden="true" />
            {stopping ? 'Stopping…' : 'Stop'}
          </Button>
        ) : null}
      </div>
      {parsed.note ? (
        <p className="text-xs text-muted-foreground">{parsed.note}</p>
      ) : null}
      <pre className="scrollbar-subtle max-h-64 overflow-auto rounded-md border border-[#2d2d2d] bg-[#151515] px-3 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-[#bdbdbd]">
        {output ||
          (parsed.status === 'running' || parsed.status === 'ready'
            ? 'No new output.'
            : 'No output.')}
      </pre>
    </div>
  );
}
