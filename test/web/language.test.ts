import { describe, expect, it } from 'vitest';
import { highlightToHtml } from '../../src/web/lib/highlight';
import { inferLanguageFromPath, normalizeLanguage } from '../../src/web/lib/language';

describe('inferLanguageFromPath', () => {
  it.each([
    ['src/app.ts', 'typescript', 'TypeScript'],
    ['components/App.tsx', 'typescript', 'TSX'],
    ['scripts/run.mjs', 'javascript', 'JavaScript'],
    ['src/main.jsx', 'javascript', 'JSX'],
    ['package.json', 'json', 'JSON'],
    ['README.md', 'markdown', 'Markdown'],
    ['src/index.css', 'css', 'CSS'],
    ['src/theme.scss', 'css', 'SCSS'],
    ['index.html', 'xml', 'HTML'],
    ['assets/logo.svg', 'xml', 'SVG'],
    ['tools/check.py', 'python', 'Python'],
    ['scripts/deploy.sh', 'bash', 'Bash'],
    ['config.yml', 'yaml', 'YAML'],
    ['Cargo.toml', 'ini', 'TOML'],
    ['query.sql', 'sql', 'SQL'],
    ['cmd/main.go', 'go', 'Go'],
    ['src/lib.rs', 'rust', 'Rust'],
    ['Main.java', 'java', 'Java'],
    ['native/add.c', 'c', 'C'],
    ['native/add.cpp', 'cpp', 'C++'],
    ['changes.patch', 'diff', 'Diff'],
    ['notes.txt', 'plaintext', 'Text'],
  ])('maps %s to %s (%s)', (filePath, id, label) => {
    expect(inferLanguageFromPath(filePath)).toEqual({ id, label });
  });

  it('handles uppercase extensions, nested paths, Windows separators, and missing extensions', () => {
    expect(inferLanguageFromPath('SRC/APP.TS')).toEqual({ id: 'typescript', label: 'TypeScript' });
    expect(inferLanguageFromPath('src\\windows\\file.py')).toEqual({ id: 'python', label: 'Python' });
    expect(inferLanguageFromPath('Makefile')).toEqual({ id: 'plaintext', label: 'Text' });
    expect(inferLanguageFromPath('.env')).toEqual({ id: 'plaintext', label: 'Text' });
    expect(inferLanguageFromPath('file.unknownext')).toEqual({ id: 'plaintext', label: 'Text' });
    expect(inferLanguageFromPath('trailing.')).toEqual({ id: 'plaintext', label: 'Text' });
  });
});

describe('normalizeLanguage', () => {
  it('normalizes fence aliases and language- prefixes', () => {
    expect(normalizeLanguage('ts')).toEqual({ id: 'typescript', label: 'TypeScript' });
    expect(normalizeLanguage('language-tsx')).toEqual({ id: 'typescript', label: 'TSX' });
    expect(normalizeLanguage('SH')).toEqual({ id: 'bash', label: 'Bash' });
    expect(normalizeLanguage('c++')).toEqual({ id: 'cpp', label: 'C++' });
    expect(normalizeLanguage('yml')).toEqual({ id: 'yaml', label: 'YAML' });
  });

  it('falls back to plaintext for empty or unknown fences while preserving the label', () => {
    expect(normalizeLanguage(undefined)).toEqual({ id: 'plaintext', label: 'Text' });
    expect(normalizeLanguage('   ')).toEqual({ id: 'plaintext', label: 'Text' });
    expect(normalizeLanguage('mermaid')).toEqual({ id: 'plaintext', label: 'mermaid' });
  });
});

describe('highlightToHtml', () => {
  it('highlights a known language', () => {
    const html = highlightToHtml('const answer: number = 42;', 'typescript');
    expect(html).toContain('hljs-keyword');
    expect(html).toContain('const');
    expect(html).toContain('42');
  });

  it('escapes HTML for plaintext and unknown languages', () => {
    const html = highlightToHtml('<script>alert("x")</script>', 'plaintext');
    expect(html).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });
});
