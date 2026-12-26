import { describe, expect, it } from 'vitest';
import {
  TITLE_POLL_INTERVAL_MS,
  TITLE_POLL_MAX_MS,
  hasPendingTitles,
  nextTitlePollDelay,
  normalizeSessionTitle,
  parseSessionList,
  sessionTitleText,
} from '../../src/web/lib/sessionTitles';

describe('session titles UI', () => {
  it('parses session lists with title_status and defaults legacy entries to done', () => {
    expect(
      parseSessionList([
        { id: 'a', title: 'New chat', title_status: 'pending', updated_at: '2026-12-20T00:00:00Z' },
        { id: 'b', title: 'Named chat', title_status: 'done', updated_at: '2026-12-20T00:01:00Z' },
        { id: 'c', title: 'Legacy chat', updated_at: '2026-12-20T00:02:00Z' },
        { id: 1 },
      ]),
    ).toEqual([
      { id: 'a', title: 'New chat', title_status: 'pending', updated_at: '2026-12-20T00:00:00Z' },
      { id: 'b', title: 'Named chat', title_status: 'done', updated_at: '2026-12-20T00:01:00Z' },
      { id: 'c', title: 'Legacy chat', title_status: 'done', updated_at: '2026-12-20T00:02:00Z' },
    ]);
  });

  it('detects pending titles across sessions', () => {
    expect(hasPendingTitles([])).toBe(false);
    expect(hasPendingTitles([{ title_status: 'done' }])).toBe(false);
    expect(hasPendingTitles([{ title_status: 'done' }, { title_status: 'pending' }])).toBe(true);
  });

  it('normalizes inline rename input to single-line whitespace', () => {
    expect(normalizeSessionTitle('  Fix   the login\n bug  ')).toBe('Fix the login bug');
    expect(normalizeSessionTitle('   ')).toBe('');
  });

  it('shows the placeholder while pending and the stored title once done', () => {
    expect(sessionTitleText('Some title', 'pending')).toBe('New chat');
    expect(sessionTitleText('Some title', 'done')).toBe('Some title');
    expect(sessionTitleText('   ', 'done')).toBe('New chat');
  });

  it('polls every two seconds until the sixty second window closes', () => {
    expect(nextTitlePollDelay(1_000, 2_000)).toBe(TITLE_POLL_INTERVAL_MS);
    expect(nextTitlePollDelay(1_000, 59_000)).toBe(TITLE_POLL_INTERVAL_MS);
    expect(nextTitlePollDelay(1_000, 60_900)).toBe(100);
    expect(nextTitlePollDelay(1_000, 1_000 + TITLE_POLL_MAX_MS)).toBeNull();
    expect(nextTitlePollDelay(1_000, 70_000)).toBeNull();
  });
});
