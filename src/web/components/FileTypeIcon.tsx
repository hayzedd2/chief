import { File, FileText, FlaskConical, GitBranch } from 'lucide-react';
import { LANGUAGE_ICONS, type LanguageIconName } from '@/lib/languageIcons';
import { cn } from '@/lib/utils';

const ICON_BY_EXTENSION: Record<string, LanguageIconName> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  go: 'go',
  py: 'python',
  pyi: 'python',
  pyw: 'python',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  cs: 'csharp',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  c: 'c',
  h: 'c',
  rb: 'ruby',
  php: 'php',
  swift: 'swift',
  dart: 'dart',
  scala: 'scala',
  sc: 'scala',
  lua: 'lua',
  ex: 'elixir',
  exs: 'elixir',
  hs: 'haskell',
  r: 'r',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  sql: 'sql',
  vue: 'vue',
  svelte: 'svelte',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  css: 'css',
  scss: 'css',
  sass: 'css',
  less: 'css',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  md: 'markdown',
  mdx: 'markdown',
};

const ICON_BY_FILENAME: Record<string, LanguageIconName> = {
  dockerfile: 'docker',
  '.bashrc': 'shell',
  '.zshrc': 'shell',
};

function LanguageIcon({ name, className }: { name: LanguageIconName; className?: string }) {
  const icon = LANGUAGE_ICONS[name];
  return (
    <svg
      viewBox={icon.viewBox}
      className={cn('size-4 shrink-0', className)}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: icon.body }}
    />
  );
}

export function FileTypeIcon({ path, className }: { path: string; className?: string }) {
  const lower = path.toLowerCase();
  const base = lower.split('/').pop() ?? lower;

  // Test files (matching the screenshot's flask icon)
  if (/\.test\.[cm]?[jt]sx?$/.test(base) || /\.spec\.[cm]?[jt]sx?$/.test(base)) {
    return <FlaskConical className={cn('size-4 shrink-0 text-[#38bdf8]', className)} aria-hidden="true" />;
  }

  if (base === '.gitignore' || base === '.gitattributes' || base === '.gitmodules') {
    return <GitBranch className={cn('size-4 shrink-0 text-[#f05033]', className)} aria-hidden="true" />;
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

  const filenameIcon = ICON_BY_FILENAME[base];
  if (filenameIcon) {
    return <LanguageIcon name={filenameIcon} className={className} />;
  }

  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1) : '';
  const extensionIcon = ext ? ICON_BY_EXTENSION[ext] : undefined;
  if (extensionIcon) {
    return <LanguageIcon name={extensionIcon} className={className} />;
  }

  if (lower.endsWith('.txt')) {
    return <FileText className={cn('size-4 shrink-0 text-[#8a8a8a]', className)} aria-hidden="true" />;
  }

  return <File className={cn('size-4 shrink-0 text-[#8a8a8a]', className)} aria-hidden="true" />;
}
