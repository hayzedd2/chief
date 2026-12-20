import { describe, expect, it } from 'vitest';
import { highlightToHtml } from '../../src/web/lib/highlight';
import { inferLanguageFromPath, normalizeLanguage } from '../../src/web/lib/language';

const HELLO_WORLD_LANGUAGES = [
  ['hello-world/python.py', 'python', 'Python', 'print("Hello, World!")'],
  ['hello-world/rust.rs', 'rust', 'Rust', 'fn main() {\n    println!("Hello, World!");\n}'],
  ['hello-world/java.java', 'java', 'Java', 'public class Main {\n    public static void main(String[] args) {}\n}'],
  ['hello-world/kotlin.kt', 'kotlin', 'Kotlin', 'fun main() {\n    println("Hello, World!")\n}'],
  ['hello-world/csharp.cs', 'csharp', 'C#', 'using System;\nclass Program { static void Main() { Console.WriteLine("Hi"); } }'],
  ['hello-world/cpp.cpp', 'cpp', 'C++', '#include <iostream>\nint main() { return 0; }'],
  ['hello-world/c.c', 'c', 'C', '#include <stdio.h>\nint main() { return 0; }'],
  ['hello-world/ruby.rb', 'ruby', 'Ruby', 'puts "Hello, World!"'],
  ['hello-world/php.php', 'php', 'PHP', '<?php\necho "Hello, World!\\n";'],
  ['hello-world/swift.swift', 'swift', 'Swift', 'print("Hello, World!")'],
  ['hello-world/dart.dart', 'dart', 'Dart', 'void main() {\n  print("Hello, World!");\n}'],
  ['hello-world/scala.scala', 'scala', 'Scala', 'object Main extends App {\n  println("Hello, World!")\n}'],
  ['hello-world/lua.lua', 'lua', 'Lua', 'print("Hello, World!")'],
  ['hello-world/elixir.exs', 'elixir', 'Elixir', 'defmodule Hello do\n  def hi, do: IO.puts("Hello, World!")\nend'],
  ['hello-world/haskell.hs', 'haskell', 'Haskell', 'main :: IO ()\nmain = putStr "Hello, World!\\n"'],
  ['hello-world/r.R', 'r', 'R', 'cat("Hello, World!\\n")'],
] as const;

describe('inferLanguageFromPath', () => {
  it.each([
    ['src/app.ts', 'typescript', 'TypeScript'],
    ['components/App.tsx', 'typescript', 'TSX'],
    ['scripts/run.mjs', 'javascript', 'JavaScript'],
    ['src/main.jsx', 'javascript', 'JSX'],
    ['package.json', 'json', 'JSON'],
    ['README.md', 'markdown', 'Markdown'],
    ['src/index.css', 'css', 'CSS'],
    ['src/theme.scss', 'scss', 'SCSS'],
    ['src/theme.less', 'less', 'Less'],
    ['index.html', 'xml', 'HTML'],
    ['assets/logo.svg', 'xml', 'SVG'],
    ['src/App.vue', 'xml', 'Vue'],
    ['src/App.svelte', 'xml', 'Svelte'],
    ['tools/check.py', 'python', 'Python'],
    ['scripts/deploy.sh', 'bash', 'Bash'],
    ['scripts/run.zsh', 'bash', 'Zsh'],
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

  it.each(HELLO_WORLD_LANGUAGES)(
    'maps and highlights %s',
    (filePath, id, label, sample) => {
      const language = inferLanguageFromPath(filePath);
      expect(language).toEqual({ id, label });
      expect(highlightToHtml(sample, language.id)).toContain('hljs-');
    },
  );

  it('recognizes common special filenames and dotfiles', () => {
    expect(inferLanguageFromPath('Dockerfile')).toEqual({ id: 'dockerfile', label: 'Dockerfile' });
    expect(inferLanguageFromPath('Makefile')).toEqual({ id: 'makefile', label: 'Makefile' });
    expect(inferLanguageFromPath('CMakeLists.txt')).toEqual({ id: 'cmake', label: 'CMake' });
    expect(inferLanguageFromPath('Gemfile')).toEqual({ id: 'ruby', label: 'Ruby' });
    expect(inferLanguageFromPath('.bashrc')).toEqual({ id: 'bash', label: 'Bash' });
  });

  it('handles uppercase extensions, nested paths, Windows separators, and missing extensions', () => {
    expect(inferLanguageFromPath('SRC/APP.TS')).toEqual({ id: 'typescript', label: 'TypeScript' });
    expect(inferLanguageFromPath('src\\windows\\file.py')).toEqual({ id: 'python', label: 'Python' });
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
    expect(normalizeLanguage('language-c++')).toEqual({ id: 'cpp', label: 'C++' });
    expect(normalizeLanguage('c#')).toEqual({ id: 'csharp', label: 'C#' });
    expect(normalizeLanguage('language-c#')).toEqual({ id: 'csharp', label: 'C#' });
    expect(normalizeLanguage('yml')).toEqual({ id: 'yaml', label: 'YAML' });
    expect(normalizeLanguage('rb')).toEqual({ id: 'ruby', label: 'Ruby' });
    expect(normalizeLanguage('php')).toEqual({ id: 'php', label: 'PHP' });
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

  it('preserves indentation and newlines while highlighting', () => {
    const html = highlightToHtml('def hello():\n    return "hi"', 'python');
    expect(html).toContain('\n');
    expect(html).toContain('    ');
    expect(html).toContain('hljs-');
  });

  it('escapes HTML for plaintext and unknown languages', () => {
    const html = highlightToHtml('<script>alert("x")</script>', 'plaintext');
    expect(html).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });
});
