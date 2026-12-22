import { pruneMessages, type ModelMessage } from 'ai';

/** A conservative estimate for mixed prose and source code, not a tokenizer. */
export function estimateTokens(value: unknown): number {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  return Math.ceil(text.length / 3);
}

/** Keep recent tool activity while dropping older tool call/result pairs. */
export function pruneStepMessages(messages: ModelMessage[]): ModelMessage[] {
  return pruneMessages({ messages, toolCalls: 'before-last-3-messages' });
}

/** Honor an explicit request for a tool-free answer throughout this run. */
export function explicitlyWithoutTools(prompt: string): boolean {
  return /\b(?:do not|don't|without)\s+(?:use|using)\s+(?:any\s+)?tools\b/i.test(prompt);
}
