export interface LanguageInfo {
  /** highlight.js language id, or "plaintext" when highlighting is skipped. */
  id: string;
  /** Human-readable label shown in code block headers. */
  label: string;
}

const PLAINTEXT: LanguageInfo = { id: 'plaintext', label: 'Text' };

const ALIASES: Record<string, LanguageInfo> = {
  ts: { id: 'typescript', label: 'TypeScript' },
  typescript: { id: 'typescript', label: 'TypeScript' },
  tsx: { id: 'typescript', label: 'TSX' },
  js: { id: 'javascript', label: 'JavaScript' },
  javascript: { id: 'javascript', label: 'JavaScript' },
  mjs: { id: 'javascript', label: 'JavaScript' },
  cjs: { id: 'javascript', label: 'JavaScript' },
  jsx: { id: 'javascript', label: 'JSX' },
  json: { id: 'json', label: 'JSON' },
  jsonc: { id: 'json', label: 'JSON' },
  md: { id: 'markdown', label: 'Markdown' },
  markdown: { id: 'markdown', label: 'Markdown' },
  mdx: { id: 'markdown', label: 'MDX' },
  css: { id: 'css', label: 'CSS' },
  scss: { id: 'css', label: 'SCSS' },
  sass: { id: 'css', label: 'Sass' },
  html: { id: 'xml', label: 'HTML' },
  htm: { id: 'xml', label: 'HTML' },
  xml: { id: 'xml', label: 'XML' },
  svg: { id: 'xml', label: 'SVG' },
  py: { id: 'python', label: 'Python' },
  python: { id: 'python', label: 'Python' },
  sh: { id: 'bash', label: 'Bash' },
  bash: { id: 'bash', label: 'Bash' },
  zsh: { id: 'bash', label: 'Bash' },
  shell: { id: 'bash', label: 'Shell' },
  console: { id: 'bash', label: 'Shell' },
  yml: { id: 'yaml', label: 'YAML' },
  yaml: { id: 'yaml', label: 'YAML' },
  toml: { id: 'ini', label: 'TOML' },
  ini: { id: 'ini', label: 'INI' },
  sql: { id: 'sql', label: 'SQL' },
  go: { id: 'go', label: 'Go' },
  golang: { id: 'go', label: 'Go' },
  rs: { id: 'rust', label: 'Rust' },
  rust: { id: 'rust', label: 'Rust' },
  java: { id: 'java', label: 'Java' },
  c: { id: 'c', label: 'C' },
  h: { id: 'c', label: 'C' },
  cpp: { id: 'cpp', label: 'C++' },
  'c++': { id: 'cpp', label: 'C++' },
  cc: { id: 'cpp', label: 'C++' },
  cxx: { id: 'cpp', label: 'C++' },
  hpp: { id: 'cpp', label: 'C++' },
  diff: { id: 'diff', label: 'Diff' },
  patch: { id: 'diff', label: 'Diff' },
  txt: PLAINTEXT,
  text: PLAINTEXT,
  plain: PLAINTEXT,
  plaintext: PLAINTEXT,
};

const EXTENSIONS: Record<string, string> = {
  ts: 'ts',
  mts: 'ts',
  cts: 'ts',
  tsx: 'tsx',
  js: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'json',
  md: 'md',
  mdx: 'md',
  markdown: 'md',
  css: 'css',
  scss: 'scss',
  sass: 'scss',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'svg',
  py: 'py',
  sh: 'sh',
  bash: 'bash',
  zsh: 'sh',
  yml: 'yml',
  yaml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  sql: 'sql',
  go: 'go',
  rs: 'rs',
  java: 'java',
  c: 'c',
  h: 'h',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  diff: 'diff',
  patch: 'patch',
  txt: 'txt',
  text: 'text',
};

/** Normalize a fenced code block language token (e.g. "ts" or "language-ts"). */
export function normalizeLanguage(input?: string | null): LanguageInfo {
  if (!input) return PLAINTEXT;
  const raw = input.trim().replace(/^language-/i, '').toLowerCase();
  if (!raw) return PLAINTEXT;
  return ALIASES[raw] ?? { id: 'plaintext', label: raw };
}

/** Infer a language and display label from a workspace file path. */
export function inferLanguageFromPath(filePath: string): LanguageInfo {
  const base = filePath.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return PLAINTEXT;

  const extension = base.slice(dot + 1).toLowerCase();
  const alias = EXTENSIONS[extension];
  if (!alias) return PLAINTEXT;
  return normalizeLanguage(alias);
}
