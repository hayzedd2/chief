import type { ShellInfo } from './types';

export type ShellResultStatus = 'exited' | 'running' | 'ready' | 'stopped';

export interface ParsedShellResult {
  status: ShellResultStatus;
  exitCode: number | null;
  shellId: string | null;
  note: string | null;
  output: string;
}

const RESULT_STATUSES = new Set<ShellResultStatus>([
  'exited',
  'running',
  'ready',
  'stopped',
]);

/** Parse the structured lines emitted by the shell tools. */
export function parseShellResult(raw: string): ParsedShellResult | null {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines.length === 0) return null;

  let status: ShellResultStatus | null = null;
  let exitCode: number | null = null;
  let shellId: string | null = null;
  let note: string | null = null;
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    if (line === 'output:') {
      index += 1;
      break;
    }
    const field = /^(status|exit_code|shell_id|note): (.*)$/.exec(line);
    if (!field) {
      if (status === null) return null;
      // Legacy/plain output (for example "No new output.") starts here.
      break;
    }
    const key = field[1]!;
    const value = field[2]!;
    if (key === 'status') {
      if (!RESULT_STATUSES.has(value as ShellResultStatus)) return null;
      status = value as ShellResultStatus;
      index += 1;
      continue;
    }
    if (status === null) return null;
    if (key === 'exit_code') {
      const parsed = Number(value);
      exitCode = Number.isInteger(parsed) ? parsed : null;
    } else if (key === 'shell_id') {
      shellId = value.trim() || null;
    } else if (key === 'note') {
      note = value.trim() || null;
    }
    index += 1;
  }

  if (status === null) return null;
  const rest = lines
    .slice(index)
    .join('\n')
    .replace(/\n$/, '');
  return {
    status,
    exitCode,
    shellId,
    note,
    output: rest === '(no output)' ? '' : rest,
  };
}

/** Remove ANSI escape sequences and collapse carriage-return progress lines. */
export function cleanShellText(text: string): string {
  const noAnsi = text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '');
  return noAnsi
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const lastCr = line.lastIndexOf('\r');
      return lastCr >= 0 ? line.slice(lastCr + 1) : line;
    })
    .join('\n');
}

/** Return the last `count` lines without a trailing newline. */
export function lastLines(text: string, count: number): string {
  if (text === '') return '';
  const lines = text.replace(/\n$/, '').split('\n');
  return lines.slice(-count).join('\n');
}

/** Find the first localhost HTTP URL in the text, for the cosmetic Open button. */
export function findLocalhostUrl(text: string): string | null {
  const match = /\bhttps?:\/\/localhost(?::\d+)?(?:[/?#][^\s'"<>)]*)?/i.exec(text);
  if (!match) return null;
  return match[0].replace(/[.,;:)\]}>'"]+$/, '');
}

export interface ShellBadgeModel {
  label: string;
  tone: 'running' | 'success' | 'failure' | 'stopped' | 'neutral';
  stale: boolean;
  liveStatus: ShellInfo['status'] | null;
}

/**
 * Decide what status badge a historical shell tool result should show, taking
 * the live shell list into account so stale "running" results are obvious.
 */
export function resolveShellBadge(
  parsed: ParsedShellResult,
  shells: readonly ShellInfo[] | undefined,
  shellsLoaded: boolean,
): ShellBadgeModel {
  const shellId = parsed.shellId;
  const live = shellId ? shells?.find((shell) => shell.id === shellId) ?? null : null;

  if (parsed.status === 'running' || parsed.status === 'ready') {
    if (live) {
      if (live.status === 'running') {
        return { label: 'Running', tone: 'running', stale: false, liveStatus: live.status };
      }
      return badgeForShellStatus(live.status, live.exitCode);
    }
    if (shellId && shellsLoaded) {
      return { label: 'No longer running', tone: 'neutral', stale: true, liveStatus: null };
    }
    return { label: 'Running', tone: 'running', stale: false, liveStatus: null };
  }

  if (parsed.status === 'stopped') {
    return { label: 'Stopped', tone: 'stopped', stale: false, liveStatus: live?.status ?? null };
  }

  if (parsed.exitCode === 0) {
    return { label: 'Exited 0', tone: 'success', stale: false, liveStatus: live?.status ?? null };
  }
  if (parsed.exitCode !== null) {
    return {
      label: `Failed (code ${parsed.exitCode})`,
      tone: 'failure',
      stale: false,
      liveStatus: live?.status ?? null,
    };
  }
  return { label: 'Exited', tone: 'failure', stale: false, liveStatus: live?.status ?? null };
}

function badgeForShellStatus(
  status: ShellInfo['status'],
  exitCode: number | null,
): ShellBadgeModel {
  if (status === 'running') {
    return { label: 'Running', tone: 'running', stale: false, liveStatus: status };
  }
  if (status === 'stopped') {
    return { label: 'Stopped', tone: 'stopped', stale: false, liveStatus: status };
  }
  if (status === 'finished') {
    return {
      label: exitCode === null ? 'Exited 0' : `Exited ${exitCode}`,
      tone: 'success',
      stale: false,
      liveStatus: status,
    };
  }
  return {
    label: exitCode === null ? 'Failed' : `Failed (code ${exitCode})`,
    tone: 'failure',
    stale: false,
    liveStatus: status,
  };
}

export function formatShellUptime(shell: ShellInfo, now: number): string {
  const started = new Date(shell.startedAt).getTime();
  const ended = shell.endedAt ? new Date(shell.endedAt).getTime() : now;
  if (Number.isNaN(started) || Number.isNaN(ended)) return '0s';
  const seconds = Math.max(0, Math.floor((ended - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}
