export type PermissionMode = 'ask' | 'safe' | 'trust';

export interface AppSettings {
  permissionMode: PermissionMode;
  defaultModel: string;
  defaultThink: boolean;
}

export interface UpdateSettingsResult {
  ok: boolean;
  error?: string;
}

export interface McpServerStatusInfo {
  name: string;
  connected: boolean;
  tools: number;
  error?: string;
}

export interface SkillStatusInfo {
  name: string;
}

export interface ServerStatus {
  version: string;
  projectRoot: string;
  dbPath: string;
  logsDir: string;
  mcpServers: McpServerStatusInfo[];
  skills: SkillStatusInfo[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function parseAppSettings(value: unknown): AppSettings | null {
  if (!isRecord(value)) return null;
  const mode = value.permissionMode;
  if (mode !== 'ask' && mode !== 'safe' && mode !== 'trust') return null;
  const defaultModel = readString(value.defaultModel);
  if (!defaultModel || typeof value.defaultThink !== 'boolean') {
    return null;
  }
  return {
    permissionMode: mode,
    defaultModel,
    defaultThink: value.defaultThink,
  };
}

function parseMcpServer(value: unknown): McpServerStatusInfo | null {
  if (!isRecord(value)) return null;
  const name = readString(value.name);
  if (
    !name ||
    typeof value.connected !== 'boolean' ||
    typeof value.tools !== 'number'
  ) {
    return null;
  }
  const error = readString(value.error);
  return {
    name,
    connected: value.connected,
    tools: value.tools,
    ...(error ? { error } : {}),
  };
}

function parseSkill(value: unknown): SkillStatusInfo | null {
  if (!isRecord(value)) return null;
  const name = readString(value.name);
  return name ? { name } : null;
}

export function parseServerStatus(value: unknown): ServerStatus | null {
  if (!isRecord(value)) return null;
  const version = readString(value.version);
  const projectRoot = readString(value.projectRoot);
  const dbPath = readString(value.dbPath);
  const logsDir = readString(value.logsDir);
  if (
    !version ||
    !projectRoot ||
    !dbPath ||
    !logsDir ||
    !Array.isArray(value.mcpServers) ||
    !Array.isArray(value.skills)
  ) {
    return null;
  }
  const mcpServers = value.mcpServers
    .map(parseMcpServer)
    .filter((server): server is McpServerStatusInfo => server !== null);
  const skills = value.skills
    .map(parseSkill)
    .filter((skill): skill is SkillStatusInfo => skill !== null);
  return {
    version,
    projectRoot,
    dbPath,
    logsDir,
    mcpServers,
    skills,
  };
}
