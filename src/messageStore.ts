import type { ModelMessage } from 'ai';
import type { ToolCall } from 'ollama';
import type { StoredMessage } from './db.js';

function parseArguments(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
    return {};
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/**
 * Convert Chief's persisted message rows into AI SDK model messages.
 * System rows are skipped because instructions are passed separately.
 * Tool call ids are reconstructed by position for legacy rows that predate
 * provider tool call ids.
 */
export function storedMessagesToModelMessages(
  messages: readonly StoredMessage[],
): ModelMessage[] {
  const result: ModelMessage[] = [];
  let pendingCalls: Array<{ id: string; name: string }> = [];
  let callCounter = 0;

  for (const message of messages) {
    if (message.role === 'system') continue;

    if (message.role === 'user') {
      result.push({ role: 'user', content: message.content });
      pendingCalls = [];
      continue;
    }

    if (message.role === 'assistant') {
      const parts: Array<
        | { type: 'text'; text: string }
        | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
      > = [];
      if (message.content) parts.push({ type: 'text', text: message.content });
      pendingCalls = [];
      for (const rawCall of message.tool_calls ?? []) {
        const call = rawCall as ToolCall & { id?: string };
        const id = call.id ?? `call_legacy_${callCounter++}`;
        parts.push({
          type: 'tool-call',
          toolCallId: id,
          toolName: call.function.name,
          input: parseArguments(call.function.arguments),
        });
        pendingCalls.push({ id, name: call.function.name });
      }
      if (parts.length > 0) {
        result.push({ role: 'assistant', content: parts });
      }
      continue;
    }

    if (message.role === 'tool') {
      const pending = pendingCalls.shift();
      const toolCallId = pending?.id ?? `call_legacy_tool_${callCounter++}`;
      const toolName = message.tool_name ?? pending?.name ?? 'tool';
      result.push({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId,
            toolName,
            output: { type: 'text', value: message.content },
          },
        ],
      });
    }
  }

  return result;
}

export interface ModelCallAssistantMessage {
  role: 'assistant';
  content?: string;
  toolCalls?: ToolCall[];
}

export function assistantMessageFromParts(parts: ReadonlyArray<unknown>): ModelCallAssistantMessage | null {
  let content = '';
  const toolCalls: ToolCall[] = [];
  for (const rawPart of parts) {
    if (!rawPart || typeof rawPart !== 'object') continue;
    const part = rawPart as { type?: string; text?: string; toolCallId?: string; toolName?: string; input?: unknown };
    if (part.type === 'text') content += part.text ?? '';
    else if (part.type === 'tool-call') {
      const call = {
        ...(part.toolCallId ? { id: part.toolCallId } : {}),
        function: {
          name: part.toolName ?? '',
          arguments: parseArguments(part.input),
        },
      } as ToolCall;
      toolCalls.push(call);
    }
  }
  if (content === '' && toolCalls.length === 0) return null;
  return {
    role: 'assistant',
    content,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}
