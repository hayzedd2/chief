import type { ApprovalConfig } from './approval.js';

export const SETTINGS_KEY = 'appSettings';

export const BUILTIN_PROTECTED_TOOLS = [
  'write_file',
  'edit_file',
  'delete_path',
  'shell',
] as const;

export type PermissionMode = 'ask' | 'safe' | 'trust';

export interface StoredSettings {
  permissionMode: PermissionMode;
  allowedTools: string[];
  defaultModel?: string;
  defaultThink?: boolean;
}

export interface AppSettings {
  permissionMode: PermissionMode;
  allowedTools: string[];
  defaultModel: string;
  defaultThink: boolean;
}

export interface SettingsDefaults {
  defaultModel: string;
  defaultThink: boolean;
}

export interface SettingsPatch {
  permissionMode?: PermissionMode;
  allowedTools?: string[];
  defaultModel?: string;
  defaultThink?: boolean;
}

const MAX_MODEL_LENGTH = 200;
const MAX_ALLOWED_TOOLS = 64;
const MAX_TOOL_NAME_LENGTH = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isPermissionMode(value: unknown): value is PermissionMode {
  return value === 'ask' || value === 'safe' || value === 'trust';
}

export function defaultStoredSettings(): StoredSettings {
  return { permissionMode: 'safe', allowedTools: [] };
}

function normalizeAllowedTools(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length > MAX_ALLOWED_TOOLS) return null;
  const tools = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') return null;
    const name = item.trim();
    if (!name || name.length > MAX_TOOL_NAME_LENGTH) return null;
    tools.add(name);
  }
  return [...tools].sort();
}

export function parseSettingsPatch(
  body: unknown,
): { ok: true; patch: SettingsPatch } | { ok: false; error: string } {
  if (!isRecord(body)) {
    return { ok: false, error: 'Expected a JSON settings object.' };
  }
  const patch: SettingsPatch = {};
  if ('permissionMode' in body) {
    if (!isPermissionMode(body.permissionMode)) {
      return {
        ok: false,
        error: 'permissionMode must be one of "ask", "safe", or "trust".',
      };
    }
    patch.permissionMode = body.permissionMode;
  }
  if ('allowedTools' in body) {
    const tools = normalizeAllowedTools(body.allowedTools);
    if (!tools) {
      return {
        ok: false,
        error: `allowedTools must be an array of up to ${MAX_ALLOWED_TOOLS} non-empty tool names.`,
      };
    }
    patch.allowedTools = tools;
  }
  if ('defaultModel' in body) {
    if (
      typeof body.defaultModel !== 'string' ||
      !body.defaultModel.trim() ||
      body.defaultModel.trim().length > MAX_MODEL_LENGTH
    ) {
      return {
        ok: false,
        error: `defaultModel must be a non-empty string up to ${MAX_MODEL_LENGTH} characters.`,
      };
    }
    patch.defaultModel = body.defaultModel.trim();
  }
  if ('defaultThink' in body) {
    if (typeof body.defaultThink !== 'boolean') {
      return { ok: false, error: 'defaultThink must be a boolean.' };
    }
    patch.defaultThink = body.defaultThink;
  }
  return { ok: true, patch };
}

export function parseStoredSettings(raw: string | undefined): StoredSettings {
  const defaults = defaultStoredSettings();
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as unknown;
    const result = parseSettingsPatch(parsed);
    if (!result.ok) return defaults;
    return mergeStoredSettings(defaults, result.patch);
  } catch {
    return defaults;
  }
}

export function mergeStoredSettings(
  current: StoredSettings,
  patch: SettingsPatch,
): StoredSettings {
  return {
    permissionMode: patch.permissionMode ?? current.permissionMode,
    allowedTools: [...(patch.allowedTools ?? current.allowedTools)],
    ...(patch.defaultModel !== undefined
      ? { defaultModel: patch.defaultModel }
      : current.defaultModel !== undefined
        ? { defaultModel: current.defaultModel }
        : {}),
    ...(patch.defaultThink !== undefined
      ? { defaultThink: patch.defaultThink }
      : current.defaultThink !== undefined
        ? { defaultThink: current.defaultThink }
        : {}),
  };
}

export function toAppSettings(
  stored: StoredSettings,
  defaults: SettingsDefaults,
): AppSettings {
  return {
    permissionMode: stored.permissionMode,
    allowedTools: [...stored.allowedTools],
    defaultModel: stored.defaultModel ?? defaults.defaultModel,
    defaultThink: stored.defaultThink ?? defaults.defaultThink,
  };
}

export function approvalConfigFromSettings(settings: StoredSettings): ApprovalConfig {
  const trustedTools = settings.allowedTools;
  if (settings.permissionMode === 'trust') {
    return { mode: 'background' };
  }
  if (settings.permissionMode === 'ask') {
    return {
      mode: 'strict',
      ...(trustedTools.length > 0 ? { trustedTools } : {}),
    };
  }
  return {
    mode: 'interactive',
    ...(trustedTools.length > 0 ? { trustedTools } : {}),
  };
}
