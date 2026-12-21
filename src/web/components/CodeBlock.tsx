import { useMemo } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { highlightToHtml } from '@/lib/highlight';
import type { LanguageInfo } from '@/lib/language';
import { cn } from '@/lib/utils';

interface CodeBlockProps {
  code: string;
  language: LanguageInfo;
  showLineNumbers?: boolean;
  /** Optional max height on the scrollable code area, e.g. "max-h-96". */
  maxHeightClass?: string;
  className?: string;
  /** Skip syntax highlighting while text is still streaming in. */
  deferHighlight?: boolean;
}

export function CodeBlock({
  code,
  language,
  showLineNumbers = false,
  maxHeightClass,
  className,
  deferHighlight = false,
}: CodeBlockProps) {
  const html = useMemo(
    () => (deferHighlight ? null : highlightToHtml(code, language.id)),
    [code, deferHighlight, language.id],
  );
  const lineNumbers = useMemo(
    () =>
      showLineNumbers
        ? Array.from({ length: code.split('\n').length }, (_, index) => index + 1).join('\n')
        : '',
    [code, showLineNumbers],
  );

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-border bg-[#171717]',
        className,
      )}
    >
      <div className="flex h-8 items-center justify-between gap-2 border-b border-border bg-[#1d1d1d] pr-1.5 pl-3">
        <span className="font-mono text-[11px] font-medium tracking-wide text-muted-foreground">
          {language.label}
        </span>
        <CopyButton text={code} label="Copy" />
      </div>
      <div
        className={cn(
          'scrollbar-subtle overflow-auto',
          maxHeightClass,
        )}
      >
        <div className="flex min-w-max font-mono text-[13px] leading-6 [tab-size:4]">
          {showLineNumbers ? (
            <pre
              aria-hidden="true"
              className="shrink-0 border-r border-border/70 bg-muted/15 px-3 py-3.5 text-right text-muted-foreground/60 select-none"
            >
              {lineNumbers}
            </pre>
          ) : null}
          <pre className="min-w-0 flex-1 px-4 py-3.5">
            {html === null ? (
              <code className="hljs block bg-transparent p-0 font-mono text-[13px] leading-6">
                {code}
              </code>
            ) : (
              <code
                className="hljs block bg-transparent p-0 font-mono text-[13px] leading-6"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            )}
          </pre>
        </div>
      </div>
    </div>
  );
}
