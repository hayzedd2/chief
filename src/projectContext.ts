import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const PROJECT_CONTEXT_FILE = 'AGENTS.md';
export const PROJECT_CONTEXT_LIMIT = 8_000;

/** Read AGENTS.md from the project root, if present. */
export async function readProjectContext(projectRoot: string): Promise<string | undefined> {
  try {
    const raw = await readFile(path.join(path.resolve(projectRoot), PROJECT_CONTEXT_FILE), 'utf8');
    const content = raw.trim();
    if (!content) return undefined;
    if (content.length <= PROJECT_CONTEXT_LIMIT) return content;
    return `${content.slice(0, PROJECT_CONTEXT_LIMIT)}\n...[truncated at ${PROJECT_CONTEXT_LIMIT} characters]`;
  } catch {
    return undefined;
  }
}

/** Best-effort current git branch for a project directory. */
export async function discoverGitBranch(projectRoot: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      {
        cwd: path.resolve(projectRoot),
        encoding: 'utf8',
        timeout: 2_000,
        windowsHide: true,
      },
    );
    const branch = stdout.trim();
    return branch && branch !== 'HEAD' ? branch : undefined;
  } catch {
    return undefined;
  }
}
