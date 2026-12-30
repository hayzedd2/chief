export type PermissionMode = 'ask' | 'safe' | 'trust';

export interface AppSettings {
  permissionMode: PermissionMode;
  allowedTools: string[];
  defaultModel: string;
  defaultThink: boolean;
}

export interface UpdateSettingsResult {
  ok: boolean;
  error?: string;
}

export interface McpServerStatusInfo {
  name: string;
  description?: string;
  keywords?: string[];
  transport: 'stdio' | 'http' | 'sse';
  connected: boolean;
  tools: number;
  error?: string;
}

export interface SkillStatusInfo {
  name: string;
  description: string;
  path: string;
}

export interface ServerStatus {
  version: string;
  projectRoot: string;
  dbPath: string;
  logsDir: string;
  mcpConfigPaths: string[];
  mcpServers: McpServerStatusInfo[];
  mcpWarnings: string[];
  skills: SkillStatusInfo[];
  skillDirectories: string[];
  protectedTools: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function readStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.some((item) => typeof item !== 'string')) return null;
  return value as string[];
}

export function parseAppSettings(value: unknown): AppSettings | null {
  if (!isRecord(value)) return null;
  const mode = value.permissionMode;
  if (mode !== 'ask' && mode !== 'safe' && mode !== 'trust') return null;
  const allowedTools = readStringArray(value.allowedTools);
  const defaultModel = readString(value.defaultModel);
  if (!allowedTools || !defaultModel || typeof value.defaultThink !== 'boolean') {
    return null;
  }
  return {
    permissionMode: mode,
    allowedTools,
    defaultModel,
    defaultThink: value.defaultThink,
  };
}

function parseMcpServer(value: unknown): McpServerStatusInfo | null {
  if (!isRecord(value)) return null;
  const name = readString(value.name);
  const transport = value.transport;
  if (
    !name ||
    (transport !== 'stdio' && transport !== 'http' && transport !== 'sse') ||
    typeof value.connected !== 'boolean' ||
    typeof value.tools !== 'number'
  ) {
    return null;
  }
  const description = readString(value.description);
  const error = readString(value.error);
  const keywords = readStringArray(value.keywords);
  return {
    name,
    transport,
    connected: value.connected,
    tools: value.tools,
    ...(description ? { description } : {}),
    ...(keywords ? { keywords } : {}),
    ...(error ? { error } : {}),
  };
}

function parseSkill(value: unknown): SkillStatusInfo | null {
  if (!isRecord(value)) return null;
  const name = readString(value.name);
  const description = readString(value.description);
  const skillPath = readString(value.path);
  if (!name || description === null || !skillPath) return null;
  return { name, description, path: skillPath };
}

export function parseServerStatus(value: unknown): ServerStatus | null {
  if (!isRecord(value)) return null;
  const version = readString(value.version);
  const projectRoot = readString(value.projectRoot);
  const dbPath = readString(value.dbPath);
  const logsDir = readString(value.logsDir);
  const mcpConfigPaths = readStringArray(value.mcpConfigPaths);
  const mcpWarnings = readStringArray(value.mcpWarnings);
  const skillDirectories = readStringArray(value.skillDirectories);
  const protectedTools = readStringArray(value.protectedTools);
  if (
    !version ||
    !projectRoot ||
    !dbPath ||
    !logsDir ||
    !mcpConfigPaths ||
    !mcpWarnings ||
    !skillDirectories ||
    !protectedTools ||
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
    mcpConfigPaths,
    mcpServers,
    mcpWarnings,
    skills,
    skillDirectories,
    protectedTools,
  };
}
