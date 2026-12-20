/**
 * Format an ISO timestamp relative to now using Intl.RelativeTimeFormat.
 * Past timestamps read like "5 minutes ago"; future ones like "in 5 minutes".
 */
export function formatRelativeTime(
  isoTimestamp: string,
  now: number = Date.now(),
  locale?: string,
): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return '';

  const diffMs = date.getTime() - now;
  const absMs = Math.abs(diffMs);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });

  if (absMs < 60_000) {
    const seconds = Math.round(diffMs / 1000);
    return formatter.format(Object.is(seconds, -0) ? 0 : seconds, 'second');
  }
  if (absMs < 3_600_000) {
    return formatter.format(Math.round(diffMs / 60_000), 'minute');
  }
  if (absMs < 86_400_000) {
    return formatter.format(Math.round(diffMs / 3_600_000), 'hour');
  }
  if (absMs < 30 * 86_400_000) {
    return formatter.format(Math.round(diffMs / 86_400_000), 'day');
  }
  if (absMs < 365 * 86_400_000) {
    return formatter.format(Math.round(diffMs / (30 * 86_400_000)), 'month');
  }
  return formatter.format(Math.round(diffMs / (365 * 86_400_000)), 'year');
}
