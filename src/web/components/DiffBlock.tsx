import { useMemo } from 'react';
import { buildUnifiedDiff } from '@/lib/diff';
import { cn } from '@/lib/utils';

interface DiffBlockProps {
  path: string;
  oldText: string;
  newText: string;
}

export function DiffBlock({ path, oldText, newText }: DiffBlockProps) {
  const diff = useMemo(() => buildUnifiedDiff(oldText, newText), [oldText, newText]);

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card/50">
      <div className="flex h-9 items-center justify-between gap-3 border-b border-border bg-muted/20 px-3.5">
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{path}</span>
        <span className="shrink-0 font-mono text-[11px]">
          {diff.additions > 0 ? (
            <span className="text-[var(--diff-add-fg)]">+{diff.additions}</span>
          ) : null}
          {diff.additions > 0 && diff.deletions > 0 ? ' ' : null}
          {diff.deletions > 0 ? (
            <span className="text-[var(--diff-remove-fg)]">-{diff.deletions}</span>
          ) : null}
          {diff.additions === 0 && diff.deletions === 0 ? (
            <span className="text-muted-foreground">No changes</span>
          ) : null}
        </span>
      </div>

      {diff.hunks.length === 0 ? (
        <p className="px-3.5 py-3 text-xs text-muted-foreground">No changes.</p>
      ) : (
        <div className="scrollbar-subtle overflow-x-auto font-mono text-[13px] leading-6">
          {diff.hunks.map((hunk, hunkIndex) => (
            <div key={`${hunk.header}-${hunkIndex}`} className="min-w-max">
              <div className="border-y border-border/60 bg-muted/25 px-3 py-0.5 text-xs text-muted-foreground first:border-t-0">
                {hunk.header}
              </div>
              {hunk.lines.map((line, lineIndex) => (
                <div
                  key={lineIndex}
                  className={cn(
                    'grid grid-cols-[2.5rem_2.5rem_1.25rem_1fr] items-start',
                    line.type === 'add' &&
                      'bg-[var(--diff-add-bg)] text-[var(--diff-add-fg)]',
                    line.type === 'remove' &&
                      'bg-[var(--diff-remove-bg)] text-[var(--diff-remove-fg)]',
                    line.type === 'context' && 'text-foreground/80',
                  )}
                >
                  <span className="pr-2 text-right text-xs leading-6 opacity-50 select-none">
                    {line.oldLine ?? ''}
                  </span>
                  <span className="pr-2 text-right text-xs leading-6 opacity-50 select-none">
                    {line.newLine ?? ''}
                  </span>
                  <span className="text-center text-xs leading-6 opacity-80 select-none">
                    {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                  </span>
                  <span className="pr-4 whitespace-pre">{line.content || ' '}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
