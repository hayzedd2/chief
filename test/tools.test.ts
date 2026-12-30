import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as net from 'node:net';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createToolRegistry,
  wrapTool,
  type ToolDef,
  GREP_MATCH_LIMIT,
  LIST_LIMIT,
  READ_CHAR_LIMIT,
  READ_LIMIT,
  rejectsManualBackgrounding,
  SHELL_OUTPUT_LIMIT,
  type ToolRegistry,
} from '../src/tools.js';
import { ShellManager, type ShellManagerOptions } from '../src/shells.js';

let root: string;
let outside: string;
let tools: ToolRegistry;
const shellManagers: ShellManager[] = [];

function makeShellTools(options?: ShellManagerOptions): {
  shells: ShellManager;
  registry: ToolRegistry;
} {
  const shells = new ShellManager(options);
  shellManagers.push(shells);
  return { shells, registry: createToolRegistry(root, { shells }) };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nodeCommand(script: string): string {
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`;
}

function shellIdFrom(output: string): string {
  const match = /^shell_id: (sh_[0-9a-f]{8})$/m.exec(output);
  expect(match, output).not.toBeNull();
  return match![1]!;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function canConnect(port: number, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const finish = (value: boolean) => {
      if (done) return;
      done = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-root-'));
  outside = await mkdtemp(path.join(tmpdir(), 'chief-outside-'));
  tools = createToolRegistry(root);
});

afterEach(async () => {
  while (shellManagers.length > 0) shellManagers.pop()!.dispose();
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('tool registry', () => {
  it('exposes the thirteen tools, permission flags, and Ollama tool schemas', () => {
    expect(tools.names()).toEqual([
      'update_plan',
      'list_dir',
      'read_file',
      'grep',
      'load_skill',
      'ask_user',
      'task',
      'write_file',
      'edit_file',
      'delete_path',
      'shell',
      'shell_output',
      'shell_stop',
    ]);
    expect(tools.get('update_plan')?.needsPermission({})).toBe(false);
    expect(tools.get('list_dir')?.needsPermission({ path: '.' })).toBe(false);
    expect(tools.get('read_file')?.needsPermission({ path: 'a.ts' })).toBe(false);
    expect(tools.get('grep')?.needsPermission({ pattern: 'x' })).toBe(false);
    expect(tools.get('load_skill')?.needsPermission({ name: 'x' })).toBe(false);
    expect(tools.get('ask_user')?.needsPermission({ question: 'q', options: ['a', 'b'] })).toBe(false);
    expect(tools.get('task')?.needsPermission({ description: 'x' })).toBe(false);
    expect(tools.get('write_file')?.needsPermission({ path: 'a.ts', content: 'x' })).toBe(true);
    expect(tools.get('edit_file')?.needsPermission({ path: 'a.ts', old: 'a', new: 'b' })).toBe(true);
    expect(tools.get('delete_path')?.needsPermission({ path: 'a.ts' })).toBe(true);
    expect(tools.get('shell')?.needsPermission({ command: 'ls' })).toBe(true);
    expect(tools.get('shell_output')?.needsPermission({})).toBe(false);
    expect(tools.get('shell_stop')?.needsPermission({ id: 'sh_1' })).toBe(false);

    const definitions = tools.toOllamaTools();
    expect(definitions.map((tool) => tool.function.name)).toEqual(tools.names());
    const write = definitions.find((tool) => tool.function.name === 'write_file');
    expect(write?.type).toBe('function');
    expect(write?.function.parameters?.properties).toHaveProperty('path');
    expect(write?.function.parameters?.properties).toHaveProperty('content');
    const shell = definitions.find((tool) => tool.function.name === 'shell');
    expect(shell?.function.parameters?.properties).toHaveProperty('command');
    const shellStop = definitions.find((tool) => tool.function.name === 'shell_stop');
    expect(shellStop?.function.parameters?.properties).toHaveProperty('id');
  });
});

describe('update_plan', () => {
  it('accepts a full plan and reports progress', async () => {
    const result = await tools.execute('update_plan', {
      steps: [
        { step: 'Inspect repository', status: 'completed' },
        { step: 'Implement tool', status: 'in_progress' },
        { step: 'Run tests', status: 'pending' },
      ],
    });
    expect(result).toEqual({
      ok: true,
      output: 'Plan updated: 1/3 completed; in progress: Implement tool.',
    });

    const finished = await tools.execute('update_plan', {
      steps: [
        { step: 'Inspect repository', status: 'completed' },
        { step: 'Implement tool', status: 'completed' },
      ],
    });
    expect(finished).toEqual({
      ok: true,
      output: 'Plan updated: 2/2 completed.',
    });
  });

  it('rejects plans with more than one in_progress step or no steps', async () => {
    const twoActive = await tools.execute('update_plan', {
      steps: [
        { step: 'One', status: 'in_progress' },
        { step: 'Two', status: 'in_progress' },
      ],
    });
    expect(twoActive.ok).toBe(false);
    expect(twoActive.output).toContain('Only one step can be in_progress at a time');

    const empty = await tools.execute('update_plan', { steps: [] });
    expect(empty.ok).toBe(false);
    expect(empty.output).toContain('Invalid arguments for update_plan');
  });
});

describe('list_dir', () => {
  it('lists files and directories in the project root by default', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'hello');
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, '.env'), 'SECRET=1');

    const result = await tools.execute('list_dir', {});
    expect(result.ok).toBe(true);
    expect(result.output.split('\n')).toEqual(['.env', 'hello.ts', 'src/']);

    await rm(path.join(root, '.env'));
    await rm(path.join(root, 'hello.ts'));
    expect(await tools.execute('list_dir', { path: '.' })).toEqual({
      ok: true,
      output: 'src/',
    });
  });

  it('reports an empty directory', async () => {
    await mkdir(path.join(root, 'empty'));
    expect(await tools.execute('list_dir', { path: 'empty' })).toEqual({
      ok: true,
      output: 'Directory is empty.',
    });
  });

  it('rejects traversal, outside absolute paths, missing paths, and symlinked escapes', async () => {
    await writeFile(path.join(outside, 'secret.txt'), 'secret');
    await symlink(outside, path.join(root, 'escape'));
    await writeFile(path.join(root, 'hello.ts'), 'hello');

    const traversal = await tools.execute('list_dir', {
      path: `../${path.basename(outside)}`,
    });
    expect(traversal.ok).toBe(false);
    expect(traversal.output).toContain('outside the project');

    const absolute = await tools.execute('list_dir', { path: outside });
    expect(absolute.ok).toBe(false);
    expect(absolute.output).toContain('outside the project');

    const symlinked = await tools.execute('list_dir', { path: 'escape' });
    expect(symlinked.ok).toBe(false);
    expect(symlinked.output).toMatch(/symlink|outside the project/);

    const missing = await tools.execute('list_dir', { path: 'missing' });
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('Path not found');

    const notDirectory = await tools.execute('list_dir', { path: 'hello.ts' });
    expect(notDirectory.ok).toBe(false);
    expect(notDirectory.output).toContain('Not a directory');
  });

  it('caps large directory listings with a truncation notice', async () => {
    for (let index = 0; index < LIST_LIMIT + 5; index += 1) {
      await writeFile(path.join(root, `file-${String(index).padStart(3, '0')}.txt`), '');
    }
    const result = await tools.execute('list_dir', { path: '.' });
    expect(result.ok).toBe(true);
    const lines = result.output.split('\n');
    expect(lines).toHaveLength(LIST_LIMIT + 1);
    expect(lines.at(-1)).toContain(`showing first ${LIST_LIMIT} of ${LIST_LIMIT + 5} entries`);
  });
});

describe('grep', () => {
  it('finds matching lines with paths and line numbers and skips ignored directories', async () => {
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(root, 'src', 'app.ts'), 'const a = 1;\n// TODO fix\n');
    await writeFile(path.join(root, 'src', 'app.test.ts'), '// TODO test\n');
    await writeFile(path.join(root, 'src', 'notes.md'), 'TODO docs\n');
    await writeFile(path.join(root, 'node_modules', 'pkg', 'index.ts'), '// TODO ignored\n');

    const result = await tools.execute('grep', { pattern: 'TODO', glob: '*.ts' });
    expect(result.ok).toBe(true);
    expect(result.output.split('\n')).toEqual([
      'src/app.test.ts:1: // TODO test',
      'src/app.ts:2: // TODO fix',
    ]);

    const markdown = await tools.execute('grep', { pattern: 'TODO', glob: '*.md' });
    expect(markdown).toEqual({ ok: true, output: 'src/notes.md:1: TODO docs' });
  });

  it('supports brace and recursive glob filters and optional path', async () => {
    await mkdir(path.join(root, 'src', 'nested'), { recursive: true });
    await writeFile(path.join(root, 'src', 'nested', 'a.tsx'), 'needle\n');
    await writeFile(path.join(root, 'src', 'nested', 'b.js'), 'needle\n');
    await writeFile(path.join(root, 'src', 'nested', 'c.ts'), 'needle\n');

    const braces = await tools.execute('grep', {
      pattern: 'needle',
      path: 'src',
      glob: '*.{ts,tsx}',
    });
    expect(braces.output.split('\n')).toEqual([
      'src/nested/a.tsx:1: needle',
      'src/nested/c.ts:1: needle',
    ]);

    const recursive = await tools.execute('grep', {
      pattern: 'needle',
      glob: '**/*.js',
    });
    expect(recursive).toEqual({ ok: true, output: 'src/nested/b.js:1: needle' });
  });

  it('caps matches at the limit and clips long lines', async () => {
    const lines = Array.from({ length: GREP_MATCH_LIMIT + 7 }, (_, index) => `hit ${index}`);
    await writeFile(path.join(root, 'many.txt'), lines.join('\n'));
    const capped = await tools.execute('grep', { pattern: '^hit' });
    const outputLines = capped.output.split('\n');
    expect(outputLines).toHaveLength(GREP_MATCH_LIMIT + 1);
    expect(outputLines[0]).toBe('many.txt:1: hit 0');
    expect(outputLines.at(-1)).toContain(`showing first ${GREP_MATCH_LIMIT} of ${GREP_MATCH_LIMIT + 7} matches`);

    await writeFile(path.join(root, 'long.txt'), `${'x'.repeat(500)} needle\n`);
    const clipped = await tools.execute('grep', { pattern: 'needle', glob: 'long.txt' });
    expect(clipped.output.length).toBeLessThan(320);
    expect(clipped.output).toContain('…');
  });

  it('reports no matches, invalid regular expressions, and unsafe or missing paths', async () => {
    await writeFile(path.join(root, 'file.txt'), 'hello\n');
    const none = await tools.execute('grep', { pattern: 'missing' });
    expect(none.ok).toBe(true);
    expect(none.output).toContain('No matches found.');
    expect(none.output).toContain('file contents, not file names');

    const invalid = await tools.execute('grep', { pattern: '(' });
    expect(invalid.ok).toBe(false);
    expect(invalid.output).toContain('Invalid regular expression');

    const missing = await tools.execute('grep', { pattern: 'x', path: 'nope' });
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('Path not found');

    const notDirectory = await tools.execute('grep', { pattern: 'x', path: 'file.txt' });
    expect(notDirectory.ok).toBe(false);
    expect(notDirectory.output).toContain('Not a directory');

    await writeFile(path.join(outside, 'secret.txt'), 'needle');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));
    const leak = await tools.execute('grep', { pattern: 'needle' });
    expect(leak.ok).toBe(true);
    expect(leak.output).toContain('No matches found.');
    const outsidePath = await tools.execute('grep', { pattern: 'needle', path: '../' });
    expect(outsidePath.ok).toBe(false);
    expect(outsidePath.output).toContain('outside the project');
  });
});

describe('read_file', () => {
  it('reads a UTF-8 file and follows symlinks that stay inside the project', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'console.log("hello");\n');
    await symlink('hello.ts', path.join(root, 'alias.ts'));

    expect(await tools.execute('read_file', { path: 'hello.ts' })).toEqual({
      ok: true,
      output: '1: console.log("hello");',
    });
    expect(await tools.execute('read_file', { path: 'alias.ts' })).toEqual({
      ok: true,
      output: '1: console.log("hello");',
    });
  });

  it('caps output at 500 numbered lines and supports offset/limit pagination', async () => {
    const lines = Array.from({ length: READ_LIMIT + 5 }, (_, index) => `line ${index + 1}`);
    await writeFile(path.join(root, 'long.txt'), lines.join('\n'));
    const first = await tools.execute('read_file', { path: 'long.txt' });
    expect(first.ok).toBe(true);
    const firstLines = first.output.split('\n');
    expect(firstLines[0]).toBe('1: line 1');
    expect(firstLines[READ_LIMIT - 1]).toBe('500: line 500');
    expect(firstLines.at(-1)).toContain(`truncated at ${READ_LIMIT} lines`);
    expect(firstLines.at(-1)).toContain(`of ${lines.length}`);
    expect(first.output).not.toContain('501: line 501');

    const next = await tools.execute('read_file', { path: 'long.txt', offset: 501, limit: 10 });
    expect(next).toEqual({
      ok: true,
      output: ['501: line 501', '502: line 502', '503: line 503', '504: line 504', '505: line 505'].join('\n'),
    });

    const capped = await tools.execute('read_file', { path: 'long.txt', offset: 1, limit: READ_LIMIT + 1 });
    expect(capped.ok).toBe(false);
    expect(capped.output).toContain('Invalid arguments for read_file');

    const beyond = await tools.execute('read_file', { path: 'long.txt', offset: 9999 });
    expect(beyond.ok).toBe(false);
    expect(beyond.output).toContain('beyond the end');
  });

  it('caps very long lines at the character limit with a visible notice', async () => {
    await writeFile(path.join(root, 'long.txt'), 'a'.repeat(25_000));
    const result = await tools.execute('read_file', { path: 'long.txt' });
    expect(result.ok).toBe(true);
    expect(result.output.length).toBe(READ_CHAR_LIMIT);
    expect(result.output).toContain('truncated at 20000 characters');
    expect(result.output.startsWith('1: ' + 'a'.repeat(100))).toBe(true);
  });

  it('blocks escapes, broken symlinks, and invalid paths without throwing', async () => {
    await writeFile(path.join(outside, 'secret.txt'), 'secret');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));
    await symlink(outside, path.join(root, 'escape'));
    await symlink(path.join(outside, 'missing.txt'), path.join(root, 'broken.txt'));
    await mkdir(path.join(root, 'folder'));

    const traversal = await tools.execute('read_file', {
      path: `../${path.basename(outside)}/secret.txt`,
    });
    expect(traversal.ok).toBe(false);
    expect(traversal.output).toContain('outside the project');

    const absolute = await tools.execute('read_file', {
      path: path.join(outside, 'secret.txt'),
    });
    expect(absolute.ok).toBe(false);
    expect(absolute.output).toContain('outside the project');

    for (const unsafe of ['leak.txt', 'escape/secret.txt', 'broken.txt']) {
      const result = await tools.execute('read_file', { path: unsafe });
      expect(result.ok, unsafe).toBe(false);
      expect(result.output, unsafe).toMatch(/symlink|outside the project/);
    }

    const missing = await tools.execute('read_file', { path: 'missing.txt' });
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('File not found: missing.txt');
    expect(missing.output).toContain('list_dir');

    const directory = await tools.execute('read_file', { path: 'folder' });
    expect(directory).toEqual({ ok: false, output: 'Not a file: folder' });

    const nullByte = await tools.execute('read_file', { path: 'bad\0name' });
    expect(nullByte.ok).toBe(false);
    expect(nullByte.output).toContain('null byte');
  });
});

describe('write_file', () => {
  it('previews the path and only the first 15 lines', () => {
    const content = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n');
    const preview = tools.get('write_file')!.preview({ path: 'hello.ts', content });

    expect(preview).toContain('Write hello.ts (20 lines)');
    expect(preview).toContain('+ line 1');
    expect(preview).toContain('+ line 15');
    expect(preview).not.toContain('+ line 16');
    expect(preview).toContain('5 more lines');
  });

  it('creates nested files and overwrites existing files', async () => {
    const created = await tools.execute('write_file', {
      path: 'src/nested/hello.ts',
      content: 'console.log("hello");\n',
    });
    expect(created.ok).toBe(true);
    expect(created.output).toContain('Wrote 22 characters');
    expect(await readFile(path.join(root, 'src/nested/hello.ts'), 'utf8')).toBe(
      'console.log("hello");\n',
    );

    const overwritten = await tools.execute('write_file', {
      path: 'src/nested/hello.ts',
      content: 'export const hi = true;\n',
    });
    expect(overwritten.ok).toBe(true);
    expect(await readFile(path.join(root, 'src/nested/hello.ts'), 'utf8')).toBe(
      'export const hi = true;\n',
    );
  });

  it('refuses to rewrite a file with content it already has', async () => {
    await writeFile(path.join(root, 'same.txt'), 'same');
    const result = await tools.execute('write_file', { path: 'same.txt', content: 'same' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('already has exactly this content');
    expect(result.output).toContain('read_file');
    expect(result.output).toContain('edit_file');
  });

  it('allows writes through an internal symlink but not through escaping or broken ones', async () => {
    await writeFile(path.join(root, 'inside.txt'), 'old');
    await symlink('inside.txt', path.join(root, 'alias.txt'));

    const internal = await tools.execute('write_file', {
      path: 'alias.txt',
      content: 'new',
    });
    expect(internal.ok).toBe(true);
    expect(await readFile(path.join(root, 'inside.txt'), 'utf8')).toBe('new');

    await writeFile(path.join(outside, 'secret.txt'), 'untouched');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));
    await symlink(outside, path.join(root, 'escape'));
    await symlink(path.join(outside, 'new.txt'), path.join(root, 'broken.txt'));

    const leak = await tools.execute('write_file', { path: 'leak.txt', content: 'pwned' });
    expect(leak.ok).toBe(false);
    expect(await readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('untouched');

    const escape = await tools.execute('write_file', {
      path: 'escape/new.txt',
      content: 'pwned',
    });
    expect(escape.ok).toBe(false);
    await expect(readFile(path.join(outside, 'new.txt'), 'utf8')).rejects.toThrow();

    const broken = await tools.execute('write_file', { path: 'broken.txt', content: 'pwned' });
    expect(broken.ok).toBe(false);
    await expect(readFile(path.join(outside, 'new.txt'), 'utf8')).rejects.toThrow();
  });

  it('rejects outside writes without creating files', async () => {
    const traversal = await tools.execute('write_file', {
      path: `../${path.basename(outside)}/escape.txt`,
      content: 'nope',
    });
    expect(traversal.ok).toBe(false);
    expect(traversal.output).toContain('outside the project');
    await expect(readFile(path.join(outside, 'escape.txt'), 'utf8')).rejects.toThrow();

    const absolute = await tools.execute('write_file', {
      path: path.join(outside, 'escape.txt'),
      content: 'nope',
    });
    expect(absolute.ok).toBe(false);
    expect(absolute.output).toContain('outside the project');
    await expect(readFile(path.join(outside, 'escape.txt'), 'utf8')).rejects.toThrow();

    await mkdir(path.join(root, 'folder'));
    const directory = await tools.execute('write_file', { path: 'folder', content: 'x' });
    expect(directory.ok).toBe(false);
    expect(directory.output).toContain('directory');
  });
});

describe('edit_file', () => {
  it('replaces one exact match and previews the diff', async () => {
    await writeFile(
      path.join(root, 'hello.ts'),
      "const greeting = 'hello';\nconsole.log(greeting);\n",
    );
    await tools.execute('read_file', { path: 'hello.ts' });

    const preview = tools.get('edit_file')!.preview({
      path: 'hello.ts',
      old: "const greeting = 'hello';",
      new: "const greeting = 'hi';",
    });
    expect(preview).toContain('Edit hello.ts');
    expect(preview).toContain("- const greeting = 'hello';");
    expect(preview).toContain("+ const greeting = 'hi';");

    const result = await tools.execute('edit_file', {
      path: 'hello.ts',
      old: "'hello'",
      new: "'hi'",
    });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('Edited hello.ts');
    expect(await readFile(path.join(root, 'hello.ts'), 'utf8')).toBe(
      "const greeting = 'hi';\nconsole.log(greeting);\n",
    );
  });

  it('treats replacement text literally and allows deleting text', async () => {
    await writeFile(path.join(root, 'literal.txt'), 'AAA');
    await tools.execute('read_file', { path: 'literal.txt' });
    const literal = await tools.execute('edit_file', {
      path: 'literal.txt',
      old: 'AAA',
      new: '$&-$$',
    });
    expect(literal.ok).toBe(true);
    expect(await readFile(path.join(root, 'literal.txt'), 'utf8')).toBe('$&-$$');

    const removed = await tools.execute('edit_file', {
      path: 'literal.txt',
      old: '$&-$$',
      new: '',
    });
    expect(removed.ok).toBe(true);
    expect(await readFile(path.join(root, 'literal.txt'), 'utf8')).toBe('');
  });

  it('requires the file to be read or written before editing it', async () => {
    await writeFile(path.join(root, 'unread.txt'), 'before\n');
    const blocked = await tools.execute('edit_file', {
      path: 'unread.txt',
      old: 'before',
      new: 'after',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.output).toContain('Read "unread.txt" with read_file before editing it');
    expect(await readFile(path.join(root, 'unread.txt'), 'utf8')).toBe('before\n');

    await tools.execute('read_file', { path: 'unread.txt' });
    const allowed = await tools.execute('edit_file', {
      path: 'unread.txt',
      old: 'before',
      new: 'after',
    });
    expect(allowed.ok).toBe(true);
    expect(await readFile(path.join(root, 'unread.txt'), 'utf8')).toBe('after\n');

    await tools.execute('write_file', { path: 'created.txt', content: 'fresh\n' });
    const fromWrite = await tools.execute('edit_file', {
      path: 'created.txt',
      old: 'fresh',
      new: 'updated',
    });
    expect(fromWrite.ok).toBe(true);
  });

  it('requires old to match exactly once and tells the model to read the file again', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'foo foo\n');
    await tools.execute('read_file', { path: 'hello.ts' });

    const none = await tools.execute('edit_file', {
      path: 'hello.ts',
      old: 'bar',
      new: 'baz',
    });
    expect(none.ok).toBe(false);
    expect(none.output).toContain('not found');
    expect(none.output).toContain('Read the file again');

    const two = await tools.execute('edit_file', {
      path: 'hello.ts',
      old: 'foo',
      new: 'baz',
    });
    expect(two.ok).toBe(false);
    expect(two.output).toContain('matched 2 times');
    expect(two.output).toContain('exactly once');
    expect(two.output).toContain('Read the file again');
    expect(await readFile(path.join(root, 'hello.ts'), 'utf8')).toBe('foo foo\n');
  });

  it('returns readable errors for missing, directory, and unsafe targets', async () => {
    await writeFile(path.join(outside, 'secret.txt'), 'untouched');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));
    await mkdir(path.join(root, 'folder'));

    const missing = await tools.execute('edit_file', {
      path: 'missing.ts',
      old: 'a',
      new: 'b',
    });
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('File not found: missing.ts');

    const directory = await tools.execute('edit_file', { path: 'folder', old: 'a', new: 'b' });
    expect(directory).toEqual({ ok: false, output: 'Not a file: folder' });

    const leak = await tools.execute('edit_file', { path: 'leak.txt', old: 'untouched', new: 'x' });
    expect(leak.ok).toBe(false);
    expect(leak.output).toMatch(/symlink|outside the project/);
    expect(await readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('untouched');

    const traversal = await tools.execute('edit_file', {
      path: `../${path.basename(outside)}/secret.txt`,
      old: 'untouched',
      new: 'x',
    });
    expect(traversal.ok).toBe(false);
    expect(traversal.output).toContain('outside the project');
  });
});

describe('delete_path', () => {
  it('previews the path and explains that deletion is recursive and permanent', () => {
    const preview = tools.get('delete_path')!.preview({ path: 'old-folder' });
    expect(preview).toContain('Delete old-folder (recursively)');
    expect(preview).toContain('permanently');
  });

  it('deletes files and directories recursively', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'hello');
    await mkdir(path.join(root, 'old-folder', 'nested'), { recursive: true });
    await writeFile(path.join(root, 'old-folder', 'a.txt'), 'a');
    await writeFile(path.join(root, 'old-folder', 'nested', 'b.txt'), 'b');

    const file = await tools.execute('delete_path', { path: 'hello.ts' });
    expect(file).toEqual({ ok: true, output: 'Deleted hello.ts.' });
    await expect(readFile(path.join(root, 'hello.ts'), 'utf8')).rejects.toThrow();

    const directory = await tools.execute('delete_path', { path: 'old-folder' });
    expect(directory).toEqual({
      ok: true,
      output: 'Deleted directory old-folder and its contents.',
    });
    expect(await tools.execute('list_dir', { path: '.' })).toEqual({
      ok: true,
      output: 'Directory is empty.',
    });
  });

  it('unlinks an internal symlink without deleting its target', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'keep me');
    await symlink('hello.ts', path.join(root, 'alias.ts'));

    const result = await tools.execute('delete_path', { path: 'alias.ts' });
    expect(result.ok).toBe(true);
    expect(await readFile(path.join(root, 'hello.ts'), 'utf8')).toBe('keep me');
    expect((await tools.execute('list_dir', { path: '.' })).output).toBe('hello.ts');
  });

  it('refuses to delete the project root, missing paths, and paths outside the project', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'hello');
    await writeFile(path.join(outside, 'secret.txt'), 'untouched');
    await symlink(outside, path.join(root, 'escape'));

    for (const rootPath of ['.', './']) {
      const result = await tools.execute('delete_path', { path: rootPath });
      expect(result.ok, rootPath).toBe(false);
      expect(result.output).toContain('project root');
    }
    expect(await readFile(path.join(root, 'hello.ts'), 'utf8')).toBe('hello');

    const missing = await tools.execute('delete_path', { path: 'missing' });
    expect(missing).toEqual({ ok: false, output: 'Path not found: missing' });

    const traversal = await tools.execute('delete_path', {
      path: `../${path.basename(outside)}/secret.txt`,
    });
    expect(traversal.ok).toBe(false);
    expect(traversal.output).toContain('outside the project');

    const absolute = await tools.execute('delete_path', {
      path: path.join(outside, 'secret.txt'),
    });
    expect(absolute.ok).toBe(false);
    expect(absolute.output).toContain('outside the project');

    const symlinked = await tools.execute('delete_path', { path: 'escape' });
    expect(symlinked.ok).toBe(false);
    expect(symlinked.output).toMatch(/symlink|outside the project/);
    expect(await readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('untouched');
  });
});

describe('shell', () => {
  it('previews the command and cwd relative to the project root', () => {
    expect(tools.get('shell')!.preview({ command: 'npm test' })).toBe(
      'Run shell command\n$ npm test\ncwd: .',
    );
    expect(tools.get('shell')!.preview({ command: 'npm test', yield_ms: 5000 })).toContain(
      'Yield: 5s',
    );
    expect(
      tools.get('shell')!.preview({
        command: 'npm run dev',
        ready: { port: 5173, timeout_ms: 3000 },
      }),
    ).toContain('Ready port: 5173');
  });

  it('runs commands in the project root and combines stdout and stderr', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'inside-project');
    const result = await tools.execute('shell', {
      command: "cat hello.ts; printf '\\nwarn\\n' >&2",
    });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('status: exited');
    expect(result.output).toContain('exit_code: 0');
    expect(result.output).toContain('inside-project');
    expect(result.output).toContain('warn');
  });

  it('reports a clean exit with no output and non-zero exit codes', async () => {
    expect(await tools.execute('shell', { command: 'true' })).toEqual({
      ok: true,
      output: 'status: exited\nexit_code: 0\noutput:\n(no output)',
    });

    const failed = await tools.execute('shell', {
      command: "printf 'bad\\n'; exit 3",
    });
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain('status: exited');
    expect(failed.output).toContain('exit_code: 3');
    expect(failed.output).toContain('bad');
  });

  it('yields a finite command at yield_ms and shell_output returns the rest', async () => {
    const { registry } = makeShellTools();
    const start = await registry.execute(
      'shell',
      {
        command: nodeCommand("console.log('start'); setTimeout(() => console.log('done'), 1500);"),
        yield_ms: 300,
      },
      { sessionId: 'session-1' },
    );
    expect(start.ok).toBe(true);
    expect(start.output).toContain('status: running');
    expect(start.output).toContain('start');
    const id = shellIdFrom(start.output);

    const rest = await registry.execute(
      'shell_output',
      { id, wait_ms: 5000 },
      { sessionId: 'session-1' },
    );
    expect(rest.ok).toBe(true);
    expect(rest.output).toContain('status: exited');
    expect(rest.output).toContain('exit_code: 0');
    expect(rest.output).toContain('done');
    expect(rest.output).not.toContain('start');
  });

  it('waits for a port to become ready and stops the server', async () => {
    const port = await freePort();
    const { registry, shells } = makeShellTools();
    const script = `const net = require('node:net'); setTimeout(() => { const server = net.createServer((socket) => socket.end()); server.listen(${port}, '127.0.0.1', () => console.log('listening')); }, 500);`;
    const start = await registry.execute(
      'shell',
      {
        command: nodeCommand(script),
        yield_ms: 100,
        ready: { port, timeout_ms: 3000 },
      },
      { sessionId: 'session-1' },
    );
    expect(start.ok).toBe(true);
    expect(start.output).toContain('status: ready');
    expect(start.output).toContain('listening');
    const id = shellIdFrom(start.output);
    expect(shells.get(id)?.currentStatus).toBe('running');

    const stopped = await registry.execute(
      'shell_stop',
      { id },
      { sessionId: 'session-1' },
    );
    expect(stopped.ok).toBe(true);
    expect(stopped.output).toContain('status: stopped');
    expect(await canConnect(port)).toBe(false);
  });

  it('waits for a plain substring match and reports ready timeouts and early exits', async () => {
    const { registry } = makeShellTools();
    const ready = await registry.execute(
      'shell',
      {
        command: nodeCommand(
          "console.log('booting'); setTimeout(() => console.log('READY a+b'), 400); setInterval(() => {}, 1000);",
        ),
        yield_ms: 100,
        ready: { match: 'a+b', timeout_ms: 3000 },
      },
      { sessionId: 'session-1' },
    );
    expect(ready.ok).toBe(true);
    expect(ready.output).toContain('status: ready');
    expect(ready.output).toContain('READY a+b');
    const readyId = shellIdFrom(ready.output);
    await registry.execute('shell_stop', { id: readyId }, { sessionId: 'session-1' });

    const timedOut = await registry.execute(
      'shell',
      {
        command: nodeCommand('setInterval(() => {}, 1000);'),
        yield_ms: 100,
        ready: { match: 'never', timeout_ms: 300 },
      },
      { sessionId: 'session-1' },
    );
    expect(timedOut.ok).toBe(true);
    expect(timedOut.output).toContain('status: running');
    expect(timedOut.output).toContain(
      'note: not ready after 0.3s; use shell_output to check logs or shell_stop to end it',
    );
    const timedOutId = shellIdFrom(timedOut.output);
    await registry.execute('shell_stop', { id: timedOutId }, { sessionId: 'session-1' });

    const exited = await registry.execute(
      'shell',
      {
        command: nodeCommand("console.log('bye'); process.exit(3);"),
        ready: { match: 'never', timeout_ms: 3000 },
      },
      { sessionId: 'session-1' },
    );
    expect(exited.ok).toBe(false);
    expect(exited.output).toContain('status: exited');
    expect(exited.output).toContain('exit_code: 3');
    expect(exited.output).toContain('note: exited before ready');
    expect(exited.output).toContain('bye');
  });

  it('rejects ready with both or neither of port and match', async () => {
    const cases = [
      { port: 3000, match: 'x' },
      { timeout_ms: 100 },
      {},
    ];
    for (const ready of cases) {
      const result = await tools.execute('shell', { command: 'true', ready });
      expect(result.ok).toBe(false);
      expect(result.output).toContain(
        'ready needs exactly one of port or match. Prefer port for servers.',
      );
    }
    const badPort = await tools.execute('shell', {
      command: 'true',
      ready: { port: 70000 },
    });
    expect(badPort.ok).toBe(false);
    expect(badPort.output).toContain('Invalid arguments for shell');
  });

  it('rejects manual backgrounding but allows shell operators', async () => {
    for (const command of ['sleep 1 &', 'nohup x', 'disown', 'setsid x', 'echo a && nohup y']) {
      const result = await tools.execute('shell', { command });
      expect(result.ok, command).toBe(false);
      expect(result.output).toBe(
        "Don't background commands manually. The tool detaches automatically if the command is still running after yield_ms.",
      );
    }
    for (const command of ['a && b', 'cmd &> /dev/null', 'cmd 2>&1 | cat']) {
      expect(rejectsManualBackgrounding(command), command).toBe(false);
    }
    expect(rejectsManualBackgrounding('sleep 1 &')).toBe(true);
  });

  it('returns control after output goes idle, but not while output keeps arriving', async () => {
    const { registry } = makeShellTools();
    const bannerStart = Date.now();
    const banner = await registry.execute(
      'shell',
      {
        command: nodeCommand(
          "setTimeout(() => console.log('Local: http://localhost:4321/'), 300); setInterval(() => {}, 1000);",
        ),
      },
      { sessionId: 'session-1' },
    );
    const bannerElapsed = Date.now() - bannerStart;
    expect(banner.ok).toBe(true);
    expect(banner.output).toContain('status: running');
    expect(banner.output).toContain('http://localhost:4321');
    expect(bannerElapsed).toBeGreaterThanOrEqual(1200);
    expect(bannerElapsed).toBeLessThan(4000);
    await registry.execute(
      'shell_stop',
      { id: shellIdFrom(banner.output) },
      { sessionId: 'session-1' },
    );

    const tickingStart = Date.now();
    const ticking = await registry.execute(
      'shell',
      {
        command: nodeCommand(
          "let i = 0; setInterval(() => console.log('tick ' + (++i)), 500);",
        ),
        yield_ms: 2600,
      },
      { sessionId: 'session-1' },
    );
    const tickingElapsed = Date.now() - tickingStart;
    expect(ticking.ok).toBe(true);
    expect(ticking.output).toContain('status: running');
    expect(ticking.output).toContain('tick');
    expect(tickingElapsed).toBeGreaterThanOrEqual(2400);
    expect(tickingElapsed).toBeLessThan(4500);
    await registry.execute(
      'shell_stop',
      { id: shellIdFrom(ticking.output) },
      { sessionId: 'session-1' },
    );

    const silentStart = Date.now();
    const silent = await registry.execute(
      'shell',
      {
        command: nodeCommand('setInterval(() => {}, 1000);'),
        yield_ms: 300,
      },
      { sessionId: 'session-1' },
    );
    const silentElapsed = Date.now() - silentStart;
    expect(silent.ok).toBe(true);
    expect(silent.output).toContain('status: running');
    expect(silentElapsed).toBeGreaterThanOrEqual(250);
    expect(silentElapsed).toBeLessThan(2000);
    await registry.execute(
      'shell_stop',
      { id: shellIdFrom(silent.output) },
      { sessionId: 'session-1' },
    );
  }, 10_000);

  it('returns only new output per shell and says when there is none', async () => {
    const { registry } = makeShellTools();
    const start = await registry.execute(
      'shell',
      {
        command: nodeCommand(
          "console.log('first'); setTimeout(() => console.log('second'), 800); setInterval(() => {}, 1000);",
        ),
        yield_ms: 400,
      },
      { sessionId: 'session-1' },
    );
    expect(start.output).toContain('first');
    const id = shellIdFrom(start.output);

    const second = await registry.execute(
      'shell_output',
      { id, wait_ms: 2000 },
      { sessionId: 'session-1' },
    );
    expect(second.ok).toBe(true);
    expect(second.output).toContain('status: running');
    expect(second.output).toContain('second');
    expect(second.output).not.toContain('first');

    const third = await registry.execute(
      'shell_output',
      { id },
      { sessionId: 'session-1' },
    );
    expect(third.ok).toBe(true);
    expect(third.output).toContain('status: running');
    expect(third.output).toContain('No new output');

    await registry.execute('shell_stop', { id }, { sessionId: 'session-1' });
  });

  it('enforces shell limits and per-session shell scoping', async () => {
    const { registry } = makeShellTools();
    const idsA: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const result = await registry.execute(
        'shell',
        { command: nodeCommand('setInterval(() => {}, 1000);'), yield_ms: 50 },
        { sessionId: 'session-a' },
      );
      expect(result.ok).toBe(true);
      idsA.push(shellIdFrom(result.output));
    }

    const fourth = await registry.execute(
      'shell',
      { command: nodeCommand('setInterval(() => {}, 1000);'), yield_ms: 50 },
      { sessionId: 'session-a' },
    );
    expect(fourth.ok).toBe(false);
    expect(fourth.output).toContain('Too many running shells');
    expect(fourth.output).toContain('shell_stop');

    const foreign = await registry.execute(
      'shell_output',
      { id: idsA[0] },
      { sessionId: 'session-b' },
    );
    expect(foreign.ok).toBe(false);
    expect(foreign.output).toContain(idsA[0]!);
    expect(foreign.output).toContain('(none)');

    const startB = await registry.execute(
      'shell',
      { command: nodeCommand('setInterval(() => {}, 1000);'), yield_ms: 50 },
      { sessionId: 'session-b' },
    );
    expect(startB.ok).toBe(true);
    const idB = shellIdFrom(startB.output);

    const foreignWithOwn = await registry.execute(
      'shell_output',
      { id: idsA[0] },
      { sessionId: 'session-b' },
    );
    expect(foreignWithOwn.ok).toBe(false);
    expect(foreignWithOwn.output).toContain(idB);

    const unknown = await registry.execute(
      'shell_stop',
      { id: 'sh_missing' },
      { sessionId: 'session-b' },
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.output).toContain('sh_missing');
    expect(unknown.output).toContain(idB);

    const startB2 = await registry.execute(
      'shell',
      { command: nodeCommand('setInterval(() => {}, 1000);'), yield_ms: 50 },
      { sessionId: 'session-b' },
    );
    expect(startB2.ok).toBe(true);
    const idB2 = shellIdFrom(startB2.output);

    const globalLimit = await registry.execute(
      'shell',
      { command: nodeCommand('setInterval(() => {}, 1000);'), yield_ms: 50 },
      { sessionId: 'session-b' },
    );
    expect(globalLimit.ok).toBe(false);
    expect(globalLimit.output).toContain('Too many running shells (max 5)');
    expect(globalLimit.output).toContain('shell_stop');

    for (const id of idsA) {
      await registry.execute('shell_stop', { id }, { sessionId: 'session-a' });
    }
    for (const id of [idB, idB2]) {
      await registry.execute('shell_stop', { id }, { sessionId: 'session-b' });
    }
  });

  it('auto-stops a detached shell after its maximum lifetime', async () => {
    const { registry, shells } = makeShellTools({ maxLifetimeMs: 150 });
    const start = await registry.execute(
      'shell',
      { command: nodeCommand('setInterval(() => {}, 1000);'), yield_ms: 50 },
      { sessionId: 'session-1' },
    );
    expect(start.output).toContain('status: running');
    const id = shellIdFrom(start.output);
    const shell = shells.get(id)!;
    await shell.waitForExit();
    expect(shell.info()).toMatchObject({
      status: 'stopped',
      stopReason: 'timeout',
      detached: true,
    });

    const stopped = await registry.execute(
      'shell_stop',
      { id },
      { sessionId: 'session-1' },
    );
    expect(stopped.ok).toBe(true);
    expect(stopped.output).toContain('status: stopped');

    const state = await registry.execute(
      'shell_output',
      { id },
      { sessionId: 'session-1' },
    );
    expect(state.output).toContain('status: stopped');
  });

  it('truncates large output to an omission marker and the tail', async () => {
    const result = await tools.execute('shell', {
      command: "node -e \"process.stdout.write('a'.repeat(40000))\"",
    });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('characters omitted');
    expect(result.output).toContain(`${40000 - SHELL_OUTPUT_LIMIT} characters omitted`);
    expect(result.output.length).toBeLessThan(SHELL_OUTPUT_LIMIT + 100);
  });

  it('aborts foreground shells but leaves detached shells running', async () => {
    const { registry, shells } = makeShellTools();
    const controller = new AbortController();
    const running = registry.execute(
      'shell',
      { command: nodeCommand('setInterval(() => {}, 1000);'), yield_ms: 5000 },
      { signal: controller.signal, sessionId: 'session-1' },
    );
    setTimeout(() => controller.abort(), 80);
    const canceled = await running;
    expect(canceled.ok).toBe(false);
    expect(canceled.output).toContain('status: stopped');
    expect(canceled.output).toContain('canceled');

    const detached = await registry.execute(
      'shell',
      { command: nodeCommand('setInterval(() => {}, 1000);'), yield_ms: 80 },
      { sessionId: 'session-1' },
    );
    const id = shellIdFrom(detached.output);
    expect(detached.output).toContain('status: running');
    // Aborting the context after the call has yielded must not stop the shell.
    const afterController = new AbortController();
    await registry.execute(
      'shell_output',
      { id },
      { signal: afterController.signal, sessionId: 'session-1' },
    );
    afterController.abort();
    await sleep(50);
    expect(shells.get(id)?.currentStatus).toBe('running');
    await registry.execute('shell_stop', { id }, { sessionId: 'session-1' });
  });
});

describe('argument validation', () => {
  const badCases: Array<[string, unknown]> = [
    ['list_dir', { path: 42 }],
    ['read_file', {}],
    ['write_file', { path: 'hello.ts' }],
    ['edit_file', { path: 'hello.ts', old: '', new: 'x' }],
    ['delete_path', { path: 42 }],
    ['shell', { command: '' }],
    ['shell_stop', {}],
  ];

  it.each(badCases)('returns an example call for invalid %s arguments', async (name, args) => {
    const result = await tools.execute(name, args);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(`Invalid arguments for ${name}`);
    expect(result.output).toContain(`Example: ${name}(`);

    const example = tools.get(name)!.example;
    const match = /^(\w+)\((.*)\)$/s.exec(example);
    expect(match, `example should look like name(json): ${example}`).not.toBeNull();
    expect(match?.[1]).toBe(name);
    const exampleArgs = JSON.parse(match![2]!);
    expect(tools.validate(name, exampleArgs).ok).toBe(true);
  });

  it('handles malformed, missing, and JSON-string arguments', async () => {
    for (const bad of ['{not json', null, [], 7]) {
      const result = await tools.execute('read_file', bad);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('Invalid arguments for read_file');
      expect(result.output).toContain('Example: read_file(');
    }

    const missing = await tools.execute('write_file', undefined);
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('Example: write_file(');

    const jsonString = await tools.execute('list_dir', '{"path":"."}');
    expect(jsonString.ok).toBe(true);
  });

  it('reports unknown tools with the available names', async () => {
    const result = await tools.execute('delete_everything', {});
    expect(result.ok).toBe(false);
    expect(result.output).toContain('Unknown tool "delete_everything"');
    for (const name of tools.names()) {
      expect(result.output).toContain(name);
    }
  });
});

describe('ask_user', () => {
  it('formats a question with numbered options, descriptions, and awaits a response', async () => {
    const result = await tools.execute('ask_user', {
      question: 'How would you like to get started?',
      options: ["I'm working on a specific task", 'Show me the project structure'],
      descriptions: ['Tell me what you are building.', 'List folders and key files.'],
    });
    expect(result).toEqual({
      ok: true,
      output:
        'Asked: "How would you like to get started?"\nOptions:\n1. I\'m working on a specific task — Tell me what you are building.\n2. Show me the project structure — List folders and key files.\n\n(Awaiting user response.)',
    });
  });

  it('requires two to four non-empty options and matching descriptions', async () => {
    const tooFew = await tools.execute('ask_user', {
      question: 'Which?',
      options: ['Only one'],
      descriptions: ['Description'],
    });
    expect(tooFew.ok).toBe(false);
    expect(tooFew.output).toContain('Invalid arguments for ask_user');

    const tooMany = await tools.execute('ask_user', {
      question: 'Which?',
      options: ['1', '2', '3', '4', '5'],
      descriptions: ['a', 'b', 'c', 'd', 'e'],
    });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.output).toContain('Invalid arguments for ask_user');

    const missingDescriptions = await tools.execute('ask_user', {
      question: 'Which?',
      options: ['A', 'B'],
    });
    expect(missingDescriptions.ok).toBe(false);
    expect(missingDescriptions.output).toContain('Invalid arguments for ask_user');

    const mismatched = await tools.execute('ask_user', {
      question: 'Which?',
      options: ['A', 'B', 'C'],
      descriptions: ['Only one description', 'Only two'],
    });
    expect(mismatched.ok).toBe(false);
    expect(mismatched.output).toContain(
      'descriptions must have the same number of items as options',
    );
  });
});

describe('tool registry extensibility', () => {
  it('registers, replaces, wraps, and unregisters custom tools', async () => {
    const custom: ToolDef = {
      name: 'now',
      description: 'Return the current timestamp.',
      schema: z.object({ prefix: z.string().optional() }),
      example: 'now({})',
      needsPermission: () => false,
      preview: () => '',
      run: async (args) => ({ ok: true, output: `${args.prefix ?? ''}stamp` }),
    };
    tools.register(custom);
    expect(tools.names()).toContain('now');
    expect(tools.entries().find(([name]) => name === 'now')?.[1]).toBe(custom);
    expect(await tools.execute('now', { prefix: '>' })).toEqual({ ok: true, output: '>stamp' });

    const wrapped = wrapTool(custom, {
      beforeExecute: (args) => ({ ...args, prefix: `${args.prefix ?? ''}!` }),
      afterExecute: (outcome) => ({ ...outcome, output: outcome.output.toUpperCase() }),
    });
    tools.register(wrapped);
    expect(await tools.execute('now', { prefix: '>' })).toEqual({ ok: true, output: '>!STAMP' });

    expect(tools.unregister('now')).toBe(true);
    expect(tools.unregister('now')).toBe(false);
    expect(tools.names()).not.toContain('now');
    expect((await tools.execute('now', {})).output).toContain('Unknown tool "now"');
  });
});

describe('missing file recovery hints', () => {
  it('suggests same-named files in subdirectories when read_file is given a root-relative path', async () => {
    await mkdir(path.join(root, 'proxy'), { recursive: true });
    await writeFile(path.join(root, 'proxy', 'server.py'), 'print("hi")\n');
    const result = await tools.execute('read_file', { path: 'server.py' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('File not found: server.py');
    expect(result.output).toContain('Found files with the same name: proxy/server.py');
    expect(result.output).toContain('Retry with the full relative path');
  });
});
