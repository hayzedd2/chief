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
        defaultModel: '  llama3.2:3b ',
        defaultThink: true,
      }),
    ).toEqual({
      ok: true,
      patch: {
        permissionMode: 'ask',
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
    });
    expect(
      parseStoredSettings(
        JSON.stringify({
          permissionMode: 'ask',
          defaultModel: 'custom',
          defaultThink: true,
        }),
      ),
    ).toEqual({
      permissionMode: 'ask',
      defaultModel: 'custom',
      defaultThink: true,
    });
  });

  it('merges patches and resolves displayed settings', () => {
    const current = defaultStoredSettings();
    const merged = mergeStoredSettings(current, { permissionMode: 'ask' });
    expect(merged).toEqual({ permissionMode: 'ask' });
    expect(
      toAppSettings(merged, { defaultModel: 'qwen3.5:4b', defaultThink: false }),
    ).toEqual({
      permissionMode: 'ask',
      defaultModel: 'qwen3.5:4b',
      defaultThink: false,
    });
  });

  it('maps permission modes to approval configs', () => {
    expect(approvalConfigFromSettings({ permissionMode: 'ask' })).toEqual({
      mode: 'strict',
    });
    expect(approvalConfigFromSettings({ permissionMode: 'safe' })).toEqual({
      mode: 'interactive',
    });
    expect(approvalConfigFromSettings({ permissionMode: 'trust' })).toEqual({
      mode: 'background',
    });
  });
});
