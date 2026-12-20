import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Ollama } from 'ollama';
import type { ChatRequest, ChatResponse, Message, ToolCall } from 'ollama';
import type { AgentEvent } from './events.js';
import { PermissionManager } from './permissions.js';
import {
  createToolRegistry,
  defaultWorkspaceRoot,
  type ToolDef,
  type ToolOutcome,
  type ToolRegistry,
} from './tools.js';

export const DEFAULT_MODEL = 'qwen3.5:4b';
export const MAX_ITERATIONS = 10;
export const NUM_CTX = 16_384;
export const TEMPERATURE = 0.2;
export const DENIED_MESSAGE = 'User denied this action.';

export const SYSTEM_PROMPT = [
  'You are Chief, a small coding agent working only inside the ./workspace folder.',
  'All tool paths are relative to ./workspace: use "hello.ts", never "workspace/hello.ts".',
  'Use the tools to inspect and change files; never claim an action succeeded unless its tool result says it did.',
  'If a tool result says "User denied this action.", say the file was not created or changed because permission was denied.',
  'If a tool reports an error, explain it briefly. Read a file before editing it; make small complete edits; keep files runnable; when finished, say what you did.',
].join('\n');

export interface ChatClient {
  chat(request: ChatRequest & { stream?: false }): Promise<ChatResponse>;
}

export interface UsageInfo {
  promptTokens: number;
  evalTokens: number;
  totalTokens: number;
}

export interface RunOptions {
  signal?: AbortSignal;
  history?: Message[];
  model?: string;
  think?: boolean;
  onUsage?: (usage: UsageInfo) => void;
  onThinking?: (thinking: string) => void;
}

export interface AgentOptions {
  model?: string;
  workspaceRoot?: string;
  permissions?: PermissionManager;
  client?: ChatClient;
  think?: boolean;
  logDir?: string;
  maxIterations?: number;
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

export class Agent {
  readonly model: string;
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
    this.maxIterations = options.maxIterations ?? MAX_ITERATIONS;
    this.tools = createToolRegistry(options.workspaceRoot ?? defaultWorkspaceRoot());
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
    yield { type: 'user_message', text: prompt };

    const model = runOptions.model?.trim() || this.model;
    const think = runOptions.think ?? this.think;
    const signal = runOptions.signal;
    const messages: Message[] = runOptions.history ?? [
      { role: 'system', content: SYSTEM_PROMPT },
    ];
    if (messages.length === 0 || messages[0]?.role !== 'system') {
      messages.unshift({ role: 'system', content: SYSTEM_PROMPT });
    }
    messages.push({ role: 'user', content: prompt });

    let lastSignature: string | null = null;
    let repeatCount = 0;

    try {
      for (let iteration = 0; iteration < this.maxIterations; iteration += 1) {
        if (signal?.aborted) {
          yield { type: 'done' };
          return;
        }

        let response: ChatResponse;
        try {
          response = await this.client.chat({
            model,
            messages,
            tools: this.tools.toOllamaTools(),
            think,
            stream: false,
            options: {
              num_ctx: NUM_CTX,
              temperature: TEMPERATURE,
            },
          });
        } catch (error) {
          if (signal?.aborted) {
            yield { type: 'done' };
            return;
          }
          yield { type: 'error', message: `Ollama request failed: ${errorMessage(error)}` };
          yield { type: 'done' };
          return;
        }

        await this.logModelResponse(iteration, response);

        if (runOptions.onUsage) {
          const promptTokens = typeof response.prompt_eval_count === 'number' ? response.prompt_eval_count : 0;
          const evalTokens = typeof response.eval_count === 'number' ? response.eval_count : 0;
          runOptions.onUsage({
            promptTokens,
            evalTokens,
            totalTokens: promptTokens + evalTokens,
          });
        }

        if (signal?.aborted) {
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
            messages.push({
              role: 'assistant',
              content,
              ...(typeof message.thinking === 'string' && message.thinking !== ''
                ? { thinking: message.thinking }
                : {}),
            });
            yield { type: 'assistant_text', text: content };
          }
          yield { type: 'done' };
          return;
        }

        // Keep the assistant turn (including thinking, if any) in history for the model.
        messages.push({
          role: 'assistant',
          content,
          ...(typeof message.thinking === 'string' && message.thinking !== ''
            ? { thinking: message.thinking }
            : {}),
          tool_calls: toolCalls,
        });

        for (const rawCall of toolCalls) {
          if (signal?.aborted) {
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
            yield {
              type: 'error',
              message: `Loop detected: the model repeated the same tool call "${name}" 3 times in a row. Stopping.`,
            };
            yield { type: 'done' };
            return;
          }

          const id = `call_${randomUUID()}`;
          yield { type: 'tool_start', id, name, args };

          let outcome: ToolOutcome;
          const validation = this.tools.validate(name, args);

          if (!validation.ok) {
            outcome = { ok: false, output: validation.output };
          } else {
            const tool = validation.tool;
            const parsedArgs = validation.args;
            let allowed = true;

            if (safeNeedsPermission(tool, parsedArgs) && !this.permissions.isAllowed(tool.name)) {
              const preview = safePreview(tool, parsedArgs);
              const decisionPromise = this.permissions.request({ id, name: tool.name, preview });
              yield { type: 'permission_request', id, name: tool.name, preview };
              const decision = await decisionPromise;
              allowed = !signal?.aborted && decision !== 'deny';
            }

            if (signal?.aborted) {
              yield { type: 'done' };
              return;
            }

            outcome = allowed
              ? await this.tools.runValidated(tool, parsedArgs)
              : { ok: false, output: DENIED_MESSAGE };
          }

          yield { type: 'tool_result', id, ok: outcome.ok, output: outcome.output };
          messages.push({
            role: 'tool',
            tool_name: name,
            content: outcome.output,
          });
        }
      }

      yield {
        type: 'error',
        message: `Stopped after ${this.maxIterations} iterations without a final answer.`,
      };
      yield { type: 'done' };
    } catch (error) {
      if (signal?.aborted) {
        yield { type: 'done' };
        return;
      }
      yield { type: 'error', message: `Agent error: ${errorMessage(error)}` };
      yield { type: 'done' };
    }
  }
}
