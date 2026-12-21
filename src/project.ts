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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
