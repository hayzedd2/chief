import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';

export const SKILL_FILENAME = 'SKILL.md';
export const SKILL_MAX_CHARS = 4_000;

export interface Skill {
  name: string;
  description: string;
  path: string;
}

function parseFrontmatter(markdown: string): { name?: string; description?: string } {
  if (!markdown.startsWith('---')) return {};
  const end = markdown.indexOf('\n---', 3);
  if (end < 0) return {};
  const block = markdown.slice(3, end);
  const result: { name?: string; description?: string } = {};
  for (const line of block.split('\n')) {
    const trimmed = line.trim();
    const match = /^(name|description):\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    const value = match[2]!.trim().replace(/^['"]|['"]$/g, '');
    if (match[1] === 'name' && value) result.name = value;
    if (match[1] === 'description' && value) result.description = value;
  }
  return result;
}

/** Discover skills from `<dir>/<name>/SKILL.md`. Earlier directories win on name collisions. */
export function discoverSkills(dirs: readonly string[]): Skill[] {
  const skills: Skill[] = [];
  const seen = new Set<string>();

  for (const rawDir of dirs) {
    const dir = path.resolve(rawDir);
    if (!existsSync(dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      const skillPath = path.join(dir, entry, SKILL_FILENAME);
      if (!existsSync(skillPath)) continue;
      let content: string;
      try {
        content = readFileSync(skillPath, 'utf8');
      } catch {
        continue;
      }
      const meta = parseFrontmatter(content);
      const name = meta.name ?? entry;
      if (seen.has(name)) continue;
      seen.add(name);
      skills.push({
        name,
        description: meta.description ?? '(no description)',
        path: skillPath,
      });
    }
  }

  return skills;
}

export function skillDirectories(projectRoot: string): string[] {
  return [path.join(projectRoot, 'skills'), path.join(homedir(), '.chief', 'skills')];
}
