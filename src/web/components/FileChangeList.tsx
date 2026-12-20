import { ChevronsUpDown, CircleAlert, LoaderCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CodeBlock } from '@/components/CodeBlock';
import { DiffBlock } from '@/components/DiffBlock';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { PermissionCard } from '@/components/PermissionCard';
import { getStringArg } from '@/components/toolRenderers';
import { buildUnifiedDiff } from '@/lib/diff';
import { inferLanguageFromPath } from '@/lib/language';
import type { PermissionDecider, ToolCall } from '@/lib/types';
import { cn } from '@/lib/utils';

export function isFileChangeCall(call: ToolCall): boolean {
  return call.name === 'write_file' || call.name === 'edit_file';
}

function splitPath(filePath: string): { dir: string; name: string } {
  const normalized = filePath.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash === -1) return { dir: '', name: normalized };
  return {
    dir: normalized.slice(0, lastSlash + 1),
    name: normalized.slice(lastSlash + 1),
  };
}

function computeLineStats(call: ToolCall): { additions: number; deletions: number } {
  if (call.name === 'write_file') {
    const content = getStringArg(call.args, 'content') ?? '';
    if (content === '') return { additions: 0, deletions: 0 };
    const lines = content.replace(/\n$/, '').split('\n').length;
    return { additions: lines, deletions: 0 };
  }
  if (call.name === 'edit_file') {
    const oldText = getStringArg(call.args, 'old') ?? '';
    const newText = getStringArg(call.args, 'new') ?? '';
    const diff = buildUnifiedDiff(oldText, newText);
    return { additions: diff.additions, deletions: diff.deletions };
  }
  return { additions: 0, deletions: 0 };
}

function FileChangeRow({
  call,
  onDecision,
}: {
  call: ToolCall;
  onDecision: PermissionDecider;
}) {
  const [open, setOpen] = useState(false);
  const path = getStringArg(call.args, 'path') ?? 'file';
  const { dir, name } = splitPath(path);
  const stats = useMemo(() => computeLineStats(call), [call]);
  const pending = call.permission?.state === 'pending' && call.status === 'running';
  const denied = call.permission?.state === 'denied' || call.status === 'denied';
  const interrupted = call.status === 'interrupted';
  const errored = call.status === 'error';
  const running = call.status === 'running' && !pending;
  const expanded = pending || open;

  return (
    <div className="bg-[#181818]">
      <button
        type="button"
        onClick={() => {
          if (!pending) setOpen((prev) => !prev);
        }}
        aria-expanded={expanded}
        className={cn(
          'flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] transition-colors hover:bg-[#1f1f1f]',
          expanded && 'bg-[#1c1c1c]',
        )}
      >
        <FileTypeIcon path={path} />

        <span className="min-w-0 flex-1 truncate">
          {dir ? <span className="text-[#8a8a8a]">{dir}</span> : null}
          <span className="font-medium text-[#ececec]">{name}</span>
        </span>

        {running ? (
          <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
        ) : null}

        {interrupted ? (
          <span className="shrink-0 rounded-sm bg-[#2a2a2a] px-1.5 py-0.5 text-[10px] font-medium text-[#bdbdbd]">
            Interrupted
          </span>
        ) : denied ? (
          <span className="shrink-0 rounded-sm bg-destructive/15 px-1.5 py-0.5 text-[10px] font-medium text-[#e56b73]">
            Denied
          </span>
        ) : errored ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-sm bg-destructive/15 px-1.5 py-0.5 text-[10px] font-medium text-[#e56b73]">
            <CircleAlert className="size-2.5" aria-hidden="true" />
            Error
          </span>
        ) : null}

        <span className="flex shrink-0 items-center gap-2 font-mono text-[12px] tabular-nums">
          <span className="text-[#58c97a]">+{stats.additions}</span>
          <span className="text-[#e56b73]">-{stats.deletions}</span>
        </span>

        <ChevronsUpDown
          className={cn(
            'size-3.5 shrink-0 text-[#8a8a8a] transition-colors',
            expanded && 'text-[#d4d4d4]',
          )}
          aria-hidden="true"
        />
      </button>

      {expanded ? (
        <div className="border-t border-[#262626] bg-[#151515] p-2.5">
          {pending ? (
            <PermissionCard call={call} onDecision={onDecision} embedded />
          ) : interrupted ? (
            <div className="rounded-md border border-[#343434] bg-[#1c1c1c] px-3 py-2 font-mono text-xs whitespace-pre-wrap text-[#bdbdbd]">
              {call.result?.output ?? 'Tool call was interrupted before completion.'}
            </div>
          ) : errored || denied ? (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-[#e59393]">
              {call.result?.output ?? (denied ? 'Permission denied.' : 'Tool failed.')}
            </div>
          ) : call.name === 'edit_file' ? (
            <DiffBlock
              path={path}
              oldText={getStringArg(call.args, 'old') ?? ''}
              newText={getStringArg(call.args, 'new') ?? ''}
            />
          ) : (
            <CodeBlock
              code={getStringArg(call.args, 'content') ?? ''}
              language={inferLanguageFromPath(path)}
              showLineNumbers
              maxHeightClass="max-h-96"
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

export function FileChangeList({
  calls,
  onDecision,
}: {
  calls: ToolCall[];
  onDecision: PermissionDecider;
}) {
  if (calls.length === 0) return null;

  return (
    <div className="overflow-hidden rounded-lg border border-[#2d2d2d] bg-[#181818] divide-y divide-[#262626]">
      {calls.map((call) => (
        <FileChangeRow key={call.id} call={call} onDecision={onDecision} />
      ))}
    </div>
  );
}
