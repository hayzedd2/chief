import { randomUUID } from 'node:crypto';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4FinishReason,
  LanguageModelV4GenerateResult,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';
import { createOllama } from 'ollama-ai-provider-v2';
import type { ChatRequest, ChatResponse, Message, ToolCall } from 'ollama';
import { logStreamDebug } from './streamDebug.js';

export const KEEP_ALIVE = '30m';
export const DEFAULT_MODEL = 'qwen3.5:4b';
export const NUM_CTX = 16_384;
/** Main agent sampling: enough variety to escape repeated failed actions. */
export const TEMPERATURE = 0.7;
/** Deterministic short background title generation. */
export const TITLE_TEMPERATURE = 0.2;

export type ChatStream = AsyncIterable<ChatResponse> & { abort?: () => void };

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

interface OllamaProviderOptions {
  think?: boolean;
  options?: Record<string, unknown>;
}

function normalizeProviderOptions(providerOptions: unknown): OllamaProviderOptions {
  if (!providerOptions || typeof providerOptions !== 'object') return {};
  const ollama = (providerOptions as { ollama?: unknown }).ollama;
  if (!ollama || typeof ollama !== 'object') return {};
  return ollama as OllamaProviderOptions;
}

function toolResultText(output: {
  type: string;
  value?: unknown;
  reason?: string;
}): string {
  switch (output.type) {
    case 'text':
    case 'error-text':
      return String(output.value ?? '');
    case 'content':
    case 'json':
    case 'error-json':
      return JSON.stringify(output.value ?? null);
    case 'execution-denied':
      return output.reason ?? 'Tool execution was denied.';
    default:
      return JSON.stringify(output.value ?? output);
  }
}

function parseToolArguments(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through to an empty argument object.
    }
    return {};
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function promptToOllamaMessages(prompt: LanguageModelV4Prompt): Message[] {
  const messages: Message[] = [];
  for (const message of prompt) {
    if (message.role === 'system') {
      messages.push({ role: 'system', content: message.content });
      continue;
    }
    if (message.role === 'user') {
      const content = message.content
        .map((part) => (part.type === 'text' ? part.text : ''))
        .filter(Boolean)
        .join('');
      messages.push({ role: 'user', content });
      continue;
    }
    if (message.role === 'assistant') {
      let text = '';
      let thinking = '';
      const toolCalls: ToolCall[] = [];
      for (const part of message.content) {
        if (part.type === 'text') text += part.text;
        else if (part.type === 'reasoning') thinking += part.text;
        else if (part.type === 'tool-call') {
          toolCalls.push({
            function: {
              name: part.toolName,
              arguments: parseToolArguments(part.input),
            },
          });
        }
      }
      messages.push({
        role: 'assistant',
        content: text,
        ...(thinking ? { thinking } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }
    if (message.role === 'tool') {
      for (const part of message.content) {
        if (part.type !== 'tool-result') continue;
        messages.push({
          role: 'tool',
          tool_name: part.toolName,
          content: toolResultText(part.output as { type: string; value?: unknown; reason?: string }),
        });
      }
    }
  }
  return messages;
}

interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

function normalizeToolCall(call: ToolCall & { id?: string }): NormalizedToolCall {
  return {
    id: call.id ?? `call_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    name: call.function.name,
    arguments: parseToolArguments(call.function.arguments),
  };
}

function usageFromResponse(response: ChatResponse): LanguageModelV4Usage {
  const promptTokens = response.prompt_eval_count ?? 0;
  const evalTokens = response.eval_count ?? 0;
  return {
    inputTokens: {
      total: promptTokens,
      noCache: promptTokens,
      cacheRead: 0,
      cacheWrite: 0,
    },
    outputTokens: {
      total: evalTokens,
      text: evalTokens,
      reasoning: 0,
    },
  };
}

function finishReasonFromResponse(
  response: ChatResponse,
  hasToolCalls: boolean,
): LanguageModelV4FinishReason {
  if (hasToolCalls) {
    return { unified: 'tool-calls', raw: response.done_reason ?? 'tool_calls' };
  }
  const raw = response.done_reason;
  switch (raw) {
    case 'length':
      return { unified: 'length', raw };
    case 'content_filter':
      return { unified: 'content-filter', raw };
    case 'stop':
      return { unified: 'stop', raw };
    default:
      return { unified: 'stop', raw: raw ?? 'stop' };
  }
}

class ChatClientLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = 'v4' as const;
  readonly provider = 'ollama';
  readonly modelId: string;
  readonly supportedUrls: Record<string, RegExp[]> = {};
  private readonly client: ChatClient;

  constructor(client: ChatClient, modelId: string) {
    this.client = client;
    this.modelId = modelId;
  }

  private buildRequest(
    options: LanguageModelV4CallOptions,
    stream: boolean,
  ): ChatRequest & { stream: boolean } {
    const ollamaOptions = normalizeProviderOptions(options.providerOptions);
    const requestOptions: Record<string, unknown> = { ...(ollamaOptions.options ?? {}) };
    if (options.temperature !== undefined) requestOptions.temperature = options.temperature;
    if (options.topP !== undefined) requestOptions.top_p = options.topP;

    const tools = (options.tools ?? [])
      .filter((tool) => tool.type === 'function')
      .map((tool) => ({
        type: 'function' as const,
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }));

    return {
      model: this.modelId,
      messages: promptToOllamaMessages(options.prompt),
      ...(tools.length > 0 ? { tools } : {}),
      stream,
      think: Boolean(ollamaOptions.think ?? false),
      keep_alive: KEEP_ALIVE,
      options: requestOptions,
    } as ChatRequest & { stream: boolean };
  }

  async doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
    const request = this.buildRequest(options, false);
    const response = await this.client.chat(request as ChatRequest & { stream: false });
    const toolCalls = (response.message?.tool_calls ?? []).map((call) =>
      normalizeToolCall(call as ToolCall & { id?: string }),
    );
    const content: LanguageModelV4GenerateResult['content'] = [];
    if (response.message?.thinking) {
      content.push({ type: 'reasoning', text: response.message.thinking });
    }
    if (response.message?.content) {
      content.push({ type: 'text', text: response.message.content });
    }
    for (const call of toolCalls) {
      content.push({
        type: 'tool-call',
        toolCallId: call.id,
        toolName: call.name,
        input: JSON.stringify(call.arguments),
      });
    }
    return {
      content,
      finishReason: finishReasonFromResponse(response, toolCalls.length > 0),
      usage: usageFromResponse(response),
      warnings: [],
    };
  }

  async doStream(options: LanguageModelV4CallOptions): Promise<{
    stream: ReadableStream<LanguageModelV4StreamPart>;
    request?: { body?: unknown };
    response?: { headers?: Record<string, string> };
    warnings: [];
  }> {
    const request = this.buildRequest(options, true);
    const connectStartedAt = Date.now();
    logStreamDebug('model.request', {
      model: this.modelId,
      stream: request.stream,
      think: Boolean(request.think),
      toolCount: (request.tools ?? []).length,
    });
    const result = await this.client.chat(request as ChatRequest & { stream: true });
    logStreamDebug('model.connected', {
      model: this.modelId,
      elapsedMs: Date.now() - connectStartedAt,
    });
    const inner = isChatStream(result)
      ? result
      : (async function* () {
          yield result;
        })();

    const modelId = this.modelId;
    const textId = `text-${randomUUID().slice(0, 8)}`;
    const reasoningId = `reasoning-${randomUUID().slice(0, 8)}`;
    let textStarted = false;
    let reasoningStarted = false;

    async function* convert(): AsyncGenerator<LanguageModelV4StreamPart> {
      let final: ChatResponse | undefined;
      let hasToolCalls = false;
      let chunkSeq = 0;
      yield { type: 'stream-start', warnings: [] };
      for await (const chunk of inner) {
        final = chunk;
        const receivedAt = Date.now();
        chunkSeq += 1;
        const streamDebug = { seq: chunkSeq, receivedAt };
        const thinking = chunk.message?.thinking;
        const delta = chunk.message?.content;
        const chunkToolCalls = chunk.message?.tool_calls ?? [];
        logStreamDebug('model.chunk', {
          seq: chunkSeq,
          at: receivedAt,
          contentChars: typeof delta === 'string' ? delta.length : 0,
          thinkingChars: typeof thinking === 'string' ? thinking.length : 0,
          toolCalls: chunkToolCalls.length,
          done: chunk.done === true,
        });
        if (typeof thinking === 'string' && thinking !== '') {
          if (!reasoningStarted) {
            reasoningStarted = true;
            yield { type: 'reasoning-start', id: reasoningId };
          }
          yield {
            type: 'reasoning-delta',
            id: reasoningId,
            delta: thinking,
            providerMetadata: { ollama: { streamDebug } },
          };
        }
        if (typeof delta === 'string' && delta !== '') {
          const finalOnly = chunk.done === true && !textStarted;
          if (!textStarted) {
            textStarted = true;
            yield { type: 'text-start', id: textId };
          }
          yield {
            type: 'text-delta',
            id: textId,
            delta,
            providerMetadata: {
              ollama: {
                ...(finalOnly ? { finalOnly: true } : {}),
                streamDebug,
              },
            },
          };
        }
        for (const rawCall of chunkToolCalls) {
          const call = normalizeToolCall(rawCall as ToolCall & { id?: string });
          hasToolCalls = true;
          const args = JSON.stringify(call.arguments);
          yield { type: 'tool-input-start', id: call.id, toolName: call.name };
          yield { type: 'tool-input-delta', id: call.id, delta: args };
          yield { type: 'tool-input-end', id: call.id };
          yield {
            type: 'tool-call',
            toolCallId: call.id,
            toolName: call.name,
            input: args,
          };
        }
      }
      if (textStarted) yield { type: 'text-end', id: textId };
      if (reasoningStarted) yield { type: 'reasoning-end', id: reasoningId };
      logStreamDebug('model.end', {
        model: modelId,
        chunks: chunkSeq,
        promptTokens: final?.prompt_eval_count ?? 0,
        evalTokens: final?.eval_count ?? 0,
        promptEvalMs: Math.round((final?.prompt_eval_duration ?? 0) / 1_000_000),
        evalMs: Math.round((final?.eval_duration ?? 0) / 1_000_000),
        totalMs: Math.round((final?.total_duration ?? 0) / 1_000_000),
        toolCalls: hasToolCalls,
      });
      const response =
        final ??
        ({
          model: modelId,
          created_at: new Date().toISOString(),
          message: { role: 'assistant', content: '' },
          done: true,
        } as unknown as ChatResponse);
      yield {
        type: 'finish',
        finishReason: finishReasonFromResponse(response, hasToolCalls),
        usage: usageFromResponse(response),
        providerMetadata: {
          ollama: {
            totalDurationNs: response.total_duration ?? 0,
            evalDurationNs: response.eval_duration ?? 0,
            promptEvalDurationNs: response.prompt_eval_duration ?? 0,
            loadDurationNs: response.load_duration ?? 0,
            ...(typeof (response as ChatResponse & { prompt_eval_cached_count?: number }).prompt_eval_cached_count === 'number'
              ? {
                  promptEvalCachedCount: (response as ChatResponse & { prompt_eval_cached_count?: number })
                    .prompt_eval_cached_count,
                }
              : {}),
          },
        },
      };
    }

    const iterator = convert();
    return {
      stream: new ReadableStream<LanguageModelV4StreamPart>({
        async pull(controller) {
          try {
            const next = await iterator.next();
            if (next.done) controller.close();
            else controller.enqueue(next.value);
          } catch (error) {
            controller.error(error);
          }
        },
        async cancel() {
          await iterator.return?.(undefined);
        },
      }),
      request: { body: request },
      warnings: [],
    };
  }
}

function ollamaBaseURL(): string {
  const host = process.env.OLLAMA_HOST?.trim();
  if (!host) return 'http://127.0.0.1:11434/api';
  const url = host.includes('://') ? host : `http://${host}`;
  return `${url.replace(/\/$/, '')}/api`;
}

async function keepAliveFetch(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> {
  if (init && typeof init.body === 'string') {
    try {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      if (body && typeof body === 'object' && typeof body.model === 'string') {
        const keepAlive =
          typeof body.keep_alive === 'string' ? body.keep_alive : KEEP_ALIVE;
        logStreamDebug('http.request', {
          url: String(input),
          model: body.model,
          stream: body.stream === true,
          think: body.think === true,
          keepAlive,
        });
        if (typeof body.keep_alive !== 'string') {
          init = { ...init, body: JSON.stringify({ ...body, keep_alive: KEEP_ALIVE }) };
        }
      }
    } catch {
      // Leave non-JSON request bodies untouched.
    }
  }
  return fetch(input, init);
}

class StreamDebugLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = 'v4' as const;
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls: LanguageModelV4['supportedUrls'];

  constructor(private readonly inner: LanguageModelV4) {
    this.provider = inner.provider;
    this.modelId = inner.modelId;
    this.supportedUrls = inner.supportedUrls;
  }

  doGenerate(options: LanguageModelV4CallOptions) {
    return this.inner.doGenerate(options);
  }

  async doStream(options: LanguageModelV4CallOptions) {
    const modelId = this.modelId;
    const startedAt = Date.now();
    logStreamDebug('model.request', {
      model: modelId,
      provider: this.provider,
      stream: true,
      toolCount: (options.tools ?? []).length,
      temperature: options.temperature ?? 0,
    });
    const result = await this.inner.doStream(options);
    logStreamDebug('model.connected', {
      model: modelId,
      elapsedMs: Date.now() - startedAt,
    });
    const reader = result.stream.getReader();
    let seq = 0;
    let chunks = 0;
    let closed = false;
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            if (!closed) {
              closed = true;
              logStreamDebug('model.end', { model: modelId, chunks });
            }
            controller.close();
            return;
          }
          const part = value;
          const receivedAt = Date.now();
          if (part.type === 'text-delta' || part.type === 'reasoning-delta') {
            seq += 1;
            chunks += 1;
            const delta = part.delta;
            logStreamDebug('model.chunk', {
              seq,
              at: receivedAt,
              type: part.type,
              chars: delta.length,
            });
            // ollama-ai-provider-v2 emits a zero-length text-delta after
            // text-end when Ollama's final done chunk carries content: "".
            // Forwarding it trips the AI SDK's strict part lifecycle with
            // "text part <id> not found", so drop empty deltas here.
            if (delta === '') return;
            const existing =
              part.providerMetadata &&
              typeof part.providerMetadata.ollama === 'object' &&
              part.providerMetadata.ollama !== null
                ? (part.providerMetadata.ollama as Record<string, unknown>)
                : {};
            controller.enqueue({
              ...part,
              providerMetadata: {
                ...(part.providerMetadata ?? {}),
                ollama: { ...existing, streamDebug: { seq, receivedAt } },
              },
            });
            return;
          }
          if (part.type === 'finish') {
            const usage = part.usage as {
              inputTokens?: { total?: number };
              outputTokens?: { total?: number };
            };
            const meta =
              part.providerMetadata &&
              typeof part.providerMetadata.ollama === 'object' &&
              part.providerMetadata.ollama !== null
                ? (part.providerMetadata.ollama as Record<string, unknown>)
                : {};
            logStreamDebug('model.finish', {
              model: modelId,
              chunks,
              promptTokens: usage?.inputTokens?.total ?? 0,
              evalTokens: usage?.outputTokens?.total ?? 0,
              promptEvalMs:
                typeof meta.promptEvalDurationNs === 'number'
                  ? Math.round(meta.promptEvalDurationNs / 1_000_000)
                  : 0,
              evalMs:
                typeof meta.evalDurationNs === 'number'
                  ? Math.round(meta.evalDurationNs / 1_000_000)
                  : 0,
            });
          }
          if (part.type === 'error') {
            logStreamDebug('model.error', { model: modelId, chunks });
          }
          controller.enqueue(part);
        } catch (error) {
          if (!closed) {
            closed = true;
            logStreamDebug('model.error', { model: modelId, chunks });
          }
          controller.error(error);
        }
      },
      cancel(reason) {
        if (!closed) {
          closed = true;
          logStreamDebug('model.cancel', { model: modelId, chunks });
        }
        return reader.cancel(reason).catch(() => undefined);
      },
    });
    return { ...result, stream };
  }
}

export function createOllamaLanguageModel(modelId: string): LanguageModelV4 {
  const provider = createOllama({
    baseURL: ollamaBaseURL(),
    fetch: keepAliveFetch,
  });
  return new StreamDebugLanguageModel(provider(modelId) as unknown as LanguageModelV4);
}

export interface LanguageModelOptions {
  model: string;
  client?: ChatClient;
}

export function createLanguageModel(options: LanguageModelOptions): LanguageModelV4 {
  if (options.client) return new ChatClientLanguageModel(options.client, options.model);
  return createOllamaLanguageModel(options.model);
}
