import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildProjectContext,
  defaultProjectRoot,
  expandHome,
  listProjectDirectories,
  listProjectFiles,
  validateProjectRoot,
  validateProjectRootSync,
} from '../src/project.js';

let root: string;
let project: string;
let outside: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'chief-project-')));
  project = path.join(root, 'my-app');
  outside = path.join(root, 'outside');
  await mkdir(path.join(project, 'src'), { recursive: true });
  await mkdir(path.join(project, 'node_modules', 'pkg'), { recursive: true });
  await mkdir(path.join(project, '.git'), { recursive: true });
  await mkdir(path.join(project, '.hidden'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(project, 'README.md'), '# My App\n\nA sample project.\n');
  await writeFile(path.join(project, 'package.json'), '{"name":"my-app"}\n');
  await writeFile(path.join(project, 'src', 'app.ts'), 'export const value = 1;\n');
  await writeFile(path.join(project, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
  await writeFile(path.join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(path.join(outside, 'secret.txt'), 'secret');
  await symlink(path.join(outside, 'secret.txt'), path.join(project, 'escape.txt'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('project folders', () => {
  it('expands home paths and defaults to the current working directory', () => {
    expect(expandHome('~')).toBe(homedir());
    expect(expandHome('~/code')).toBe(path.join(homedir(), 'code'));
    expect(defaultProjectRoot()).toBe(path.resolve(process.cwd()));
  });

  it('validates folders synchronously and asynchronously using real paths', async () => {
    const link = path.join(root, 'linked-app');
    await symlink(project, link);

    expect(await validateProjectRoot(project)).toEqual({ root: project, name: 'my-app' });
    expect(validateProjectRootSync(link)).toEqual({ root: project, name: 'my-app' });
    await expect(validateProjectRoot('')).rejects.toThrow(/empty/i);
    await expect(validateProjectRoot(path.join(root, 'missing'))).rejects.toThrow(/not found/i);
    await expect(validateProjectRoot(path.join(project, 'README.md'))).rejects.toThrow(/not a folder/i);
    expect(() => validateProjectRootSync(path.join(root, 'missing'))).toThrow(/not found/i);
  });

  it('lists subdirectories for the folder browser', async () => {
    const listing = await listProjectDirectories(project);
    expect(listing.path).toBe(project);
    expect(listing.parent).toBe(root);
    expect(listing.directories.map((entry) => entry.name)).toEqual(['node_modules', 'src']);
    expect(listing.directories).toContainEqual({ name: 'src', path: path.join(project, 'src') });
    await expect(listProjectDirectories(path.join(project, 'README.md'))).rejects.toThrow(/not a folder/i);
  });

  it('lists project files while skipping heavy and hidden infrastructure folders', async () => {
    const files = await listProjectFiles(project);
    expect(files).toEqual(['package.json', 'README.md', 'src/app.ts']);
    expect(files).not.toContain('node_modules/pkg/index.js');
    expect(files).not.toContain('.git/HEAD');
    expect(await listProjectFiles(project, 1)).toHaveLength(1);
  });

  it('builds a bounded context snapshot with tree, git branch, and key files', async () => {
    const context = await buildProjectContext(project);
    expect(context).toContain(`Project root: ${project}`);
    expect(context).toContain('Project name: my-app');
    expect(context).toContain('Git branch: main');
    expect(context).toContain('src/');
    expect(context).toContain('src/app.ts');
    expect(context).not.toContain('node_modules/');
    expect(context).toContain('<file path="README.md">');
    expect(context).toContain('A sample project.');
    expect(context).toContain('<file path="package.json">');
  });

  it('truncates long key files in the context snapshot', async () => {
    await writeFile(path.join(project, 'README.md'), 'x'.repeat(5000));
    const context = await buildProjectContext(project);
    expect(context).toContain('...[truncated]');
    expect(context.length).toBeLessThan(8000);
  });
});
