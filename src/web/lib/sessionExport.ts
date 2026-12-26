export type SessionExportFormat = 'md' | 'json';

export interface SessionExportSettings {
  format: SessionExportFormat;
  includeThinking: boolean;
  includeTools: boolean;
}

export const DEFAULT_SESSION_EXPORT_SETTINGS: SessionExportSettings = {
  format: 'md',
  includeThinking: false,
  includeTools: false,
};

export function buildSessionExportUrl(
  sessionId: string,
  settings: SessionExportSettings,
): string {
  const params = new URLSearchParams();
  params.set('format', settings.format);
  if (settings.includeThinking) params.set('include_thinking', '1');
  if (settings.includeTools) params.set('include_tools', '1');
  return `/sessions/${encodeURIComponent(sessionId)}/export?${params.toString()}`;
}

export function exportFilenameFromDisposition(
  disposition: string | null,
  fallback: string,
): string {
  if (!disposition) return fallback;
  const utf8 = disposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8[1].trim());
      const safe = decoded.replace(/[\\/:*?"<>|]/g, '_').trim();
      if (safe) return safe;
    } catch {
      // Fall through to the plain filename parameter.
    }
  }
  const plain = disposition.match(/filename\s*=\s*"([^"]+)"/i) ?? disposition.match(/filename\s*=\s*([^;]+)/i);
  if (!plain?.[1]) return fallback;
  const safe = plain[1].trim().replace(/^"|"$/g, '').replace(/[\\/:*?"<>|]/g, '_');
  return safe || fallback;
}

async function readExportError(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { error?: unknown };
    if (typeof data.error === 'string' && data.error.trim()) return data.error;
  } catch {
    // Ignore non-JSON error bodies.
  }
  return `Could not export chat (${response.status}).`;
}

export async function fetchSessionExportText(
  sessionId: string,
  settings: SessionExportSettings,
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetch(buildSessionExportUrl(sessionId, settings), {
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(await readExportError(response));
  return response.text();
}

export async function fetchSessionExportFile(
  sessionId: string,
  settings: SessionExportSettings,
  signal?: AbortSignal,
): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(buildSessionExportUrl(sessionId, settings), {
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(await readExportError(response));
  const blob = await response.blob();
  const fallback = `chief-chat.${settings.format}`;
  const filename = exportFilenameFromDisposition(
    response.headers.get('Content-Disposition'),
    fallback,
  );
  return { blob, filename };
}
