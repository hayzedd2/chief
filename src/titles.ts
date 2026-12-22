import type { ChatRequest, ChatResponse } from 'ollama';
import { KEEP_ALIVE, sharedModelOptions, TITLE_TEMPERATURE } from './agent.js';

export const TITLE_SYSTEM =
  'You write short titles for chat conversations about software work. Reply with only the title: 3 to 5 words, no quotes, no trailing punctuation.';

export const TITLE_MAX_CHARS = 40;
export const TITLE_MAX_WORDS = 8;
export const TITLE_NUM_PREDICT = 24;
export const TITLE_INPUT_CHARS = 500;
export const TITLE_REPLY_CHARS = 200;

export type TitleChat = (
  request: ChatRequest & { stream: false },
  signal: AbortSignal,
) => Promise<ChatResponse>;

/** Collapse whitespace and cap a first message at roughly 40 characters. */
export function fallbackTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New chat';
  if (clean.length <= TITLE_MAX_CHARS) return clean;
  return `${clean.slice(0, TITLE_MAX_CHARS - 1).trimEnd()}…`;
}

function stripWrappers(text: string): string {
  let value = text.trim();
  value = value.replace(/^(?:#{1,6}\s*|[-*+]\s+|>\s*)/, '');
  for (let pass = 0; pass < 3; pass += 1) {
    const next = value
      .replace(/^(\*\*|__|\*|_|~~|`)+/, '')
      .replace(/(\*\*|__|\*|_|~~|`)+$/, '')
      .replace(/^["'“”‘’]+/, '')
      .replace(/["'“”‘’]+$/, '')
      .trim();
    if (next === value) break;
    value = next;
  }
  return value;
}

function trimPunctuation(text: string): string {
  return text.replace(/[.!?,:;。！？，；：…]+$/g, '').trim();
}

/**
 * Turn raw model output into a small plain-text title, or return null when the
 * output is empty or too long to be a title (the caller then uses fallbackTitle).
 */
export function sanitizeTitle(raw: string): string | null {
  let text = raw
    .replace(/<think\b[^>]*>[\s\S]*?<\/think\s*>/gi, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!text) return null;

  for (let pass = 0; pass < 3; pass += 1) {
    const next = trimPunctuation(
      stripWrappers(text.replace(/^title\s*:\s*/i, '').trim()),
    );
    if (next === text) break;
    text = next;
  }

  text = trimPunctuation(text).replace(/\s+/g, ' ').trim();
  if (!text || text.split(' ').length > TITLE_MAX_WORDS) return null;

  if (text.length > TITLE_MAX_CHARS) {
    const clipped = text.slice(0, TITLE_MAX_CHARS);
    const boundary = clipped.lastIndexOf(' ');
    text = (boundary > 0 ? clipped.slice(0, boundary) : clipped).trim();
    text = trimPunctuation(text).replace(/\s+/g, ' ').trim();
  }

  return text || null;
}

export function buildTitleRequest(
  model: string,
  first: string,
  reply: string,
): ChatRequest & { stream: false } {
  const firstPart = first.slice(0, TITLE_INPUT_CHARS);
  const replyPart = reply.slice(0, TITLE_REPLY_CHARS);
  const userContent = replyPart
    ? `${firstPart}\n\nAssistant reply:\n${replyPart}`
    : firstPart;
  return {
    model,
    stream: false,
    think: false,
    keep_alive: KEEP_ALIVE,
    options: {
      ...sharedModelOptions(TITLE_TEMPERATURE),
      num_predict: TITLE_NUM_PREDICT,
    },
    messages: [
      { role: 'system', content: TITLE_SYSTEM },
      { role: 'user', content: userContent },
    ],
  };
}

export async function generateTitle(
  chat: TitleChat,
  model: string,
  first: string,
  reply: string,
  signal: AbortSignal,
): Promise<string | null> {
  if (signal.aborted) return null;
  let onAbort!: () => void;
  const aborted = new Promise<null>((resolve) => {
    onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const request = buildTitleRequest(model, first, reply);
    return await Promise.race([
      chat(request, signal).then((response) => {
        if (signal.aborted) return null;
        const content =
          typeof response.message?.content === 'string' ? response.message.content : '';
        return sanitizeTitle(content);
      }),
      aborted,
    ]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
