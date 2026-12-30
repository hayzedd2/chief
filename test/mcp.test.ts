import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createMcpManager,
  loadMcpConfig,
  McpManager,
  mcpToolName,
  parseMcpConfig,
  promptMatchesMcpKeywords,
  type McpConfig,
} from '../src/mcp.js';

const fixturePath = fileURLToPath(
  new URL('./fixtures/mcp-test-server.mjs', import.meta.url),
);

let root: string;
let home: string;
let project: string;
const managers: McpManager[] = [];

function fixtureConfig(overrides: Record<string, unknown> = {}): McpConfig {
  return {
    mcpServers: {
      test: {
        transport: 'stdio',
        command: process.execPath,
        args: [fixturePath],
        ...overrides,
      },
    },
  };
}

async function connectFixture(overrides: Record<string, unknown> = {}) {
  const manager = await createMcpManager({
    projectRoot: project,
    config: fixtureConfig(overrides),
  });
  managers.push(manager);
  return manager;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-mcp-'));
  home = path.join(root, 'home');
  project = path.join(root, 'project');
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
});

afterEach(async () => {
  while (managers.length > 0) {
    await managers.pop()!.close();
  }
  await rm(root, { recursive: true, force: true });
});

describe('MCP config parsing', () => {
  it('parses stdio, HTTP, SSE, and disabled server entries', () => {
    const parsed = parseMcpConfig({
      mcpServers: {
        docket: {
          description: 'Application tracking.',
          command: ' node ',
          args: ['server.js'],
          env: { DOCKET_DB_PATH: '/tmp/docket.db', DOCKET_TZ: 'Africa/Lagos' },
          cwd: '/tmp/docket',
          timeoutMs: 1234,
        },
        remote: {
          type: 'http',
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer token' },
        },
        legacy: {
          transport: 'sse',
          url: 'http://127.0.0.1:9000/sse',
        },
        off: {
          command: 'node',
          enabled: false,
        },
      },
    });
    expect(parsed.mcpServers.docket).toEqual({
      transport: 'stdio',
      description: 'Application tracking.',
      command: 'node',
      args: ['server.js'],
      env: { DOCKET_DB_PATH: '/tmp/docket.db', DOCKET_TZ: 'Africa/Lagos' },
      cwd: '/tmp/docket',
      timeoutMs: 1234,
      enabled: true,
    });
    expect(parsed.mcpServers.remote).toEqual({
      transport: 'http',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer token' },
      enabled: true,
    });
    expect(parsed.mcpServers.legacy).toEqual({
      transport: 'sse',
      url: 'http://127.0.0.1:9000/sse',
      enabled: true,
    });
    expect(parsed.mcpServers.off).toMatchObject({ enabled: false });
  });

  it('rejects malformed configs with clear errors', () => {
    expect(() => parseMcpConfig(null)).toThrow('Expected a JSON object.');
    expect(() => parseMcpConfig({})).toThrow('Expected an object with an "mcpServers" map.');
    expect(() => parseMcpConfig({ mcpServers: { broken: {} } })).toThrow(
      'needs either "command" (stdio) or "url" (http/sse)',
    );
    expect(() =>
      parseMcpConfig({ mcpServers: { bad: { command: 'node', args: [1] } } }),
    ).toThrow('args must be an array of strings');
    expect(() =>
      parseMcpConfig({ mcpServers: { bad: { command: 'node', type: 'http' } } }),
    ).toThrow('transport must be stdio');
    expect(() =>
      parseMcpConfig({ mcpServers: { bad: { url: 'ftp://example.com' } } }),
    ).toThrow('url must use http or https');
    expect(() =>
      parseMcpConfig({ mcpServers: { bad: { url: 'https://example.com', type: 'grpc' } } }),
    ).toThrow('unsupported transport');
  });

  it('loads global then project configs with overrides and supports an explicit path', async () => {
    await mkdir(path.join(home, '.chief'), { recursive: true });
    await writeFile(
      path.join(home, '.chief', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          shared: { command: 'global-command' },
          globalOnly: { command: 'global-only' },
        },
      }),
    );
    await writeFile(
      path.join(project, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          shared: { command: 'project-command', args: ['--project'] },
        },
      }),
    );
    await mkdir(path.join(project, '.chief'), { recursive: true });
    await writeFile(
      path.join(project, '.chief', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          local: { url: 'http://127.0.0.1:7000/mcp' },
        },
      }),
    );

    const merged = loadMcpConfig(project, { env: {}, homeDir: home });
    expect(merged.sources).toEqual([
      path.join(home, '.chief', 'mcp.json'),
      path.join(project, '.mcp.json'),
      path.join(project, '.chief', 'mcp.json'),
    ]);
    expect(merged.config.mcpServers.shared).toMatchObject({
      transport: 'stdio',
      command: 'project-command',
      args: ['--project'],
    });
    expect(merged.config.mcpServers.globalOnly).toMatchObject({
      command: 'global-only',
    });
    expect(merged.config.mcpServers.local).toMatchObject({
      transport: 'http',
      url: 'http://127.0.0.1:7000/mcp',
    });

    const explicitPath = path.join(project, '.mcp.json');
    const explicit = loadMcpConfig(project, {
      env: { CHIEF_MCP_CONFIG: explicitPath },
      homeDir: home,
    });
    expect(explicit.sources).toEqual([explicitPath]);
    expect(explicit.config.mcpServers).toHaveProperty('shared');
    expect(explicit.config.mcpServers).not.toHaveProperty('globalOnly');
    expect(() =>
      loadMcpConfig(project, {
        env: { CHIEF_MCP_CONFIG: path.join(project, 'missing.json') },
        homeDir: home,
      }),
    ).toThrow('MCP config not found');
  });

  it('reports bad JSON with the config path', async () => {
    const badPath = path.join(project, '.mcp.json');
    await writeFile(badPath, '{ nope');
    expect(() => loadMcpConfig(project, { env: {}, homeDir: home })).toThrow(
      `Could not parse MCP config at ${badPath}`,
    );
  });

  it('turns config load failures into manager warnings without throwing', async () => {
    const warnings: string[] = [];
    const manager = await createMcpManager({
      projectRoot: project,
      configPath: path.join(project, 'missing.json'),
      onWarning: (message) => warnings.push(message),
    });
    managers.push(manager);
    expect(manager.listTools()).toEqual([]);
    expect(manager.getStatuses()).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('MCP config not found');
    expect(manager.getWarnings()).toEqual(warnings);
  });
});

describe('MCP tool names', () => {
  it('namespaces and sanitizes names, truncates long ones deterministically', () => {
    expect(mcpToolName('docket', 'next_deadlines')).toBe('docket__next_deadlines');
    expect(mcpToolName('My Server!', 'some tool')).toBe('My_Server__some_tool');
    const long = mcpToolName(
      'a-very-long-mcp-server-name-that-goes-on-and-on',
      'an-extremely-long-tool-name-that-also-goes-on-and-on',
    );
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toBe(
      mcpToolName(
        'a-very-long-mcp-server-name-that-goes-on-and-on',
        'an-extremely-long-tool-name-that-also-goes-on-and-on',
      ),
    );
  });
});

describe('McpManager', () => {
  it('connects to a stdio server, lists tools, and preserves MCP schemas', async () => {
    const manager = await connectFixture();
    expect(manager.getWarnings()).toEqual([]);
    expect(manager.getStatuses()).toEqual([
      { name: 'test', transport: 'stdio', connected: true, tools: 3 },
    ]);
    const tools = manager.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      'test__echo',
      'test__set_value',
      'test__fail',
    ]);
    const echo = tools[0]!;
    expect(echo.description).toContain('Echo text back.');
    expect(echo.description).toContain('[MCP server: test]');
    expect(echo.jsonSchema).toMatchObject({
      type: 'object',
      properties: {
        text: { type: 'string' },
        loud: { type: 'boolean' },
      },
      required: ['text'],
      additionalProperties: false,
    });
    expect(echo.needsPermission({ text: 'hi' })).toBe(false);
    expect(tools[1]!.needsPermission({ value: 'x' })).toBe(true);
    expect(manager.listProtectedToolNames()).toEqual(['test__set_value']);
    expect(echo.preview({ text: 'hi' })).toContain('MCP server "test" tool "echo"');
  });

  it('includes server descriptions and derived keywords in tool metadata and statuses', async () => {
    const manager = await connectFixture({ description: 'Test integration only.' });
    expect(manager.getStatuses()).toEqual([
      expect.objectContaining({
        name: 'test',
        description: 'Test integration only.',
        transport: 'stdio',
        connected: true,
        tools: 3,
      }),
    ]);
    expect(manager.getStatuses()[0]!.keywords).toEqual(
      expect.arrayContaining(['test', 'integration', 'echo']),
    );
    expect(manager.listTools()[0]!.description).toContain(
      '[MCP server: test — Test integration only.]',
    );
  });

  it('matches prompt keywords with plural normalization and phrases', () => {
    expect(promptMatchesMcpKeywords('What are my deadlines?', ['deadline'])).toBe(true);
    expect(promptMatchesMcpKeywords('Show my job applications', ['application'])).toBe(true);
    expect(promptMatchesMcpKeywords('Check opportunities', ['opportunity'])).toBe(true);
    expect(promptMatchesMcpKeywords('Use my Docket profile', ['my docket'])).toBe(true);
    expect(promptMatchesMcpKeywords('Fix the event listener bug', ['deadline', 'profile'])).toBe(
      false,
    );
    expect(promptMatchesMcpKeywords('ask me questions about myself', ['docket', 'profile'])).toBe(
      false,
    );
  });

  it('uses explicitly configured keywords instead of deriving them', async () => {
    const manager = await connectFixture({
      description: 'Test integration only.',
      keywords: ['Echo'],
    });
    expect(manager.getStatuses()[0]!.keywords).toEqual(['echo']);
  });

  it('calls MCP tools and maps results and errors to tool outcomes', async () => {
    const manager = await connectFixture();
    const byName = new Map(manager.listTools().map((tool) => [tool.name, tool]));
    await expect(
      byName.get('test__echo')!.run({ text: 'hello', loud: true }, {}),
    ).resolves.toEqual({ ok: true, output: 'HELLO' });
    await expect(
      byName.get('test__set_value')!.run({ value: 'saved' }, {}),
    ).resolves.toEqual({ ok: true, output: '{"stored":"saved"}' });
    await expect(byName.get('test__fail')!.run({}, {})).resolves.toEqual({
      ok: false,
      output: '{"error":"test failure"}',
    });
  });

  it('skips disabled servers and reports connection failures without throwing', async () => {
    const warnings: string[] = [];
    const manager = await createMcpManager({
      projectRoot: project,
      config: {
        mcpServers: {
          broken: {
            transport: 'stdio',
            command: path.join(root, 'does-not-exist'),
          },
          off: {
            transport: 'stdio',
            command: process.execPath,
            args: [fixturePath],
            enabled: false,
          },
        },
      },
      onWarning: (message) => warnings.push(message),
    });
    managers.push(manager);
    expect(manager.listTools()).toEqual([]);
    expect(manager.getStatuses()).toEqual([
      expect.objectContaining({ name: 'broken', connected: false, tools: 0 }),
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('MCP server "broken" failed to connect');
  });

  it('closes connections and clears tools', async () => {
    const manager = await connectFixture();
    expect(manager.listTools()).toHaveLength(3);
    await manager.close();
    expect(manager.listTools()).toEqual([]);
    expect(manager.getStatuses()[0]).toMatchObject({ connected: false });
    await manager.close();
  });
});
