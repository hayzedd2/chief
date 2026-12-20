import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Ollama, type Message } from 'ollama';
import { Agent, SYSTEM_PROMPT } from './agent.js';
import type { PermissionDecision } from './events.js';
import { defaultWorkspaceRoot, listWorkspaceFiles } from './tools.js';

const DEFAULT_PORT = 8787;
const MAX_BODY_BYTES = 1_048_576;
const PERMISSIONS_FILE_NAME = 'permissions.json';

export async function loadSavedPermissions(filePath: string): Promise<Set<string>> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const data = JSON.parse(raw) as unknown;
    if (
      typeof data === 'object' &&
      data !== null &&
      'alwaysAllowed' in data &&
      Array.isArray((data as { alwaysAllowed: unknown }).alwaysAllowed)
    ) {
      const names = (data as { alwaysAllowed: unknown[] }).alwaysAllowed.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      );
      return new Set(names);
    }
  } catch {
    // No saved permissions file yet or unreadable
  }
  return new Set();
}

export async function saveSavedPermissions(filePath: string, allowed: Set<string>): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const payload = JSON.stringify({ alwaysAllowed: [...allowed].sort() }, null, 2);
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(tempPath, `${payload}\n`, 'utf8');
  await fs.rename(tempPath, filePath);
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

function sendSse(res: http.ServerResponse, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(data)}\n\n`);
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

export function createChiefServer(options?: {
  port?: number;
  workspaceRoot?: string;
  uiDir?: string;
  permissionsFile?: string;
}): http.Server {
  const workspaceRoot = path.resolve(options?.workspaceRoot ?? defaultWorkspaceRoot());
  const projectRoot = process.cwd();
  const uiDir = path.resolve(options?.uiDir ?? path.join(projectRoot, 'dist', 'ui'));
  const permissionsFile = path.resolve(
    options?.permissionsFile ?? path.join(projectRoot, '.chief', PERMISSIONS_FILE_NAME),
  );
  const ollama = new Ollama();
  const agent = new Agent({ workspaceRoot, client: ollama });

  let savedPermissions = new Set<string>();
  const permissionsReady = loadSavedPermissions(permissionsFile).then((loaded) => {
    savedPermissions = loaded;
    for (const toolName of savedPermissions) {
      agent.permissions.allowAlways(toolName);
    }
  });

  let history: Message[] = [{ role: 'system', content: SYSTEM_PROMPT }];
  let currentModel = agent.model;
  let currentThink = agent.think;
  let activeRun: AbortController | null = null;
  let totalTokens = 0;

  const server = http.createServer(async (req, res) => {
    await permissionsReady;
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = url.pathname;

    try {
      if (method === 'GET' && pathname === '/config') {
        const models = await listOllamaModels(ollama, currentModel);
        sendJson(res, 200, {
          model: currentModel,
          models,
          workspace: workspaceRoot,
          workspaceName: path.basename(workspaceRoot),
          projectRoot,
          projectName: path.basename(projectRoot),
          think: currentThink,
          active: activeRun !== null,
          tokens: totalTokens,
          savedPermissions: [...savedPermissions].sort(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/files') {
        const files = await listWorkspaceFiles(workspaceRoot);
        sendJson(res, 200, { files });
        return;
      }

      if (method === 'GET' && pathname === '/file') {
        const filePath = url.searchParams.get('path') ?? '';
        if (!filePath.trim()) {
          sendJson(res, 400, { error: 'Missing path parameter.' });
          return;
        }
        const outcome = await agent.tools.execute('read_file', { path: filePath });
        if (!outcome.ok) {
          sendJson(res, 404, { error: outcome.output });
          return;
        }
        sendJson(res, 200, { path: filePath, content: outcome.output });
        return;
      }

      if (method === 'POST' && pathname === '/approve') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const id = typeof body.id === 'string' ? body.id : '';
        const decision = body.decision;
        const remember = body.remember === true;

        if (!id || !isPermissionDecision(decision)) {
          sendJson(res, 400, { error: 'Expected { id, decision } with allow_once, allow_always, or deny.' });
          return;
        }

        const toolName = agent.permissions.getPendingName(id);
        const resolved = agent.permissions.decide(id, decision);
        if (!resolved) {
          sendJson(res, 404, { error: 'Permission request is no longer pending.' });
          return;
        }

        if (remember && toolName && decision === 'allow_always') {
          agent.permissions.allowAlways(toolName);
          savedPermissions.add(toolName);
          await saveSavedPermissions(permissionsFile, savedPermissions);
        }

        sendJson(res, 200, {
          ok: true,
          savedPermissions: [...savedPermissions].sort(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/permissions/revoke') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const tool = typeof body.tool === 'string' ? body.tool.trim() : '';

        if (tool) {
          savedPermissions.delete(tool);
          agent.permissions.revoke(tool);
        } else {
          for (const name of savedPermissions) {
            agent.permissions.revoke(name);
          }
          savedPermissions.clear();
        }

        await saveSavedPermissions(permissionsFile, savedPermissions);
        sendJson(res, 200, {
          ok: true,
          savedPermissions: [...savedPermissions].sort(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/stop') {
        if (activeRun) {
          activeRun.abort();
          agent.permissions.cancelAll();
          sendJson(res, 200, { ok: true, stopped: true });
        } else {
          sendJson(res, 200, { ok: true, stopped: false });
        }
        return;
      }

      if (method === 'POST' && pathname === '/reset') {
        if (activeRun) {
          activeRun.abort();
          agent.permissions.cancelAll();
          activeRun = null;
        }
        history = [{ role: 'system', content: SYSTEM_PROMPT }];
        agent.permissions.reset();
        for (const toolName of savedPermissions) {
          agent.permissions.allowAlways(toolName);
        }
        totalTokens = 0;
        sendJson(res, 200, {
          ok: true,
          savedPermissions: [...savedPermissions].sort(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/chat') {
        if (activeRun) {
          sendJson(res, 409, { error: 'Another run is already in progress.' });
          return;
        }

        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (!rawPrompt) {
          sendJson(res, 400, { error: 'Prompt must be a non-empty string.' });
          return;
        }

        if (typeof body.model === 'string' && body.model.trim()) {
          currentModel = body.model.trim();
        }
        if (typeof body.think === 'boolean') {
          currentThink = body.think;
        }

        const attachments = Array.isArray(body.attachments)
          ? body.attachments.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
          : [];

        let agentPrompt = rawPrompt;
        if (attachments.length > 0) {
          const blocks: string[] = [];
          for (const relPath of attachments.slice(0, 10)) {
            const result = await agent.tools.execute('read_file', { path: relPath });
            if (result.ok) {
              blocks.push(`<file path="${relPath}">\n${result.output}\n</file>`);
            }
          }
          if (blocks.length > 0) {
            agentPrompt = `${rawPrompt}\n\nAttached workspace context:\n${blocks.join('\n\n')}`;
          }
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders?.();

        const controller = new AbortController();
        activeRun = controller;

        const onClose = () => {
          if (!res.writableEnded && activeRun === controller) {
            controller.abort();
            agent.permissions.cancelAll();
          }
        };
        res.on('close', onClose);

        try {
          for await (const event of agent.run(agentPrompt, {
            signal: controller.signal,
            history,
            model: currentModel,
            think: currentThink,
            onUsage: (usage) => {
              totalTokens = usage.totalTokens;
              sendSse(res, {
                type: 'usage',
                promptTokens: usage.promptTokens,
                evalTokens: usage.evalTokens,
                totalTokens: usage.totalTokens,
              });
            },
          })) {
            // Emit the clean user prompt text (without expanded attachment blocks)
            if (event.type === 'user_message') {
              sendSse(res, { type: 'user_message', text: rawPrompt });
              continue;
            }
            if (event.type === 'done' && controller.signal.aborted) {
              sendSse(res, { type: 'interrupted' });
              sendSse(res, event);
              continue;
            }
            sendSse(res, event);
          }
        } finally {
          res.off('close', onClose);
          if (activeRun === controller) {
            activeRun = null;
          }
          if (!res.writableEnded) {
            res.end();
          }
        }
        return;
      }

      if (method === 'GET' && (await serveStatic(res, uiDir, pathname))) {
        return;
      }

      sendJson(res, 404, { error: 'Not found.' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: message });
      } else {
        sendSse(res, { type: 'error', message });
        sendSse(res, { type: 'done' });
        res.end();
      }
    }
  });

  return server;
}

function start(): void {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const server = createChiefServer({ port });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Chief server listening on http://127.0.0.1:${port}`);
  });
}

const entryPath = process.argv[1];
if (entryPath && pathToFileURL(path.resolve(entryPath)).href === import.meta.url) {
  start();
}
