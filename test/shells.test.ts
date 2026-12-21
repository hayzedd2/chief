import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OutputBuffer,
  SHELL_OUTPUT_BUFFER_LIMIT,
  ShellManager,
  type ManagedShell,
} from '../src/shells.js';

let root: string;
const managers: ShellManager[] = [];

function makeManager(options?: ConstructorParameters<typeof ShellManager>[0]): ShellManager {
  const manager = new ShellManager(options);
  managers.push(manager);
  return manager;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDead(pid: number, timeoutMs = 2500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await sleep(20);
  }
  return !isProcessAlive(pid);
}

function nodeCommand(script: string): string {
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`;
}

function nodeScript(file: string): string {
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(file)}`;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'chief-shell-'));
});

afterEach(async () => {
  while (managers.length > 0) managers.pop()!.dispose();
  await rm(root, { recursive: true, force: true });
});

describe('OutputBuffer', () => {
  it('keeps the last characters and reports dropped data when a cursor falls behind', () => {
    const buffer = new OutputBuffer(10);
    buffer.append('123456');
    buffer.append('78901');
    expect(buffer.totalChars).toBe(11);
    expect(buffer.droppedChars).toBe(1);
    expect(buffer.toString()).toBe('2345678901');
    expect(buffer.tail(4)).toBe('8901');

    const caughtUp = buffer.readFrom(11);
    expect(caughtUp).toMatchObject({ text: '', cursor: 11, droppedBefore: 0 });

    const stale = buffer.readFrom(0);
    expect(stale.text).toBe('2345678901');
    expect(stale.cursor).toBe(11);
    expect(stale.droppedBefore).toBe(1);
  });
});

describe('ManagedShell', () => {
  it('captures output from a fast command that exits cleanly', async () => {
    const manager = makeManager();
    const shell = manager.start({
      command: nodeCommand("console.log('fast-ok')"),
      cwd: root,
      sessionId: 'session-1',
    });

    const exit = await shell.waitForExit();
    expect(exit).toEqual({ code: 0, signal: null });
    const info = shell.info();
    expect(info).toMatchObject({
      command: expect.stringContaining('fast-ok'),
      status: 'finished',
      exitCode: 0,
      detached: false,
      droppedChars: 0,
    });
    expect(info.output).toContain('fast-ok');
    expect(info.totalChars).toBe(info.output.length);
  });

  it('reports a non-zero exit code and captures stderr', async () => {
    const manager = makeManager();
    const shell = manager.start({
      command: nodeCommand("console.error('failure-text'); process.exit(3)"),
      cwd: root,
    });

    const exit = await shell.waitForExit();
    expect(exit.code).toBe(3);
    const info = shell.info();
    expect(info.status).toBe('failed');
    expect(info.exitCode).toBe(3);
    expect(info.output).toContain('failure-text');
  });

  it('cleans ANSI colors and carriage-return progress before buffering', async () => {
    const script = path.join(root, 'colors.cjs');
    await writeFile(
      script,
      [
        "process.stdout.write('\\x1b[31mred\\x1b[0m\\n');",
        "process.stdout.write('10%\\r20%\\r30%\\n');",
        "process.stdout.write('\\x1b[32mgreen\\x1b[0m');",
      ].join('\n'),
    );
    const manager = makeManager();
    const shell = manager.start({
      command: nodeScript(script),
      cwd: root,
    });
    await shell.waitForExit();

    const output = shell.info().output;
    expect(output).toContain('red');
    expect(output).toContain('30%');
    expect(output).toContain('green');
    expect(output).not.toContain('10%');
    expect(output).not.toContain('20%');
    expect(output).not.toContain('\x1b');
    expect(output).not.toContain('\r');
  });

  it('does not inherit CHIEF_* variables and sets color-free env defaults', async () => {
    process.env.CHIEF_TEST_SECRET = 'hidden';
    try {
      const manager = makeManager();
      const shell = manager.start({
        command: nodeCommand(
          "console.log(JSON.stringify({ " +
            "chief: process.env.CHIEF_TEST_SECRET ?? null, " +
            "noColor: process.env.NO_COLOR, " +
            "forceColor: process.env.FORCE_COLOR, " +
            "term: process.env.TERM }))",
        ),
        cwd: root,
      });
      await shell.waitForExit();
      const output = shell.info().output;
      const parsed = JSON.parse(output.trim().split('\n').at(-1)!) as Record<string, unknown>;
      expect(parsed).toEqual({
        chief: null,
        noColor: '1',
        forceColor: '0',
        term: 'dumb',
      });
    } finally {
      delete process.env.CHIEF_TEST_SECRET;
    }
  });

  it('finishes promptly and kills leftover group members when a child holds the pipes', async () => {
    const script = path.join(root, 'leftover.cjs');
    await writeFile(
      script,
      [
        "const { spawn } = require('node:child_process');",
        "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });",
        "console.log('CHILD_PID=' + child.pid);",
        'child.unref();',
      ].join('\n'),
    );
    const manager = makeManager();
    const shell = manager.start({
      command: nodeScript(script),
      cwd: root,
    });

    const started = Date.now();
    const exit = await Promise.race([
      shell.waitForExit(),
      sleep(4000).then(() => {
        throw new Error('waitForExit hung on leftover child');
      }),
    ]);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(exit.code).toBe(0);

    const info = shell.info();
    const childPid = Number(/CHILD_PID=(\d+)/.exec(info.output)?.[1]);
    expect(childPid).toBeGreaterThan(0);
    expect(shell.leftoverNote).toMatch(/terminated 1 leftover background processes/);
    expect(await waitForDead(childPid, 1000)).toBe(true);
  });

  it('keeps memory bounded for more than 2 MB of output and preserves the tail', async () => {
    const script = path.join(root, 'big.cjs');
    await writeFile(
      script,
      [
        "const chunk = 'x'.repeat(1024);",
        'for (let i = 0; i < 2100; i += 1) process.stdout.write(chunk);',
        "process.stdout.write('END');",
      ].join('\n'),
    );
    const manager = makeManager();
    const shell = manager.start({
      command: nodeScript(script),
      cwd: root,
    });
    await shell.waitForExit();

    const info = shell.info();
    expect(info.totalChars).toBeGreaterThan(2_000_000);
    expect(info.droppedChars).toBeGreaterThan(0);
    expect(info.output.length).toBeLessThanOrEqual(12_000);
    expect(info.output).toContain('END');
    expect(shell.currentOutput.length).toBeLessThanOrEqual(SHELL_OUTPUT_BUFFER_LIMIT);
  });
});

describe('ShellManager lifecycle', () => {
  it('dispose kills every process group and stop is idempotent on finished shells', async () => {
    const manager = makeManager();
    const shellA = manager.start({
      command: nodeCommand('setInterval(() => {}, 1000)'),
      cwd: root,
    });
    const shellB = manager.start({
      command: nodeCommand('setInterval(() => {}, 1000)'),
      cwd: root,
    });
    expect(shellA.info().pid).toBeGreaterThan(0);
    expect(shellB.info().pid).toBeGreaterThan(0);

    const finished = manager.start({
      command: nodeCommand("console.log('done')"),
      cwd: root,
    });
    await finished.waitForExit();
    const finishedId = finished.id;
    expect(manager.stop(finishedId)).toBe(false);
    expect(manager.stop(finishedId)).toBe(false);
    expect(manager.get(finishedId)?.info().status).toBe('finished');

    const pidA = shellA.info().pid!;
    const pidB = shellB.info().pid!;
    manager.dispose();

    expect(await waitForDead(pidA)).toBe(true);
    expect(await waitForDead(pidB)).toBe(true);
  });

  it('stops only the shells owned by a session when stopSession is called', async () => {
    const manager = makeManager();
    const shellA = manager.start({
      command: nodeCommand('setInterval(() => {}, 1000)'),
      cwd: root,
      sessionId: 'session-a',
    });
    const shellB = manager.start({
      command: nodeCommand('setInterval(() => {}, 1000)'),
      cwd: root,
      sessionId: 'session-b',
    });
    await manager.stopSession('session-a', 'shutdown');
    expect(shellA.info()).toMatchObject({ status: 'stopped', stopReason: 'shutdown' });
    expect(shellB.info().status).toBe('running');
    expect(shellB.info().detached).toBe(false);
  });

  it('auto-stops shells when the injected max lifetime elapses', async () => {
    const manager = makeManager({ maxLifetimeMs: 150 });
    const shell: ManagedShell = manager.start({
      command: nodeCommand('setInterval(() => {}, 1000)'),
      cwd: root,
    });
    shell.markDetached();
    await shell.waitForExit();
    expect(shell.info()).toMatchObject({
      status: 'stopped',
      stopReason: 'timeout',
    });
  });
});
