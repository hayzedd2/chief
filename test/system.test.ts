import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../src/system.js';
import { discoverGitBranch, readProjectContext } from '../src/projectContext.js';
import { discoverVerificationCommands } from '../src/verification.js';

const execFileAsync = promisify(execFile);

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-system-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('buildSystemPrompt', () => {
  it('builds a sectioned course-style prompt from runtime context', () => {
    const prompt = buildSystemPrompt({
      workingDirectory: '/project/app',
      toolNames: ['read_file', 'grep', 'ask_user'],
      gitBranch: 'main',
      projectContext: 'Use npm test for verification.',
      verificationCommands: ['npm run typecheck', 'npm test'],
    });

    expect(prompt).toContain('You are Chief, a coding agent working in: /project/app');
    expect(prompt).toContain('# Agency');
    expect(prompt).toContain('Do NOT explain what you WOULD do');
    expect(prompt).toContain('Available tools: read_file, grep, ask_user.');
    expect(prompt).toContain('Search before reading');
    expect(prompt).toContain('Current branch: main');
    expect(prompt).toContain('# Guardrails');
    expect(prompt).toContain('Do not add new dependencies');
    expect(prompt).toContain('# Handling Ambiguity');
    expect(prompt).toContain('# Verification');
    expect(prompt).toContain('1. `npm run typecheck`');
    expect(prompt).toContain('2. `npm test`');
    expect(prompt).toContain('Distinguish failures you caused from failures that were already there');
    expect(prompt).toContain('# Project Instructions (from AGENTS.md)');
    expect(prompt).toContain('Use npm test for verification.');
    expect(prompt).toContain('# Communication');
  });

  it('includes MCP server domains and restrict their use in the prompt', () => {
    const prompt = buildSystemPrompt({
      workingDirectory: '/project/app',
      toolNames: ['read_file', 'ask_user', 'docket__get_profile'],
      mcpServers: [
        { name: 'docket', description: 'Job and scholarship application tracking.' },
        { name: 'misc' },
      ],
    });
    expect(prompt).toContain('# MCP Servers');
    expect(prompt).toContain(
      '- docket: Job and scholarship application tracking.',
    );
    expect(prompt).toContain('- misc: external integration (no description configured)');
    expect(prompt).toContain("Use a server's tools ONLY when the user's request clearly belongs");
    expect(prompt).toContain('never ask multiple-choice questions only in prose');
  });

  it('omits optional sections when runtime context is absent', () => {
    const prompt = buildSystemPrompt({ workingDirectory: '/project/app', toolNames: ['read_file'] });
    expect(prompt).not.toContain('Current branch:');
    expect(prompt).not.toContain('# Project Instructions');
    expect(prompt).not.toContain('# Handling Ambiguity');
    expect(prompt).toContain('No verification commands were discovered');
    expect(prompt).not.toContain('# Current Plan');
  });

  it('includes the current plan when present', () => {
    const prompt = buildSystemPrompt({
      workingDirectory: '/project/app',
      plan: [
        { step: 'Inspect files', status: 'completed' },
        { step: 'Implement fix', status: 'in_progress' },
      ],
    });
    expect(prompt).toContain('# Current Plan');
    expect(prompt).toContain('1. [completed] Inspect files');
    expect(prompt).toContain('2. [in_progress] Implement fix');
  });
});

describe('project context discovery', () => {
  it('reads AGENTS.md from the project root and caps very large files', async () => {
    expect(await readProjectContext(root)).toBeUndefined();
    await writeFile(path.join(root, 'AGENTS.md'), '  # Instructions\nUse bun test.\n');
    expect(await readProjectContext(root)).toBe('# Instructions\nUse bun test.');

    await writeFile(path.join(root, 'AGENTS.md'), 'x'.repeat(9_000));
    const large = await readProjectContext(root);
    expect(large).toContain('truncated at 8000 characters');
  });

  it('reads empty AGENTS.md as absent', async () => {
    await writeFile(path.join(root, 'AGENTS.md'), '   \n');
    expect(await readProjectContext(root)).toBeUndefined();
  });

  it('discovers the current git branch and tolerates non-git folders', async () => {
    expect(await discoverGitBranch(root)).toBeUndefined();
    await execFileAsync('git', ['init', '-q', '-b', 'feature/test'], { cwd: root });
    await execFileAsync('git', ['config', 'user.email', 'chief@example.com'], { cwd: root });
    await execFileAsync('git', ['config', 'user.name', 'Chief Test'], { cwd: root });
    await writeFile(path.join(root, 'README.md'), 'test\n');
    await execFileAsync('git', ['add', 'README.md'], { cwd: root });
    await execFileAsync('git', ['commit', '-q', '-m', 'initial'], { cwd: root });
    expect(await discoverGitBranch(root)).toBe('feature/test');
  });
});

describe('verification context integration', () => {
  it('feeds discovered commands into the prompt', async () => {
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' } }),
    );
    const gates = await discoverVerificationCommands(root);
    const prompt = buildSystemPrompt({ workingDirectory: root, verificationCommands: gates });
    expect(prompt).toContain('1. `npm run typecheck`');
    expect(prompt).toContain('2. `npm test`');
  });
});
