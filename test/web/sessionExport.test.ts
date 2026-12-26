import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSessionExportUrl,
  exportFilenameFromDisposition,
  fetchSessionExportFile,
  fetchSessionExportText,
  type SessionExportSettings,
} from '../../src/web/lib/sessionExport';

const SETTINGS: SessionExportSettings = {
  format: 'md',
  includeThinking: false,
  includeTools: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('session export client helpers', () => {
  it('builds export URLs with encoded session ids and only enabled flags', () => {
    expect(buildSessionExportUrl('abc def', SETTINGS)).toBe(
      '/sessions/abc%20def/export?format=md',
    );
    expect(
      buildSessionExportUrl('session-1', {
        format: 'json',
        includeThinking: true,
        includeTools: true,
      }),
    ).toBe(
      '/sessions/session-1/export?format=json&include_thinking=1&include_tools=1',
    );
  });

  it('parses filename parameters from Content-Disposition', () => {
    expect(
      exportFilenameFromDisposition(
        'attachment; filename="explain-hello-script.md"',
        'chief-chat.md',
      ),
    ).toBe('explain-hello-script.md');
    expect(
      exportFilenameFromDisposition(
        "attachment; filename*=UTF-8''Caf%C3%A9%20chat.json",
        'chief-chat.json',
      ),
    ).toBe('Café chat.json');
    expect(
      exportFilenameFromDisposition(
        'attachment; filename="../../evil.md"',
        'chief-chat.md',
      ),
    ).toBe('.._.._evil.md');
    expect(exportFilenameFromDisposition(null, 'fallback.md')).toBe('fallback.md');
  });

  it('fetches export text and surfaces server errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('# Exported\n', { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Session not found.' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('not json', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchSessionExportText('abc', SETTINGS)).resolves.toBe('# Exported\n');
    expect(fetchMock).toHaveBeenCalledWith('/sessions/abc/export?format=md', {});
    await expect(fetchSessionExportText('missing', SETTINGS)).rejects.toThrow(
      'Session not found.',
    );
    await expect(fetchSessionExportText('broken', SETTINGS)).rejects.toThrow(
      'Could not export chat (500).',
    );
  });

  it('fetches export blobs with the server filename', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('{"ok":true}', {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Disposition': 'attachment; filename="chat.json"',
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const file = await fetchSessionExportFile('abc', SETTINGS);
    expect(file.filename).toBe('chat.json');
    expect(await file.blob.text()).toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledWith('/sessions/abc/export?format=md', {});
  });
});
