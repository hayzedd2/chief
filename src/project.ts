import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

export interface ProjectInfo {
  root: string;
  name: string;
}

export type NativeFolderPickResult =
  | { canceled: true }
  | { canceled: false; path: string };

export const PROJECT_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.parcel-cache',
  '.turbo',
  '.vercel',
  '.idea',
  '.vscode',
  'vendor',
  'target',
  '__pycache__',
  '.venv',
  'venv',
]);

const TREE_MAX_ENTRIES = 120;
const KEY_FILE_LIMIT = 1600;
const KEY_FILES_TOTAL_LIMIT = 4800;
const KEY_FILE_READ_LIMIT = 200_000;

const KEY_FILES = [
  'README.md',
  'README',
  'package.json',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'Gemfile',
  'composer.json',
];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

export function expandHome(input: string): string {
  if (input === '~') return homedir();
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(homedir(), input.slice(2));
  }
  return input;
}

/** Default project folder for the CLI and server: the current working directory. */
export function defaultProjectRoot(): string {
  return path.resolve(process.cwd());
}

export function validateProjectRootSync(input: string): ProjectInfo {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('Project path is empty.');
  const resolved = path.resolve(expandHome(trimmed));
  let stat: fsSync.Stats;
  try {
    stat = fsSync.statSync(resolved);
  } catch {
    throw new Error(`Folder not found: ${input}`);
  }
  if (!stat.isDirectory()) throw new Error(`Not a folder: ${input}`);
  const root = fsSync.realpathSync(resolved);
  return { root, name: path.basename(root) || root };
}

export async function validateProjectRoot(input: string): Promise<ProjectInfo> {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('Project path is empty.');
  const resolved = path.resolve(expandHome(trimmed));
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    throw new Error(`Folder not found: ${input}`);
  }
  if (!stat.isDirectory()) throw new Error(`Not a folder: ${input}`);
  let root: string;
  try {
    root = await fs.realpath(resolved);
  } catch (error) {
    throw new Error(`Cannot open folder "${input}": ${errorMessage(error)}`);
  }
  return { root, name: path.basename(root) || root };
}

const execFileAsync = promisify(execFile);

function isPickerCancellation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const record = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
  const text = [record.stderr, record.stdout, record.message]
    .filter((value): value is string => typeof value === 'string')
    .join('\n');
  return /user canceled|\(-128\)/i.test(text);
}

/** Open the native macOS folder chooser and return the selected folder. */
export async function pickNativeFolder(): Promise<NativeFolderPickResult> {
  if (process.platform !== 'darwin') {
    throw new Error('The native folder picker is only available on macOS.');
  }
  try {
    const { stdout } = await execFileAsync('osascript', [
      '-e',
      'POSIX path of (choose folder with prompt "Choose a project folder for Chief")',
    ]);
    const selected = String(stdout).trim();
    if (!selected) return { canceled: true };
    return { canceled: false, path: path.resolve(selected) };
  } catch (error) {
    if (isPickerCancellation(error)) return { canceled: true };
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not open the macOS folder picker: ${message}`);
  }
}

/** Recursively list relative file paths inside a project, skipping heavy folders. */
export async function listProjectFiles(
  projectRoot: string,
  maxFiles = 2000,
): Promise<string[]> {
  const root = path.resolve(projectRoot);
  let rootReal: string;
  try {
    rootReal = await fs.realpath(root);
  } catch {
    return [];
  }
  const files: string[] = [];

  async function walk(currentDir: string): Promise<void> {
    if (files.length >= maxFiles) return;
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (entry.name === '.gitkeep' || entry.name === '.DS_Store') continue;
      if (entry.isDirectory() && PROJECT_IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(currentDir, entry.name);
      const rel = path.relative(rootReal, fullPath).split(path.sep).join('/');
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        files.push(rel);
      }
    }
  }

  await walk(rootReal);
  return files;
}

async function readGitBranch(root: string): Promise<string | null> {
  try {
    const head = (await fs.readFile(path.join(root, '.git', 'HEAD'), 'utf8')).trim();
    if (head.startsWith('ref: refs/heads/')) return head.slice('ref: refs/heads/'.length);
    if (head.startsWith('ref: ')) return head.slice('ref: '.length);
    return head.slice(0, 12) || null;
  } catch {
    return null;
  }
}

async function buildTree(root: string): Promise<{ lines: string[]; truncated: boolean }> {
  const lines: string[] = [];

  async function walk(currentDir: string, depth: number, prefix: string): Promise<void> {
    if (lines.length >= TREE_MAX_ENTRIES) return;
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (lines.length >= TREE_MAX_ENTRIES) return;
      if (entry.name === '.gitkeep' || entry.name === '.DS_Store') continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (PROJECT_IGNORED_DIRS.has(entry.name)) continue;
        lines.push(`${rel}/`);
        if (depth < 1) {
          await walk(path.join(currentDir, entry.name), depth + 1, rel);
        }
      } else if (entry.isFile()) {
        lines.push(rel);
      }
    }
  }

  await walk(root, 0, '');
  return { lines, truncated: lines.length >= TREE_MAX_ENTRIES };
}

async function readKeyFiles(root: string): Promise<Array<{ path: string; text: string; truncated: boolean }>> {
  const result: Array<{ path: string; text: string; truncated: boolean }> = [];
  let remaining = KEY_FILES_TOTAL_LIMIT;

  for (const name of KEY_FILES) {
    if (remaining <= 0) break;
    const filePath = path.join(root, name);
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size > KEY_FILE_READ_LIMIT) continue;
      const raw = await fs.readFile(filePath, 'utf8');
      const limit = Math.min(KEY_FILE_LIMIT, remaining);
      const truncated = raw.length > limit;
      const text = raw.slice(0, limit).trimEnd();
      if (!text) continue;
      result.push({ path: name, text, truncated });
      remaining -= text.length;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue;
    }
  }

  return result;
}

/** Build a compact, bounded description of the current project for the system prompt. */
export async function buildProjectContext(projectRoot: string): Promise<string> {
  const root = path.resolve(projectRoot);
  const [tree, branch, keyFiles] = await Promise.all([
    buildTree(root),
    readGitBranch(root),
    readKeyFiles(root),
  ]);

  const sections: string[] = [];
  sections.push(`Project root: ${root}`);
  sections.push(`Project name: ${path.basename(root) || root}`);
  if (branch) sections.push(`Git branch: ${branch}`);

  sections.push(
    `Project tree (up to 2 levels; heavy folders omitted):\n${
      tree.lines.length > 0 ? tree.lines.join('\n') : '(empty)'
    }${tree.truncated ? '\n... (tree truncated)' : ''}`,
  );

  if (keyFiles.length > 0) {
    const blocks = keyFiles.map(
      (file) =>
        `<file path="${file.path}">\n${file.text}${file.truncated ? '\n...[truncated]' : ''}\n</file>`,
    );
    sections.push(`Key files:\n${blocks.join('\n\n')}`);
  }

  return sections.join('\n\n');
}
