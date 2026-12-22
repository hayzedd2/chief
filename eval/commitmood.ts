/**
 * CommitMood evaluation harness.
 *
 * Runs the reference CommitMood task against a real Ollama model in a fresh
 * temporary workspace, captures agent/tool/model metrics, and runs `go build`
 * and `go test` on the result. Sampling options can be overridden without
 * changing the production agent, so model settings can be compared fairly.
 *
 * Usage:
 *   npm run eval:commitmood -- --label baseline
 *   npm run eval:commitmood -- --label temp08 --temperature 0.8 --think false
 *   npm run eval:commitmood -- --label model-default --temperature default --trials 2
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { Ollama } from 'ollama';
import type { ChatRequest, ChatResponse } from 'ollama';
import {
  Agent,
  DEFAULT_MODEL,
  MAX_ITERATIONS,
  type AgentOptions,
  type ChatClient,
  type ChatStream,
} from '../src/agent.js';
import type { AgentEvent } from '../src/events.js';

const execFileAsync = promisify(execFile);

export const COMMITMOOD_PROMPT = `Build a small CLI tool called CommitMood using Go.

The tool analyzes a Git repository's commit history and generates a fun coding personality report.

### Features
- Read Git commit history from the current repository.
- Count total commits.
- Categorize commit messages into features, bug fixes, refactoring, documentation, and other.
- Find the most active day of the week.
- Calculate the longest consecutive-day commit streak.
- Generate a fun coding personality based on the commit patterns.
- Display a clean, colorful terminal report.

### Technical requirements
- Use Go.
- Use the git command installed on the system to retrieve commit history.
- Use the standard library wherever possible.
- Keep the implementation simple and modular.
- Handle directories that aren't Git repositories.
- Support an optional \`--limit\` flag to analyze the latest N commits.
- Include a few unit tests for the analysis logic.

### Important
Do not build a web app or GUI.
Do not overengineer the project.
Keep it small and fun.

Inspect the repository, implement the tool, test it, and provide a README with usage examples.

Deliver a working implementation, not just a plan.`;

const TOOL_PERMISSIONS = ['write_file', 'edit_file', 'shell', 'delete_path'];

interface EvalConfig {
  label: string;
  model: string;
  think: boolean;
  /** undefined keeps the agent's request option, 'default' removes it, a number overrides it. */
  temperature?: number | 'default';
  numCtx?: number;
  ollamaOptions: Record<string, unknown>;
  trials: number;
  timeoutMs: number;
  maxIterations: number;
  maxToolCalls: number;
  outDir: string;
}

interface ToolCallRecord {
  index: number;
  name: string;
  path?: string;
  command?: string;
  contentChars?: number;
  contentSha?: string;
  oldChars?: number;
  newChars?: number;
  startedAtMs: number;
  finishedAtMs?: number;
  ok?: boolean;
  exitCode?: number | null;
  outputPreview?: string;
}

interface ModelCallRecord {
  iteration: number;
  promptTokens: number;
  cachedPromptTokens: number | null;
  evalTokens: number;
  totalMs: number;
  evalMs: number;
  promptEvalMs: number;
  loadMs: number;
  contentChars: number;
  thinkingChars: number;
  toolCalls: Array<{ name: string; path?: string; contentChars?: number; contentSha?: string }>;
}

interface CommandResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
}

interface TrialResult {
  label: string;
  trial: number;
  startedAt: string;
  durationMs: number;
  config: {
    model: string;
    think: boolean;
    temperature: number | 'default' | undefined;
    numCtx: number | undefined;
    ollamaOptions: Record<string, unknown>;
    timeoutMs: number;
    maxIterations: number;
    maxToolCalls: number;
  };
  workspace: string;
  sessionLog: string;
  resultPath: string;
  metrics: {
    modelRequests: number;
    completedModelResponses: number;
    assistantDeltas: number;
    assistantTexts: number;
    firstAssistantDeltaMs: number | null;
    firstAssistantTextMs: number | null;
    timeToFirstAnswerMs: number | null;
    toolCalls: number;
    toolCallsByName: Record<string, number>;
    writeFileCalls: number;
    editFileCalls: number;
    shellCalls: number;
    failedToolCalls: number;
    repeatedWritePaths: number;
    identicalRepeatedWrites: number;
    maxConsecutiveIdenticalCalls: number;
    maxPromptTokens: number;
    totalPromptTokens: number;
    totalEvalTokens: number;
    totalModelMs: number;
    stoppedReason: string;
    error: string | null;
    completedWithAnswer: boolean;
  };
  writes: Record<string, { count: number; hashes: string[] }>;
  tools: ToolCallRecord[];
  modelCalls: ModelCallRecord[];
  assistantTexts: Array<{ elapsedMs: number; chars: number; preview: string }>;
  finalAnswer: string;
  verification: {
    goAvailable: boolean;
    files: string[];
    goModPresent: boolean;
    goFiles: number;
    build: CommandResult;
    test: CommandResult;
  };
}

class SamplingClient implements ChatClient {
  requests = 0;

  constructor(
    private readonly inner: ChatClient,
    private readonly config: Pick<EvalConfig, 'temperature' | 'numCtx' | 'ollamaOptions'>,
  ) {}

  chat(request: ChatRequest & { stream: true }): Promise<ChatStream>;
  chat(request: ChatRequest & { stream?: false }): Promise<ChatResponse>;
  chat(request: ChatRequest): Promise<ChatStream | ChatResponse> {
    this.requests += 1;
    const options = { ...(request.options ?? {}) } as Record<string, unknown>;
    if (this.config.temperature === 'default') {
      delete options.temperature;
    } else if (typeof this.config.temperature === 'number') {
      options.temperature = this.config.temperature;
    }
    if (this.config.numCtx !== undefined) options.num_ctx = this.config.numCtx;
    Object.assign(options, this.config.ollamaOptions);
    const next = { ...request, options } as ChatRequest;
    return this.inner.chat(next as ChatRequest & { stream: true }) as Promise<ChatStream | ChatResponse>;
  }
}

function usage(): string {
  return `CommitMood evaluation harness

Options:
  --label <name>            Result folder label (default: baseline)
  --model <name>            Ollama model (default: ${DEFAULT_MODEL})
  --trials <n>              Number of independent runs (default: 1)
  --think <true|false>      Enable model thinking (default: false)
  --temperature <n|default> Override sampling temperature; "default" removes the override
  --num-ctx <n>             Override context window
  --ollama-option k=v       Extra Ollama option (repeatable, e.g. presence_penalty=1.5)
  --presence-penalty <n>    Shorthand for --ollama-option presence_penalty=<n>
  --repeat-penalty <n>      Shorthand for --ollama-option repeat_penalty=<n>
  --top-p <n>               Shorthand for --ollama-option top_p=<n>
  --top-k <n>               Shorthand for --ollama-option top_k=<n>
  --min-p <n>               Shorthand for --ollama-option min_p=<n>
  --timeout-ms <n>          Per-trial time limit (default: 900000)
  --max-iterations <n>      Agent iteration limit (default: ${MAX_ITERATIONS})
  --max-tool-calls <n>      Harness safety limit (default: 100)
  --out-dir <dir>           Results root (default: eval-results)
  --help                    Show this help
`;
}

function parseOptionValue(raw: string): string | number | boolean {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw !== '' && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

function parseArgs(argv: string[]): EvalConfig | 'help' {
  const config: EvalConfig = {
    label: 'baseline',
    model: process.env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL,
    think: false,
    ollamaOptions: {},
    trials: 1,
    timeoutMs: 900_000,
    maxIterations: MAX_ITERATIONS,
    maxToolCalls: 100,
    outDir: 'eval-results',
  };

  const nextValue = (args: string[], index: number, flag: string): [string, number] => {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    return [value, index + 1];
  };

  for (let i = 0; i < argv.length; i += 1) {
    const rawArg = argv[i]!;
    const equals = rawArg.indexOf('=');
    const flag = equals > -1 ? rawArg.slice(0, equals) : rawArg;
    let value = equals > -1 ? rawArg.slice(equals + 1) : undefined;
    const read = (): string => {
      if (value !== undefined) return value;
      const [next, index] = nextValue(argv, i, flag);
      i = index;
      return next;
    };
    const positiveInt = (name: string): number => {
      const parsed = Number(read());
      if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`${name} must be a positive integer`);
      return parsed;
    };

    switch (flag) {
      case '--help':
      case '-h':
        return 'help';
      case '--label':
        config.label = read();
        break;
      case '--model':
        config.model = read();
        break;
      case '--trials':
        config.trials = positiveInt('--trials');
        break;
      case '--think': {
        const raw = read().toLowerCase();
        if (raw !== 'true' && raw !== 'false') throw new Error('--think must be true or false');
        config.think = raw === 'true';
        break;
      }
      case '--temperature': {
        const raw = read();
        if (raw === 'default') {
          config.temperature = 'default';
        } else {
          const parsed = Number(raw);
          if (!Number.isFinite(parsed) || parsed < 0) throw new Error('--temperature must be a non-negative number or "default"');
          config.temperature = parsed;
        }
        break;
      }
      case '--num-ctx':
        config.numCtx = positiveInt('--num-ctx');
        break;
      case '--timeout-ms':
        config.timeoutMs = positiveInt('--timeout-ms');
        break;
      case '--max-iterations':
        config.maxIterations = positiveInt('--max-iterations');
        break;
      case '--max-tool-calls':
        config.maxToolCalls = positiveInt('--max-tool-calls');
        break;
      case '--out-dir':
        config.outDir = read();
        break;
      case '--ollama-option': {
        const raw = read();
        const eq = raw.indexOf('=');
        if (eq < 1) throw new Error('--ollama-option must use key=value');
        config.ollamaOptions[raw.slice(0, eq)] = parseOptionValue(raw.slice(eq + 1));
        break;
      }
      case '--presence-penalty':
        config.ollamaOptions.presence_penalty = Number(read());
        break;
      case '--repeat-penalty':
        config.ollamaOptions.repeat_penalty = Number(read());
        break;
      case '--top-p':
        config.ollamaOptions.top_p = Number(read());
        break;
      case '--top-k':
        config.ollamaOptions.top_k = Number(read());
        break;
      case '--min-p':
        config.ollamaOptions.min_p = Number(read());
        break;
      default:
        throw new Error(`Unknown option: ${rawArg}`);
    }
  }
  return config;
}

function stableStringify(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? String(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableStringify(entryValue)}`);
  return `{${entries.join(',')}}`;
}

function contentSha(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

function parseToolArgs(raw: unknown): Record<string, unknown> | undefined {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function preview(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function parseExitCode(output: string): number | null {
  const match = output.match(/^exit_code:\s*(-?\d+)/m);
  return match ? Number(match[1]) : null;
}

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
}

async function runCommand(command: string, args: string[], cwd: string, timeoutMs = 120_000): Promise<CommandResult> {
  try {
    const result = await execFileAsync(command, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: '1' },
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    return { ok: true, exitCode: 0, timedOut: false, output: preview(output, 8000) };
  } catch (error) {
    const err = error as {
      code?: string | number;
      killed?: boolean;
      signal?: string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    if (err.code === 'ENOENT') {
      return { ok: false, exitCode: null, timedOut: false, output: `${command} is not available` };
    }
    const timedOut = Boolean(err.killed && err.signal === 'SIGTERM');
    const exitCode = typeof err.code === 'number' ? err.code : null;
    const output = `${err.stdout ?? ''}${err.stderr ?? ''}`.trim() || err.message || '';
    return { ok: false, exitCode, timedOut, output: preview(output, 8000) };
  }
}

async function readSessionLog(logPath: string): Promise<ModelCallRecord[]> {
  let raw: string;
  try {
    raw = await readFile(logPath, 'utf8');
  } catch {
    return [];
  }
  const calls: ModelCallRecord[] = [];
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    const entry = JSON.parse(line) as {
      iteration?: number;
      response?: ChatResponse & { prompt_eval_cached_count?: number };
    };
    const response = entry.response;
    if (!response) continue;
    const message = response.message;
    const toolCalls = (message?.tool_calls ?? []).map((call) => {
      const args = parseToolArgs(call.function?.arguments);
      const content = typeof args?.content === 'string' ? args.content : undefined;
      return {
        name: call.function?.name ?? '',
        ...(typeof args?.path === 'string' ? { path: args.path } : {}),
        ...(content !== undefined ? { contentChars: content.length, contentSha: contentSha(content) } : {}),
      };
    });
    calls.push({
      iteration: entry.iteration ?? calls.length,
      promptTokens: response.prompt_eval_count ?? 0,
      cachedPromptTokens: response.prompt_eval_cached_count ?? null,
      evalTokens: response.eval_count ?? 0,
      totalMs: Math.round((response.total_duration ?? 0) / 1_000_000),
      evalMs: Math.round((response.eval_duration ?? 0) / 1_000_000),
      promptEvalMs: Math.round((response.prompt_eval_duration ?? 0) / 1_000_000),
      loadMs: Math.round((response.load_duration ?? 0) / 1_000_000),
      contentChars: (message?.content ?? '').length,
      thinkingChars: (message?.thinking ?? '').length,
      toolCalls,
    });
  }
  return calls;
}

async function runTrial(config: EvalConfig, trial: number, runRoot: string): Promise<TrialResult> {
  const trialRoot = path.join(runRoot, `trial-${trial}`);
  const workspaceRoot = path.join(trialRoot, 'workspace');
  const logsRoot = path.join(trialRoot, 'logs');
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(logsRoot, { recursive: true });

  const sampling = new SamplingClient(new Ollama(), config);
  const agentOptions: AgentOptions = {
    model: config.model,
    projectRoot: workspaceRoot,
    logDir: logsRoot,
    think: config.think,
    maxIterations: config.maxIterations,
    client: sampling,
  };
  const agent = new Agent(agentOptions);
  for (const name of new Set([...TOOL_PERMISSIONS, ...agent.tools.names()])) {
    agent.permissions.allowAlways(name);
  }

  const startedAtDate = new Date();
  const started = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  let toolLimitReached = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, config.timeoutMs);
  timeout.unref?.();

  const tools: ToolCallRecord[] = [];
  const pendingTools = new Map<string, ToolCallRecord>();
  const assistantTexts: Array<{ elapsedMs: number; chars: number; preview: string }> = [];
  const toolCallsByName: Record<string, number> = {};
  const writes: Record<string, { count: number; hashes: string[] }> = {};
  const writeContentSeen = new Map<string, number>();
  const signatureSeen = new Map<string, number>();
  let lastSignature: string | null = null;
  let consecutiveIdentical = 0;
  let maxConsecutiveIdentical = 0;
  let firstAssistantDeltaMs: number | null = null;
  let firstAssistantTextMs: number | null = null;
  let modelRequests = 0;
  let assistantDeltas = 0;
  let writeFileCalls = 0;
  let editFileCalls = 0;
  let shellCalls = 0;
  let failedToolCalls = 0;
  let repeatedWritePaths = 0;
  let identicalRepeatedWrites = 0;
  let finalAnswer = '';
  let errorMessage: string | null = null;
  let totalPromptTokens = 0;
  let totalEvalTokens = 0;

  try {
    for await (const event of agent.run(COMMITMOOD_PROMPT, {
      signal: controller.signal,
      onUsage: (usage) => {
        totalPromptTokens += usage.promptTokens;
        totalEvalTokens += usage.evalTokens;
      },
    })) {
      const elapsedMs = Date.now() - started;
      if (event.type === 'assistant_delta') {
        assistantDeltas += 1;
        if (firstAssistantDeltaMs === null && event.text.trim() !== '') firstAssistantDeltaMs = elapsedMs;
      } else if (event.type === 'assistant_text') {
        if (firstAssistantTextMs === null && event.text.trim() !== '') firstAssistantTextMs = elapsedMs;
        assistantTexts.push({
          elapsedMs,
          chars: event.text.length,
          preview: preview(event.text, 400),
        });
        if (event.text.trim() !== '') finalAnswer = event.text;
      } else if (event.type === 'tool_start') {
        const args = parseToolArgs(event.args);
        const name = event.name;
        const filePath = typeof args?.path === 'string' ? args.path : undefined;
        const command = typeof args?.command === 'string' ? args.command : undefined;
        const content = typeof args?.content === 'string' ? args.content : undefined;
        const oldText = typeof args?.old === 'string' ? args.old : undefined;
        const newText = typeof args?.new === 'string' ? args.new : undefined;
        const record: ToolCallRecord = {
          index: tools.length + 1,
          name,
          ...(filePath !== undefined ? { path: filePath } : {}),
          ...(command !== undefined ? { command } : {}),
          ...(content !== undefined ? { contentChars: content.length, contentSha: contentSha(content) } : {}),
          ...(oldText !== undefined ? { oldChars: oldText.length } : {}),
          ...(newText !== undefined ? { newChars: newText.length } : {}),
          startedAtMs: elapsedMs,
        };
        tools.push(record);
        pendingTools.set(event.id, record);
        toolCallsByName[name] = (toolCallsByName[name] ?? 0) + 1;

        const signature = `${name}\u0000${stableStringify(args ?? event.args)}`;
        const seen = (signatureSeen.get(signature) ?? 0) + 1;
        signatureSeen.set(signature, seen);
        if (signature === lastSignature) {
          consecutiveIdentical += 1;
        } else {
          lastSignature = signature;
          consecutiveIdentical = 1;
        }
        maxConsecutiveIdentical = Math.max(maxConsecutiveIdentical, consecutiveIdentical);

        if (name === 'write_file') {
          writeFileCalls += 1;
          if (filePath !== undefined && content !== undefined) {
            const entry = writes[filePath] ?? { count: 0, hashes: [] };
            if (entry.count > 0) repeatedWritePaths += 1;
            const sha = contentSha(content);
            entry.count += 1;
            entry.hashes.push(sha);
            writes[filePath] = entry;
            const key = `${filePath}\u0000${sha}`;
            const repeats = writeContentSeen.get(key) ?? 0;
            if (repeats > 0) identicalRepeatedWrites += 1;
            writeContentSeen.set(key, repeats + 1);
          }
        } else if (name === 'edit_file') {
          editFileCalls += 1;
        } else if (name === 'shell') {
          shellCalls += 1;
        }

        if (tools.length > config.maxToolCalls && !toolLimitReached) {
          toolLimitReached = true;
          controller.abort();
        }
      } else if (event.type === 'tool_result') {
        const record = pendingTools.get(event.id);
        if (record) {
          record.finishedAtMs = elapsedMs;
          record.ok = event.ok;
          if (!event.ok) failedToolCalls += 1;
          const exitCode = parseExitCode(event.output);
          if (exitCode !== null) record.exitCode = exitCode;
          record.outputPreview = preview(event.output, 600);
          pendingTools.delete(event.id);
        }
      } else if (event.type === 'permission_request') {
        agent.permissions.decide(event.id, 'allow_always');
      } else if (event.type === 'error') {
        errorMessage = event.message;
      } else if (event.type === 'done') {
        break;
      }
    }
  } catch (error) {
    errorMessage = `Harness error: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    clearTimeout(timeout);
  }

  const durationMs = Date.now() - started;
  const modelCalls = await readSessionLog(agent.sessionLogPath);
  // A timed-out request may not have produced a session log entry.
  modelRequests = sampling.requests;

  let stoppedReason = 'completed';
  if (timedOut) stoppedReason = 'timeout';
  else if (toolLimitReached) stoppedReason = 'tool_limit';
  else if (errorMessage) {
    if (errorMessage.includes('Loop detected')) stoppedReason = 'loop_detected';
    else if (errorMessage.includes('iterations without a final answer')) stoppedReason = 'max_iterations';
    else if (errorMessage.includes('Ollama request failed')) stoppedReason = 'ollama_error';
    else stoppedReason = 'error';
  }

  const files = await listFiles(workspaceRoot);
  const goAvailable = (await runCommand('go', ['version'], workspaceRoot, 10_000)).ok;
  const build = goAvailable
    ? await runCommand('go', ['build', './...'], workspaceRoot)
    : { ok: false, exitCode: null, timedOut: false, output: 'go is not available' };
  const test = goAvailable
    ? await runCommand('go', ['test', './...'], workspaceRoot)
    : { ok: false, exitCode: null, timedOut: false, output: 'go is not available' };

  const resultPath = path.join(trialRoot, 'result.json');
  const result: TrialResult = {
    label: config.label,
    trial,
    startedAt: startedAtDate.toISOString(),
    durationMs,
    config: {
      model: config.model,
      think: config.think,
      temperature: config.temperature,
      numCtx: config.numCtx,
      ollamaOptions: config.ollamaOptions,
      timeoutMs: config.timeoutMs,
      maxIterations: config.maxIterations,
      maxToolCalls: config.maxToolCalls,
    },
    workspace: workspaceRoot,
    sessionLog: agent.sessionLogPath,
    resultPath,
    metrics: {
      modelRequests,
      completedModelResponses: modelCalls.length,
      assistantDeltas,
      assistantTexts: assistantTexts.length,
      firstAssistantDeltaMs,
      firstAssistantTextMs,
      timeToFirstAnswerMs: firstAssistantDeltaMs ?? firstAssistantTextMs,
      toolCalls: tools.length,
      toolCallsByName,
      writeFileCalls,
      editFileCalls,
      shellCalls,
      failedToolCalls,
      repeatedWritePaths,
      identicalRepeatedWrites,
      maxConsecutiveIdenticalCalls: maxConsecutiveIdentical,
      maxPromptTokens: modelCalls.reduce((max, call) => Math.max(max, call.promptTokens), 0),
      totalPromptTokens,
      totalEvalTokens,
      totalModelMs: modelCalls.reduce((sum, call) => sum + call.totalMs, 0),
      stoppedReason,
      error: errorMessage,
      completedWithAnswer: stoppedReason === 'completed' && finalAnswer.trim() !== '',
    },
    writes,
    tools,
    modelCalls,
    assistantTexts,
    finalAnswer: preview(finalAnswer, 4000),
    verification: {
      goAvailable,
      files,
      goModPresent: files.includes('go.mod'),
      goFiles: files.filter((file) => file.endsWith('.go')).length,
      build,
      test,
    },
  };
  await writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}

function formatResult(result: TrialResult): string {
  const m = result.metrics;
  const firstAnswer = m.timeToFirstAnswerMs === null ? 'n/a' : `${(m.timeToFirstAnswerMs / 1000).toFixed(1)}s`;
  const duration = `${(result.durationMs / 1000).toFixed(1)}s`;
  const writes = Object.entries(result.writes)
    .map(([file, info]) => `${file}×${info.count}`)
    .join(', ') || '(none)';
  const lines = [
    `[${result.label} trial ${result.trial}] duration=${duration} firstAnswer=${firstAnswer} ` +
      `modelCalls=${m.modelRequests} toolCalls=${m.toolCalls} writes=${m.writeFileCalls} ` +
      `edits=${m.editFileCalls} shells=${m.shellCalls} repeatedWrites=${m.repeatedWritePaths} ` +
      `identicalWrites=${m.identicalRepeatedWrites}`,
    `  stopped=${m.stoppedReason} error=${m.error ?? '-'} answer=${m.completedWithAnswer} ` +
      `maxPromptTokens=${m.maxPromptTokens} build=${result.verification.build.ok ? 'ok' : 'fail'} ` +
      `tests=${result.verification.test.ok ? 'ok' : 'fail'}`,
    `  files=${result.verification.files.length} goFiles=${result.verification.goFiles} writes: ${writes}`,
    `  result=${result.resultPath}`,
  ];
  return lines.join('\n');
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === 'help') {
    process.stdout.write(usage());
    return;
  }
  const config = parsed;
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const runRoot = path.resolve(config.outDir, `${timestamp}-${config.label}`);
  await mkdir(runRoot, { recursive: true });

  const results: TrialResult[] = [];
  for (let trial = 1; trial <= config.trials; trial += 1) {
    console.log(
      `\n=== ${config.label} trial ${trial}/${config.trials} model=${config.model} ` +
        `think=${config.think} temperature=${config.temperature ?? '(agent default)'} ` +
        `numCtx=${config.numCtx ?? '(agent default)'} options=${JSON.stringify(config.ollamaOptions)} ===`,
    );
    const result = await runTrial(config, trial, runRoot);
    results.push(result);
    console.log(formatResult(result));
  }

  const summaryPath = path.join(runRoot, 'summary.json');
  await writeFile(
    summaryPath,
    `${JSON.stringify(
      {
        config,
        runRoot,
        summary: results.map((result) => ({
          trial: result.trial,
          durationMs: result.durationMs,
          metrics: result.metrics,
          verification: {
            buildOk: result.verification.build.ok,
            testOk: result.verification.test.ok,
            goModPresent: result.verification.goModPresent,
            goFiles: result.verification.goFiles,
          },
          resultPath: result.resultPath,
        })),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  console.log(`\nSummary: ${summaryPath}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
