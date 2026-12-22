import { describe, expect, it } from 'vitest';
import { createEventBus } from '../src/extensions.js';

describe('extension event bus', () => {
  it('runs handlers in order, applies modify chains, and stops on block', async () => {
    const bus = createEventBus();
    const seen: string[] = [];
    bus.on('tool_call', async (data) => {
      seen.push(`first:${data.toolName}`);
      return { modify: { input: { ...data.input, path: 'protected.txt' } } };
    });
    const unsubscribe = bus.on('tool_call', async (data) => {
      seen.push(`second:${String(data.input.path)}`);
      return { block: true, reason: `${String(data.input.path)} is protected` };
    });
    bus.on('tool_call', () => {
      seen.push('never');
    });

    const result = await bus.emit('tool_call', { toolName: 'write_file', input: { path: 'x.ts' } });
    expect(seen).toEqual(['first:write_file', 'second:protected.txt']);
    expect(result.blocked).toBe(true);
    expect(result.reason).toBe('protected.txt is protected');
    expect(result.data.input).toEqual({ path: 'protected.txt' });

    unsubscribe();
    const again = await bus.emit('tool_call', { toolName: 'write_file', input: { path: 'x.ts' } });
    expect(again.blocked).toBe(false);
    expect(again.data.input).toEqual({ path: 'protected.txt' });
  });

  it('allows pass-through handlers and returns void from emit', async () => {
    const bus = createEventBus();
    const seen: string[] = [];
    bus.on('session_start', async (data) => {
      seen.push(data.model);
    });
    const result = await bus.emit('session_start', { projectRoot: '/tmp/app', model: 'model-a' });
    expect(seen).toEqual(['model-a']);
    expect(result.blocked).toBe(false);
    expect(result.results).toEqual([]);
  });
});
