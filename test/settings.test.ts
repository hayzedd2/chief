import { describe, expect, it } from 'vitest';
import {
  approvalConfigFromSettings,
  defaultStoredSettings,
  mergeStoredSettings,
  parseSettingsPatch,
  parseStoredSettings,
  toAppSettings,
} from '../src/settings.js';

describe('settings', () => {
  it('parses and normalizes valid settings patches', () => {
    expect(
      parseSettingsPatch({
        permissionMode: 'ask',
        allowedTools: [' write_file ', 'edit_file', 'write_file'],
        defaultModel: '  llama3.2:3b ',
        defaultThink: true,
      }),
    ).toEqual({
      ok: true,
      patch: {
        permissionMode: 'ask',
        allowedTools: ['edit_file', 'write_file'],
        defaultModel: 'llama3.2:3b',
        defaultThink: true,
      },
    });
  });

  it('rejects invalid settings patches', () => {
    expect(parseSettingsPatch(null)).toEqual({
      ok: false,
      error: 'Expected a JSON settings object.',
    });
    expect(parseSettingsPatch({ permissionMode: 'always' })).toMatchObject({
      ok: false,
    });
    expect(parseSettingsPatch({ allowedTools: ['ok', 3] })).toMatchObject({
      ok: false,
    });
    expect(parseSettingsPatch({ allowedTools: [''] })).toMatchObject({
      ok: false,
    });
    expect(parseSettingsPatch({ defaultModel: '   ' })).toMatchObject({
      ok: false,
    });
    expect(parseSettingsPatch({ defaultThink: 'yes' })).toMatchObject({
      ok: false,
    });
  });

  it('parses stored JSON and falls back to defaults when invalid', () => {
    expect(parseStoredSettings(undefined)).toEqual(defaultStoredSettings());
    expect(parseStoredSettings('{bad json')).toEqual(defaultStoredSettings());
    expect(parseStoredSettings('{"permissionMode":"trust"}')).toEqual({
      permissionMode: 'trust',
      allowedTools: [],
    });
    expect(
      parseStoredSettings(
        JSON.stringify({
          permissionMode: 'ask',
          allowedTools: ['shell'],
          defaultModel: 'custom',
          defaultThink: true,
        }),
      ),
    ).toEqual({
      permissionMode: 'ask',
      allowedTools: ['shell'],
      defaultModel: 'custom',
      defaultThink: true,
    });
  });

  it('merges patches and resolves displayed settings', () => {
    const current = defaultStoredSettings();
    const merged = mergeStoredSettings(current, {
      permissionMode: 'ask',
      allowedTools: ['shell'],
    });
    expect(merged).toEqual({
      permissionMode: 'ask',
      allowedTools: ['shell'],
    });
    expect(
      toAppSettings(merged, { defaultModel: 'qwen3.5:4b', defaultThink: false }),
    ).toEqual({
      permissionMode: 'ask',
      allowedTools: ['shell'],
      defaultModel: 'qwen3.5:4b',
      defaultThink: false,
    });
  });

  it('maps permission modes and allowed tools to approval configs', () => {
    expect(
      approvalConfigFromSettings({
        permissionMode: 'ask',
        allowedTools: [],
      }),
    ).toEqual({ mode: 'strict' });
    expect(
      approvalConfigFromSettings({
        permissionMode: 'ask',
        allowedTools: ['edit_file'],
      }),
    ).toEqual({ mode: 'strict', trustedTools: ['edit_file'] });
    expect(
      approvalConfigFromSettings({
        permissionMode: 'safe',
        allowedTools: ['write_file'],
      }),
    ).toEqual({ mode: 'interactive', trustedTools: ['write_file'] });
    expect(
      approvalConfigFromSettings({
        permissionMode: 'trust',
        allowedTools: ['write_file'],
      }),
    ).toEqual({ mode: 'background' });
  });
});
