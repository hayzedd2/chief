import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import {
  StdioClientTransport,
  type StdioServerParameters,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import type { ToolDef, ToolOutcome, ToolRunContext } from './tools.js';

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
const DEFAULT_CALL_TIMEOUT_MS = 60_000;
const MAX_TOOL_NAME_LENGTH = 64;
const MAX_PREVIEW_CHARS = 1_000;

export interface McpServerConfigBase {
  /** Short description of what this server is for, shown to the model. */
  description?: string;
  /** Prompt keywords that make this server's tools available for a turn. */
  keywords?: string[];
  /** Set to false to skip this server without deleting its config. */
  enabled?: boolean;
  /** Timeout for connection and tool calls, in milliseconds. */
  timeoutMs?: number;
}

export interface McpStdioServerConfig extends McpServerConfigBase {
  transport: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpRemoteServerConfig extends McpServerConfigBase {
  transport: 'http' | 'sse';
  url: string;
  headers?: Record<string, string>;
}

export type McpServerConfig = McpStdioServerConfig | McpRemoteServerConfig;

export interface McpConfig {
  mcpServers: Record<string, McpServerConfig>;
}

export interface McpConfigLoadResult {
  config: McpConfig;
  sources: string[];
}

export interface McpConfigLoadOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  configPath?: string;
}

export interface McpServerStatus {
  name: string;
  description?: string;
  keywords?: string[];
  transport: McpServerConfig['transport'];
  connected: boolean;
  tools: number;
  error?: string;
}

export interface CreateMcpManagerOptions extends McpConfigLoadOptions {
  projectRoot: string;
  /** Programmatic config, used by tests or embedders instead of reading files. */
  config?: McpConfig;
  onWarning?: (message: string) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readStringArray(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${label} must be an array of strings.`);
  }
  return value as string[];
}

function readStringMap(
  value: unknown,
  label: string,
): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error(`${label} must be an object of string values.`);
  const result: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === 'string') result[key] = raw;
    else if (typeof raw === 'number' || typeof raw === 'boolean') {
      result[key] = String(raw);
    } else {
      throw new Error(`${label}.${key} must be a string.`);
    }
  }
  return result;
}

function parseServerConfig(name: string, raw: Record<string, unknown>): McpServerConfig {
  const enabled = raw.enabled !== false;
  const description =
    typeof raw.description === 'string' && raw.description.trim()
      ? raw.description.trim()
      : undefined;
  const rawKeywords = raw.keywords;
  let keywords: string[] | undefined;
  if (rawKeywords !== undefined) {
    const list = readStringArray(rawKeywords, `MCP server "${name}" keywords`);
    const normalized = list
      ?.map((keyword) => keyword.trim().toLowerCase())
      .filter(Boolean);
    if (!normalized || normalized.length === 0) {
      throw new Error(`MCP server "${name}" keywords must be a non-empty array of strings.`);
    }
    keywords = normalized;
  }
  const rawTransport =
    typeof raw.transport === 'string'
      ? raw.transport
      : typeof raw.type === 'string'
        ? raw.type
        : undefined;
  const transportName = rawTransport?.trim().toLowerCase();
  let timeoutMs: number | undefined;
  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== 'number' ||
      !Number.isFinite(raw.timeoutMs) ||
      raw.timeoutMs <= 0
    ) {
      throw new Error(`MCP server "${name}" timeoutMs must be a positive number.`);
    }
    timeoutMs = raw.timeoutMs;
  }
  const common = {
    enabled,
    ...(description ? { description } : {}),
    ...(keywords ? { keywords } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };

  if (typeof raw.command === 'string' && raw.command.trim()) {
    if (transportName && transportName !== 'stdio') {
      throw new Error(
        `MCP server "${name}" uses "command", so its transport must be stdio.`,
      );
    }
    const args = readStringArray(raw.args, `MCP server "${name}" args`);
    const env = readStringMap(raw.env, `MCP server "${name}" env`);
    const cwd =
      typeof raw.cwd === 'string' && raw.cwd.trim() ? raw.cwd.trim() : undefined;
    if (raw.cwd !== undefined && !cwd) {
      throw new Error(`MCP server "${name}" cwd must be a non-empty string.`);
    }
    return {
      ...common,
      transport: 'stdio',
      command: raw.command.trim(),
      ...(args ? { args } : {}),
      ...(env ? { env } : {}),
      ...(cwd ? { cwd } : {}),
    };
  }

  if (typeof raw.url === 'string' && raw.url.trim()) {
    const transport =
      transportName === 'sse'
        ? 'sse'
        : !transportName ||
            transportName === 'http' ||
            transportName === 'streamable-http' ||
            transportName === 'streamablehttp'
          ? 'http'
          : null;
    if (!transport) {
      throw new Error(
        `MCP server "${name}" has unsupported transport "${rawTransport}".`,
      );
    }
    let url: URL;
    try {
      url = new URL(raw.url.trim());
    } catch {
      throw new Error(`MCP server "${name}" url is not a valid URL.`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`MCP server "${name}" url must use http or https.`);
    }
    const headers = readStringMap(raw.headers, `MCP server "${name}" headers`);
    return {
      ...common,
      transport,
      url: url.toString(),
      ...(headers ? { headers } : {}),
    };
  }

  throw new Error(
    `MCP server "${name}" needs either "command" (stdio) or "url" (http/sse).`,
  );
}

/** Parse the standard `{ "mcpServers": { ... } }` config shape. */
export function parseMcpConfig(raw: unknown): McpConfig {
  if (!isRecord(raw)) {
    throw new Error('Expected a JSON object.');
  }
  const serversRaw = raw.mcpServers;
  if (!isRecord(serversRaw)) {
    throw new Error('Expected an object with an "mcpServers" map.');
  }
  const mcpServers: Record<string, McpServerConfig> = {};
  for (const [rawName, rawEntry] of Object.entries(serversRaw)) {
    const name = rawName.trim();
    if (!name) throw new Error('MCP server names must be non-empty.');
    if (!isRecord(rawEntry)) {
      throw new Error(`MCP server "${name}" must be an object.`);
    }
    mcpServers[name] = parseServerConfig(name, rawEntry);
  }
  return { mcpServers };
}

/** Config file paths that Chief will read, in merge order, without reading them. */
export function resolveMcpConfigPaths(
  projectRoot: string,
  options: McpConfigLoadOptions = {},
): string[] {
  return resolveConfigPaths(projectRoot, options).paths;
}

function resolveConfigPaths(
  projectRoot: string,
  options: McpConfigLoadOptions,
): { paths: string[]; explicit: boolean } {
  const env = options.env ?? process.env;
  const explicitPath =
    options.configPath?.trim() || env.CHIEF_MCP_CONFIG?.trim() || '';
  if (explicitPath) {
    return { paths: [path.resolve(explicitPath)], explicit: true };
  }
  const home = options.homeDir ?? homedir();
  const root = path.resolve(projectRoot);
  return {
    paths: [
      ...new Set([
        path.join(home, '.chief', 'mcp.json'),
        path.join(root, '.mcp.json'),
        path.join(root, '.chief', 'mcp.json'),
      ]),
    ],
    explicit: false,
  };
}

/**
 * Load and merge MCP config files. With no explicit path, global
 * `~/.chief/mcp.json` is loaded first, then `<project>/.mcp.json`, then
 * `<project>/.chief/mcp.json`; later entries override earlier ones by name.
 * `CHIEF_MCP_CONFIG` or `configPath` selects a single file instead.
 */
export function loadMcpConfig(
  projectRoot: string,
  options: McpConfigLoadOptions = {},
): McpConfigLoadResult {
  const { paths, explicit } = resolveConfigPaths(projectRoot, options);
  const mcpServers: Record<string, McpServerConfig> = {};
  const sources: string[] = [];

  for (const filePath of paths) {
    if (!existsSync(filePath)) {
      if (explicit) throw new Error(`MCP config not found: ${filePath}`);
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')) as unknown;
    } catch (error) {
      throw new Error(`Could not parse MCP config at ${filePath}: ${errorMessage(error)}`);
    }
    let parsed: McpConfig;
    try {
      parsed = parseMcpConfig(raw);
    } catch (error) {
      throw new Error(`Invalid MCP config at ${filePath}: ${errorMessage(error)}`);
    }
    Object.assign(mcpServers, parsed.mcpServers);
    sources.push(filePath);
  }

  return { config: { mcpServers }, sources };
}

const STOP_KEYWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'have',
  'in', 'into', 'is', 'it', 'its', 'of', 'on', 'only', 'or', 'that', 'the',
  'their', 'this', 'to', 'use', 'used', 'using', 'when', 'with', 'your',
  'add', 'check', 'create', 'delete', 'find', 'get', 'list', 'log', 'missing',
  'next', 'read', 'remove', 'set', 'show', 'status', 'update', 'write',
  'request', 'requests', 'tracking', 'tool', 'tools', 'server', 'data',
  'fail', 'value',
]);

/** Normalize a single keyword/prompt token so plurals match singulars. */
function normalizeKeywordToken(token: string): string {
  const lower = token.toLowerCase();
  if (lower.length > 4 && lower.endsWith('ies')) {
    return `${lower.slice(0, -3)}y`;
  }
  if (lower.length > 4 && /(?:s|x|z|ch|sh)es$/.test(lower)) {
    return lower.slice(0, -2);
  }
  if (lower.length > 3 && lower.endsWith('s') && !lower.endsWith('ss')) {
    return lower.slice(0, -1);
  }
  return lower;
}

function tokenizeWords(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function tokenizeKeywordText(text: string): string[] {
  return tokenizeWords(text).filter(
    (token) => token.length >= 3 && !STOP_KEYWORDS.has(token),
  );
}

function deriveServerKeywords(
  serverName: string,
  description: string | undefined,
  tools: readonly McpTool[],
): string[] | undefined {
  if (!description) return undefined;
  const words = new Set<string>();
  for (const token of tokenizeKeywordText(serverName)) words.add(token);
  for (const token of tokenizeKeywordText(description)) words.add(token);
  for (const tool of tools) {
    for (const token of tokenizeKeywordText(tool.name)) words.add(token);
  }
  return [...words].slice(0, 40);
}

/**
 * True when a prompt mentions one of a server's configured/derived keywords.
 * Multi-word keywords match as substrings; single words match normalized tokens.
 */
export function promptMatchesMcpKeywords(
  prompt: string,
  keywords: readonly string[],
): boolean {
  const lowerPrompt = prompt.toLowerCase();
  const promptTokens = new Set(tokenizeWords(prompt).map(normalizeKeywordToken));
  for (const rawKeyword of keywords) {
    const keyword = rawKeyword.trim().toLowerCase();
    if (!keyword) continue;
    if (keyword.includes(' ')) {
      if (lowerPrompt.includes(keyword)) return true;
      continue;
    }
    if (promptTokens.has(normalizeKeywordToken(keyword))) return true;
  }
  return false;
}

function sanitizeNamePart(value: string): string {
  return value
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Namespaced model-facing tool name, e.g. `docket__next_deadlines`. */
export function mcpToolName(serverName: string, toolName: string): string {
  const server = sanitizeNamePart(serverName) || 'mcp';
  const name = sanitizeNamePart(toolName) || 'tool';
  const full = `${server}__${name}`;
  if (full.length <= MAX_TOOL_NAME_LENGTH) return full;
  const hash = createHash('sha256')
    .update(`${serverName}\0${toolName}`)
    .digest('hex')
    .slice(0, 8);
  return `${full.slice(0, MAX_TOOL_NAME_LENGTH - hash.length - 1)}_${hash}`;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function createTransport(
  config: McpServerConfig,
): StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport {
  if (config.transport === 'stdio') {
    const params: StdioServerParameters = {
      command: config.command,
      args: config.args ?? [],
      ...(config.env ? { env: config.env } : {}),
      ...(config.cwd ? { cwd: path.resolve(config.cwd) } : {}),
    };
    return new StdioClientTransport(params);
  }
  const url = new URL(config.url);
  const requestInit =
    config.headers && Object.keys(config.headers).length > 0
      ? { requestInit: { headers: config.headers } }
      : undefined;
  if (config.transport === 'sse') {
    return new SSEClientTransport(url, requestInit);
  }
  return new StreamableHTTPClientTransport(url, requestInit);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function listServerTools(
  client: Client,
  timeoutMs: number,
): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const result = await client.listTools(cursor ? { cursor } : undefined, {
      timeout: timeoutMs,
    });
    tools.push(...result.tools);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return tools;
}

function formatContentBlock(block: unknown): string {
  if (!isRecord(block)) return String(block);
  if (block.type === 'text' && typeof block.text === 'string') return block.text;
  if (block.type === 'image' || block.type === 'audio') {
    const mimeType =
      typeof block.mimeType === 'string' && block.mimeType ? block.mimeType : 'unknown type';
    return `[${block.type}: ${mimeType}]`;
  }
  if (block.type === 'resource' && isRecord(block.resource)) {
    const resource = block.resource;
    const uri = typeof resource.uri === 'string' ? resource.uri : 'unknown';
    if (typeof resource.text === 'string') return resource.text;
    const mimeType =
      typeof resource.mimeType === 'string' ? ` (${resource.mimeType})` : '';
    return `[resource: ${uri}${mimeType}]`;
  }
  if (block.type === 'resource_link') {
    if (typeof block.uri === 'string') {
      const label = typeof block.name === 'string' && block.name ? `${block.name} ` : '';
      const description =
        typeof block.description === 'string' && block.description
          ? ` — ${block.description}`
          : '';
      return `[resource: ${label}${block.uri}${description}]`;
    }
  }
  try {
    return JSON.stringify(block);
  } catch {
    return String(block);
  }
}

function formatCallToolResult(result: unknown): ToolOutcome {
  if (!isRecord(result)) return { ok: true, output: String(result) };
  const isError = result.isError === true;
  if ('toolResult' in result) {
    const raw = result.toolResult;
    return {
      ok: !isError,
      output:
        typeof raw === 'string' ? raw : JSON.stringify(raw ?? null, null, 2),
    };
  }
  const blocks = Array.isArray(result.content) ? result.content : [];
  const parts = blocks.map(formatContentBlock).filter((part) => part.length > 0);
  let output = parts.join('\n');
  if (!output && isRecord(result.structuredContent)) {
    output = JSON.stringify(result.structuredContent, null, 2);
  }
  if (!output) output = '(no output)';
  return { ok: !isError, output };
}

function buildToolDefinition(
  serverName: string,
  serverDescription: string | undefined,
  client: Client,
  tool: McpTool,
  name: string,
  callTimeoutMs: number,
): ToolDef<Record<string, unknown>> {
  const rawSchema = isRecord(tool.inputSchema)
    ? (structuredClone(tool.inputSchema) as Record<string, unknown>)
    : {};
  delete rawSchema.$schema;
  if (rawSchema.type !== 'object') rawSchema.type = 'object';
  if (!isRecord(rawSchema.properties)) rawSchema.properties = {};
  const serverLabel = serverDescription
    ? `[MCP server: ${serverName} — ${serverDescription}]`
    : `[MCP server: ${serverName}]`;
  const description = tool.description?.trim()
    ? `${serverLabel}\n${tool.description.trim()}`
    : `${serverLabel}\nCall the "${tool.name}" tool on MCP server "${serverName}".`;
  const readOnly = tool.annotations?.readOnlyHint === true;

  return {
    name,
    description,
    schema: z.any().transform((value) =>
      isRecord(value) ? value : {},
    ) as z.ZodType<Record<string, unknown>>,
    jsonSchema: rawSchema,
    mcp: { server: serverName },
    example: `${name}({})`,
    needsPermission: () => !readOnly,
    preview: (args) => {
      let argsText: string;
      try {
        argsText = JSON.stringify(args ?? {}, null, 2);
      } catch {
        argsText = String(args);
      }
      return `MCP server "${serverName}" tool "${tool.name}"\n${clip(argsText ?? '', MAX_PREVIEW_CHARS)}`;
    },
    run: async (args, context?: ToolRunContext) => {
      const result = await client.callTool(
        { name: tool.name, arguments: isRecord(args) ? args : {} },
        undefined,
        {
          timeout: callTimeoutMs,
          ...(context?.signal ? { signal: context.signal } : {}),
        },
      );
      return formatCallToolResult(result);
    },
  };
}

/**
 * Owns persistent connections to configured MCP servers and exposes their
 * tools as namespaced Chief tool definitions. Tool failures are reported back
 * to the model as normal tool errors; connection failures are kept in statuses.
 */
export class McpManager {
  private readonly connections: Client[] = [];
  private readonly registeredTools: ToolDef[] = [];
  private readonly serverStatuses: McpServerStatus[] = [];
  private readonly warnings: string[] = [];
  private closed = false;

  listTools(): readonly ToolDef[] {
    return [...this.registeredTools];
  }

  /** Namespaced MCP tool names that require approval. */
  listProtectedToolNames(): string[] {
    return this.registeredTools
      .filter((tool) => tool.needsPermission({}))
      .map((tool) => tool.name)
      .sort();
  }

  getStatuses(): McpServerStatus[] {
    return this.serverStatuses.map((status) => ({ ...status }));
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  private warn(message: string, onWarning?: (message: string) => void): void {
    this.warnings.push(message);
    onWarning?.(message);
  }

  /** Record a config-level warning before/without connecting. */
  addWarning(message: string, onWarning?: (message: string) => void): void {
    this.warn(message, onWarning);
  }

  async connect(
    config: McpConfig,
    options: { onWarning?: (message: string) => void } = {},
  ): Promise<void> {
    if (this.closed) throw new Error('MCP manager is closed.');
    const entries = Object.entries(config.mcpServers).filter(
      ([, serverConfig]) => serverConfig.enabled !== false,
    );
    const usedNames = new Set<string>();

    const results = await Promise.all(
      entries.map(async ([name, serverConfig]) => {
        let client: Client | undefined;
        try {
          const transport = createTransport(serverConfig);
          client = new Client(
            { name: 'chief', version: '0.1.0' },
            { capabilities: {} },
          );
          const connectTimeout =
            serverConfig.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
          await withTimeout(
            client.connect(transport),
            connectTimeout,
            `Timed out connecting to MCP server "${name}" after ${connectTimeout}ms.`,
          );
          const callTimeout = serverConfig.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
          const tools = await listServerTools(client, callTimeout);
          return { name, serverConfig, client, tools, error: undefined as string | undefined };
        } catch (error) {
          if (client) {
            await client.close().catch(() => undefined);
          }
          return {
            name,
            serverConfig,
            client: undefined,
            tools: [] as McpTool[],
            error: errorMessage(error),
          };
        }
      }),
    );

    for (const result of results) {
      const { name, serverConfig, client, tools, error } = result;
      if (error || !client) {
        const message = `MCP server "${name}" failed to connect: ${error ?? 'unknown error'}`;
        this.warn(message, options.onWarning);
        this.serverStatuses.push({
          name,
          ...(serverConfig.description ? { description: serverConfig.description } : {}),
          transport: serverConfig.transport,
          connected: false,
          tools: 0,
          error: error ?? 'unknown error',
        });
        continue;
      }

      const callTimeout = serverConfig.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
      const configuredKeywords = serverConfig.keywords
        ?.map((keyword) => keyword.trim().toLowerCase())
        .filter(Boolean);
      const keywords =
        configuredKeywords && configuredKeywords.length > 0
          ? configuredKeywords
          : deriveServerKeywords(name, serverConfig.description, tools);
      for (const tool of tools) {
        let nameForTool = mcpToolName(name, tool.name);
        if (usedNames.has(nameForTool)) {
          const hash = createHash('sha256')
            .update(`${name}\0${tool.name}`)
            .digest('hex')
            .slice(0, 8);
          nameForTool = `${nameForTool.slice(0, MAX_TOOL_NAME_LENGTH - hash.length - 1)}_${hash}`;
          this.warn(
            `MCP tool name collision for "${name}/${tool.name}"; using "${nameForTool}".`,
            options.onWarning,
          );
        }
        usedNames.add(nameForTool);
        this.registeredTools.push(
          buildToolDefinition(
            name,
            serverConfig.description,
            client,
            tool,
            nameForTool,
            callTimeout,
          ),
        );
      }
      this.connections.push(client);
      this.serverStatuses.push({
        name,
        ...(serverConfig.description ? { description: serverConfig.description } : {}),
        ...(keywords && keywords.length > 0 ? { keywords } : {}),
        transport: serverConfig.transport,
        connected: true,
        tools: tools.length,
      });
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const connections = this.connections.splice(0);
    await Promise.allSettled(
      connections.map(async (client) => {
        try {
          await client.close();
        } catch {
          // Transport may already be gone.
        }
      }),
    );
    this.registeredTools.length = 0;
    for (const status of this.serverStatuses) {
      if (status.connected) {
        status.connected = false;
      }
    }
  }
}

/**
 * Load MCP config (unless `config` is supplied) and start persistent
 * connections. Config errors are reported as warnings instead of crashing
 * Chief; a broken MCP server never prevents built-in tools from working.
 */
export async function createMcpManager(
  options: CreateMcpManagerOptions,
): Promise<McpManager> {
  const manager = new McpManager();
  let config: McpConfig;
  if (options.config) {
    config = options.config;
  } else {
    try {
      config = loadMcpConfig(options.projectRoot, options).config;
    } catch (error) {
      manager.addWarning(errorMessage(error), options.onWarning);
      return manager;
    }
  }
  await manager.connect(config, {
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
  });
  return manager;
}
