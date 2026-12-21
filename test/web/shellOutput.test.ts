import { describe, expect, it } from 'vitest';
import {
  cleanShellText,
  findLocalhostUrl,
  formatShellUptime,
  lastLines,
  parseShellResult,
  resolveShellBadge,
} from '../../src/web/lib/shellOutput';
import type { ShellInfo } from '../../src/web/lib/types';

function shell(overrides: Partial<ShellInfo> = {}): ShellInfo {
  return {
    id: 'sh_1234abcd',
    command: 'npm run dev',
    pid: 123,
    startedAt: '2026-12-21T10:00:00.000Z',
    endedAt: null,
    status: 'running',
    exitCode: null,
    exitSignal: null,
    background: true,
    detached: true,
    output: 'local',
    totalChars: 5,
    droppedChars: 0,
    ...overrides,
  };
}

describe('parseShellResult', () => {
  it('parses exited, running, ready and stopped results with output tails', () => {
    expect(
      parseShellResult('status: exited\nexit_code: 0\noutput:\nhello\nworld'),
    ).toEqual({
      status: 'exited',
      exitCode: 0,
      shellId: null,
      note: null,
      output: 'hello\nworld',
    });

    expect(
      parseShellResult(
        'status: running\nshell_id: sh_1234abcd\nnote: still running\noutput:\nline',
      ),
    ).toMatchObject({
      status: 'running',
      shellId: 'sh_1234abcd',
      note: 'still running',
      output: 'line',
    });

    expect(
      parseShellResult('status: ready\nshell_id: sh_1234abcd\noutput:\nLocal: http://localhost:5173/'),
    ).toMatchObject({ status: 'ready', shellId: 'sh_1234abcd' });

    expect(
      parseShellResult(
        'status: stopped\nexit_code: 143\nshell_id: sh_1234abcd\noutput:\n(no output)',
      ),
    ).toMatchObject({ status: 'stopped', exitCode: 143, output: '' });
  });

  it('handles header-only shell_output responses and rejects plain errors', () => {
    expect(parseShellResult('status: running\nNo new output.')).toMatchObject({
      status: 'running',
      output: 'No new output.',
    });
    expect(parseShellResult("Don't background commands manually.")).toBeNull();
    expect(parseShellResult('')).toBeNull();
  });
});

describe('resolveShellBadge', () => {
  const running = parseShellResult(
    'status: running\nshell_id: sh_1234abcd\noutput:\nworking',
  )!;

  it('shows running while the shell exists and stale text once it is gone', () => {
    expect(resolveShellBadge(running, [shell()], true)).toMatchObject({
      label: 'Running',
      tone: 'running',
      stale: false,
    });
    expect(resolveShellBadge(running, [], true)).toMatchObject({
      label: 'No longer running',
      tone: 'neutral',
      stale: true,
    });
    // Before the first shell poll finishes we keep the historical status.
    expect(resolveShellBadge(running, [], false)).toMatchObject({
      label: 'Running',
      stale: false,
    });
  });

  it('uses the live shell status when available', () => {
    expect(
      resolveShellBadge(
        running,
        [shell({ status: 'stopped' })],
        true,
      ),
    ).toMatchObject({ label: 'Stopped', tone: 'stopped' });
    expect(
      resolveShellBadge(
        running,
        [shell({ status: 'failed', exitCode: 1 })],
        true,
      ),
    ).toMatchObject({ label: 'Failed (code 1)', tone: 'failure' });
  });

  it('labels exited and failed results', () => {
    expect(
      resolveShellBadge(
        { status: 'exited', exitCode: 0, shellId: null, note: null, output: '' },
        [],
        true,
      ).label,
    ).toBe('Exited 0');
    expect(
      resolveShellBadge(
        { status: 'exited', exitCode: 7, shellId: null, note: null, output: '' },
        [],
        true,
      ).label,
    ).toBe('Failed (code 7)');
    expect(
      resolveShellBadge(
        { status: 'stopped', exitCode: 143, shellId: null, note: null, output: '' },
        [],
        true,
      ).label,
    ).toBe('Stopped');
  });
});

describe('shell display helpers', () => {
  it('cleans ANSI codes and carriage-return progress', () => {
    expect(cleanShellText('\u001b[31mred\u001b[0m\n10%\r50%\r100%\n')).toBe(
      'red\n100%\n',
    );
  });

  it('keeps only the last lines and finds localhost URLs', () => {
    const text = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`).join('\n');
    const tail = lastLines(text, 20);
    expect(tail.split('\n')).toHaveLength(20);
    expect(tail.startsWith('line 6\n')).toBe(true);
    expect(tail.endsWith('line 25')).toBe(true);

    expect(findLocalhostUrl('  Local: http://localhost:5173/ \n')).toBe(
      'http://localhost:5173/',
    );
    expect(findLocalhostUrl('open (http://localhost:3000/app).')).toBe(
      'http://localhost:3000/app',
    );
    expect(findLocalhostUrl('nothing here')).toBeNull();
  });

  it('formats uptime for running and finished shells', () => {
    const start = '2026-12-21T10:00:00.000Z';
    expect(
      formatShellUptime(
        shell({ startedAt: start }),
        new Date('2026-12-21T10:00:05.000Z').getTime(),
      ),
    ).toBe('5s');
    expect(
      formatShellUptime(
        shell({
          startedAt: start,
          endedAt: new Date('2026-12-21T10:01:15.000Z').toISOString(),
          status: 'failed',
          exitCode: 1,
        }),
        Date.now(),
      ),
    ).toBe('1m 15s');
  });
});
