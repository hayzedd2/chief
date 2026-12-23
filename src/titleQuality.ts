import type { ChatRequest } from 'ollama';
import { KEEP_ALIVE, sharedModelOptions, TITLE_TEMPERATURE } from './agent.js';

export type TitleVariant = 'plain' | 'structured';
export const DEFAULT_TITLE_VARIANT: TitleVariant = 'plain';
export type Rejection = 'empty' | 'too-many-words' | 'too-long' | 'filler' | 'generic' | 'copied';
export type TitleValidation = { title: string; reason: null } | { title: null; reason: Rejection };

export const QUALITY_SYSTEM = `Write a title describing the user's software task. Use 2–5 words, preferably 3–4. Sentence case. Preserve file names and identifiers exactly. No quotes or trailing punctuation. Do not answer the message.
"Run the tests" -> Run project tests
"How does the parser work?" -> Explain parser behavior
"The login button crashes" -> Fix login crash
"Update main.go imports" -> Update main.go imports`;

export function buildTitleInput(first: string, files: readonly string[] = [], reply = ''): string {
  const message = first.replace(/\s+/g, ' ').trim().slice(0, 300);
  const names = [...new Set(files.map(file => file.split(/[\\/]/).pop() ?? '').filter(Boolean))].slice(0, 3);
  const vague = message.length < 15 || /^(hi|hello|hey|continue|fix this|help|test)[!.?\s]*$/i.test(message);
  return [message, ...(names.length ? ['Files: ' + names.join(', ')] : []),
    ...(vague && reply.trim() ? ['Assistant reply: ' + reply.replace(/\s+/g, ' ').trim().slice(0, 200)] : [])]
    .join('\n');
}

export function cleanTitle(raw: string): string {
  let text = raw.replace(/<think\b[^>]*>[\s\S]*?<\/think\s*>/gi, '').split(/\r?\n/).find(line => line.trim())?.trim() ?? '';
  for (let i = 0; i < 4; i++) {
    text = text.replace(/^(?:#{1,6}\s*|[-*+]\s+|>\s*)/, '')
      .replace(/^["'“”‘’`*_]+|["'“”‘’`*_]+$/g, '').trim()
      .replace(/^title\s*:\s*/i, '').replace(/[.!?,:;。！？，；：…]+$/g, '').trim();
  }
  return text.replace(/\s+/g, ' ');
}

export function validateTitle(raw: string, first: string): TitleValidation {
  const title = cleanTitle(raw);
  const reject = (reason: Rejection): TitleValidation => ({ title: null, reason });
  if (!title) return reject('empty');
  if (title.split(' ').length > 6) return reject('too-many-words');
  if (title.length > 40) return reject('too-long');
  if (/^(sure\b|here(?:'s| is| are)\b|i['’]m sorry\b|as an ai\b|sorry\b)/i.test(title)) return reject('filler');
  if (/^(new chat|chat|conversation|untitled)$/i.test(title)) return reject('generic');
  const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const input = normalize(first);
  if (input.split(' ').length > 6 && input.startsWith(normalize(title))) return reject('copied');
  return { title, reason: null };
}

export function qualityFallback(first: string): string {
  let text = first.replace(/\s+/g, ' ').trim();
  const identifiers = new Set<string>();
  text = text.replace(/\S*[./_][\w./-]+|\b[A-Za-z]+[A-Z][\w]*\b/g, token => {
    identifiers.add(token);
    return token;
  });
  text = text.replace(/^(?:can you|could you|please|help me|i want to|i need to|how do i|let['’]s)\s+/i, '');
  text = text.split(' ').slice(0, 5).join(' ').slice(0, 40).trim().replace(/[.!?,:;]+$/g, '');
  if (!text) return 'New chat';
  if (!identifiers.has(text.split(' ')[0]!)) text = text[0]!.toUpperCase() + text.slice(1);
  return text;
}

export function qualityRequest(model: string, input: string, variant: TitleVariant, retry = false): ChatRequest & {stream: false} {
  return {
    model, stream: false, think: false, keep_alive: KEEP_ALIVE,
    options: { ...sharedModelOptions(TITLE_TEMPERATURE), num_predict: 24 },
    ...(variant === 'structured' ? { format: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } } : {}),
    messages: [
      { role: 'system', content: QUALITY_SYSTEM },
      { role: 'user', content: input + (retry ? '\nReturn only a specific 2–5 word task title.' : '') },
    ],
  };
}

export function extractTitle(raw: string, variant: TitleVariant): string {
  if (variant === 'plain') return raw;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && 'title' in value && typeof value.title === 'string' ? value.title : '';
  } catch { return ''; }
}
