import type { Message } from 'ollama';

/** Approximate input budget, leaving room in the 16K window for generation. */
export const INPUT_TOKEN_BUDGET = 12_000;
const SUMMARY_CHARS = 3_000;

/** A conservative estimate for mixed prose and source code, not a tokenizer. */
export function estimateTokens(value: unknown): number {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  return Math.ceil(text.length / 3);
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.7);
  return `${text.slice(0, head)}\n...[omitted]...\n${text.slice(-(max - head))}`;
}

function callDescription(message: Message): string {
  return (message.tool_calls ?? []).map((call) => {
    const args = call.function.arguments as Record<string, unknown>;
    const path = typeof args?.path === 'string' ? ` path=${JSON.stringify(args.path)}` : '';
    return `${call.function.name}${path}`;
  }).join(', ');
}

/**
 * Build a model-only view. The original messages remain untouched for storage
 * and the UI. Collapse only complete assistant/tool exchanges.
 */
export function compactModelContext(
  messages: readonly Message[],
  toolSchemaTokens: number,
  budget = INPUT_TOKEN_BUDGET,
): { messages: Message[]; estimatedTokens: number; originalTokens: number; compactedGroups: number; droppedTurns: number } {
  const originalTokens = estimateTokens(messages) + toolSchemaTokens;
  const groups: Array<{ messages: Message[]; toolGroup: boolean; collapsed: boolean }> = [];
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!;
    const count = message.role === 'assistant' ? message.tool_calls?.length ?? 0 : 0;
    const following = messages.slice(i + 1, i + 1 + count);
    if (count > 0 && following.length === count && following.every((item) => item.role === 'tool')) {
      groups.push({ messages: [message, ...following], toolGroup: true, collapsed: false });
      i += count;
    } else {
      groups.push({ messages: [message], toolGroup: false, collapsed: false });
    }
  }
  const toolGroups = groups.filter((group) => group.toolGroup);
  const collapse = (group: typeof groups[number]): void => {
    const [assistant, ...results] = group.messages;
    const descriptions = results.map((result) =>
      `${result.tool_name ?? 'tool'}: ${clip(String(result.content ?? ''), 400)}`,
    );
    const text = [
      'Completed tool activity (already executed; do not repeat these calls or rewrite files from memory; use read_file if you need current contents):',
      callDescription(assistant!),
      ...descriptions,
      ...(assistant!.content ? [clip(String(assistant!.content), 400)] : []),
    ].join('\n');
    group.messages = [{ role: 'assistant', content: text }];
    group.collapsed = true;
  };
  const flatten = () => groups.flatMap((group) => group.messages);
  const size = () => estimateTokens(flatten()) + toolSchemaTokens;
  if (size() > budget) {
    // Keep earlier file writes intact while they fit. Only summarize old tool
    // activity once the request actually exceeds the input budget, otherwise
    // the model forgets files it just created and starts rewriting them.
    for (const group of toolGroups) {
      if (size() <= budget) break;
      if (group.collapsed) continue;
      const calls = group.messages[0]?.tool_calls ?? [];
      const largeMutation = calls.some((call) =>
        ['write_file', 'edit_file'].includes(call.function.name) &&
        JSON.stringify(call.function.arguments).length > 1200
      );
      if (largeMutation) collapse(group);
    }
    for (const group of toolGroups) {
      if (size() <= budget) break;
      if (!group.collapsed) collapse(group);
    }
  }

  let droppedTurns = 0;
  const notes: string[] = [];
  // Remove whole older turns, retaining the system prompt and current user turn.
  const summaryReserve = Math.min(1_000, Math.floor(budget * 0.1));
  while (size() > budget - (droppedTurns ? summaryReserve : 0)) {
    const firstUser = groups.findIndex((group) => group.messages[0]?.role === 'user');
    const nextUser = groups.findIndex((group, index) => index > firstUser && group.messages[0]?.role === 'user');
    if (firstUser < 0 || nextUser < 0) break;
    const removed = groups.splice(firstUser, nextUser - firstUser).flatMap((group) => group.messages);
    droppedTurns += 1;
    for (const message of removed) {
      if (message.role === 'assistant' && message.tool_calls?.length) {
        notes.push(`tool activity: ${clip(callDescription(message), 240)}`);
      } else if (message.role === 'tool') {
        notes.push(`${message.tool_name ?? 'tool'} result: ${clip(String(message.content ?? ''), 240)}`);
      } else if (message.role === 'user' || message.role === 'assistant') {
        notes.push(`${message.role}: ${clip(String(message.content ?? ''), 240)}`);
      }
    }
  }
  if (notes.length) {
    const summary: Message = {
      role: 'assistant',
      content: `Earlier conversation excerpts (full transcript is stored):\n${clip(notes.join('\n'), SUMMARY_CHARS)}`,
    };
    const index = groups.findIndex((group) => group.messages[0]?.role === 'user');
    groups.splice(Math.max(0, index), 0, { messages: [summary], toolGroup: false, collapsed: false });
  }
  const result = flatten();
  return {
    messages: result,
    estimatedTokens: estimateTokens(result) + toolSchemaTokens,
    originalTokens,
    compactedGroups: toolGroups.filter((group) => group.collapsed).length,
    droppedTurns,
  };
}

/** Honor an explicit request for a tool-free answer throughout this run. */
export function explicitlyWithoutTools(prompt: string): boolean {
  return /\b(?:do not|don't|without)\s+(?:use|using)\s+(?:any\s+)?tools\b/i.test(prompt);
}

