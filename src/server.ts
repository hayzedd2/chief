import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Ollama } from 'ollama';
import { Agent, NUM_CTX, type ChatClient } from './agent.js';
import { parseApprovalEnv } from './approval.js';
import { createConsoleDebug, debugEnabled, type DebugLog } from './debug.js';
import { openDatabase, type ChiefDatabase } from './db.js';
import type { PermissionDecision } from './events.js';
import {
  createMcpManager,
  McpManager,
  resolveMcpConfigPaths,
  type McpConfig,
} from './mcp.js';
import { PermissionManager } from './permissions.js';
import {
  defaultProjectRoot,
  listProjectFiles,
  pickNativeFolder,
  validateProjectRoot,
  validateProjectRootSync,
  type NativeFolderPickResult,
  type ProjectInfo,
} from './project.js';
import {
  buildSessionExport,
  parseSessionExportQuery,
} from './sessionExport.js';
import { repairAllSessions, repairInterruptedSession } from './sessions.js';
import {
  approvalConfigFromSettings,
  BUILTIN_PROTECTED_TOOLS,
  mergeStoredSettings,
  parseSettingsPatch,
  parseStoredSettings,
  SETTINGS_KEY,
  toAppSettings,
  type AppSettings,
} from './settings.js';
import { ShellManager } from './shells.js';
import { discoverSkills, skillDirectories } from './skills.js';
import { createToolRegistry } from './tools.js';
import { TitleQueue } from './titleQueue.js';
import type { TitleChat } from './titles.js';
import { qualityFallback } from './titleQuality.js';
import {
  getStreamDebugMeta,
  logStreamDebug,
  serverStreamDebugEnabled,
} from './streamDebug.js';

const DEFAULT_PORT = 8787;
const APP_VERSION = '0.1.0';
const MAX_BODY_BYTES = 1_048_576;
const MAX_SESSION_TITLE_LENGTH = 100;
const SAVED_PROJECT_KEY = 'activeProject';

export type ChiefServer = http.Server & {
  /** Stop all managed shells (used by signal handlers and tests). */
  disposeShells: () => Promise<void>;
  /** Close MCP server connections owned by this server. */
  disposeMcp: () => Promise<void>;
};

export interface ChiefServerOptions {
  debug?: boolean;
  port?: number;
  projectRoot?: string;
  uiDir?: string;
  dbPath?: string;
  db?: ChiefDatabase;
  client?: ChatClient;
  /** Inject the signal-aware title model call for tests. */
  titleChat?: TitleChat;
  model?: string;
  think?: boolean;
  /** Inject a folder picker for tests; defaults to the native macOS chooser. */
  pickFolder?: () => Promise<NativeFolderPickResult>;
  /** Inject MCP config; false disables config-file discovery. */
  mcpConfig?: McpConfig | false;
  /** Explicit MCP config file path (overrides discovery). */
  mcpConfigPath?: string;
  /** Pre-created MCP manager; caller owns and closes it. */
  mcpManager?: McpManager;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function isPermissionDecision(value: unknown): value is PermissionDecision {
  return value === 'allow_once' || value === 'allow_always' || value === 'deny';
}

function normalizeSessionTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('Request body is too large.');
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

interface SseTiming {
  seq: number;
  ollamaAt: number;
  includeComment: boolean;
}

function sendSse(
  res: http.ServerResponse,
  data: unknown,
  timing?: SseTiming,
): void {
  if (res.writableEnded || res.destroyed) return;
  const writtenAt = Date.now();
  let frame = '';
  if (timing?.includeComment) {
    frame += `:chief-t ${JSON.stringify({
      seq: timing.seq,
      ollamaAt: timing.ollamaAt,
      sseAt: writtenAt,
    })}\n`;
  }
  frame += `data: ${JSON.stringify(data)}\n\n`;
  const accepted = res.write(frame);
  if (timing) {
    const eventType =
      data && typeof data === 'object' && 'type' in data
        ? String((data as { type?: unknown }).type ?? '')
        : '';
    logStreamDebug('sse.write', {
      seq: timing.seq,
      type: eventType,
      at: writtenAt,
      ollamaAt: timing.ollamaAt,
      waitMs: writtenAt - timing.ollamaAt,
      backpressure: !accepted,
    });
  }
}

function decodeSegment(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

async function listOllamaModels(ollama: Ollama, fallbackModel: string): Promise<string[]> {
  try {
    const result = await ollama.list();
    const names = Array.isArray(result.models)
      ? result.models
          .map((m) => (typeof m.name === 'string' ? m.name : ''))
          .filter((name) => name.length > 0)
      : [];
    if (names.length === 0) return [fallbackModel];
    if (!names.includes(fallbackModel)) return [fallbackModel, ...names];
    return names;
  } catch {
    return [fallbackModel];
  }
}

async function serveStatic(res: http.ServerResponse, uiDir: string, pathname: string): Promise<boolean> {
  let targetPath = pathname === '/' ? '/index.html' : pathname;
  try {
    targetPath = decodeURIComponent(targetPath);
  } catch {
    return false;
  }
  const resolved = path.resolve(uiDir, `.${targetPath}`);
  const relative = path.relative(uiDir, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return false;
  }

  let filePath = resolved;
  try {
    const stat = await fs.stat(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
  } catch {
    if (!path.extname(pathname)) {
      filePath = path.join(uiDir, 'index.html');
    } else {
      return false;
    }
  }

  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
      'Content-Length': data.byteLength,
    });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}

export function createChiefServer(options?: ChiefServerOptions): ChiefServer {
  const debug = (options?.debug ?? debugEnabled()) ? createConsoleDebug(true) : undefined;
  const processRoot = process.cwd();
  const uiDir = path.resolve(options?.uiDir ?? path.join(processRoot, 'dist', 'ui'));
  const ownsDatabase = !options?.db;
  const db = options?.db ?? openDatabase(options?.dbPath);
  const ollama = new Ollama();
  const injectedClient = options?.client;
  const pickFolder = options?.pickFolder ?? pickNativeFolder;

  const explicitProject = options?.projectRoot?.trim() || process.env.CHIEF_PROJECT?.trim() || '';
  let initialProject: ProjectInfo;
  if (explicitProject) {
    initialProject = validateProjectRootSync(explicitProject);
  } else {
    let savedProject: ProjectInfo | null = null;
    const saved = db.getSetting(SAVED_PROJECT_KEY);
    if (saved) {
      try {
        savedProject = validateProjectRootSync(saved);
      } catch {
        savedProject = null;
      }
    }
    initialProject = savedProject ?? validateProjectRootSync(defaultProjectRoot());
  }
  let activeProjectRoot = initialProject.root;

  // Repair any sessions left mid-run before accepting requests.
  repairAllSessions(db);

  const shells = new ShellManager({ debug });
  const defaultAgent = new Agent({
    projectRoot: activeProjectRoot,
    ...(injectedClient ? { client: injectedClient } : {}),
    shells,
  });
  const baseModel = options?.model?.trim() || defaultAgent.model;
  const baseThink = options?.think ?? defaultAgent.think;
  let storedSettings = parseStoredSettings(db.getSetting(SETTINGS_KEY));
  if (db.getSetting(SETTINGS_KEY) === undefined) {
    const envApproval = parseApprovalEnv(process.env.CHIEF_APPROVAL);
    if (envApproval.mode === 'background') {
      storedSettings = { ...storedSettings, permissionMode: 'trust' };
    } else if (envApproval.mode === 'delegated') {
      const trustedTools = envApproval.trust.filter((entry) => !/\s/.test(entry));
      if (trustedTools.length > 0) {
        storedSettings = {
          ...storedSettings,
          allowedTools: [...new Set(trustedTools)].sort(),
        };
      }
    }
  }
  let currentModel = storedSettings.defaultModel ?? baseModel;
  let currentThink = storedSettings.defaultThink ?? baseThink;
  const settingsResponse = (): AppSettings =>
    toAppSettings(storedSettings, {
      defaultModel: baseModel,
      defaultThink: baseThink,
    });
  let totalTokens = 0;
  let activeRun: {
    sessionId: string;
    controller: AbortController;
    permissions: PermissionManager;
  } | null = null;
  const titleMode = process.env.CHIEF_TITLES === 'first-message' ? 'first-message' : 'llm';
  const titleChat: TitleChat =
    options?.titleChat ??
    (options?.client
      ? (request) => options.client!.chat(request)
      : (request, signal) => {
          const titleOllama = new Ollama({
            fetch: (input, init) => fetch(input, { ...init, signal }),
          });
          return titleOllama.chat(request);
        });
  const titleQueue = new TitleQueue({
    db,
    chat: titleChat,
    mode: titleMode,
    model: () => process.env.CHIEF_TITLE_MODEL?.trim() || currentModel,
    timeoutMs: Math.max(1, Number(process.env.CHIEF_TITLE_TIMEOUT_MS) || 20_000),
    isRunActive: () => activeRun !== null,
  });
  titleQueue.resume();

  let mcpManager = options?.mcpManager;
  const ownsMcpManager = !options?.mcpManager;
  const mcpReady: Promise<McpManager> = mcpManager
    ? Promise.resolve(mcpManager)
    : (options?.mcpConfig === false
        ? Promise.resolve(new McpManager())
        : createMcpManager({
            projectRoot: activeProjectRoot,
            ...(options?.mcpConfigPath ? { configPath: options.mcpConfigPath } : {}),
            ...(options?.mcpConfig ? { config: options.mcpConfig } : {}),
            onWarning: (message) => {
              debug?.('mcp.warning', { message });
              console.error(`[mcp] ${message}`);
            },
          })
      ).then((manager) => {
        mcpManager = manager;
        return manager;
      });

  // "Always allow" is session-scoped and only lives in memory. Reopening a
  // session via GET /sessions/:id clears it so the next run prompts again.
  const sessionPermissions = new Map<string, PermissionManager>();
  const getSessionPermissions = (sessionId: string): PermissionManager => {
    let permissions = sessionPermissions.get(sessionId);
    if (!permissions) {
      permissions = new PermissionManager();
      sessionPermissions.set(sessionId, permissions);
    }
    return permissions;
  };

  const activateProject = (project: ProjectInfo): void => {
    activeProjectRoot = project.root;
    db.setSetting(SAVED_PROJECT_KEY, project.root);
  };

  type FileScope =
    | { ok: true; projectRoot: string }
    | { ok: false; status: number; error: string };

  // File browsing must follow the session's locked project (or the draft
  // project supplied by the client), never whichever session was opened last.
  const resolveFileScope = async (url: URL): Promise<FileScope> => {
    const sessionId = (url.searchParams.get('sessionId') ?? '').trim();
    if (sessionId) {
      const session = db.getSession(sessionId);
      if (!session) {
        return { ok: false, status: 404, error: 'Session not found.' };
      }
      return { ok: true, projectRoot: session.project_root || activeProjectRoot };
    }
    const requestedRoot = (url.searchParams.get('projectRoot') ?? '').trim();
    if (requestedRoot) {
      try {
        const project = await validateProjectRoot(requestedRoot);
        return { ok: true, projectRoot: project.root };
      } catch (error) {
        return {
          ok: false,
          status: 400,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return { ok: true, projectRoot: activeProjectRoot };
  };

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = url.pathname;

    try {
      if (method === 'GET' && pathname === '/config') {
        const models = await listOllamaModels(ollama, currentModel);
        sendJson(res, 200, {
          model: currentModel,
          models,
          projectRoot: activeProjectRoot,
          projectName: path.basename(activeProjectRoot) || activeProjectRoot,
          think: currentThink,
          active: activeRun !== null,
          tokens: totalTokens,
          contextSize: NUM_CTX,
          settings: settingsResponse(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/settings') {
        sendJson(res, 200, settingsResponse());
        return;
      }

      if (method === 'PATCH' && pathname === '/settings') {
        const body = await readJsonBody(req);
        const parsed = parseSettingsPatch(body);
        if (!parsed.ok) {
          sendJson(res, 400, { error: parsed.error });
          return;
        }
        storedSettings = mergeStoredSettings(storedSettings, parsed.patch);
        if (parsed.patch.defaultModel !== undefined) {
          currentModel = parsed.patch.defaultModel;
        }
        if (parsed.patch.defaultThink !== undefined) {
          currentThink = parsed.patch.defaultThink;
        }
        db.setSetting(SETTINGS_KEY, JSON.stringify(storedSettings));
        sendJson(res, 200, settingsResponse());
        return;
      }

      if (method === 'GET' && pathname === '/settings/status') {
        const mcp = await mcpReady;
        const protectedTools = new Set<string>([
          ...BUILTIN_PROTECTED_TOOLS,
          ...mcp.listProtectedToolNames(),
        ]);
        const skills = discoverSkills(skillDirectories(activeProjectRoot));
        const mcpConfigPaths =
          options?.mcpConfig === false
            ? []
            : resolveMcpConfigPaths(activeProjectRoot, {
                ...(options?.mcpConfigPath
                  ? { configPath: options.mcpConfigPath }
                  : {}),
              });
        sendJson(res, 200, {
          version: APP_VERSION,
          projectRoot: activeProjectRoot,
          dbPath: db.dbPath,
          logsDir: path.resolve(process.cwd(), 'logs'),
          mcpConfigPaths,
          mcpServers: mcp.getStatuses(),
          mcpWarnings: mcp.getWarnings(),
          skills: skills.map(({ name, description, path: skillPath }) => ({
            name,
            description,
            path: skillPath,
          })),
          skillDirectories: skillDirectories(activeProjectRoot),
          protectedTools: [...protectedTools].sort(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/project') {
        sendJson(res, 200, {
          projectRoot: activeProjectRoot,
          projectName: path.basename(activeProjectRoot) || activeProjectRoot,
        });
        return;
      }

      if (method === 'POST' && pathname === '/project') {
        if (activeRun) {
          sendJson(res, 409, { error: 'Cannot switch projects while a run is active.' });
          return;
        }
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const projectPath = typeof body.path === 'string' ? body.path.trim() : '';
        if (!projectPath) {
          sendJson(res, 400, { error: 'Expected { path } with a folder path.' });
          return;
        }
        let project: ProjectInfo;
        try {
          project = await validateProjectRoot(projectPath);
        } catch (error) {
          sendJson(res, 400, {
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        activateProject(project);
        sendJson(res, 200, {
          projectRoot: project.root,
          projectName: project.name,
        });
        return;
      }

      if (method === 'POST' && pathname === '/project/pick') {
        if (activeRun) {
          sendJson(res, 409, { error: 'Cannot switch projects while a run is active.' });
          return;
        }
        let picked: NativeFolderPickResult;
        try {
          picked = await pickFolder();
        } catch (error) {
          sendJson(res, 500, {
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        if (picked.canceled) {
          sendJson(res, 200, { canceled: true });
          return;
        }
        let project: ProjectInfo;
        try {
          project = await validateProjectRoot(picked.path);
        } catch (error) {
          sendJson(res, 400, {
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        activateProject(project);
        sendJson(res, 200, {
          canceled: false,
          projectRoot: project.root,
          projectName: project.name,
        });
        return;
      }

      if (method === 'GET' && pathname === '/files') {
        const scope = await resolveFileScope(url);
        if (!scope.ok) {
          sendJson(res, scope.status, { error: scope.error });
          return;
        }
        const files = await listProjectFiles(scope.projectRoot);
        sendJson(res, 200, { files, projectRoot: scope.projectRoot });
        return;
      }

      if (method === 'GET' && pathname === '/file') {
        const filePath = url.searchParams.get('path') ?? '';
        if (!filePath.trim()) {
          sendJson(res, 400, { error: 'Missing path parameter.' });
          return;
        }
        const scope = await resolveFileScope(url);
        if (!scope.ok) {
          sendJson(res, scope.status, { error: scope.error });
          return;
        }
        const fileTools = createToolRegistry(scope.projectRoot);
        const outcome = await fileTools.execute('read_file', { path: filePath });
        if (!outcome.ok) {
          sendJson(res, 404, { error: outcome.output });
          return;
        }
        sendJson(res, 200, { path: filePath, content: outcome.output, projectRoot: scope.projectRoot });
        return;
      }

      if (method === 'GET' && pathname === '/sessions') {
        sendJson(res, 200, db.listSessions());
        return;
      }

      if (method === 'POST' && pathname === '/sessions') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const requestedRoot =
          typeof body.projectRoot === 'string' ? body.projectRoot.trim() : '';
        let sessionProjectRoot = activeProjectRoot;
        if (requestedRoot) {
          try {
            sessionProjectRoot = (await validateProjectRoot(requestedRoot)).root;
          } catch (error) {
            sendJson(res, 400, {
              error: error instanceof Error ? error.message : String(error),
            });
            return;
          }
        }
        const session = db.createSession(title, sessionProjectRoot);
        sendJson(res, 201, session);
        return;
      }

      if (method === 'POST' && pathname === '/approve') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const id = typeof body.id === 'string' ? body.id : '';
        const decision = body.decision;

        if (!id || !isPermissionDecision(decision)) {
          sendJson(res, 400, { error: 'Expected { id, decision } with allow_once, allow_always, or deny.' });
          return;
        }

        const permissions = activeRun?.permissions;
        if (!permissions || !permissions.decide(id, decision)) {
          sendJson(res, 404, { error: 'Permission request is no longer pending.' });
          return;
        }

        debug?.('approval.received', { id, decision, sessionId: activeRun?.sessionId ?? null });

        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && pathname === '/stop') {
        if (activeRun) {
          debug?.('run.stop_requested', { sessionId: activeRun.sessionId });
          activeRun.controller.abort();
          activeRun.permissions.cancelAll();
          sendJson(res, 200, { ok: true, stopped: true });
        } else {
          sendJson(res, 200, { ok: true, stopped: false });
        }
        return;
      }

      const sessionShellsMatch = pathname.match(/^\/sessions\/([^/]+)\/shells$/);
      if (method === 'GET' && sessionShellsMatch) {
        const sessionId = decodeSegment(sessionShellsMatch[1]!);
        if (!sessionId) {
          sendJson(res, 400, { error: 'Invalid session id.' });
          return;
        }
        const session = db.getSession(sessionId);
        if (!session) {
          sendJson(res, 404, { error: 'Session not found.' });
          return;
        }
        sendJson(res, 200, { shells: shells.list(sessionId) });
        return;
      }

      const shellStopMatch = pathname.match(/^\/shells\/([^/]+)\/stop$/);
      if (method === 'POST' && shellStopMatch) {
        const shellId = decodeSegment(shellStopMatch[1]!);
        if (!shellId) {
          sendJson(res, 400, { error: 'Invalid shell id.' });
          return;
        }
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const bodySessionId =
          typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        const sessionId =
          bodySessionId || (url.searchParams.get('sessionId') ?? '').trim();
        if (!sessionId) {
          sendJson(res, 400, { error: 'Missing sessionId.' });
          return;
        }
        if (!db.getSession(sessionId)) {
          sendJson(res, 404, { error: 'Session not found.' });
          return;
        }
        const shell = shells.getForSession(shellId, sessionId);
        if (!shell) {
          sendJson(res, 404, { error: 'Shell not found.' });
          return;
        }
        const stopped = shells.stop(shellId);
        sendJson(res, 200, { ok: true, stopped });
        return;
      }

      const sessionChatMatch = pathname.match(/^\/sessions\/([^/]+)\/chat$/);
      if (method === 'POST' && sessionChatMatch) {
        const sessionId = decodeSegment(sessionChatMatch[1]!);
        if (!sessionId) {
          sendJson(res, 400, { error: 'Invalid session id.' });
          return;
        }
        if (activeRun) {
          sendJson(res, 409, {
            error:
              activeRun.sessionId === sessionId
                ? 'A run is already in progress for this session.'
                : 'Another run is already in progress.',
          });
          return;
        }

        const session = db.getSession(sessionId);
        if (!session) {
          sendJson(res, 404, { error: 'Session not found.' });
          return;
        }

        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (!rawPrompt) {
          sendJson(res, 400, { error: 'Prompt must be a non-empty string.' });
          return;
        }
        // Recheck after reading the body, which can yield to another request.
        if (activeRun) {
          sendJson(res, 409, { error: 'A run is already in progress.' });
          return;
        }

        if (typeof body.model === 'string' && body.model.trim()) {
          currentModel = body.model.trim();
        }
        if (typeof body.think === 'boolean') {
          currentThink = body.think;
        }

        const attachments = Array.isArray(body.attachments)
          ? body.attachments.filter(
              (item): item is string => typeof item === 'string' && item.trim() !== '',
            )
          : [];

        const sessionProjectRoot = session.project_root || activeProjectRoot;
        const mcp = await mcpReady;
        if (activeRun) {
          sendJson(res, 409, { error: 'A run is already in progress.' });
          return;
        }
        const controller = new AbortController();
        const permissions = getSessionPermissions(sessionId);
        const runAgent = new Agent({
          projectRoot: sessionProjectRoot,
          ...(injectedClient ? { client: injectedClient } : {}),
          permissions,
          approval: approvalConfigFromSettings(storedSettings),
          shells,
          extraTools: mcp.listTools(),
          mcpServers: mcp
            .getStatuses()
            .filter((status) => status.connected)
            .map((status) => ({
              name: status.name,
              ...(status.description ? { description: status.description } : {}),
              ...(status.keywords ? { keywords: status.keywords } : {}),
            })),
        });
        const releaseRun = () => {
          if (activeRun?.controller === controller) {
            activeRun = null;
            titleQueue.resume();
          }
        };
        activeRun = { sessionId, controller, permissions };
        titleQueue.pause();

        let agentPrompt = rawPrompt;
        if (attachments.length > 0) {
          try {
            const blocks: string[] = [];
            for (const relPath of attachments.slice(0, 10)) {
              const result = await runAgent.tools.execute('read_file', { path: relPath });
              if (result.ok) {
                blocks.push(`<file path="${relPath}">\n${result.output}\n</file>`);
              }
            }
            if (blocks.length > 0) {
              agentPrompt = `${rawPrompt}\n\nAttached project context:\n${blocks.join('\n\n')}`;
            }
          } catch (error) {
            releaseRun();
            throw error;
          }
        }

        if (titleMode === 'first-message') {
          db.finishTitle(sessionId, qualityFallback(rawPrompt), 'fallback');
        }

        try {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          res.socket?.setNoDelay(true);
          res.flushHeaders?.();
        } catch (error) {
          releaseRun();
          throw error;
        }

        totalTokens = 0;
        const runId = randomUUID();
        const started = Date.now();
        const streamDebugRequested =
          serverStreamDebugEnabled() && url.searchParams.get('streamdebug') === '1';
        const runDebug: DebugLog | undefined = debug
          ? (event, details) => debug(event, { sessionId, runId, ...details })
          : undefined;
        runDebug?.('run.start', {
          model: currentModel,
          think: currentThink,
          promptChars: rawPrompt.length,
          attachments: attachments.length,
        });

        const onClose = () => {
          if (!res.writableEnded && activeRun?.controller === controller) {
            runDebug?.('run.client_disconnected');
            controller.abort();
            permissions.cancelAll();
          }
        };
        res.on('close', onClose);

        try {
          for await (const event of runAgent.run(agentPrompt, {
            signal: controller.signal,
            debug: runDebug,
            session: { db, sessionId },
            displayPrompt: rawPrompt,
            model: currentModel,
            think: currentThink,
            yieldUsage: true,
            onUsage: (usage) => {
              totalTokens = usage.totalTokens;
            },
          })) {
            switch (event.type) {
              case 'tool_start':
                runDebug?.('tool.requested', { id: event.id, tool: event.name });
                break;
              case 'tool_result':
                runDebug?.('tool.result', { id: event.id, ok: event.ok, outputChars: event.output.length });
                break;
              case 'permission_request':
                runDebug?.('permission.requested', { id: event.id, tool: event.name });
                break;
              case 'assistant_text':
                runDebug?.('assistant.complete', { chars: event.text.length });
                break;
              case 'error':
                runDebug?.('run.error', { message: event.message });
                break;
            }
            if (event.type === 'done' && controller.signal.aborted) {
              sendSse(res, { type: 'interrupted' });
              sendSse(res, event);
              continue;
            }
            const meta = getStreamDebugMeta(event);
            sendSse(
              res,
              event,
              meta
                ? {
                    seq: meta.seq,
                    ollamaAt: meta.receivedAt,
                    includeComment: streamDebugRequested,
                  }
                : undefined,
            );
          }
        } finally {
          runDebug?.('run.end', { elapsedMs: Date.now() - started, aborted: controller.signal.aborted });
          res.off('close', onClose);
          releaseRun();
          if (!res.writableEnded) {
            res.end();
          }
        }
        return;
      }

      const sessionExportMatch = pathname.match(/^\/sessions\/([^/]+)\/export$/);
      if (method === 'GET' && sessionExportMatch) {
        const sessionId = decodeSegment(sessionExportMatch[1]!);
        if (!sessionId) {
          sendJson(res, 400, { error: 'Invalid session id.' });
          return;
        }
        const parsed = parseSessionExportQuery(url.searchParams);
        if (!parsed.ok) {
          sendJson(res, 400, { error: parsed.error });
          return;
        }
        if (!db.getSession(sessionId)) {
          sendJson(res, 404, { error: 'Session not found.' });
          return;
        }
        if (activeRun?.sessionId === sessionId) {
          sendJson(res, 409, { error: 'Cannot export a chat while a run is active.' });
          return;
        }
        const exported = buildSessionExport(db, sessionId, parsed.options);
        if (!exported) {
          sendJson(res, 404, { error: 'Session not found.' });
          return;
        }
        debug?.('session.export', {
          sessionId,
          format: parsed.options.format,
          includeThinking: parsed.options.includeThinking,
          includeTools: parsed.options.includeTools,
        });
        res.writeHead(200, {
          'Content-Type': exported.contentType,
          'Content-Length': Buffer.byteLength(exported.content),
          'Content-Disposition': `attachment; filename="${exported.filename}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(exported.content);
        return;
      }

      const regenerateTitleMatch = pathname.match(
        /^\/sessions\/([^/]+)\/regenerate-title$/,
      );
      if (method === 'POST' && regenerateTitleMatch) {
        const sessionId = decodeSegment(regenerateTitleMatch[1]!);
        if (!sessionId) {
          sendJson(res, 400, { error: 'Invalid session id.' });
          return;
        }
        if (!db.getSession(sessionId)) {
          sendJson(res, 404, { error: 'Session not found.' });
          return;
        }
        const queued = db.queueTitleRegeneration(sessionId);
        if (!queued) {
          sendJson(res, 400, {
            error: 'Cannot regenerate a title before the first message.',
          });
          return;
        }
        titleQueue.regenerate(sessionId);
        sendJson(res, 200, queued);
        return;
      }

      const callsMatch = pathname.match(/^\/sessions\/([^/]+)\/model-calls$/);
      if (method === 'GET' && callsMatch) {
        const id = decodeSegment(callsMatch[1]!);
        if (!id) {
          sendJson(res, 400, { error: 'Invalid session id.' });
          return;
        }
        if (!db.getSession(id)) {
          sendJson(res, 404, { error: 'Session not found.' });
          return;
        }
        sendJson(res, 200, db.listModelCalls(id));
        return;
      }

      const sessionMatch = pathname.match(/^\/sessions\/([^/]+)$/);
      if (sessionMatch) {
        const sessionId = decodeSegment(sessionMatch[1]!);
        if (!sessionId) {
          sendJson(res, 400, { error: 'Invalid session id.' });
          return;
        }

        if (method === 'GET') {
          const existing = db.getSession(sessionId);
          if (!existing) {
            sendJson(res, 404, { error: 'Session not found.' });
            return;
          }
          if (activeRun?.sessionId !== sessionId) {
            repairInterruptedSession(db, sessionId);
            // Opening/reopening a session resets its in-memory permissions.
            sessionPermissions.delete(sessionId);
          }
          if (existing.project_root) {
            activeProjectRoot = existing.project_root;
          }
          const session = db.getSession(sessionId)!;
          sendJson(res, 200, {
            ...session,
            project_root: session.project_root || activeProjectRoot,
            events: db.listEvents(sessionId),
          });
          return;
        }

        if (method === 'PATCH') {
          if (!db.getSession(sessionId)) {
            sendJson(res, 404, { error: 'Session not found.' });
            return;
          }
          const body = (await readJsonBody(req)) as Record<string, unknown>;
          const title =
            typeof body.title === 'string' ? normalizeSessionTitle(body.title) : '';
          if (!title) {
            sendJson(res, 400, { error: 'Title must be a non-empty string.' });
            return;
          }
          if (title.length > MAX_SESSION_TITLE_LENGTH) {
            sendJson(res, 400, {
              error: `Title must be at most ${MAX_SESSION_TITLE_LENGTH} characters.`,
            });
            return;
          }
          titleQueue.cancel(sessionId);
          const renamed = db.renameSession(sessionId, title);
          if (!renamed) {
            sendJson(res, 404, { error: 'Session not found.' });
            return;
          }
          sendJson(res, 200, renamed);
          return;
        }

        if (method === 'DELETE') {
          if (activeRun?.sessionId === sessionId) {
            sendJson(res, 409, { error: 'Cannot delete a session while a run is active.' });
            return;
          }
          titleQueue.cancel(sessionId);
          const deleted = db.deleteSession(sessionId);
          sessionPermissions.delete(sessionId);
          if (!deleted) {
            sendJson(res, 404, { error: 'Session not found.' });
            return;
          }
          await shells.stopSession(sessionId, 'shutdown');
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      if (method === 'GET' && (await serveStatic(res, uiDir, pathname))) {
        return;
      }

      sendJson(res, 404, { error: 'Not found.' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      debug?.('request.error', { method, pathname, message });
      if (!res.headersSent) {
        sendJson(res, 500, { error: message });
      } else {
        sendSse(res, { type: 'error', message });
        sendSse(res, { type: 'done' });
        res.end();
      }
    }
  }) as ChiefServer;

  server.disposeShells = () => shells.dispose();
  server.disposeMcp = async () => {
    if (!ownsMcpManager) return;
    const manager = await mcpReady;
    await manager.close();
  };

  server.on('close', () => titleQueue.close());
  server.on('close', () => {
    void server.disposeMcp();
  });

  if (ownsDatabase) {
    server.on('close', () => {
      db.close();
    });
  }

  server.on('close', () => {
    void shells.dispose();
  });

  return server;
}

function argValue(args: string[], name: string): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === name) return args[index + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function start(): void {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const projectRoot = argValue(process.argv.slice(2), '--project')?.trim();
  const server = createChiefServer({ port, ...(projectRoot ? { projectRoot } : {}) });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    const force = setTimeout(() => process.exit(0), 2500);
    void Promise.all([server.disposeShells(), server.disposeMcp()]).finally(() => {
      server.close(() => {
        clearTimeout(force);
        process.exit(0);
      });
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  server.listen(port, '127.0.0.1', () => {
    console.log(`Chief server listening on http://127.0.0.1:${port}`);
  });
}

const entryPath = process.argv[1];
if (entryPath && pathToFileURL(path.resolve(entryPath)).href === import.meta.url) {
  start();
}
