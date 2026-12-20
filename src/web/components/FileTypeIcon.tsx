import { File, FileCode2, FileJson, FileText, FlaskConical } from 'lucide-react';
import { cn } from '@/lib/utils';

interface TextBadgeProps {
  label: string;
  background: string;
  foreground: string;
  dense?: boolean;
  className?: string;
}

function TextBadge({ label, background, foreground, dense, className }: TextBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center rounded-[3px] font-bold leading-none tracking-tighter',
        dense ? 'text-[7px]' : 'text-[8.5px]',
        className,
      )}
      style={{ backgroundColor: background, color: foreground }}
      aria-hidden="true"
    >
      {label}
    </span>
  );
}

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

  // TypeScript badge
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return <TextBadge label="TS" background="#3178c6" foreground="#0d1f33" className={className} />;
  }

  // JavaScript badge
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return <TextBadge label="JS" background="#eab308" foreground="#1c1917" className={className} />;
  }

  // Go badge
  if (lower.endsWith('.go')) {
    return <TextBadge label="GO" background="#00add8" foreground="#062f38" className={className} />;
  }

  // Python badge
  if (lower.endsWith('.py') || lower.endsWith('.pyi') || lower.endsWith('.pyw')) {
    return <TextBadge label="PY" background="#3776ab" foreground="#ffd43b" className={className} />;
  }

  // Rust badge
  if (lower.endsWith('.rs')) {
    return <TextBadge label="RS" background="#ce422b" foreground="#fff1ea" className={className} />;
  }

  // Java badge
  if (lower.endsWith('.java')) {
    return <TextBadge label="JV" background="#f89820" foreground="#1f1300" className={className} />;
  }

  // Kotlin badge
  if (lower.endsWith('.kt') || lower.endsWith('.kts')) {
    return <TextBadge label="KT" background="#7f52ff" foreground="#f5f3ff" className={className} />;
  }

  // C# badge
  if (lower.endsWith('.cs')) {
    return <TextBadge label="C#" background="#68217a" foreground="#faf5ff" className={className} />;
  }

  // C++ badge
  if (
    lower.endsWith('.cpp') ||
    lower.endsWith('.cc') ||
    lower.endsWith('.cxx') ||
    lower.endsWith('.hpp') ||
    lower.endsWith('.hh') ||
    lower.endsWith('.hxx')
  ) {
    return <TextBadge label="C++" background="#00599c" foreground="#eff6ff" dense className={className} />;
  }

  // C badge
  if (lower.endsWith('.c') || lower.endsWith('.h')) {
    return <TextBadge label="C" background="#5c6bc0" foreground="#eef2ff" className={className} />;
  }

  // Ruby badge
  if (lower.endsWith('.rb')) {
    return <TextBadge label="RB" background="#cc342d" foreground="#fff1f0" className={className} />;
  }

  // PHP badge
  if (lower.endsWith('.php')) {
    return <TextBadge label="PHP" background="#777bb4" foreground="#f5f3ff" dense className={className} />;
  }

  // Swift badge
  if (lower.endsWith('.swift')) {
    return <TextBadge label="SW" background="#f05138" foreground="#fff7ed" className={className} />;
  }

  // Dart badge
  if (lower.endsWith('.dart')) {
    return <TextBadge label="DT" background="#0175c2" foreground="#eff6ff" className={className} />;
  }

  // Scala badge
  if (lower.endsWith('.scala') || lower.endsWith('.sc')) {
    return <TextBadge label="SC" background="#dc322f" foreground="#fff1f0" className={className} />;
  }

  // Lua badge
  if (lower.endsWith('.lua')) {
    return <TextBadge label="LUA" background="#2c2d72" foreground="#e0e7ff" dense className={className} />;
  }

  // Elixir badge
  if (lower.endsWith('.ex') || lower.endsWith('.exs')) {
    return <TextBadge label="EX" background="#6e4a7e" foreground="#fae8ff" className={className} />;
  }

  // Haskell badge
  if (lower.endsWith('.hs')) {
    return <TextBadge label="HS" background="#5e5086" foreground="#ede9fe" className={className} />;
  }

  // R badge
  if (lower.endsWith('.r')) {
    return <TextBadge label="R" background="#276dc3" foreground="#eff6ff" className={className} />;
  }

  // Shell badge
  if (
    lower.endsWith('.sh') ||
    lower.endsWith('.bash') ||
    lower.endsWith('.zsh') ||
    lower.endsWith('.fish') ||
    base === '.bashrc' ||
    base === '.zshrc'
  ) {
    return <TextBadge label="SH" background="#4eaa25" foreground="#f0fdf4" className={className} />;
  }

  // SQL badge
  if (lower.endsWith('.sql')) {
    return <TextBadge label="SQL" background="#00758f" foreground="#ecfeff" dense className={className} />;
  }

  // Vue badge
  if (lower.endsWith('.vue')) {
    return <TextBadge label="VUE" background="#41b883" foreground="#052e1f" dense className={className} />;
  }

  // Svelte badge
  if (lower.endsWith('.svelte')) {
    return <TextBadge label="SV" background="#ff3e00" foreground="#fff7ed" className={className} />;
  }

  if (lower.endsWith('.json') || lower.endsWith('.jsonc') || lower.endsWith('.json5')) {
    return <FileJson className={cn('size-4 shrink-0 text-[#e5c07b]', className)} aria-hidden="true" />;
  }

  if (
    lower.endsWith('.css') ||
    lower.endsWith('.scss') ||
    lower.endsWith('.sass') ||
    lower.endsWith('.less') ||
    lower.endsWith('.html') ||
    lower.endsWith('.htm') ||
    lower.endsWith('.xml') ||
    lower.endsWith('.yml') ||
    lower.endsWith('.yaml') ||
    lower.endsWith('.toml') ||
    base === 'dockerfile'
  ) {
    return <FileCode2 className={cn('size-4 shrink-0 text-[#c792ea]', className)} aria-hidden="true" />;
  }

  if (lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.txt')) {
    return <FileText className={cn('size-4 shrink-0 text-[#8a8a8a]', className)} aria-hidden="true" />;
  }

  return <File className={cn('size-4 shrink-0 text-[#8a8a8a]', className)} aria-hidden="true" />;
}
