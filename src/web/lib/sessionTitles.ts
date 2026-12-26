import type { SessionSummary, TitleStatus } from './chat';

export const TITLE_POLL_INTERVAL_MS = 2000;
export const TITLE_POLL_MAX_MS = 60_000;
export const MAX_SESSION_TITLE_LENGTH = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseSessionList(data: unknown): SessionSummary[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((entry): SessionSummary[] => {
    if (!isRecord(entry)) return [];
    if (typeof entry.id !== 'string' || typeof entry.updated_at !== 'string') return [];
    const titleStatus: TitleStatus =
      entry.title_status === 'pending' ? 'pending' : 'done';
    return [
      {
        id: entry.id,
        title: typeof entry.title === 'string' ? entry.title : '',
        title_status: titleStatus,
        updated_at: entry.updated_at,
      },
    ];
  });
}

export function hasPendingTitles(
  sessions: readonly Pick<SessionSummary, 'title_status'>[],
): boolean {
  return sessions.some((session) => session.title_status === 'pending');
}

export function normalizeSessionTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
}

/** Pending sessions show the placeholder while the model title is generated. */
export function sessionTitleText(title: string, status: TitleStatus): string {
  if (status === 'pending') return 'New chat';
  return title.trim() || 'New chat';
}

/** Delay until the next title refresh, or null once the 60 second window ends. */
export function nextTitlePollDelay(
  startedAt: number,
  now: number,
  interval = TITLE_POLL_INTERVAL_MS,
  max = TITLE_POLL_MAX_MS,
): number | null {
  const elapsed = now - startedAt;
  if (elapsed >= max) return null;
  return Math.min(interval, max - elapsed);
}
