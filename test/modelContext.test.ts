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
  it('keeps completed file writes intact while they fit in the budget', () => {
    const messages: Message[] = [
      { role: 'system', content: 'System' }, { role: 'user', content: 'Build it' },
      ...writeExchange('old.ts'), ...writeExchange('recent.ts'), ...writeExchange('latest.ts'),
    ];
    const original = structuredClone(messages);
    const result = compactModelContext(messages, 0, 100_000);
    expect(messages).toEqual(original);
    expect(result.compactedGroups).toBe(0);
    expect(result.messages).toEqual(messages);
    expect(result.estimatedTokens).toBe(result.originalTokens);
  });

  it('summarizes old completed writes once the budget is exceeded without modifying stored messages', () => {
    const messages: Message[] = [
      { role: 'system', content: 'System' }, { role: 'user', content: 'Build it' },
      ...writeExchange('old.ts'), ...writeExchange('recent.ts'), ...writeExchange('latest.ts'),
    ];
    const original = structuredClone(messages);
    const result = compactModelContext(messages, 0, 10_000);
    expect(messages).toEqual(original);
    expect(result.compactedGroups).toBeGreaterThan(0);
    const summarized = result.messages.find(
      (message) => message.content.includes('old.ts') && !message.tool_calls,
    );
    expect(summarized?.content).toContain('do not repeat');
    expect(result.messages.at(-2)?.tool_calls?.[0]?.function.name).toBe('write_file');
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
