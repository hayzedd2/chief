import { useMemo } from 'react';
import { buildUnifiedDiff } from '@/lib/diff';
import { highlightToHtml } from '@/lib/highlight';
import { inferLanguageFromPath } from '@/lib/language';
import { cn } from '@/lib/utils';

interface DiffBlockProps {
  path: string;
  oldText: string;
  newText: string;
}

export function DiffBlock({ path, oldText, newText }: DiffBlockProps) {
  const diff = useMemo(() => buildUnifiedDiff(oldText, newText), [oldText, newText]);
  const language = useMemo(() => inferLanguageFromPath(path), [path]);

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-[#171717]">
      <div className="flex h-8 items-center justify-between gap-3 border-b border-border bg-[#1d1d1d] px-3">
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{path}</span>
        <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className="text-[var(--diff-add-fg)]">+{diff.additions}</span>
          <span className="text-[var(--diff-remove-fg)]">-{diff.deletions}</span>
        </span>
      </div>

      {diff.hunks.length === 0 ? (
        <p className="px-3.5 py-3 text-xs text-muted-foreground">No changes.</p>
      ) : (
        <div className="scrollbar-subtle overflow-x-auto font-mono text-[12.5px] leading-6">
          {diff.hunks.map((hunk, hunkIndex) => (
            <div key={`${hunk.header}-${hunkIndex}`} className="min-w-max">
              <div className="border-y border-border/60 bg-[#1e1e1e] px-3 py-0.5 text-[11px] text-muted-foreground first:border-t-0">
                {hunk.header}
              </div>
              {hunk.lines.map((line, lineIndex) => {
                const highlighted = line.content
                  ? highlightToHtml(line.content, language.id)
                  : ' ';
                return (
                  <div
                    key={lineIndex}
                    className={cn(
                      'grid grid-cols-[2.5rem_2.5rem_1.25rem_1fr] items-start',
                      line.type === 'add' && 'bg-[var(--diff-add-bg)]',
                      line.type === 'remove' && 'bg-[var(--diff-remove-bg)]',
                    )}
                  >
                    <span className="pr-2 text-right text-[11px] leading-6 text-muted-foreground/50 select-none">
                      {line.oldLine ?? ''}
                    </span>
                    <span className="pr-2 text-right text-[11px] leading-6 text-muted-foreground/50 select-none">
                      {line.newLine ?? ''}
                    </span>
                    <span
                      className={cn(
                        'text-center text-xs leading-6 select-none',
                        line.type === 'add' && 'text-[var(--diff-add-fg)]',
                        line.type === 'remove' && 'text-[var(--diff-remove-fg)]',
                        line.type === 'context' && 'text-muted-foreground/40',
                      )}
                    >
                      {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                    </span>
                    <span
                      className="hljs pr-4 whitespace-pre bg-transparent"
                      dangerouslySetInnerHTML={{ __html: highlighted }}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
