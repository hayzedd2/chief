import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createChiefServer,
  loadSavedPermissions,
  saveSavedPermissions,
} from '../src/server.js';

let root: string;
let workspace: string;
let permissionsFile: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-server-'));
  workspace = path.join(root, 'workspace');
  await mkdir(workspace, { recursive: true });
  permissionsFile = path.join(root, '.chief', 'permissions.json');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('saved permissions persistence', () => {
  it('round-trips permissions and tolerates missing or malformed files', async () => {
    expect([...(await loadSavedPermissions(permissionsFile))]).toEqual([]);

    await saveSavedPermissions(permissionsFile, new Set(['write_file', 'edit_file']));
    expect([...(await loadSavedPermissions(permissionsFile))].sort()).toEqual([
      'edit_file',
      'write_file',
    ]);
    expect(await readFile(permissionsFile, 'utf8')).toBe(
      '{\n  "alwaysAllowed": [\n    "edit_file",\n    "write_file"\n  ]\n}\n',
    );

    await writeFile(permissionsFile, '{not json', 'utf8');
    expect([...(await loadSavedPermissions(permissionsFile))]).toEqual([]);

    await writeFile(
      permissionsFile,
      JSON.stringify({ alwaysAllowed: ['write_file', 7, '   '] }),
      'utf8',
    );
    expect([...(await loadSavedPermissions(permissionsFile))]).toEqual(['write_file']);
  });

  it('revokes individual and all saved permissions through the HTTP API', async () => {
    await saveSavedPermissions(permissionsFile, new Set(['write_file', 'edit_file']));
    const server = createChiefServer({
      workspaceRoot: workspace,
      uiDir: path.join(root, 'ui'),
      permissionsFile,
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP server address');
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const revokeOne = await fetch(`${baseUrl}/permissions/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'write_file' }),
      });
      expect(revokeOne.status).toBe(200);
      expect(await revokeOne.json()).toEqual({
        ok: true,
        savedPermissions: ['edit_file'],
      });
      expect([...(await loadSavedPermissions(permissionsFile))]).toEqual(['edit_file']);

      const revokeAll = await fetch(`${baseUrl}/permissions/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(revokeAll.status).toBe(200);
      expect(await revokeAll.json()).toEqual({ ok: true, savedPermissions: [] });
      expect(await readFile(permissionsFile, 'utf8')).toBe(
        '{\n  "alwaysAllowed": []\n}\n',
      );
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });
});
