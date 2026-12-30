#!/usr/bin/env node
import { createInterface, type Interface } from 'node:readline/promises';
import { Agent } from './agent.js';
import type { AgentEvent, PermissionDecision } from './events.js';
import { createMcpManager } from './mcp.js';
import { defaultProjectRoot, validateProjectRootSync } from './project.js';

const HELP = `Chief — a very small local coding agent

Usage:
  chief [--project <folder>] [--mcp-config <file>] "your prompt"   Run one prompt and exit
  chief [--project <folder>] [--mcp-config <file>]                 Start an interactive session
  chief --help                                                     Show this help

Environment:
  OLLAMA_MODEL       Model name (default: qwen3.5:4b)
  CHIEF_THINK        Set to 1/true/on to enable model thinking (default: off)
  CHIEF_MCP_CONFIG   Path to an MCP servers JSON config (optional; otherwise
                     ~/.chief/mcp.json, .mcp.json, and .chief/mcp.json load)

Files: the agent works in the selected project folder (default: current directory).
Permissions: answer y (once), a (always for this tool), or n (deny).
`;

function clip(text: string, max: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length > max ? `${singleLine.slice(0, max - 1)}…` : singleLine;
}

function formatArgs(args: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(args);
  } catch {
    text = String(args);
  }
  return clip(text ?? String(args), 140);
}

async function askPermission(
  rl: Interface,
  event: Extract<AgentEvent, { type: 'permission_request' }>,
): Promise<PermissionDecision> {
  console.log(`\nPermission required: ${event.name}`);
  console.log(event.preview);
  while (true) {
    let answer: string;
    try {
      answer = (await rl.question('Allow? [y]es once / [a]lways / [n]o: ')).trim().toLowerCase();
    } catch {
      return 'deny';
    }
    if (answer === 'y' || answer === 'yes') return 'allow_once';
    if (answer === 'a' || answer === 'always') return 'allow_always';
    if (answer === 'n' || answer === 'no') return 'deny';
    console.log('Please answer y, a, or n.');
  }
}

/** Print one agent event and resolve permission prompts through the CLI. */
async function renderEvent(agent: Agent, rl: Interface, event: AgentEvent): Promise<void> {
  switch (event.type) {
    case 'user_message':
      console.log(`\nYou: ${event.text}`);
      break;
    case 'assistant_text':
      console.log(`\nChief: ${event.text}`);
      break;
    case 'question':
      console.log(`\nQuestion: ${event.question}`);
      for (const [index, option] of event.options.entries()) {
        console.log(`  ${index + 1}. ${option}`);
      }
      break;
    case 'plan':
      console.log('\nPlan:');
      for (const step of event.steps) {
        const mark =
          step.status === 'completed' ? '✓' : step.status === 'in_progress' ? '→' : ' ';
        console.log(`  [${mark}] ${step.step}`);
      }
      break;
    case 'tool_start':
      console.log(`  → ${event.name} ${formatArgs(event.args)}`);
      break;
    case 'permission_request': {
      const decision = await askPermission(rl, event);
      if (!agent.permissions.decide(event.id, decision)) {
        console.error('Permission request expired; denying.');
      }
      break;
    }
    case 'tool_result': {
      const marker = event.ok ? '✓' : '✗';
      console.log(`    ${marker} ${clip(event.output, 300)}`);
      break;
    }
    case 'compacted':
      console.log('\n--- Compacted ---');
      break;
    case 'usage':
    case 'thinking':
    case 'thinking_delta':
      break;
    case 'error':
      console.error(`\nError: ${event.message}`);
      break;
    case 'done':
      break;
  }
}

async function runPrompt(agent: Agent, rl: Interface, prompt: string): Promise<boolean> {
  let hadError = false;
  for await (const event of agent.run(prompt)) {
    if (event.type === 'error') hadError = true;
    await renderEvent(agent, rl, event);
  }
  return hadError;
}

function extractProjectArg(args: string[]): {
  projectRoot?: string;
  mcpConfigPath?: string;
  rest: string[];
} {
  const rest: string[] = [];
  let projectRoot: string | undefined;
  let mcpConfigPath: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--project' || arg === '-p') {
      projectRoot = args[index + 1];
      index += 1;
    } else if (arg.startsWith('--project=')) {
      projectRoot = arg.slice('--project='.length);
    } else if (arg === '--mcp-config') {
      mcpConfigPath = args[index + 1];
      index += 1;
    } else if (arg.startsWith('--mcp-config=')) {
      mcpConfigPath = arg.slice('--mcp-config='.length);
    } else {
      rest.push(arg);
    }
  }
  return { projectRoot, mcpConfigPath, rest };
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
    console.log(HELP);
    return;
  }

  const { projectRoot, mcpConfigPath, rest } = extractProjectArg(rawArgs);
  const oneShotPrompt = rest.join(' ').trim();
  const project = validateProjectRootSync(projectRoot || defaultProjectRoot());
  const mcp = await createMcpManager({
    projectRoot: project.root,
    ...(mcpConfigPath ? { configPath: mcpConfigPath } : {}),
    onWarning: (message) => console.error(`[mcp] ${message}`),
  });
  const agent = new Agent({
    projectRoot: project.root,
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
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  try {
    if (oneShotPrompt) {
      const hadError = await runPrompt(agent, rl, oneShotPrompt);
      if (hadError) process.exitCode = 1;
      return;
    }

    console.log(`Chief interactive session (model: ${agent.model})`);
    for (const status of mcp.getStatuses()) {
      if (status.connected) {
        console.log(`MCP: ${status.name} connected (${status.tools} tools)`);
      }
    }
    console.log('Type a prompt, or /exit to quit.');
    while (true) {
      let input: string;
      try {
        input = (await rl.question('\nYou> ')).trim();
      } catch {
        break;
      }
      if (input === '') continue;
      if (input === '/exit' || input === '/quit') break;
      await runPrompt(agent, rl, input);
    }
  } finally {
    rl.close();
    await mcp.close();
  }
}

main().catch((error: unknown) => {
  console.error(`Fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
