import type { ChatRequest } from 'ollama';
import { KEEP_ALIVE, sharedModelOptions, TITLE_TEMPERATURE } from './agent.js';

export type TitleVariant = 'plain' | 'structured';
export type Rejection = 'empty' | 'too-many-words' | 'too-long' | 'filler' | 'generic' | 'copied';
export type TitleValidation = { title: string; reason: null } | { title: null; reason: Rejection };

const MAX_TITLE_INPUT_CHARS = 300;
const MAX_TITLE_WORDS = 6;
const MAX_TITLE_CHARS = 40;
const MAX_PROMPT_FILES = 3;
const MAX_REPLY_CHARS = 200;
const FALLBACK_TITLE_WORDS = 5;

const VAGUE_MESSAGE = /^(hi|hello|hey|continue|fix this|help|test)[!.?\s]*$/i;
const SMALL_TALK_MESSAGE =
  /^(?:(?:hi+|hey+|hello+|hiya|howdy|yo|sup|greetings)(?:[ ,]+(?:there|chief|again))?|good (?:morning|afternoon|evening)(?:[ ,]+(?:there|chief))?|thanks(?:[ ,]+(?:a lot|again|chief))?|thank you(?:[ ,]+(?:so much|again|chief))?|thx|how are you(?: doing)?|how(?:'s|’s| is) it going)$/i;
const FILLER_TITLE = /^(sure\b|here(?:'s| is| are)\b|i['’]m sorry\b|as an ai\b|sorry\b)/i;
const GENERIC_TITLE = /^(new chat|chat|conversation|untitled)$/i;
const FALLBACK_PREFIX =
  /^(?:can you|could you|please|help me|i want to|i need to|how do i|let['’]s)\s+/i;

export const QUALITY_SYSTEM = `Write a title describing the user's software task. Use 2–5 words, preferably 3–4. Sentence case. Preserve file names and identifiers exactly. No quotes or trailing punctuation. Do not answer the message.
"Run the tests" -> Run project tests
"How does the parser work?" -> Explain parser behavior
"The login button crashes" -> Fix login crash
"Update main.go imports" -> Update main.go imports`;

/**
 * Build the bounded prompt sent to the title model. Vague or very short
 * messages get the first assistant reply for context plus any file names the
 * first turn touched.
 */
export function buildTitleInput(
  first: string,
  files: readonly string[] = [],
  reply = '',
): string {
  const message = first.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_INPUT_CHARS);
  const names = [
    ...new Set(
      files
        .map((file) => file.split(/[\\/]/).pop() ?? '')
        .filter(Boolean),
    ),
  ].slice(0, MAX_PROMPT_FILES);
  const vague = message.length < 15 || VAGUE_MESSAGE.test(message);
  const parts = [message];
  if (names.length > 0) parts.push(`Files: ${names.join(', ')}`);
  if (vague && reply.trim()) {
    const context = reply.replace(/\s+/g, ' ').trim().slice(0, MAX_REPLY_CHARS);
    if (context) parts.push(`Assistant reply: ${context}`);
  }
  return parts.join('\n');
}

/** Normalize one model title, stripping wrappers, labels, and punctuation. */
export function cleanTitle(raw: string): string {
  let text =
    raw
      .replace(/<think\b[^>]*>[\s\S]*?<\/think\s*>/gi, '')
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim() ?? '';

  for (let pass = 0; pass < 4; pass += 1) {
    text = text
      .replace(/^(?:#{1,6}\s*|[-*+]\s+|>\s*)/, '')
      .replace(/^["'“”‘’`*_]+|["'“”‘’`*_]+$/g, '')
      .trim()
      .replace(/^title\s*:\s*/i, '')
      .replace(/[.!?,:;。！？，；：…]+$/g, '')
      .trim();
  }
  return text.replace(/\s+/g, ' ');
}

/** Detect greetings/small talk that should not be sent to the title model. */
export function isSmallTalkMessage(first: string): boolean {
  const message = first
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[!.?]+$/g, '');
  return SMALL_TALK_MESSAGE.test(message);
}

/** Accept a short, specific task title or explain why it was rejected. */
export function validateTitle(raw: string, first: string): TitleValidation {
  const title = cleanTitle(raw);
  const reject = (reason: Rejection): TitleValidation => ({ title: null, reason });

  if (!title) return reject('empty');
  if (title.split(' ').length > MAX_TITLE_WORDS) return reject('too-many-words');
  if (title.length > MAX_TITLE_CHARS) return reject('too-long');
  if (FILLER_TITLE.test(title)) return reject('filler');
  if (GENERIC_TITLE.test(title)) return reject('generic');

  const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, ' ').trim();
  const input = normalize(first);
  if (input.split(' ').length > MAX_TITLE_WORDS && input.startsWith(normalize(title))) {
    return reject('copied');
  }
  return { title, reason: null };
}

/** Deterministic fallback derived from the user's first message. */
export function qualityFallback(first: string): string {
  let text = first.replace(/\s+/g, ' ').trim();
  const identifiers = new Set<string>();
  text = text.replace(/\S*[./_][\w./-]+|\b[A-Za-z]+[A-Z][\w]*\b/g, (token) => {
    identifiers.add(token);
    return token;
  });
  text = text.replace(FALLBACK_PREFIX, '');
  text = text
    .split(' ')
    .slice(0, FALLBACK_TITLE_WORDS)
    .join(' ')
    .slice(0, MAX_TITLE_CHARS)
    .trim()
    .replace(/[.!?,:;]+$/g, '');
  if (!text) return 'New chat';
  if (!identifiers.has(text.split(' ')[0]!)) {
    text = text[0]!.toUpperCase() + text.slice(1);
  }
  return text;
}

export function qualityRequest(
  model: string,
  input: string,
  variant: TitleVariant,
  retry = false,
): ChatRequest & { stream: false } {
  const retryHint = retry ? '\nReturn only a specific 2–5 word task title.' : '';
  return {
    model,
    stream: false,
    think: false,
    keep_alive: KEEP_ALIVE,
    options: {
      ...sharedModelOptions(TITLE_TEMPERATURE),
      num_predict: 24,
    },
    ...(variant === 'structured'
      ? {
          format: {
            type: 'object',
            properties: { title: { type: 'string' } },
            required: ['title'],
          },
        }
      : {}),
    messages: [
      { role: 'system', content: QUALITY_SYSTEM },
      { role: 'user', content: input + retryHint },
    ],
  };
}

/** Extract raw text or the structured `title` field from a model response. */
export function extractTitle(raw: string, variant: TitleVariant): string {
  if (variant === 'plain') return raw;
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && 'title' in value) {
      const title = (value as { title?: unknown }).title;
      return typeof title === 'string' ? title : '';
    }
    return '';
  } catch {
    return '';
  }
}
