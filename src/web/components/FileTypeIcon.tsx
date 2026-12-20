import { File, FileCode2, FileJson, FileText, FlaskConical } from 'lucide-react';
import { cn } from '@/lib/utils';

export function FileTypeIcon({ path, className }: { path: string; className?: string }) {
  const lower = path.toLowerCase();
  const base = lower.split('/').pop() ?? lower;

  // Test files (matching the screenshot's flask icon)
  if (/\.test\.[cm]?[jt]sx?$/.test(base) || /\.spec\.[cm]?[jt]sx?$/.test(base)) {
    return <FlaskConical className={cn('size-4 shrink-0 text-[#38bdf8]', className)} aria-hidden="true" />;
  }

  // TSX / JSX React atom icon
  if (lower.endsWith('.tsx') || lower.endsWith('.jsx')) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={cn('size-4 shrink-0 text-[#38bdf8]', className)}
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="1.9" fill="currentColor" />
        <ellipse cx="12" cy="12" rx="9.5" ry="3.8" stroke="currentColor" strokeWidth="1.5" />
        <ellipse
          cx="12"
          cy="12"
          rx="9.5"
          ry="3.8"
          stroke="currentColor"
          strokeWidth="1.5"
          transform="rotate(60 12 12)"
        />
        <ellipse
          cx="12"
          cy="12"
          rx="9.5"
          ry="3.8"
          stroke="currentColor"
          strokeWidth="1.5"
          transform="rotate(120 12 12)"
        />
      </svg>
    );
  }

  // Go badge
  if (lower.endsWith('.go')) {
    return (
      <span
        className={cn(
          'inline-flex size-4 shrink-0 items-center justify-center rounded-[3px] bg-[#00add8] text-[8.5px] font-bold leading-none tracking-tighter text-[#062f38]',
          className,
        )}
        aria-hidden="true"
      >
        GO
      </span>
    );
  }

  // TypeScript badge
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return (
      <span
        className={cn(
          'inline-flex size-4 shrink-0 items-center justify-center rounded-[3px] bg-[#3178c6] text-[8.5px] font-bold leading-none tracking-tighter text-[#0d1f33]',
          className,
        )}
        aria-hidden="true"
      >
        TS
      </span>
    );
  }

  // JavaScript badge
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return (
      <span
        className={cn(
          'inline-flex size-4 shrink-0 items-center justify-center rounded-[3px] bg-[#eab308] text-[8.5px] font-bold leading-none tracking-tighter text-[#1c1917]',
          className,
        )}
        aria-hidden="true"
      >
        JS
      </span>
    );
  }

  if (lower.endsWith('.json')) {
    return <FileJson className={cn('size-4 shrink-0 text-[#e5c07b]', className)} aria-hidden="true" />;
  }

  if (lower.endsWith('.css') || lower.endsWith('.scss') || lower.endsWith('.html')) {
    return <FileCode2 className={cn('size-4 shrink-0 text-[#c792ea]', className)} aria-hidden="true" />;
  }

  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    return <FileText className={cn('size-4 shrink-0 text-[#8a8a8a]', className)} aria-hidden="true" />;
  }

  return <File className={cn('size-4 shrink-0 text-[#8a8a8a]', className)} aria-hidden="true" />;
}
