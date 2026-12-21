export const SETTINGS_PATH = '/settings';

export function parseSessionPath(pathname: string): string | null {
  const match = /^\/s\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  try {
    const decoded = decodeURIComponent(match[1]!);
    return decoded.trim() ? decoded : null;
  } catch {
    return null;
  }
}

export function sessionPath(id: string): string {
  return `/s/${encodeURIComponent(id)}`;
}

export function isSettingsPath(pathname: string): boolean {
  return pathname === SETTINGS_PATH || pathname === `${SETTINGS_PATH}/`;
}
