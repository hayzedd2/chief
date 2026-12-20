import { describe, expect, it } from 'vitest';
import { formatRelativeTime } from '../../src/web/lib/relativeTime';
import { parseSessionPath, sessionPath } from '../../src/web/lib/sessionRoute';

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();

  it('formats recent and older timestamps with Intl.RelativeTimeFormat', () => {
    expect(formatRelativeTime(iso(5_000), now, 'en')).toBe('5 seconds ago');
    expect(formatRelativeTime(iso(5 * 60_000), now, 'en')).toBe('5 minutes ago');
    expect(formatRelativeTime(iso(2 * 3_600_000), now, 'en')).toBe('2 hours ago');
    expect(formatRelativeTime(iso(3 * 86_400_000), now, 'en')).toBe('3 days ago');
    expect(formatRelativeTime(iso(45 * 86_400_000), now, 'en')).toBe('last month');
    expect(formatRelativeTime(new Date(now + 2 * 3_600_000).toISOString(), now, 'en')).toBe(
      'in 2 hours',
    );
  });

  it('returns an empty string for invalid timestamps', () => {
    expect(formatRelativeTime('not a date', now, 'en')).toBe('');
  });
});

describe('session routes', () => {
  it('parses /s/<id> including encoded ids and trailing slashes', () => {
    expect(parseSessionPath('/s/abc-123')).toBe('abc-123');
    expect(parseSessionPath('/s/abc-123/')).toBe('abc-123');
    expect(parseSessionPath('/s/a%20b')).toBe('a b');
    expect(parseSessionPath('/')).toBeNull();
    expect(parseSessionPath('/s/')).toBeNull();
    expect(parseSessionPath('/s/%E0%A4%A')).toBeNull();
  });

  it('builds encoded session paths', () => {
    expect(sessionPath('abc-123')).toBe('/s/abc-123');
    expect(sessionPath('a b')).toBe('/s/a%20b');
  });
});
