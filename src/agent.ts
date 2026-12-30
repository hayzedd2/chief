import { appendFileSync, mkdirSync } from 'node:fs';
import * as path from 'node:path';
import { ToolLoopAgent, experimental_createSteering, isStepCount, type ModelMessage } from 'ai';
import type {
  AgentEvent,
  PermissionDecisionEvent,
  PlanEvent,
  PlanStep,
  QuestionEvent,
  UiEvent,
} from './events.js';
import type { StepEntries, StoredMessage } from './db.js';
import { PermissionManager } from './permissions.js';
import { repairInterruptedSession, type SessionDatabase } from './sessions.js';
import { defaultProjectRoot } from './project.js';
import type { ShellManager } from './shells.js';
import { logModelRequest, type DebugLog } from './debug.js';
import {
  attachStreamDebugMeta,
  type StreamDebugMeta,
} from './streamDebug.js';
import { estimateTokens, explicitlyWithoutTools, pruneStepMessages } from './context.js';
import { buildSystemPrompt } from './system.js';
import { discoverGitBranch, readProjectContext } from './projectContext.js';
import { discoverVerificationCommands } from './verification.js';
import { discoverSkills, skillDirectories } from './skills.js';
import { createApproval, parseApprovalEnv, type ApprovalConfig } from './approval.js';
import { createEventBus, type EventBus } from './extensions.js';
import { toAiTools, DENIED_MESSAGE, type RecordedOutcome, type ToolRunRuntime } from './agentTools.js';
import {
  createLanguageModel,
  DEFAULT_MODEL,
  KEEP_ALIVE,
  NUM_CTX,
  TEMPERATURE,
  type ChatClient,
} from './model.js';
import { storedMessagesToModelMessages } from './messageStore.js';
import { createToolRegistry, type ToolDef, type ToolRegistry } from './tools.js';
import { promptMatchesMcpKeywords } from './mcp.js';

export { buildSystemPrompt, type PromptContext } from './system.js';
export {
  DEFAULT_MODEL,
  KEEP_ALIVE,
  NUM_CTX,
  TEMPERATURE,
  TITLE_TEMPERATURE,
  type ChatClient,
  type ChatStream,
} from './model.js';
export { DENIED_MESSAGE };

export const MAX_ITERATIONS = 50;
/** Maximum consecutive automatic nudges when the model stops on narration only. */
export const MAX_INCOMPLETE_CONTINUATIONS = 3;
export const INCOMPLETE_CONTINUATION_PROMPT =
  'You stopped mid-task after announcing what you would do next, without calling a tool. Continue now by calling the needed tool(s), or give a complete final answer if the task is truly finished. Do not stop on a narration or a trailing colon again.';

/**
 * Detect a text-only assistant response that announces an intended next
 * action (e.g. "Let me read the file:") instead of completing it. Small local
 * models sometimes end their turn on such narration with finish_reason=stop.
 */
export function looksLikeIncompleteNarration(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 240 || trimmed.includes('\n')) return false;
  if (trimmed.endsWith(':')) return true;
  if (trimmed.endsWith('...') || trimmed.endsWith('…')) return true;
  if (/[.!?]\s/.test(trimmed)) return false;
  return /^(?:now\s+)?(?:let me(?!\s+know\b)|i(?:'ll| will| need to| am going to|'m going to)|next,?\s+(?:let me|i(?:'ll| will)))\b[^\n]*[.!]$/i.test(
    trimmed,
  );
}

export function sharedModelOptions(temperature = TEMPERATURE) {
  return { num_ctx: NUM_CTX, temperature };
}

export interface UsageInfo {
  promptTokens: number;
  evalTokens: number;
  totalTokens: number;
  durationMs?: number;
  tokensPerSecond?: number;
}

export interface SessionRunContext {
  db: SessionDatabase;
  sessionId: string;
}

export interface RunOptions {
  debug?: DebugLog;
  signal?: AbortSignal;
  history?: Array<{
    role: string;
    content: string;
    tool_calls?: Array<{ id?: string; function: { name: string; arguments: Record<string, unknown> } }>;
    tool_name?: string;
  }>;
  model?: string;
  think?: boolean;
  onUsage?: (usage: UsageInfo) => void;
  /** Yield usage events into the agent stream (used by the web SSE surface). */
  yieldUsage?: boolean;
  onThinking?: (thinking: string) => void;
  /** Persist messages and events for this session, and resume from its history. */
  session?: SessionRunContext;
  /** Text emitted for the user_message event when it differs from the model prompt. */
  displayPrompt?: string;
}

export interface AgentOptions {
  model?: string;
  projectRoot?: string;
  permissions?: PermissionManager;
  /** Inject a custom Ollama-compatible client (tests and custom transports). */
  client?: ChatClient;
  think?: boolean;
  logDir?: string;
  maxIterations?: number;
  shells?: ShellManager;
  approval?: ApprovalConfig;
  events?: EventBus;
  /** Additional tools (for example MCP tools) registered for this agent. */
  extraTools?: readonly ToolDef[];
  /** Connected MCP servers, used to describe their domains in the system prompt. */
  mcpServers?: readonly { name: string; description?: string; keywords?: readonly string[] }[];
}

/** CHIEF_THINK is off unless explicitly set to a truthy value. */
export function readThinkFlag(value: string | undefined): boolean {
  if (!value) return false;
  return ['1', 'true', 'on', 'yes'].includes(value.trim().toLowerCase());
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stableStringify(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableStringify(entryValue)}`);
  return `{${entries.join(',')}}`;
}

function toolSignature(name: string, args: unknown): string {
  return `${name}\u0000${stableStringify(args)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

class EventQueue<T> {
  private readonly values: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(value: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value, done: false });
    else this.values.push(value);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()!({ value: undefined as never, done: true });
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    while (true) {
      if (this.values.length > 0) {
        yield this.values.shift()!;
        continue;
      }
      if (this.closed) return;
      const next = await new Promise<IteratorResult<T>>((resolve) => {
        this.waiters.push(resolve);
      });
      if (next.done) return;
      yield next.value;
    }
  }
}

interface OllamaProviderMetadata {
  totalDurationNs?: number;
  evalDurationNs?: number;
  promptEvalDurationNs?: number;
  loadDurationNs?: number;
  promptEvalCachedCount?: number;
  finalOnly?: boolean;
  streamDebug?: StreamDebugMeta;
}

function ollamaMetadata(metadata: unknown): OllamaProviderMetadata {
  if (!isRecord(metadata)) return {};
  const ollama = metadata.ollama;
  return isRecord(ollama) ? (ollama as OllamaProviderMetadata) : {};
}

export class Agent {
  readonly model: string;
  readonly projectRoot: string;
  readonly tools: ToolRegistry;
  readonly permissions: PermissionManager;
  readonly think: boolean;
  readonly maxIterations: number;
  readonly sessionLogPath: string;
  readonly skills: ReturnType<typeof discoverSkills>;
  readonly approval: ApprovalConfig;
  readonly events: EventBus;
  readonly mcpServers: readonly {
    name: string;
    description?: string;
    keywords?: readonly string[];
  }[];

  private readonly client?: ChatClient;

  constructor(options: AgentOptions = {}) {
    this.model =
      options.model?.trim() || process.env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL;
    this.think = options.think ?? readThinkFlag(process.env.CHIEF_THINK);
    this.maxIterations = Math.max(1, Math.floor(options.maxIterations ?? MAX_ITERATIONS));
    this.projectRoot = path.resolve(options.projectRoot ?? defaultProjectRoot());
    this.skills = discoverSkills(skillDirectories(this.projectRoot));
    this.tools = createToolRegistry(this.projectRoot, {
      ...(options.shells ? { shells: options.shells } : {}),
      skills: this.skills,
    });
    for (const tool of options.extraTools ?? []) {
      this.tools.register(tool);
    }
    this.permissions = options.permissions ?? new PermissionManager();
    this.approval = options.approval ?? parseApprovalEnv(process.env.CHIEF_APPROVAL);
    this.events = options.events ?? createEventBus();
    this.mcpServers = options.mcpServers ?? [];
    this.client = options.client;

    const logDir = path.resolve(options.logDir ?? path.join(process.cwd(), 'logs'));
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.sessionLogPath = path.join(logDir, `session-${timestamp}.jsonl`);
  }

  private logModelResponse(entry: Record<string, unknown>): void {
    mkdirSync(path.dirname(this.sessionLogPath), { recursive: true });
    appendFileSync(
      this.sessionLogPath,
      `${JSON.stringify({ timestamp: new Date().toISOString(), type: 'model_response', ...entry })}\n`,
      'utf8',
    );
  }

  async *run(prompt: string, runOptions: RunOptions = {}): AsyncGenerator<AgentEvent, void, void> {
    const session = runOptions.session;
    const displayPrompt = runOptions.displayPrompt ?? prompt;
    let hadStoredMessages = false;

    // MCP tools are only offered for turns that clearly match the server's
    // configured/derived domain keywords. Without keywords the server is
    // treated as always relevant (backward-compatible for minimal configs).
    const activeMcpServers = new Set<string>();
    for (const server of this.mcpServers) {
      if (
        !server.keywords ||
        server.keywords.length === 0 ||
        promptMatchesMcpKeywords(displayPrompt, server.keywords)
      ) {
        activeMcpServers.add(server.name);
      }
    }
    const activeToolNames = new Set<string>();
    for (const name of this.tools.names()) {
      const definition = this.tools.get(name);
      if (!definition?.mcp || activeMcpServers.has(definition.mcp.server)) {
        activeToolNames.add(name);
      }
    }
    const activeToolNameList = [...activeToolNames];
    const activeMcpServerContext = this.mcpServers.filter((server) =>
      activeMcpServers.has(server.name),
    );

    const [verificationCommands, projectContext, gitBranch] = await Promise.all([
      discoverVerificationCommands(this.projectRoot).catch(() => []),
      readProjectContext(this.projectRoot).catch(() => undefined),
      discoverGitBranch(this.projectRoot).catch(() => undefined),
    ]);
    let currentPlan: PlanStep[] | undefined;
    const buildPrompt = (): string =>
      buildSystemPrompt({
        workingDirectory: this.projectRoot,
        ...(gitBranch ? { gitBranch } : {}),
        ...(projectContext ? { projectContext } : {}),
        ...(currentPlan ? { plan: currentPlan } : {}),
        verificationCommands,
        toolNames: activeToolNameList,
        ...(activeMcpServerContext.length > 0
          ? { mcpServers: activeMcpServerContext }
          : {}),
        skills: this.skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
        })),
      });

    let history: ModelMessage[];
    const initialSystemPrompt = buildPrompt();
    if (session) {
      repairInterruptedSession(session.db, session.sessionId);
      const stored = session.db.listMessages(session.sessionId);
      hadStoredMessages = stored.length > 0;
      history = storedMessagesToModelMessages(stored);
    } else {
      history = storedMessagesToModelMessages(
        (runOptions.history ?? []).map((message) => ({
          role: message.role,
          content: message.content,
          ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
          ...(message.tool_name ? { tool_name: message.tool_name } : {}),
        })) as StoredMessage[],
      );
    }
    const messages: ModelMessage[] = [...history, { role: 'user', content: prompt }];

    const persist = (entries: StepEntries): void => {
      if (session) session.db.appendStep(session.sessionId, entries);
    };
    const persistEvent = (event: UiEvent): void => {
      persist({ events: [event] });
    };

    if (session) {
      const initialMessages: StoredMessage[] = [];
      if (!hadStoredMessages) initialMessages.push({ role: 'system', content: initialSystemPrompt });
      initialMessages.push({ role: 'user', content: prompt });
      persist({
        events: [{ type: 'user_message', text: displayPrompt }],
        messages: initialMessages,
      });
    }
    yield { type: 'user_message', text: displayPrompt };

    if (runOptions.signal?.aborted) {
      persistEvent({ type: 'done' });
      yield { type: 'done' };
      return;
    }

    const model = runOptions.model?.trim() || this.model;
    await this.events.emit('session_start', { projectRoot: this.projectRoot, model });
    const think = runOptions.think ?? this.think;
    const signal = runOptions.signal;
    const toolsDisabledByUser = explicitlyWithoutTools(prompt);
    const availableTools = this.tools
      .toOllamaTools()
      .filter((tool) => activeToolNames.has(tool.function.name ?? ''));
    const toolSchemaTokens = availableTools.length ? estimateTokens(availableTools) : 0;

    const queue = new EventQueue<AgentEvent>();
    const outcomes = new Map<string, RecordedOutcome>();
    const plans = new Map<string, PlanStep[]>();
    const errorOverrides = new Map<string, string>();
    const internalAbort = new AbortController();
    const combinedSignal = signal
      ? AbortSignal.any([signal, internalAbort.signal])
      : internalAbort.signal;

    let doneEmitted = false;
    let loopError: string | undefined;
    const emitEvent = (event: AgentEvent, yieldEvent = true): void => {
      persistEvent(event);
      if (yieldEvent) queue.push(event);
    };
    const finishWithDone = (): void => {
      if (doneEmitted) return;
      doneEmitted = true;
      persistEvent({ type: 'done' });
      queue.push({ type: 'done' });
    };

    const approval = createApproval(this.approval);
    const runtime: ToolRunRuntime = {
      permissions: this.permissions,
      approval,
      ...(signal ? { signal: combinedSignal } : {}),
      ...(session ? { sessionId: session.sessionId } : {}),
      emitEvent: (event, yieldEvent) => emitEvent(event, yieldEvent),
      persistEvent: (event: AgentEvent | PermissionDecisionEvent) => persistEvent(event),
      recordOutcome: (callId, outcome) => outcomes.set(callId, outcome),
      recordPlan: (callId, steps) => plans.set(callId, steps),
      beforeToolCall: async (toolName, input) => {
        const result = await this.events.emit('tool_call', { toolName, input });
        return {
          ...(result.blocked ? { block: true } : {}),
          ...(result.reason ? { reason: result.reason } : {}),
          ...(result.data.input !== input ? { args: result.data.input } : {}),
        };
      },
      afterToolResult: async (toolName, input, outcome) => {
        const result = await this.events.emit('tool_result', {
          toolName,
          input,
          ok: outcome.ok,
          output: outcome.output,
        });
        const updated = result.data as { ok?: boolean; output?: string };
        return {
          ok: typeof updated.ok === 'boolean' ? updated.ok : outcome.ok,
          output: typeof updated.output === 'string' ? updated.output : outcome.output,
        };
      },
    };

    const runSubagent: NonNullable<ToolRunRuntime['runSubagent']> = async ({ role, description }) => {
      const explorerModel = process.env.CHIEF_EXPLORER_MODEL?.trim() || model;
      const executorModel = process.env.CHIEF_EXECUTOR_MODEL?.trim() || model;
      const roleModel = role === 'executor' ? executorModel : explorerModel;
      const subRuntime: ToolRunRuntime = {
        permissions: this.permissions,
        approval,
        signal: combinedSignal,
        ...(session ? { sessionId: session.sessionId } : {}),
        // Subagent activity is streamed live but not written into the parent's conversation rows.
        emitEvent: (event) => {
          queue.push(event);
        },
        persistEvent: () => {},
        recordOutcome: () => {},
        recordPlan: () => {},
        onToolStart: (callId, name, args) => {
          queue.push({ type: 'tool_start', id: callId, name, args });
        },
        onToolResult: (callId, _name, outcome) => {
          queue.push({
            type: 'tool_result',
            id: callId,
            ok: outcome.ok,
            output: outcome.output,
            ...(outcome.interrupted ? { interrupted: true } : {}),
          });
        },
      };
      const roleToolNames =
        role === 'executor'
          ? ['list_dir', 'read_file', 'grep', 'write_file', 'edit_file', 'delete_path', 'shell', 'shell_output', 'shell_stop']
          : ['list_dir', 'read_file', 'grep'];
      const subTools = toAiTools(this.tools, subRuntime, roleToolNames);
      const subModel = createLanguageModel({
        model: roleModel,
        ...(this.client ? { client: this.client } : {}),
      });
      const instructions =
        role === 'executor'
          ? `You are an executor subagent. Follow instructions precisely.\nWorking directory: ${this.projectRoot}\nDo NOT ask questions. Do NOT explore beyond what is needed. Execute the task, verify it, and report what changed and what you verified.`
          : `You are an explorer subagent. Investigate and report back concisely.\nWorking directory: ${this.projectRoot}\nUse read_file, grep, and list_dir to gather context. Do NOT modify files or run commands.`;
      const subAgent = new ToolLoopAgent({
        id: `chief-${role}`,
        model: subModel,
        instructions,
        tools: subTools,
        stopWhen: isStepCount(role === 'executor' ? 15 : 5),
        temperature: TEMPERATURE,
        providerOptions: {
          ollama: { think, options: { num_ctx: NUM_CTX } },
        },
        toolCallConcurrency: 1,
      });
      try {
        const result = await subAgent.generate({ prompt: description, abortSignal: combinedSignal });
        const label = role === 'executor' ? 'Executor' : 'Explorer';
        return {
          ok: true,
          output: result.text
            ? `[${label}: ${result.steps.length} steps]\n${result.text}`
            : `(no response from ${role})`,
        };
      } catch (error) {
        const label = role === 'executor' ? 'Executor' : 'Explorer';
        return { ok: false, output: `${label} error: ${errorMessage(error)}` };
      }
    };
    runtime.runSubagent = runSubagent;

    const aiTools = toolsDisabledByUser
      ? {}
      : toAiTools(this.tools, runtime, activeToolNameList);
    const languageModel = createLanguageModel({
      model,
      ...(this.client ? { client: this.client } : {}),
    });

    const producer = (async () => {
      let lastSignature: string | null = null;
      let repeatCount = 0;
      let currentText = '';
      let currentReasoning = '';
      let reasoningStartedAt: number | null = null;
      let reasoningEndedAt: number | null = null;
      let thinkingEmitted = false;
      let currentToolCalls: Array<{ id: string; name: string; args: unknown }> = [];
      let assistantPersisted = false;
      let textEmitted = false;
      let stepIndex = 0;
      let stepStartedAt = Date.now();
      let sawFirstOutput = false;
      let streamError: unknown;
      let stoppedBy: string | undefined;
      let lastFinishReason: string | undefined;
      let consecutiveContinuations = 0;
      let pendingCall:
        | {
            usage: {
              inputTokens?: number;
              outputTokens?: number;
              totalTokens?: number;
              inputTokenDetails: { cacheReadTokens?: number };
            };
            performance: {
              responseTimeMs: number;
              outputTokensPerSecond?: number;
            };
            providerMetadata?: unknown;
            finishReason: string;
          }
        | undefined;

      const storedToolCalls = () =>
        currentToolCalls.map((call) => ({
          ...(call.id ? { id: call.id } : {}),
          function: {
            name: call.name,
            arguments: isRecord(call.args) ? call.args : {},
          },
        }));

      const flushThinking = (endedAt = Date.now()): void => {
        if (thinkingEmitted) return;
        if (currentReasoning.trim() === '') return;
        thinkingEmitted = true;
        const durationMs =
          reasoningStartedAt !== null
            ? Math.max(0, (reasoningEndedAt ?? endedAt) - reasoningStartedAt)
            : undefined;
        emitEvent(
          {
            type: 'thinking',
            text: currentReasoning,
            ...(typeof durationMs === 'number' && durationMs > 0 ? { durationMs } : {}),
          },
          true,
        );
      };

      const ensureAssistantPersisted = (): void => {
        if (assistantPersisted) return;
        assistantPersisted = true;
        const toolCalls = storedToolCalls();
        if (currentText === '' && toolCalls.length === 0) return;
        persist({
          messages: [
            {
              role: 'assistant',
              content: currentText,
              ...(toolCalls.length > 0 ? { tool_calls: toolCalls as never } : {}),
            },
          ],
        });
      };

      try {
        const steering = experimental_createSteering();
        const agent = new ToolLoopAgent({
          id: 'chief',
          model: languageModel,
          instructions: initialSystemPrompt,
          tools: aiTools,
          stopWhen: isStepCount(this.maxIterations),
          temperature: TEMPERATURE,
          providerOptions: {
            ollama: {
              think,
              options: { num_ctx: NUM_CTX },
            },
          },
          toolCallConcurrency: 1,
          prepareStep: async ({ messages: stepMessages, stepNumber }) => {
            const compactEvent = await this.events.emit('session_before_compact', {
              messages: stepMessages,
            });
            const pruned = pruneStepMessages(stepMessages);
            const overridden = pruned.map((message) => {
              if (message.role !== 'tool' || typeof message.content === 'string') return message;
              const content = message.content.map((part) => {
                if (part.type !== 'tool-result') return part;
                const replacement = errorOverrides.get(part.toolCallId);
                if (!replacement) return part;
                return { ...part, output: { type: 'text' as const, value: replacement } };
              });
              return { ...message, content };
            });
            const instructions =
              buildPrompt() +
              (compactEvent.data.customInstructions
                ? `\n\n# Extension Instructions\n${compactEvent.data.customInstructions}`
                : '');
            runOptions.debug?.('model.context', {
              iteration: stepNumber + 1,
              originalEstimatedTokens: estimateTokens(stepMessages) + toolSchemaTokens,
              estimatedTokens: estimateTokens(overridden) + toolSchemaTokens,
              systemEstimatedTokens: estimateTokens(instructions),
              toolSchemaEstimatedTokens: toolSchemaTokens,
              toolCount: Object.keys(aiTools).length,
              messageCount: overridden.length,
              compactedGroups: 0,
              droppedTurns: 0,
            });
            return { messages: overridden, instructions };
          },
          onStepStart: () => {
            stepStartedAt = Date.now();
            currentText = '';
            currentReasoning = '';
            reasoningStartedAt = null;
            reasoningEndedAt = null;
            thinkingEmitted = false;
            currentToolCalls = [];
            assistantPersisted = false;
            textEmitted = false;
            sawFirstOutput = false;
          },
          onLanguageModelCallStart: () => {
            const request = {
              model,
              messages: messages as unknown as Array<{ role: string; content: unknown }>,
              tools: availableTools,
              think,
              keep_alive: KEEP_ALIVE,
              stream: true,
              options: sharedModelOptions(),
            };
            logModelRequest(request);
          },
          onLanguageModelCallEnd: (event) => {
            pendingCall = {
              usage: event.usage,
              performance: event.performance,
              ...(event.providerMetadata !== undefined
                ? { providerMetadata: event.providerMetadata }
                : {}),
              finishReason: event.finishReason,
            };
          },
          onStepEnd: (step) => {
            if (step.toolCalls.length > 0) {
              consecutiveContinuations = 0;
              return;
            }
            if (
              consecutiveContinuations < MAX_INCOMPLETE_CONTINUATIONS &&
              step.finishReason === 'stop' &&
              looksLikeIncompleteNarration(step.text) &&
              !combinedSignal.aborted
            ) {
              consecutiveContinuations += 1;
              runOptions.debug?.('model.continue', {
                iteration: step.stepNumber + 1,
                continuation: consecutiveContinuations,
                text: step.text,
              });
              void steering.steer(INCOMPLETE_CONTINUATION_PROMPT);
            }
          },
          onStepError: (event) => {
            streamError = event.error;
          },
        });

        const result = await agent.stream({
          messages,
          abortSignal: combinedSignal,
          experimental_steering: steering,
        });

        for await (const part of result.stream) {
          if (combinedSignal.aborted) {
            await result.stream.cancel().catch(() => undefined);
            break;
          }

          if (part.type === 'start-step') {
            currentText = '';
            currentReasoning = '';
            reasoningStartedAt = null;
            reasoningEndedAt = null;
            thinkingEmitted = false;
            currentToolCalls = [];
            assistantPersisted = false;
            textEmitted = false;
            sawFirstOutput = false;
            stepStartedAt = Date.now();
            continue;
          }

          if (part.type === 'text-start') {
            flushThinking();
            continue;
          }

          if (part.type === 'text-delta') {
            flushThinking();
            if (!sawFirstOutput) {
              sawFirstOutput = true;
              runOptions.debug?.('model.first_chunk', {
                iteration: stepIndex + 1,
                elapsedMs: Date.now() - stepStartedAt,
              });
              runOptions.debug?.('model.first_output', {
                iteration: stepIndex + 1,
                elapsedMs: Date.now() - stepStartedAt,
              });
            }
            currentText += part.text;
            const meta = ollamaMetadata(part.providerMetadata);
            if (part.text !== '' && !meta.finalOnly) {
              queue.push(
                attachStreamDebugMeta<AgentEvent>(
                  { type: 'assistant_delta', text: part.text },
                  meta.streamDebug,
                ),
              );
            }
            continue;
          }

          if (part.type === 'reasoning-start') {
            if (reasoningStartedAt === null) reasoningStartedAt = Date.now();
            continue;
          }

          if (part.type === 'reasoning-delta') {
            if (reasoningStartedAt === null) reasoningStartedAt = Date.now();
            currentReasoning += part.text;
            if (part.text !== '') {
              const meta = ollamaMetadata(part.providerMetadata);
              queue.push(
                attachStreamDebugMeta<AgentEvent>(
                  { type: 'thinking_delta', text: part.text },
                  meta.streamDebug,
                ),
              );
            }
            if (!sawFirstOutput) {
              sawFirstOutput = true;
              runOptions.debug?.('model.first_chunk', {
                iteration: stepIndex + 1,
                elapsedMs: Date.now() - stepStartedAt,
              });
              runOptions.debug?.('model.first_output', {
                iteration: stepIndex + 1,
                elapsedMs: Date.now() - stepStartedAt,
              });
            }
            continue;
          }

          if (part.type === 'reasoning-end') {
            reasoningEndedAt = Date.now();
            flushThinking(reasoningEndedAt);
            continue;
          }

          if (part.type === 'text-end') {
            flushThinking();
            if (!textEmitted && currentText.trim() !== '') {
              textEmitted = true;
              emitEvent({ type: 'assistant_text', text: currentText }, true);
            }
            continue;
          }

          if (part.type === 'tool-call') {
            const id = part.toolCallId;
            const name = part.toolName;
            const args = part.input;
            flushThinking();
            // Ollama can emit tool-call before text-end; keep the preamble
            // text event ahead of the tool call events in that case.
            if (!textEmitted && currentText.trim() !== '') {
              textEmitted = true;
              emitEvent({ type: 'assistant_text', text: currentText }, true);
            }
            const signature = toolSignature(name, args);
            if (signature === lastSignature) repeatCount += 1;
            else {
              lastSignature = signature;
              repeatCount = 1;
            }
            if (repeatCount >= 3) {
              loopError = `Loop detected: the model repeated the same tool call "${name}" 3 times in a row. Stopping.`;
              internalAbort.abort();
              break;
            }
            currentToolCalls.push({ id, name, args });
            if (!this.tools.get(name)) {
              outcomes.set(id, {
                ok: false,
                output: `Unknown tool "${name}". Available tools: ${this.tools.names().join(', ')}.`,
              });
            }
            emitEvent({ type: 'tool_start', id, name, args }, true);
            continue;
          }

          if (part.type === 'tool-result') {
            const id = part.toolCallId;
            const outcome = outcomes.get(id);
            const output = outcome?.output ?? extractToolOutput(part.output);
            const resultEvent: AgentEvent = {
              type: 'tool_result',
              id,
              ok: outcome?.ok ?? true,
              output,
              ...(outcome?.interrupted ? { interrupted: true } : {}),
            };
            if (!resultEvent.ok) errorOverrides.set(id, resultEvent.output);
            ensureAssistantPersisted();
            const planSteps = plans.get(id);
            let planEvent: PlanEvent | undefined;
            if (part.toolName === 'update_plan' && outcome?.ok && planSteps) {
              planEvent = { type: 'plan', id, steps: planSteps };
              currentPlan = planSteps;
            }
            let questionEvent: QuestionEvent | undefined;
            if (part.toolName === 'ask_user' && outcome?.ok) {
              const call = currentToolCalls.find((entry) => entry.id === id);
              if (call && isRecord(call.args)) {
                const question = call.args.question;
                const options = call.args.options;
                if (
                  typeof question === 'string' &&
                  Array.isArray(options) &&
                  options.every((option) => typeof option === 'string')
                ) {
                  const descriptions = call.args.descriptions;
                  const validDescriptions =
                    Array.isArray(descriptions) &&
                    descriptions.length === options.length &&
                    descriptions.every((description) => typeof description === 'string')
                      ? (descriptions as string[])
                      : undefined;
                  questionEvent = {
                    type: 'question',
                    id,
                    question,
                    options: options as string[],
                    ...(validDescriptions ? { descriptions: validDescriptions } : {}),
                  };
                }
              }
            }
            const extraEvents = [
              ...(planEvent ? [planEvent] : []),
              ...(questionEvent ? [questionEvent] : []),
            ];
            persist({
              events: [resultEvent, ...extraEvents],
              messages: [{ role: 'tool', tool_name: part.toolName, content: output }],
            });
            queue.push(resultEvent);
            for (const extra of extraEvents) queue.push(extra);
            continue;
          }

          if (part.type === 'tool-error') {
            const id = part.toolCallId;
            const outcome = outcomes.get(id);
            const output =
              outcome?.output ??
              (isRecord(part.error) && typeof part.error.message === 'string'
                ? part.error.message
                : String(part.error));
            outcomes.set(id, { ok: false, output });
            errorOverrides.set(id, output);
            ensureAssistantPersisted();
            const resultEvent: AgentEvent = { type: 'tool_result', id, ok: false, output };
            persist({
              events: [resultEvent],
              messages: [{ role: 'tool', tool_name: part.toolName, content: output }],
            });
            queue.push(resultEvent);
            continue;
          }

          if (part.type === 'finish-step') {
            flushThinking();
            if (!textEmitted && currentText.trim() !== '') {
              textEmitted = true;
              emitEvent({ type: 'assistant_text', text: currentText }, true);
            }
            ensureAssistantPersisted();
            const iteration = stepIndex;
            stepIndex += 1;
            const call = pendingCall;
            pendingCall = undefined;
            const usageData = call?.usage ?? part.usage;
            const performance = call?.performance ?? part.performance;
            const providerMeta = ollamaMetadata(call?.providerMetadata);
            const finishReason = call?.finishReason ?? part.finishReason;
            if (currentReasoning.trim() !== '') {
              runOptions.onThinking?.(currentReasoning);
            }
            const promptTokens = usageData.inputTokens ?? 0;
            const evalTokens = usageData.outputTokens ?? 0;
            const totalTokens = usageData.totalTokens ?? promptTokens + evalTokens;
            const cachedPromptTokens =
              providerMeta.promptEvalCachedCount ??
              usageData.inputTokenDetails?.cacheReadTokens ??
              null;
            const durationMs =
              typeof providerMeta.totalDurationNs === 'number' && providerMeta.totalDurationNs > 0
                ? Math.round(providerMeta.totalDurationNs / 1_000_000)
                : Math.round(performance.responseTimeMs);
            const tokensPerSecond =
              typeof providerMeta.evalDurationNs === 'number' &&
              providerMeta.evalDurationNs > 0 &&
              evalTokens > 0
                ? evalTokens / (providerMeta.evalDurationNs / 1_000_000_000)
                : performance.outputTokensPerSecond ?? 0;
            const usage: UsageInfo = {
              promptTokens,
              evalTokens,
              totalTokens,
              ...(durationMs > 0 ? { durationMs } : {}),
              ...(tokensPerSecond > 0 ? { tokensPerSecond } : {}),
            };
            if (session) {
              session.db.recordModelCall?.(
                session.sessionId,
                'run',
                durationMs,
                combinedSignal.aborted ? 'aborted' : 'finished',
                {
                  promptTokens,
                  cachedPromptTokens,
                  promptEvalMs: Math.round((providerMeta.promptEvalDurationNs ?? 0) / 1_000_000),
                },
              );
            }
            if (runOptions.onUsage || runOptions.yieldUsage) {
              if (session) persistEvent({ type: 'usage', ...usage });
              if (runOptions.yieldUsage) queue.push({ type: 'usage', ...usage });
              runOptions.onUsage?.(usage);
            }
            const toolCalls = storedToolCalls();
            const loggedResponse = {
              model,
              created_at: new Date().toISOString(),
              message: {
                role: 'assistant',
                content: currentText,
                ...(currentReasoning ? { thinking: currentReasoning } : {}),
                ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
              },
              done: true,
              done_reason: finishReason,
              total_duration:
                providerMeta.totalDurationNs ?? Math.round(performance.responseTimeMs * 1_000_000),
              load_duration: providerMeta.loadDurationNs ?? 0,
              prompt_eval_count: promptTokens,
              prompt_eval_cached_count: cachedPromptTokens,
              prompt_eval_duration:
                providerMeta.promptEvalDurationNs ??
                Math.round(performance.responseTimeMs * 1_000_000),
              eval_count: evalTokens,
              eval_duration:
                providerMeta.evalDurationNs ??
                (tokensPerSecond > 0
                  ? Math.round((evalTokens / tokensPerSecond) * 1_000_000_000)
                  : 0),
            };
            this.logModelResponse({ iteration, response: loggedResponse });
            runOptions.debug?.('model.response', {
              iteration: iteration + 1,
              promptTokens,
              cachedPromptTokens,
              evalTokens,
              toolCalls: currentToolCalls.length,
              promptEvalMs: Math.round(performance.responseTimeMs),
              evalMs: Math.round(performance.responseTimeMs),
              loadMs: 0,
              totalMs: durationMs,
            });
            lastFinishReason = finishReason;
            continue;
          }

          if (part.type === 'finish') {
            stoppedBy = part.stoppedBy;
            continue;
          }

          if (part.type === 'error') {
            streamError = part.error;
            break;
          }

          if (part.type === 'abort') {
            break;
          }
        }

        if (signal?.aborted) {
          finishWithDone();
          return;
        }

        if (loopError) {
          const errorEvent: AgentEvent = { type: 'error', message: loopError };
          emitEvent(errorEvent, true);
          finishWithDone();
          return;
        }

        if (streamError !== undefined) {
          const errorEvent: AgentEvent = {
            type: 'error',
            message: `Ollama request failed: ${errorMessage(streamError)}`,
          };
          emitEvent(errorEvent, true);
          finishWithDone();
          return;
        }

        if (stoppedBy === 'stop-condition' && lastFinishReason === 'tool-calls') {
          const errorEvent: AgentEvent = {
            type: 'error',
            message: `Stopped after ${this.maxIterations} iterations without a final answer.`,
          };
          emitEvent(errorEvent, true);
          finishWithDone();
          return;
        }

        finishWithDone();
      } catch (error) {
        if (signal?.aborted) {
          finishWithDone();
          return;
        }
        if (loopError) {
          const errorEvent: AgentEvent = { type: 'error', message: loopError };
          emitEvent(errorEvent, true);
          finishWithDone();
          return;
        }
        const errorEvent: AgentEvent = {
          type: 'error',
          message: `Ollama request failed: ${errorMessage(error)}`,
        };
        emitEvent(errorEvent, true);
        finishWithDone();
      } finally {
        await this.events.emit('session_shutdown', { projectRoot: this.projectRoot }).catch(() => undefined);
        queue.close();
      }
    })();

    for await (const event of queue) {
      yield event;
    }
    await producer;
  }
}

function extractToolOutput(output: unknown): string {
  if (typeof output === 'string') return output;
  if (isRecord(output)) {
    if (output.type === 'text' && typeof output.value === 'string') return output.value;
    if (output.type === 'error-text' && typeof output.value === 'string') return output.value;
    if (typeof output.value === 'string') return output.value;
  }
  try {
    return JSON.stringify(output) ?? String(output);
  } catch {
    return String(output);
  }
}

