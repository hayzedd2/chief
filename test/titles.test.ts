import type { ChatRequest, ChatResponse } from 'ollama';
import { describe, expect, it } from 'vitest';
import {
  TITLE_INPUT_CHARS,
  TITLE_MAX_CHARS,
  TITLE_REPLY_CHARS,
  TITLE_SYSTEM,
  buildTitleRequest,
  fallbackTitle,
  generateTitle,
  sanitizeTitle,
  type TitleChat,
} from '../src/titles.js';

function chatResponse(content: string): ChatResponse {
  return {
    model: 'test-model',
    created_at: '2026-12-21T00:00:00.000Z',
    message: { role: 'assistant', content },
    done: true,
  } as ChatResponse;
}

describe('fallbackTitle', () => {
  it('collapses whitespace and keeps short first messages intact', () => {
    expect(fallbackTitle('  List   the\nfiles  ')).toBe('List the files');
    expect(fallbackTitle('')).toBe('New chat');
    expect(fallbackTitle('   ')).toBe('New chat');
  });

  it('caps long first messages at about 40 characters without splitting words when possible', () => {
    const title = fallbackTitle('Fix the session title generation bug in the background queue');
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
    expect(title.endsWith('…')).toBe(true);
    expect(title).toBe('Fix the session title generation bug in…');
  });
});

describe('sanitizeTitle', () => {
  it('cleans quotes, markdown, labels, thinking, punctuation, and whitespace', () => {
    expect(sanitizeTitle('Fix login bug')).toBe('Fix login bug');
    expect(sanitizeTitle('"Fix login bug"')).toBe('Fix login bug');
    expect(sanitizeTitle('“Fix login bug”')).toBe('Fix login bug');
    expect(sanitizeTitle('**Fix login bug**')).toBe('Fix login bug');
    expect(sanitizeTitle('# Fix login bug')).toBe('Fix login bug');
    expect(sanitizeTitle('- Fix login bug')).toBe('Fix login bug');
    expect(sanitizeTitle('Title: Fix login bug.')).toBe('Fix login bug');
    expect(sanitizeTitle('Title: "Fix login bug".')).toBe('Fix login bug');
    expect(sanitizeTitle('<think>I should keep it short.</think>\nFix login bug!')).toBe(
      'Fix login bug',
    );
    expect(sanitizeTitle('  Fix   login   bug  ')).toBe('Fix login bug');
    expect(sanitizeTitle('Fix login bug\n\nExplanation that should be ignored.')).toBe(
      'Fix login bug',
    );
    expect(sanitizeTitle('Fix login bug...')).toBe('Fix login bug');
  });

  it('rejects empty output and titles with more than eight words', () => {
    expect(sanitizeTitle('')).toBeNull();
    expect(sanitizeTitle('   \n')).toBeNull();
    expect(sanitizeTitle('<think>only thinking</think>')).toBeNull();
    expect(sanitizeTitle('Title: .')).toBeNull();
    expect(sanitizeTitle('one two three four five six seven eight nine')).toBeNull();
    expect(sanitizeTitle('one two three four five six seven eight')).toBe(
      'one two three four five six seven eight',
    );
  });

  it('truncates long titles on a word boundary to 40 characters', () => {
    const result = sanitizeTitle(
      'Investigate session title generation timing and fallback behavior',
    );
    expect(result).not.toBeNull();
    expect(result!.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
    expect(result).toBe('Investigate session title generation');
    expect(result!.endsWith(' ')).toBe(false);
  });

  it('hard-truncates a single long token instead of returning a partial word', () => {
    const result = sanitizeTitle('a'.repeat(60));
    expect(result).toBe('a'.repeat(TITLE_MAX_CHARS));
  });
});

describe('buildTitleRequest', () => {
  it('uses the title prompt, same run options, and truncated first message plus final reply', () => {
    const first = `first-${'a'.repeat(TITLE_INPUT_CHARS + 50)}`;
    const reply = `reply-${'b'.repeat(TITLE_REPLY_CHARS + 50)}`;
    const request = buildTitleRequest('qwen3.5:4b', first, reply);

    expect(request).toMatchObject({
      model: 'qwen3.5:4b',
      stream: false,
      think: false,
      keep_alive: '30m',
      options: {
        num_ctx: 16_384,
        temperature: 0.2,
        num_predict: 24,
      },
    });
    expect(request.messages).toHaveLength(2);
    expect(request.messages[0]).toEqual({ role: 'system', content: TITLE_SYSTEM });
    expect(request.messages[1]!.role).toBe('user');
    const user = request.messages[1]!.content;
    expect(user).toContain(first.slice(0, TITLE_INPUT_CHARS));
    expect(user).not.toContain('a'.repeat(TITLE_INPUT_CHARS + 1));
    expect(user).toContain(reply.slice(0, TITLE_REPLY_CHARS));
    expect(user).not.toContain('b'.repeat(TITLE_REPLY_CHARS + 1));
  });

  it('omits the assistant section when there is no reply', () => {
    const request = buildTitleRequest('m', 'List the files', '');
    expect(request.messages[1]!.content).toBe('List the files');
  });
});

describe('generateTitle', () => {
  it('sends its own request and sanitizes the response', async () => {
    let seen: (ChatRequest & { stream: false }) | undefined;
    const chat: TitleChat = async (request) => {
      seen = request;
      return chatResponse('<think>plan</think>\nTitle: "Fix session titles".');
    };
    const controller = new AbortController();

    await expect(
      generateTitle(chat, 'title-model', 'Fix titles', 'Done', controller.signal),
    ).resolves.toBe('Fix session titles');
    expect(seen).toMatchObject({
      model: 'title-model',
      stream: false,
      think: false,
      options: { num_predict: 24 },
    });
  });

  it('returns null without calling the model when already aborted', async () => {
    let called = false;
    const chat: TitleChat = async () => {
      called = true;
      return chatResponse('Fix session titles');
    };
    const controller = new AbortController();
    controller.abort();

    await expect(
      generateTitle(chat, 'm', 'Fix titles', 'Done', controller.signal),
    ).resolves.toBeNull();
    expect(called).toBe(false);
  });

  it('returns null immediately when aborted while the request is pending', async () => {
    let signalSeen: AbortSignal | undefined;
    const chat: TitleChat = (_request, signal) => {
      signalSeen = signal;
      return new Promise<ChatResponse>(() => {});
    };
    const controller = new AbortController();
    const pending = generateTitle(chat, 'm', 'Fix titles', 'Done', controller.signal);
    expect(signalSeen).not.toBeUndefined();
    controller.abort();
    await expect(pending).resolves.toBeNull();
  });

  it('returns null for invalid model output', async () => {
    const chat: TitleChat = async () =>
      chatResponse('one two three four five six seven eight nine');
    await expect(
      generateTitle(chat, 'm', 'Fix titles', 'Done', new AbortController().signal),
    ).resolves.toBeNull();
  });
});
