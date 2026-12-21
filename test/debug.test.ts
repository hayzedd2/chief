import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConsoleDebug, debugEnabled, logModelRequest, startDebugActivity } from '../src/debug.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('console diagnostics', () => {
  it('reports waiting progress and clears the heartbeat on completion', () => {
    vi.useFakeTimers();
    const debug = vi.fn();
    let chunks = 0;
    const finish = startDebugActivity(debug, 'model', { iteration: 1 }, () => ({ chunks }));
    expect(debug).toHaveBeenCalledWith('model.start', { iteration: 1 });
    chunks = 3;
    vi.advanceTimersByTime(10_000);
    expect(debug).toHaveBeenCalledWith('model.waiting', { iteration: 1, chunks: 3, elapsedMs: 10_000 });
    finish();
    expect(debug).toHaveBeenCalledWith('model.end', { iteration: 1, chunks: 3, elapsedMs: 10_000 });
    vi.advanceTimersByTime(20_000);
    expect(debug).toHaveBeenCalledTimes(3);
  });

  it('supports disabling console diagnostics', () => {
    vi.stubEnv('CHIEF_DEBUG', '0');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(debugEnabled()).toBe(false);
    createConsoleDebug()('run.start');
    expect(log).not.toHaveBeenCalled();
  });

  it('logs full request bodies only when explicitly enabled', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('CHIEF_LOG_REQUESTS', '0');
    logModelRequest({ messages: [{ role: 'user', content: 'private text' }] });
    expect(log).not.toHaveBeenCalled();
    vi.stubEnv('CHIEF_LOG_REQUESTS', '1');
    logModelRequest({ messages: [{ role: 'user', content: 'private text' }] });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[chief] model.request'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('private text'));
  });
});
