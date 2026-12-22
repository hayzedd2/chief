import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Ollama } from 'ollama';
import type { ChatRequest, ChatResponse, Message, ToolCall } from 'ollama';
import type { AgentEvent, PlanEvent, PlanStep, UiEvent } from './events.js';
import { INTERRUPTED_TOOL_OUTPUT } from './events.js';
import type { StepEntries, StoredMessage } from './db.js';
import { PermissionManager } from './permissions.js';
import { repairInterruptedSession, type SessionDatabase } from './sessions.js';
import { defaultProjectRoot } from './project.js';
import type { ShellManager } from './shells.js';
import { logModelRequest, startDebugActivity, type DebugLog } from './debug.js';
import { compactModelContext, estimateTokens, explicitlyWithoutTools } from './modelContext.js';
import { buildSystemPrompt } from './system.js';
import { discoverGitBranch, readProjectContext } from './projectContext.js';
import { discoverVerificationCommands } from './verification.js';

export { buildSystemPrompt, type PromptContext } from './system.js';
import {
  createToolRegistry,
  type ToolDef,
  type ToolOutcome,
  type ToolRegistry,
} from './tools.js';

export const DEFAULT_MODEL = 'qwen3.5:4b';
export const MAX_ITERATIONS = 50;
export const NUM_CTX = 16_384;
export const TEMPERATURE = 0.2;
/** Keep the model loaded between requests so the next reply does not wait for a cold start. */
export const KEEP_ALIVE = '30m';
export function sharedModelOptions() {
  return { num_ctx: NUM_CTX, temperature: TEMPERATURE };
}
export const DENIED_MESSAGE = 'User denied this action.';

export type ChatStream = AsyncIterable<ChatResponse> & { abort?: () => void };
type ModelResponse = ChatResponse & { prompt_eval_cached_count?: number };

export interface ChatClient {
  chat(request: ChatRequest & { stream: true }): Promise<ChatStream>;
  chat(request: ChatRequest & { stream?: false }): Promise<ChatResponse>;
}

function isChatStream(value: unknown): value is ChatStream {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  );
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
  history?: Message[];
  model?: string;
  think?: boolean;
  onUsage?: (usage: UsageInfo) => void;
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
  client?: ChatClient;
  think?: boolean;
  logDir?: string;
  maxIterations?: number;
  shells?: ShellManager;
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

function safePreview(tool: ToolDef, args: unknown): string {
  try {
    return tool.preview(args);
  } catch {
    return tool.name;
  }
}

function safeNeedsPermission(tool: ToolDef, args: unknown): boolean {
  try {
    return tool.needsPermission(args);
  } catch {
    return true;
  }
}

function toStoredMessage(message: Message): StoredMessage {
  return {
    role: message.role,
    content: message.content,
    ...(message.tool_calls && message.tool_calls.length > 0
      ? { tool_calls: message.tool_calls }
      : {}),
    ...(message.tool_name ? { tool_name: message.tool_name } : {}),
  };
}

export class Agent {
  readonly model: string;
  readonly projectRoot: string;
  readonly tools: ToolRegistry;
  readonly permissions: PermissionManager;
  readonly think: boolean;
  readonly maxIterations: number;
  readonly sessionLogPath: string;

  private readonly client: ChatClient;

  constructor(options: AgentOptions = {}) {
    this.model =
      options.model?.trim() || process.env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL;
    this.think = options.think ?? readThinkFlag(process.env.CHIEF_THINK);
    this.maxIterations = Math.max(1, Math.floor(options.maxIterations ?? MAX_ITERATIONS));
    this.projectRoot = path.resolve(options.projectRoot ?? defaultProjectRoot());
    this.tools = createToolRegistry(this.projectRoot, { shells: options.shells });
    this.permissions = options.permissions ?? new PermissionManager();
    this.client = options.client ?? new Ollama();

    const logDir = path.resolve(options.logDir ?? path.join(process.cwd(), 'logs'));
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.sessionLogPath = path.join(logDir, `session-${timestamp}.jsonl`);
  }

  private async logModelResponse(iteration: number, response: ChatResponse): Promise<void> {
    await fs.mkdir(path.dirname(this.sessionLogPath), { recursive: true });
    const entry = {
      timestamp: new Date().toISOString(),
      type: 'model_response',
      iteration,
      response,
    };
    await fs.appendFile(this.sessionLogPath, `${JSON.stringify(entry)}\n`, 'utf8');
  }

  async *run(prompt: string, runOptions: RunOptions = {}): AsyncGenerator<AgentEvent, void, void> {
    const session = runOptions.session;
    const displayPrompt = runOptions.displayPrompt ?? prompt;
    let hadStoredMessages = false;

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
        toolNames: this.tools.names(),
      });
    const systemPrompt = buildPrompt();

    let messages: Message[];
    if (session) {
      repairInterruptedSession(session.db, session.sessionId);
      const stored = session.db.listMessages(session.sessionId);
      hadStoredMessages = stored.length > 0;
      messages = hadStoredMessages ? stored : [];
      // Replace legacy snapshots in the model view of existing sessions.
      if (messages[0]?.role === 'system') {
        messages[0] = { role: 'system', content: systemPrompt };
      } else {
        messages.unshift({ role: 'system', content: systemPrompt });
      }
    } else {
      messages = [...(runOptions.history ?? [])];
      if (messages.length === 0 || messages[0]?.role !== 'system') {
        messages.unshift({ role: 'system', content: systemPrompt });
      } else {
        messages[0] = { role: 'system', content: systemPrompt };
      }
    }
    messages.push({ role: 'user', content: prompt });

    const persist = (entries: StepEntries): void => {
      if (session) session.db.appendStep(session.sessionId, entries);
    };
    const persistEvent = (event: UiEvent): void => {
      persist({ events: [event] });
    };
    const persistDone = (): void => {
      persistEvent({ type: 'done' });
    };

    if (session) {
      const initialMessages: StoredMessage[] = [];
      if (!hadStoredMessages) {
        const firstSystem = messages[0];
        initialMessages.push({
          role: 'system',
          content: typeof firstSystem?.content === 'string' ? firstSystem.content : '',
        });
      }
      initialMessages.push({ role: 'user', content: prompt });
      persist({
        events: [{ type: 'user_message', text: displayPrompt }],
        messages: initialMessages,
      });
    }
    yield { type: 'user_message', text: displayPrompt };

    const model = runOptions.model?.trim() || this.model;
    const think = runOptions.think ?? this.think;
    const signal = runOptions.signal;
    const toolsDisabledByUser = explicitlyWithoutTools(prompt);
    const availableTools = this.tools.toOllamaTools();
    const toolSchemaTokens = availableTools.length ? estimateTokens(availableTools) : 0;

    let lastSignature: string | null = null;
    let repeatCount = 0;

    try {
      for (let iteration = 0; iteration < this.maxIterations; iteration += 1) {
        if (signal?.aborted) {
          persistDone();
          yield { type: 'done' };
          return;
        }

        let response: ModelResponse;
        let chunks = 0;
        let contentChars = 0;
        let thinkingChars = 0;
        let sawOutput = false;
        const modelStarted = Date.now();
        const finishModel = startDebugActivity(
          runOptions.debug,
          'model',
          { iteration: iteration + 1, model, messageCount: messages.length },
          () => ({ chunks, contentChars, thinkingChars }),
        );
        try {
          const liveSystemPrompt = buildPrompt();
          if (messages[0]?.role === 'system') {
            messages[0] = { role: 'system', content: liveSystemPrompt };
          } else {
            messages.unshift({ role: 'system', content: liveSystemPrompt });
          }
          const context = compactModelContext(messages, toolSchemaTokens);
          runOptions.debug?.('model.context', {
            iteration: iteration + 1,
            originalEstimatedTokens: context.originalTokens,
            estimatedTokens: context.estimatedTokens,
            systemEstimatedTokens: estimateTokens(messages[0]?.content ?? ''),
            toolSchemaEstimatedTokens: toolSchemaTokens,
            toolCount: availableTools.length,
            messageCount: context.messages.length,
            compactedGroups: context.compactedGroups,
            droppedTurns: context.droppedTurns,
          });
          const request: ChatRequest & { stream: true } = {
            model,
            messages: context.messages,
            ...(availableTools.length ? { tools: availableTools } : {}),
            think,
            keep_alive: KEEP_ALIVE,
            stream: true,
            options: sharedModelOptions(),
          };
          logModelRequest(request);
          const result = await this.client.chat(request);

          if (isChatStream(result)) {
            const onAbort = () => result.abort?.();
            signal?.addEventListener('abort', onAbort, { once: true });
            let lastChunk: ChatResponse | null = null;
            let content = '';
            let thinking = '';
            const toolCalls: ToolCall[] = [];
            const seenToolCalls = new Set<string>();
            try {
              for await (const chunk of result) {
                chunks += 1;
                if (chunks === 1) runOptions.debug?.('model.first_chunk', {
                  iteration: iteration + 1, elapsedMs: Date.now() - modelStarted,
                });
                if (!sawOutput && (chunk.message?.content || chunk.message?.thinking || chunk.message?.tool_calls?.length)) {
                  sawOutput = true;
                  runOptions.debug?.('model.first_output', {
                    iteration: iteration + 1, elapsedMs: Date.now() - modelStarted,
                  });
                }
                if (signal?.aborted) {
                  result.abort?.();
                  break;
                }
                lastChunk = chunk;

                const deltaContent =
                  typeof chunk.message?.content === 'string' ? chunk.message.content : '';
                if (deltaContent !== '') {
                  contentChars += deltaContent.length;
                  content += deltaContent;
                  // Final done chunks may repeat/flush content without being an increment.
                  if (chunk.done !== true) {
                    yield { type: 'assistant_delta', text: deltaContent };
                  }
                }

                if (typeof chunk.message?.thinking === 'string') {
                  thinking += chunk.message.thinking;
                  thinkingChars += chunk.message.thinking.length;
                }

                if (Array.isArray(chunk.message?.tool_calls)) {
                  for (const call of chunk.message.tool_calls) {
                    const key = stableStringify(call);
                    if (!seenToolCalls.has(key)) {
                      seenToolCalls.add(key);
                      toolCalls.push(call);
                    }
                  }
                }
              }
            } finally {
              signal?.removeEventListener('abort', onAbort);
            }

            const tail: ModelResponse = lastChunk ?? ({ model, created_at: new Date() } as ChatResponse);
            response = {
              model: typeof tail.model === 'string' ? tail.model : model,
              created_at: tail.created_at ?? new Date(),
              message: {
                role: 'assistant',
                content,
                ...(thinking !== '' ? { thinking } : {}),
                ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
              },
              done: tail.done ?? true,
              done_reason: tail.done_reason ?? 'stop',
              total_duration: tail.total_duration ?? 0,
              load_duration: tail.load_duration ?? 0,
              prompt_eval_count: tail.prompt_eval_count ?? 0,
              prompt_eval_cached_count: tail.prompt_eval_cached_count,
              prompt_eval_duration: tail.prompt_eval_duration ?? 0,
              eval_count: tail.eval_count ?? 0,
              eval_duration: tail.eval_duration ?? 0,
            };
          } else {
            response = result;
          }
        } catch (error) {
          if (signal?.aborted) {
            persistDone();
            yield { type: 'done' };
            return;
          }
          const errorEvent: AgentEvent = {
            type: 'error',
            message: `Ollama request failed: ${errorMessage(error)}`,
          };
          persist({ events: [errorEvent, { type: 'done' }] });
          yield errorEvent;
          yield { type: 'done' };
          return;
        } finally {
          finishModel();
          if (session) {
            try {
              session.db.recordModelCall?.(session.sessionId, 'run', Date.now() - modelStarted, signal?.aborted ? 'aborted' : 'finished');
            } catch {
              runOptions.debug?.('model.metrics_error');
            }
          }
        }

        if (signal?.aborted) {
          persistDone();
          yield { type: 'done' };
          return;
        }

        await this.logModelResponse(iteration, response);
        runOptions.debug?.('model.response', {
          iteration: iteration + 1,
          promptTokens: response.prompt_eval_count ?? 0,
          cachedPromptTokens: response.prompt_eval_cached_count ?? null,
          evalTokens: response.eval_count ?? 0,
          toolCalls: response.message?.tool_calls?.length ?? 0,
          promptEvalMs: Math.round((response.prompt_eval_duration ?? 0) / 1_000_000),
          evalMs: Math.round((response.eval_duration ?? 0) / 1_000_000),
          loadMs: Math.round((response.load_duration ?? 0) / 1_000_000),
          totalMs: Math.round((response.total_duration ?? 0) / 1_000_000),
        });

        if (runOptions.onUsage) {
          const promptTokens = typeof response.prompt_eval_count === 'number' ? response.prompt_eval_count : 0;
          const evalTokens = typeof response.eval_count === 'number' ? response.eval_count : 0;
          const totalNs =
            typeof response.total_duration === 'number' && response.total_duration > 0
              ? response.total_duration
              : typeof response.eval_duration === 'number' && response.eval_duration > 0
                ? response.eval_duration
                : 0;
          const evalNs =
            typeof response.eval_duration === 'number' && response.eval_duration > 0
              ? response.eval_duration
              : 0;
          const durationMs = totalNs > 0 ? Math.round(totalNs / 1_000_000) : 0;
          const tokensPerSecond =
            evalNs > 0 && evalTokens > 0 ? evalTokens / (evalNs / 1_000_000_000) : 0;
          const usage: UsageInfo = {
            promptTokens,
            evalTokens,
            totalTokens: promptTokens + evalTokens,
            ...(durationMs > 0 ? { durationMs } : {}),
            ...(tokensPerSecond > 0 ? { tokensPerSecond } : {}),
          };
          if (session) {
            persistEvent({ type: 'usage', ...usage });
          }
          runOptions.onUsage(usage);
        }

        if (signal?.aborted) {
          persistDone();
          yield { type: 'done' };
          return;
        }

        const message = response.message ?? ({ role: 'assistant', content: '' } as Message);
        const content = typeof message.content === 'string' ? message.content : '';
        const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];

        if (runOptions.onThinking && typeof message.thinking === 'string' && message.thinking.trim() !== '') {
          runOptions.onThinking(message.thinking);
        }

        if (toolCalls.length === 0) {
          if (content.trim() !== '') {
            const assistantMessage: Message = {
              role: 'assistant',
              content,
              ...(typeof message.thinking === 'string' && message.thinking !== ''
                ? { thinking: message.thinking }
                : {}),
            };
            messages.push(assistantMessage);
            const assistantEvent: AgentEvent = { type: 'assistant_text', text: content };
            persist({ events: [assistantEvent], messages: [toStoredMessage(assistantMessage)] });
            yield assistantEvent;
          }
          persistDone();
          yield { type: 'done' };
          return;
        }

        // A model may stream preamble text before its tool calls; keep it in sync
        // with what was shown live by persisting the final assistant text too.
        if (content.trim() !== '') {
          const preambleEvent: AgentEvent = { type: 'assistant_text', text: content };
          persistEvent(preambleEvent);
          yield preambleEvent;
        }

        // Keep the assistant turn (including thinking, if any) in history for the model.
        const assistantMessage: Message = {
          role: 'assistant',
          content,
          ...(typeof message.thinking === 'string' && message.thinking !== ''
            ? { thinking: message.thinking }
            : {}),
          tool_calls: toolCalls,
        };
        messages.push(assistantMessage);
        persist({ messages: [toStoredMessage(assistantMessage)] });

        for (const rawCall of toolCalls) {
          if (signal?.aborted) {
            persistDone();
            yield { type: 'done' };
            return;
          }

          const fn = (rawCall as Partial<ToolCall> | undefined)?.function;
          const name = typeof fn?.name === 'string' ? fn.name : '';
          const args: unknown = fn?.arguments;

          const signature = toolSignature(name, args);
          if (signature === lastSignature) {
            repeatCount += 1;
          } else {
            lastSignature = signature;
            repeatCount = 1;
          }

          if (repeatCount >= 3) {
            const errorEvent: AgentEvent = {
              type: 'error',
              message: `Loop detected: the model repeated the same tool call "${name}" 3 times in a row. Stopping.`,
            };
            persist({ events: [errorEvent, { type: 'done' }] });
            yield errorEvent;
            yield { type: 'done' };
            return;
          }

          const id = `call_${randomUUID()}`;
          const startEvent: AgentEvent = { type: 'tool_start', id, name, args };
          persistEvent(startEvent);
          yield startEvent;

          let outcome: ToolOutcome;
          const validation = !toolsDisabledByUser
            ? this.tools.validate(name, args)
            : { ok: false as const, output: 'Tools are disabled for this request.' };

          if (!validation.ok) {
            outcome = { ok: false, output: validation.output };
          } else {
            const tool = validation.tool;
            const parsedArgs = validation.args;
            let prechecked: ToolOutcome | null = null;
            if (tool.precheck) {
              try {
                prechecked = await tool.precheck(parsedArgs);
              } catch (error) {
                prechecked = { ok: false, output: `${tool.name} failed: ${errorMessage(error)}` };
              }
            }

            if (prechecked) {
              outcome = prechecked;
            } else {
              let allowed = true;
              if (safeNeedsPermission(tool, parsedArgs) && !this.permissions.isAllowed(tool.name)) {
                const preview = safePreview(tool, parsedArgs);
                const decisionPromise = this.permissions.request({ id, name: tool.name, preview });
                const finishPermission = startDebugActivity(runOptions.debug, 'permission', { id, tool: tool.name });
                const requestEvent: AgentEvent = { type: 'permission_request', id, name: tool.name, preview };
                persistEvent(requestEvent);
                yield requestEvent;
                let decision;
                try {
                  decision = await decisionPromise;
                  runOptions.debug?.('permission.decision', { id, decision });
                } finally {
                  finishPermission();
                }
                if (!signal?.aborted) {
                  persistEvent({ type: 'permission_decision', id, decision });
                }
                allowed = !signal?.aborted && decision !== 'deny';
              }

              if (signal?.aborted) {
                persistDone();
                yield { type: 'done' };
                return;
              }

              if (allowed) {
                const finishTool = startDebugActivity(runOptions.debug, 'tool', { id, tool: name });
                try {
                  outcome = await this.tools.runValidated(tool, parsedArgs, {
                    signal,
                    callId: id,
                    ...(runOptions.session ? { sessionId: runOptions.session.sessionId } : {}),
                  });
                } finally {
                  finishTool();
                }
              } else {
                outcome = { ok: false, output: DENIED_MESSAGE };
              }
            }
          }

          if (signal?.aborted) {
            const resultEvent: AgentEvent = {
              type: 'tool_result',
              id,
              ok: false,
              output: INTERRUPTED_TOOL_OUTPUT,
              interrupted: true,
            };
            const toolMessage: Message = {
              role: 'tool',
              tool_name: name,
              content: INTERRUPTED_TOOL_OUTPUT,
            };
            messages.push(toolMessage);
            persist({
              events: [resultEvent],
              messages: [toStoredMessage(toolMessage)],
            });
            yield resultEvent;
            persistDone();
            yield { type: 'done' };
            return;
          }

          const resultEvent: AgentEvent = { type: 'tool_result', id, ok: outcome.ok, output: outcome.output };
          let planEvent: PlanEvent | undefined;
          if (name === 'update_plan' && outcome.ok && validation.ok) {
            const steps = (validation.args as { steps: PlanStep[] }).steps;
            currentPlan = steps;
            planEvent = { type: 'plan', id, steps };
          }
          const toolMessage: Message = {
            role: 'tool',
            tool_name: name,
            content: outcome.output,
          };
          messages.push(toolMessage);
          persist({
            events: planEvent ? [resultEvent, planEvent] : [resultEvent],
            messages: [toStoredMessage(toolMessage)],
          });
          yield resultEvent;
          if (planEvent) yield planEvent;
        }
      }

      const errorEvent: AgentEvent = {
        type: 'error',
        message: `Stopped after ${this.maxIterations} iterations without a final answer.`,
      };
      persist({ events: [errorEvent, { type: 'done' }] });
      yield errorEvent;
      yield { type: 'done' };
    } catch (error) {
      if (signal?.aborted) {
        persistDone();
        yield { type: 'done' };
        return;
      }
      const errorEvent: AgentEvent = { type: 'error', message: `Agent error: ${errorMessage(error)}` };
      persist({ events: [errorEvent, { type: 'done' }] });
      yield errorEvent;
      yield { type: 'done' };
    }
  }
}
