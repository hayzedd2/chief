import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../src/system.js';
import { discoverSkills, SKILL_MAX_CHARS, skillDirectories } from '../src/skills.js';
import { createToolRegistry } from '../src/tools.js';

let root: string;
let projectRoot: string;
let globalRoot: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-skills-'));
  projectRoot = path.join(root, 'project');
  globalRoot = path.join(root, 'global');
  await mkdir(projectRoot, { recursive: true });
  await mkdir(globalRoot, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeSkill(dir: string, folder: string, markdown: string): Promise<void> {
  await mkdir(path.join(dir, folder), { recursive: true });
  await writeFile(path.join(dir, folder, 'SKILL.md'), markdown);
}

describe('skills discovery', () => {
  it('discovers skills in sorted order and parses frontmatter', async () => {
    await writeSkill(
      projectRoot,
      'testing',
      '---\nname: testing\ndescription: "Run the project test workflow"\n---\n# Testing\nUse npm test.\n',
    );
    await writeSkill(projectRoot, 'auth', '# Auth\nNo frontmatter here.\n');
    const skills = discoverSkills([projectRoot, path.join(root, 'missing')]);
    expect(skills).toEqual([
      {
        name: 'auth',
        description: '(no description)',
        path: path.join(projectRoot, 'auth', 'SKILL.md'),
      },
      {
        name: 'testing',
        description: 'Run the project test workflow',
        path: path.join(projectRoot, 'testing', 'SKILL.md'),
      },
    ]);
  });

  it('lets project skills override globals with the same name', async () => {
    await writeSkill(
      projectRoot,
      'review',
      '---\ndescription: Project review rules\n---\nProject body\n',
    );
    await writeSkill(
      globalRoot,
      'review',
      '---\ndescription: Global review rules\n---\nGlobal body\n',
    );
    await writeSkill(globalRoot, 'deploy', '---\ndescription: Deploy safely\n---\nDeploy body\n');

    const skills = discoverSkills([projectRoot, globalRoot]);
    expect(skills.map((skill) => [skill.name, skill.description])).toEqual([
      ['review', 'Project review rules'],
      ['deploy', 'Deploy safely'],
    ]);
  });

  it('surfaces skill names in the system prompt and loads full content on demand', async () => {
    await writeSkill(
      projectRoot,
      'testing',
      '---\ndescription: Run the project test workflow\n---\n# Testing\nUse npm test.\n',
    );
    const largeBody = `---\ndescription: Large skill\n---\n${'x'.repeat(SKILL_MAX_CHARS + 50)}`;
    await writeSkill(projectRoot, 'large', largeBody);
    const skills = discoverSkills([projectRoot]);
    const prompt = buildSystemPrompt({
      workingDirectory: projectRoot,
      skills: skills.map((skill) => ({ name: skill.name, description: skill.description })),
    });
    expect(prompt).toContain('# Skills');
    expect(prompt).toContain('- testing: Run the project test workflow');
    expect(prompt).not.toContain('Use npm test.');

    const tools = createToolRegistry(projectRoot, { skills });
    const loaded = await tools.execute('load_skill', { name: 'testing' });
    expect(loaded.ok).toBe(true);
    expect(loaded.output).toContain('Use npm test.');
    const capped = await tools.execute('load_skill', { name: 'large' });
    expect(capped.output).toContain('truncated at 4000 chars');
    expect(capped.output.length).toBe(SKILL_MAX_CHARS + '\n... (truncated at 4000 chars)'.length);
    const missing = await tools.execute('load_skill', { name: 'nope' });
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('Unknown skill: nope');
  });

  it('uses project skills/ and the user Chief skills directory', () => {
    const dirs = skillDirectories(projectRoot);
    expect(dirs[0]).toBe(path.join(projectRoot, 'skills'));
    expect(dirs[1]).toMatch(/\.chief[/\\]skills$/);
  });
});
