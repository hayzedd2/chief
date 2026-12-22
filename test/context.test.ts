import { describe, expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { estimateTokens, explicitlyWithoutTools, pruneStepMessages } from '../src/context.js';

function writeExchange(path: string, content: string, id: string): ModelMessage[] {
  return [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: id,
          toolName: 'write_file',
          input: { path, content },
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: id,
          toolName: 'write_file',
          output: { type: 'text', value: `Wrote ${path}` },
        },
      ],
    },
  ];
}

describe('model context pruning', () => {
  it('keeps the latest tool calls and results while dropping older ones', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Create three files' },
      ...writeExchange('a.txt', 'content-a', 'call-a'),
      ...writeExchange('b.txt', 'content-b', 'call-b'),
      ...writeExchange('c.txt', 'content-c', 'call-c'),
    ];
    const original = structuredClone(messages);
    const pruned = pruneStepMessages(messages);
    expect(messages).toEqual(original);
    expect(JSON.stringify(pruned)).toContain('Create three files');
    expect(JSON.stringify(pruned)).not.toContain('content-a');
    expect(JSON.stringify(pruned)).toContain('content-c');
  });

  it('keeps recent plain text turns intact', () => {
    const pruned = pruneStepMessages([
      { role: 'user', content: 'Old task' },
      { role: 'assistant', content: 'Old answer' },
      { role: 'user', content: 'Current task' },
    ]);
    expect(pruned).toEqual([
      { role: 'user', content: 'Old task' },
      { role: 'assistant', content: 'Old answer' },
      { role: 'user', content: 'Current task' },
    ]);
  });

  it('recognizes explicit tool-free requests and estimates input size', () => {
    expect(explicitlyWithoutTools('Explain sorting. Do not use tools or edit files.')).toBe(true);
    expect(explicitlyWithoutTools('Please fix the build.')).toBe(false);
    expect(estimateTokens('abcdef')).toBe(2);
  });
});
