import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import {
  buildSessionExport,
  parseSessionExportQuery,
  sessionExportFilename,
} from '../src/sessionExport.js';

const EXPORTED_AT = '2026-12-26T12:00:00.000Z';

function fixtureDatabase() {
  let tick = 0;
  const db = openDatabase(':memory:', {
    now: () => {
      tick += 1;
      return `2026-12-26T12:00:${String(tick).padStart(2, '0')}.000Z`;
    },
  });
  return db;
}

describe('session export query parsing', () => {
  it('defaults to clean Markdown', () => {
    expect(parseSessionExportQuery(new URLSearchParams())).toEqual({
      ok: true,
      options: { format: 'md', includeThinking: false, includeTools: false },
    });
    expect(parseSessionExportQuery(new URLSearchParams('format=markdown'))).toEqual({
      ok: true,
      options: { format: 'md', includeThinking: false, includeTools: false },
    });
  });

  it('accepts JSON and thinking/tool inclusion flags', () => {
    expect(
      parseSessionExportQuery(
        new URLSearchParams(
          'format=json&include=thinking,tools&include_thinking=0',
        ),
      ),
    ).toEqual({
      ok: true,
      options: { format: 'json', includeThinking: true, includeTools: true },
    });
    expect(
      parseSessionExportQuery(
        new URLSearchParams('format=md&includeThinking=1&includeTools=true'),
      ),
    ).toEqual({
      ok: true,
      options: { format: 'md', includeThinking: true, includeTools: true },
    });
    expect(
      parseSessionExportQuery(new URLSearchParams('thinking=0&tools=0')),
    ).toEqual({
      ok: true,
      options: { format: 'md', includeThinking: false, includeTools: false },
    });
  });

  it('rejects unsupported formats', () => {
    expect(parseSessionExportQuery(new URLSearchParams('format=pdf'))).toEqual({
      ok: false,
      error: 'Expected format=md or format=json.',
    });
  });
});

describe('session export filenames', () => {
  it('slugifies safe ASCII filenames and falls back for other titles', () => {
    expect(sessionExportFilename({ id: 'abc', title: '  Fix   Login / Bug! ' }, 'md')).toBe(
      'fix-login-bug.md',
    );
    expect(sessionExportFilename({ id: 'abc', title: 'Café notes' }, 'json')).toBe(
      'cafe-notes.json',
    );
    expect(
      sessionExportFilename(
        { id: '12345678-90ab-cdef-0123-456789abcdef', title: '日本語のチャット' },
        'json',
      ),
    ).toBe('chief-chat-12345678.json');
  });
});

describe('buildSessionExport', () => {
  function seed(db: ReturnType<typeof fixtureDatabase>) {
    const session = db.createSession('Fix login bug', '/tmp/project');
    db.appendStep(session.id, {
      events: [
        { type: 'user_message', text: 'Please fix login.' },
        { type: 'thinking', text: 'secret chain of thought', durationMs: 1200 },
        {
          type: 'tool_start',
          id: 'call-1',
          name: 'shell',
          args: { command: 'npm test' },
        },
        {
          type: 'tool_result',
          id: 'call-1',
          ok: true,
          output: '3 passed\n```js\nconsole.log(1)\n```',
        },
        {
          type: 'plan',
          id: 'call-1',
          steps: [{ step: 'Run tests', status: 'completed' }],
        },
        { type: 'assistant_text', text: 'Tests pass.' },
        {
          type: 'usage',
          promptTokens: 10,
          evalTokens: 5,
          totalTokens: 15,
          durationMs: 2000,
          tokensPerSecond: 2.5,
        },
        { type: 'done' },
        { type: 'user_message', text: 'Thanks!' },
        { type: 'error', message: 'Second turn failed.\nRetry later.' },
        { type: 'done' },
      ],
    });
    return db.getSession(session.id)!;
  }

  it('writes a clean Markdown transcript by default', () => {
    const db = fixtureDatabase();
    try {
      const session = seed(db);
      const exported = buildSessionExport(
        db,
        session.id,
        { format: 'md', includeThinking: false, includeTools: false },
        EXPORTED_AT,
      );
      expect(exported).toBeDefined();
      expect(exported!.filename).toBe('fix-login-bug.md');
      expect(exported!.contentType).toBe('text/markdown; charset=utf-8');
      expect(exported!.content).toContain('# Fix login bug');
      expect(exported!.content).toContain('- **Session:** `' + session.id + '`');
      expect(exported!.content).toContain('- **Project:** `/tmp/project`');
      expect(exported!.content).toContain(`- **Exported:** ${EXPORTED_AT}`);
      expect(exported!.content).toContain('## User\n\nPlease fix login.');
      expect(exported!.content).toContain('## Assistant\n\nTests pass.');
      expect(exported!.content).toContain('> **Error:** Second turn failed.\n> Retry later.');
      expect(exported!.content).not.toContain('secret chain of thought');
      expect(exported!.content).not.toContain('npm test');
      expect(exported!.content).not.toContain('3 passed');
      expect(exported!.content).not.toContain('Run tests');
      expect(exported!.content.endsWith('\n')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('includes optional thinking, tool calls, plan details, and safe fences in Markdown', () => {
    const db = fixtureDatabase();
    try {
      const session = seed(db);
      const exported = buildSessionExport(
        db,
        session.id,
        { format: 'md', includeThinking: true, includeTools: true },
        EXPORTED_AT,
      )!;
      expect(exported.content).toContain('<summary>Thinking (1.2 s)</summary>');
      expect(exported.content).toContain('secret chain of thought');
      expect(exported.content).toContain('### Tool: `shell`');
      expect(exported.content).toContain('"command": "npm test"');
      expect(exported.content).toContain('- [x] Run tests (completed)');
      expect(exported.content).toContain('**Result** (ok)');
      expect(exported.content).toContain('3 passed');
      // The output itself contains a triple-backtick fence, so wrap it with four.
      expect(exported.content).toContain('````text\n3 passed\n```js\nconsole.log(1)\n```\n````');
    } finally {
      db.close();
    }
  });

  it('writes structured JSON with filtered messages and usage metadata', () => {
    const db = fixtureDatabase();
    try {
      const session = seed(db);

      const clean = JSON.parse(
        buildSessionExport(
          db,
          session.id,
          { format: 'json', includeThinking: false, includeTools: false },
          EXPORTED_AT,
        )!.content,
      );
      expect(clean).toMatchObject({
        schema: 'chief.session.export',
        version: 1,
        exported_at: EXPORTED_AT,
        session: {
          id: session.id,
          title: 'Fix login bug',
          project_root: '/tmp/project',
          created_at: session.created_at,
          updated_at: session.updated_at,
        },
        options: { include_thinking: false, include_tools: false },
        usage: {
          totals: { prompt_tokens: 10, eval_tokens: 5, total_tokens: 15 },
        },
      });
      expect(clean.messages.map((entry: { role: string }) => entry.role)).toEqual([
        'user',
        'assistant',
        'user',
        'error',
      ]);
      expect(clean.messages[1]).toMatchObject({
        role: 'assistant',
        content: 'Tests pass.',
      });

      const fullFile = buildSessionExport(
        db,
        session.id,
        { format: 'json', includeThinking: true, includeTools: true },
        EXPORTED_AT,
      )!;
      expect(fullFile.filename).toBe('fix-login-bug.json');
      expect(fullFile.contentType).toBe('application/json; charset=utf-8');
      const full = JSON.parse(contents(fullFile));
      expect(full.options).toEqual({ include_thinking: true, include_tools: true });
      expect(full.messages.map((entry: { role: string }) => entry.role)).toEqual([
        'user',
        'thinking',
        'tool',
        'assistant',
        'user',
        'error',
      ]);
      expect(full.messages[1]).toMatchObject({
        role: 'thinking',
        content: 'secret chain of thought',
        duration_ms: 1200,
      });
      expect(full.messages[2]).toMatchObject({
        role: 'tool',
        tool_call_id: 'call-1',
        name: 'shell',
        arguments: { command: 'npm test' },
        ok: true,
        output: '3 passed\n```js\nconsole.log(1)\n```',
        plan: [{ step: 'Run tests', status: 'completed' }],
      });
      expect(full.messages[2]).not.toHaveProperty('interrupted');
      expect(full.usage.events).toHaveLength(1);
      expect(full.usage.events[0]).toMatchObject({
        prompt_tokens: 10,
        eval_tokens: 5,
        total_tokens: 15,
        duration_ms: 2000,
        tokens_per_second: 2.5,
      });
    } finally {
      db.close();
    }
  });

  it('falls back to stored messages when no event rows exist', () => {
    const db = fixtureDatabase();
    try {
      const session = db.createSession('Fallback', '/tmp/project');
      db.appendStep(session.id, {
        messages: [
          { role: 'system', content: 'hidden system prompt' },
          { role: 'user', content: 'Read the file' },
          {
            role: 'assistant',
            content: 'Checking.',
            tool_calls: [
              {
                function: { name: 'read_file', arguments: { path: 'a.ts' } },
              },
            ],
          },
          { role: 'tool', tool_name: 'read_file', content: 'file contents' },
          { role: 'assistant', content: 'Done.' },
        ],
      });

      const clean = buildSessionExport(
        db,
        session.id,
        { format: 'json', includeThinking: false, includeTools: false },
        EXPORTED_AT,
      )!;
      const cleanData = JSON.parse(contents(clean));
      expect(cleanData.messages.map((entry: { role: string }) => entry.role)).toEqual([
        'user',
        'assistant',
        'assistant',
      ]);
      expect(JSON.stringify(cleanData)).not.toContain('hidden system prompt');
      expect(JSON.stringify(cleanData)).not.toContain('file contents');

      const withTools = JSON.parse(
        contents(
          buildSessionExport(
            db,
            session.id,
            { format: 'json', includeThinking: false, includeTools: true },
            EXPORTED_AT,
          )!,
        ),
      );
      expect(withTools.messages.map((entry: { role: string }) => entry.role)).toEqual([
        'user',
        'assistant',
        'tool',
        'assistant',
      ]);
      expect(withTools.messages[2]).toMatchObject({
        role: 'tool',
        name: 'read_file',
        arguments: { path: 'a.ts' },
        ok: true,
        output: 'file contents',
      });
    } finally {
      db.close();
    }
  });

  it('returns undefined for unknown sessions', () => {
    const db = fixtureDatabase();
    try {
      expect(
        buildSessionExport(db, 'missing', {
          format: 'md',
          includeThinking: false,
          includeTools: false,
        }),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });
});

function contents(file: { content: string }): string {
  return file.content;
}
