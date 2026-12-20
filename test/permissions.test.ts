import { describe, expect, it } from 'vitest';
import { PermissionManager } from '../src/permissions.js';

describe('PermissionManager', () => {
  it('treats tools as not allowed by default', () => {
    const permissions = new PermissionManager();
    expect(permissions.isAllowed('write_file')).toBe(false);
    expect(permissions.isAllowed('edit_file')).toBe(false);
  });

  it('allow_once allows only the current request', async () => {
    const permissions = new PermissionManager();
    const first = permissions.request({
      id: 'call-1',
      name: 'write_file',
      preview: 'hello.ts (1 line)',
    });

    expect(permissions.hasPending('call-1')).toBe(true);
    expect(permissions.decide('call-1', 'allow_once')).toBe(true);
    await expect(first).resolves.toBe('allow_once');

    expect(permissions.hasPending('call-1')).toBe(false);
    expect(permissions.isAllowed('write_file')).toBe(false);

    const second = permissions.request({
      id: 'call-2',
      name: 'write_file',
      preview: 'hello.ts (1 line)',
    });
    expect(permissions.hasPending('call-2')).toBe(true);
    expect(permissions.decide('call-2', 'deny')).toBe(true);
    await expect(second).resolves.toBe('deny');
  });

  it('allow_always allows later calls for that tool only', async () => {
    const permissions = new PermissionManager();
    const first = permissions.request({
      id: 'call-1',
      name: 'write_file',
      preview: 'hello.ts',
    });

    expect(permissions.decide('call-1', 'allow_always')).toBe(true);
    await expect(first).resolves.toBe('allow_always');

    expect(permissions.isAllowed('write_file')).toBe(true);
    expect(permissions.isAllowed('edit_file')).toBe(false);

    await expect(
      permissions.request({ id: 'call-2', name: 'write_file', preview: 'other.ts' }),
    ).resolves.toBe('allow_once');
    expect(permissions.hasPending('call-2')).toBe(false);
  });

  it('deny resolves the pending request without granting future calls', async () => {
    const permissions = new PermissionManager();
    const pending = permissions.request({
      id: 'call-1',
      name: 'edit_file',
      preview: 'hello.ts',
    });

    expect(permissions.decide('call-1', 'deny')).toBe(true);
    await expect(pending).resolves.toBe('deny');
    expect(permissions.isAllowed('edit_file')).toBe(false);
  });

  it('returns false when deciding an unknown id', () => {
    const permissions = new PermissionManager();
    expect(permissions.decide('missing', 'allow_once')).toBe(false);
  });

  it('rejects duplicate pending ids', async () => {
    const permissions = new PermissionManager();
    const pending = permissions.request({ id: 'dup', name: 'write_file', preview: 'a' });
    await expect(
      permissions.request({ id: 'dup', name: 'write_file', preview: 'b' }),
    ).rejects.toThrow('already pending');
    permissions.decide('dup', 'deny');
    await pending;
  });

  it('supports pre-approving, listing, revoking, cancelling, and resetting permissions', async () => {
    const permissions = new PermissionManager();
    permissions.allowAlways('write_file');
    permissions.allowAlways('edit_file');
    expect(permissions.listAllowed()).toEqual(['edit_file', 'write_file']);
    expect(permissions.isAllowed('write_file')).toBe(true);
    expect(permissions.isAllowed('list_dir')).toBe(false);

    expect(permissions.revoke('write_file')).toBe(true);
    expect(permissions.revoke('write_file')).toBe(false);
    expect(permissions.isAllowed('write_file')).toBe(false);

    const pending = permissions.request({ id: 'c1', name: 'write_file', preview: 'a' });
    expect(permissions.getPendingName('c1')).toBe('write_file');
    permissions.cancelAll();
    await expect(pending).resolves.toBe('deny');
    expect(permissions.hasPending('c1')).toBe(false);
    expect(permissions.getPendingName('c1')).toBeUndefined();

    permissions.reset();
    expect(permissions.listAllowed()).toEqual([]);
  });
});
