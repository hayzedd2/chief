import { describe, expect, it } from 'vitest';
import type { Message } from 'ollama';
import { compactModelContext, estimateTokens, explicitlyWithoutTools } from '../src/modelContext.js';

function writeExchange(path: string): Message[] {
  return [
    { role: 'assistant', content: '', tool_calls: [
      { function: { name: 'write_file', arguments: { path, content: 'x'.repeat(12_000) } } },
    ] },
    { role: 'tool', tool_name: 'write_file', content: `Wrote ${path}` },
  ];
}

describe('model context', () => {
  it('summarizes old completed writes without modifying the stored transcript', () => {
    const messages: Message[] = [
      { role: 'system', content: 'System' }, { role: 'user', content: 'Build it' },
      ...writeExchange('old.ts'), ...writeExchange('recent.ts'), ...writeExchange('latest.ts'),
    ];
    const original = structuredClone(messages);
    const result = compactModelContext(messages, 0, 100_000);
    expect(messages).toEqual(original);
    expect(result.compactedGroups).toBe(1);
    expect(result.messages[2]?.content).toContain('old.ts');
    expect(result.messages[2]?.tool_calls).toBeUndefined();
    expect(result.messages[3]?.tool_calls?.[0]?.function.name).toBe('write_file');
    expect(result.estimatedTokens).toBeLessThan(result.originalTokens);
  });

  it('drops whole older turns when needed while retaining the current request', () => {
    const messages: Message[] = [
      { role: 'system', content: 'System' },
      { role: 'user', content: 'Old task' },
      { role: 'assistant', content: 'x'.repeat(10_000) },
      { role: 'user', content: 'Current task' },
    ];
    const result = compactModelContext(messages, 0, 500);
    expect(result.droppedTurns).toBe(1);
    expect(result.messages[0]).toEqual(messages[0]);
    expect(result.messages.at(-1)).toEqual(messages.at(-1));
    expect(result.messages[1]?.content).toContain('Old task');
  });

  it('keeps incomplete tool exchanges intact', () => {
    const messages = writeExchange('unfinished.ts').slice(0, 1);
    const result = compactModelContext(messages, 0, 100);
    expect(result.messages).toEqual(messages);
  });

  it('recognizes explicit tool-free requests and estimates input size', () => {
    expect(explicitlyWithoutTools('Explain sorting. Do not use tools or edit files.')).toBe(true);
    expect(explicitlyWithoutTools('Please fix the build.')).toBe(false);
    expect(estimateTokens('abcdef')).toBe(2);
  });
});
