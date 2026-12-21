import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createToolRegistry,
  READ_LIMIT,
  SHELL_OUTPUT_LIMIT,
  type ToolRegistry,
} from '../src/tools.js';
import { ShellManager } from '../src/shells.js';

let root: string;
let outside: string;
let tools: ToolRegistry;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-root-'));
  outside = await mkdtemp(path.join(tmpdir(), 'chief-outside-'));
  tools = createToolRegistry(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('tool registry', () => {
  it('exposes the eight tools, permission flags, and Ollama tool schemas', () => {
    expect(tools.names()).toEqual([
      'list_dir',
      'read_file',
      'write_file',
      'edit_file',
      'delete_path',
      'shell',
      'shell_output',
      'shell_stop',
    ]);
    expect(tools.get('list_dir')?.needsPermission({ path: '.' })).toBe(false);
    expect(tools.get('read_file')?.needsPermission({ path: 'a.ts' })).toBe(false);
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
});

describe('read_file', () => {
  it('reads a UTF-8 file and follows symlinks that stay inside the project', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'console.log("hello");\n');
    await symlink('hello.ts', path.join(root, 'alias.ts'));

    expect(await tools.execute('read_file', { path: 'hello.ts' })).toEqual({
      ok: true,
      output: 'console.log("hello");\n',
    });
    expect(await tools.execute('read_file', { path: 'alias.ts' })).toEqual({
      ok: true,
      output: 'console.log("hello");\n',
    });
  });

  it('truncates output at exactly 20,000 characters including the notice', async () => {
    const exact = 'e'.repeat(READ_LIMIT);
    await writeFile(path.join(root, 'exact.txt'), exact);
    expect(await tools.execute('read_file', { path: 'exact.txt' })).toEqual({
      ok: true,
      output: exact,
    });

    await writeFile(path.join(root, 'long.txt'), 'a'.repeat(25_000));
    const result = await tools.execute('read_file', { path: 'long.txt' });
    expect(result.ok).toBe(true);
    expect(result.output.length).toBe(READ_LIMIT);
    expect(result.output).toContain('truncated');
    expect(result.output.startsWith('a'.repeat(100))).toBe(true);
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
    expect(missing).toEqual({ ok: false, output: 'File not found: missing.txt' });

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

  it('requires old to match exactly once and tells the model to read the file again', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'foo foo\n');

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
    expect(missing).toEqual({ ok: false, output: 'File not found: missing.ts' });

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
  it('previews the command and optional timeout', () => {
    expect(tools.get('shell')!.preview({ command: 'npm test' })).toBe(
      'Run shell command\n$ npm test',
    );
    expect(
      tools.get('shell')!.preview({ command: 'npm test', timeout_ms: 5000 }),
    ).toContain('Timeout: 5s');
  });

  it('runs commands in the project root and combines stdout and stderr', async () => {
    await writeFile(path.join(root, 'hello.ts'), 'inside-project');
    const result = await tools.execute('shell', {
      command: "cat hello.ts; printf '\\nwarn\\n' >&2",
    });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('inside-project');
    expect(result.output).toContain('warn');
  });

  it('reports a clean exit with no output and non-zero exit codes', async () => {
    expect(await tools.execute('shell', { command: 'true' })).toEqual({
      ok: true,
      output: 'Command exited with code 0.',
    });

    const failed = await tools.execute('shell', {
      command: "printf 'bad\\n'; exit 3",
    });
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain('Command exited with code 3.');
    expect(failed.output).toContain('bad');
  });

  it('times out and cancels long-running commands', async () => {
    const timedOut = await tools.execute('shell', {
      command: 'sleep 5',
      timeout_ms: 100,
    });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.output).toContain('timed out');

    const controller = new AbortController();
    const running = tools.execute(
      'shell',
      { command: 'sleep 5' },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 50);
    const canceled = await running;
    expect(canceled.ok).toBe(false);
    expect(canceled.output).toContain('canceled');
  });

  it('backgrounds long-running server commands and lets the model inspect or stop them', async () => {
    const manager = new ShellManager();
    const registry = createToolRegistry(root, { shells: manager });

    const result = await registry.execute('shell', {
      command: `node -e "console.log('Local: http://localhost:4321/'); setInterval(() => {}, 1000)"`,
      timeout_ms: 30000,
    }, { sessionId: 'session-1', callId: 'call-1' });

    expect(result.ok).toBe(true);
    expect(result.output).toContain('still running in the background');
    expect(result.output).toContain('http://localhost:4321');
    expect(result.output).toMatch(/shell sh_[0-9a-f]{8}/);

    const shells = manager.list('session-1');
    expect(shells).toHaveLength(1);
    const running = shells[0]!;
    expect(running.status).toBe('running');
    expect(running.background).toBe(true);
    expect(running.command).toContain('localhost:4321');
    expect(manager.list('other-session')).toEqual([]);

    const output = await registry.execute(
      'shell_output',
      { id: running.id },
      { sessionId: 'session-1' },
    );
    expect(output.ok).toBe(true);
    expect(output.output).toContain('[running]');
    expect(output.output).toContain('http://localhost:4321');

    const stopped = await registry.execute(
      'shell_stop',
      { id: running.id },
      { sessionId: 'session-1' },
    );
    expect(stopped.ok).toBe(true);
    expect(stopped.output).toContain(`Stopped shell ${running.id}`);

    const final = manager.list('session-1')[0]!;
    expect(final.status).toBe('stopped');
    expect(final.background).toBe(true);
    expect(final.stopReason).toBe('manual');
    expect(await registry.execute('shell_output', { id: running.id }, { sessionId: 'other' })).toMatchObject({
      ok: false,
    });
    manager.dispose();
  });

  it('truncates large output', async () => {
    const result = await tools.execute('shell', {
      command: "node -e \"process.stdout.write('a'.repeat(40000))\"",
    });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('characters omitted');
    expect(result.output).toContain('28000 characters omitted');
    expect(result.output.length).toBeLessThan(SHELL_OUTPUT_LIMIT + 100);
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
