/** Extract a display name from an absolute project path. */
export function projectNameFromPath(projectPath: string): string {
  const trimmed = projectPath.replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

export const RECENT_PROJECTS_KEY = 'chief.recentProjects';
const MAX_RECENT_PROJECTS = 8;

export function loadRecentProjects(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
  } catch {
    return [];
  }
}

export function clearRecentProjects(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(RECENT_PROJECTS_KEY);
  } catch {
    // Ignore storage failures (private mode, quota).
  }
}

/** Move a project to the front of the recent list and persist it locally. */
export function rememberRecentProject(projectRoot: string): string[] {
  const next = [projectRoot, ...loadRecentProjects().filter((item) => item !== projectRoot)].slice(
    0,
    MAX_RECENT_PROJECTS,
  );
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage failures (private mode, quota).
    }
  }
  return next;
}
