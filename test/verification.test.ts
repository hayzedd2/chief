import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverVerificationCommands } from '../src/verification.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-verify-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('discoverVerificationCommands', () => {
  it('returns an empty list for a project with no recognized checks', async () => {
    expect(await discoverVerificationCommands(root)).toEqual([]);
  });

  it('discovers TypeScript, lint, test, and build scripts in fail-fast order', async () => {
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        scripts: {
          build: 'vite build',
          test: 'vitest run',
          lint: 'eslint .',
          typecheck: 'tsc --noEmit',
        },
      }),
    );
    expect(await discoverVerificationCommands(root)).toEqual([
      'npm run typecheck',
      'npm run lint',
      'npm test',
      'npm run build',
    ]);
  });

  it('falls back to tsc when TypeScript and a tsconfig exist', async () => {
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ devDependencies: { typescript: '^5.0.0' } }),
    );
    await writeFile(path.join(root, 'tsconfig.json'), '{}');
    expect(await discoverVerificationCommands(root)).toEqual(['npx tsc --noEmit']);
  });

  it('discovers Go checks and ignores script entries that are not strings', async () => {
    await writeFile(path.join(root, 'go.mod'), 'module example.com/demo\n\ngo 1.22\n');
    await mkdir(path.join(root, 'src'));
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ scripts: { test: { nested: true }, build: '  ' } }),
    );
    expect(await discoverVerificationCommands(root)).toEqual([
      'go test ./...',
      'go build ./...',
    ]);
  });
});
