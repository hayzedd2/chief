import { describe, expect, it } from 'vitest';
import {
  countRunningShells,
  groupEvents,
  groupLabel,
  hasPendingPermission,
  isGroupRunning,
  toolDisplayName,
} from '../../src/web/lib/grouping';
import {
  shellNoticeLabel,
  type ToolGroupDisplayItem,
  type UiEvent,
} from '../../src/web/lib/types';

const start = (id: string, name: string, args: unknown = {}): UiEvent => ({
  type: 'tool_start',
  id,
  name,
  args,
});

const result = (id: string, ok: boolean, output: string): UiEvent => ({
  type: 'tool_result',
  id,
  ok,
  output,
});

const permission = (id: string, name: string, preview = ''): UiEvent => ({
  type: 'permission_request',
  id,
  name,
  preview,
});

function firstGroup(events: UiEvent[]): ToolGroupDisplayItem {
  const item = groupEvents(events).find((entry) => entry.type === 'toolGroup');
  if (!item || item.type !== 'toolGroup') throw new Error('expected a tool group');
  return item;
}

describe('groupEvents', () => {
  it('groups consecutive tool calls and tracks running, success, and error status', () => {
    const events: UiEvent[] = [
      { type: 'user_message', text: 'List and read' },
      start('a', 'list_dir', { path: '.' }),
      result('a', true, 'hello.ts'),
      start('b', 'read_file', { path: 'missing.ts' }),
      result('b', false, 'File not found: missing.ts'),
      { type: 'done' },
    ];

    const items = groupEvents(events);
    expect(items.map((item) => item.type)).toEqual(['user', 'toolGroup']);

    const group = firstGroup(events);
    expect(group.id).toBe('group-a');
    expect(group.calls).toEqual([
      {
        id: 'a',
        name: 'list_dir',
        args: { path: '.' },
        status: 'success',
        result: { ok: true, output: 'hello.ts' },
        permission: null,
      },
      {
        id: 'b',
        name: 'read_file',
        args: { path: 'missing.ts' },
        status: 'error',
        result: { ok: false, output: 'File not found: missing.ts' },
        permission: null,
      },
    ]);
    expect(isGroupRunning(group)).toBe(false);
  });

  it('marks a call as running until its result arrives', () => {
    const group = firstGroup([start('a', 'read_file', { path: 'a.ts' })]);
    expect(group.calls[0]!.status).toBe('running');
    expect(group.calls[0]!.result).toBeNull();
    expect(isGroupRunning(group)).toBe(true);
  });

  it('marks an interrupted result as interrupted and stops treating it as pending', () => {
    const events: UiEvent[] = [
      start('w1', 'write_file', { path: 'a.ts', content: 'x' }),
      permission('w1', 'write_file'),
      {
        type: 'tool_result',
        id: 'w1',
        ok: false,
        output: 'Tool call was interrupted before completion.',
        interrupted: true,
      },
    ];

    const group = firstGroup(events);
    expect(group.calls[0]).toMatchObject({
      id: 'w1',
      status: 'interrupted',
      result: {
        ok: false,
        output: 'Tool call was interrupted before completion.',
      },
    });
    expect(isGroupRunning(group)).toBe(false);
    expect(hasPendingPermission(group)).toBe(false);
  });

  it('breaks a group at assistant text and starts a new one for the next call', () => {
    const events: UiEvent[] = [
      start('a', 'read_file', { path: 'a.ts' }),
      result('a', true, 'a'),
      { type: 'assistant_text', text: 'I read the file.' },
      start('b', 'list_dir', { path: '.' }),
      result('b', true, 'a.ts'),
    ];

    const items = groupEvents(events);
    expect(items.map((item) => item.type)).toEqual(['toolGroup', 'assistant', 'toolGroup']);

    const groups = items.filter(
      (item): item is ToolGroupDisplayItem => item.type === 'toolGroup',
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]!.calls.map((call) => call.id)).toEqual(['a']);
    expect(groups[1]!.calls.map((call) => call.id)).toEqual(['b']);
    expect(groups[1]!.id).toBe('group-b');
  });

  it.each([
    ['user message', { type: 'user_message', text: 'Next' } satisfies UiEvent],
    ['compacted divider', { type: 'compacted' } satisfies UiEvent],
    ['error', { type: 'error', message: 'Boom' } satisfies UiEvent],
  ])('breaks a group at a %s', (_name, breaker) => {
    const items = groupEvents([
      start('a', 'read_file', { path: 'a.ts' }),
      breaker,
      start('b', 'read_file', { path: 'b.ts' }),
    ]);

    expect(items.map((item) => item.type)).toEqual([
      'toolGroup',
      breaker.type === 'user_message' ? 'user' : breaker.type === 'compacted' ? 'divider' : 'error',
      'toolGroup',
    ]);
  });

  it('keeps a pending permission group open and attaches the request to its call', () => {
    const events: UiEvent[] = [
      start('w1', 'write_file', { path: 'hello.ts', content: 'x' }),
      permission('w1', 'write_file', 'Write hello.ts (1 line)\n+ x'),
    ];

    const group = firstGroup(events);
    expect(group.calls).toHaveLength(1);
    expect(group.calls[0]).toMatchObject({
      id: 'w1',
      name: 'write_file',
      status: 'running',
      result: null,
      permission: {
        state: 'pending',
        preview: 'Write hello.ts (1 line)\n+ x',
      },
    });
    expect(isGroupRunning(group)).toBe(true);
    expect(hasPendingPermission(group)).toBe(true);
  });

  it('keeps a group unfinished after a deny decision until the tool result arrives', () => {
    const events: UiEvent[] = [
      start('w1', 'write_file', { path: 'hello.ts', content: 'x' }),
      permission('w1', 'write_file'),
      { type: 'permission_decision', id: 'w1', decision: 'deny' },
    ];

    let group = firstGroup(events);
    expect(group.calls[0]!.permission).toMatchObject({
      state: 'denied',
      decision: 'deny',
    });
    expect(isGroupRunning(group)).toBe(true);
    expect(hasPendingPermission(group)).toBe(false);

    group = firstGroup([...events, result('w1', false, 'User denied this action.')]);
    expect(group.calls[0]!.status).toBe('denied');
    expect(group.calls[0]!.permission?.state).toBe('denied');
    expect(isGroupRunning(group)).toBe(false);
  });

  it('resolves an allowed write and marks denial from the result output if the decision event is missed', () => {
    const allowed = firstGroup([
      start('w1', 'write_file', { path: 'a.ts', content: 'x' }),
      permission('w1', 'write_file'),
      { type: 'permission_decision', id: 'w1', decision: 'allow_once' },
      result('w1', true, 'Wrote 1 character to a.ts (1 line).'),
    ]);
    expect(allowed.calls[0]!.permission).toMatchObject({
      state: 'allowed',
      decision: 'allow_once',
    });
    expect(allowed.calls[0]!.status).toBe('success');
    expect(isGroupRunning(allowed)).toBe(false);

    const deniedFirst = firstGroup([
      start('w2', 'write_file', { path: 'b.ts', content: 'x' }),
      permission('w2', 'write_file'),
      result('w2', false, 'User denied this action.'),
      { type: 'permission_decision', id: 'w2', decision: 'deny' },
    ]);
    expect(deniedFirst.calls[0]!.status).toBe('denied');
    expect(deniedFirst.calls[0]!.permission).toMatchObject({
      state: 'denied',
      decision: 'deny',
    });
  });

  it('creates a running call if a permission request arrives without tool_start', () => {
    const group = firstGroup([permission('p1', 'edit_file', 'Edit a.ts')]);
    expect(group.calls[0]).toMatchObject({
      id: 'p1',
      name: 'edit_file',
      args: undefined,
      status: 'running',
      result: null,
      permission: { state: 'pending', preview: 'Edit a.ts' },
    });
  });

  it('merges streamed assistant deltas into one item and replaces them with the final text', () => {
    const events: UiEvent[] = [
      { type: 'user_message', text: 'Show me' },
      { type: 'assistant_delta', text: 'Hel' },
      { type: 'assistant_delta', text: 'lo **wor' },
      {
        type: 'usage',
        promptTokens: 1,
        evalTokens: 2,
        totalTokens: 3,
        durationMs: 4200,
        tokensPerSecond: 12.5,
      },
      { type: 'assistant_delta', text: 'ld**' },
      { type: 'assistant_text', text: 'Hello **world**' },
      { type: 'done' },
    ];

    const items = groupEvents(events);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ type: 'user', text: 'Show me' });
    expect(items[1]).toMatchObject({
      type: 'assistant',
      text: 'Hello **world**',
      durationMs: 4200,
      tokensPerSecond: 12.5,
    });

    const partial = groupEvents(events.slice(0, 4));
    expect(partial[1]).toMatchObject({
      type: 'assistant',
      text: 'Hello **wor',
      durationMs: 4200,
      tokensPerSecond: 12.5,
      streaming: true,
    });
    expect(items[1]).toMatchObject({ streaming: false });
  });

  it('closes a streamed assistant item before later tool groups and keeps separate final messages apart', () => {
    const items = groupEvents([
      { type: 'assistant_delta', text: 'Checking' },
      { type: 'assistant_text', text: 'Checking.' },
      start('a', 'read_file', { path: 'a.ts' }),
      result('a', true, 'a'),
      { type: 'done' },
      { type: 'assistant_text', text: 'Done.' },
      { type: 'done' },
    ]);
    expect(items.map((item) => item.type)).toEqual(['assistant', 'toolGroup', 'assistant']);
    expect(items[0]).toMatchObject({ type: 'assistant', text: 'Checking.' });
    expect(items[2]).toMatchObject({ type: 'assistant', text: 'Done.' });
  });

  it('renders a visible plan card and hides update_plan from tool groups', () => {
    const events: UiEvent[] = [
      { type: 'user_message', text: 'Build the CLI' },
      start('p1', 'update_plan', {
        steps: [
          { step: 'Inspect repo', status: 'in_progress' },
          { step: 'Implement CLI', status: 'pending' },
        ],
      }),
      result('p1', true, 'Plan updated: 0/2 completed; in progress: Inspect repo.'),
      {
        type: 'plan',
        id: 'p1',
        steps: [
          { step: 'Inspect repo', status: 'in_progress' },
          { step: 'Implement CLI', status: 'pending' },
        ],
      },
      start('r1', 'read_file', { path: 'README.md' }),
      result('r1', true, 'hello'),
      start('p2', 'update_plan', {
        steps: [
          { step: 'Inspect repo', status: 'completed' },
          { step: 'Implement CLI', status: 'in_progress' },
        ],
      }),
      result('p2', true, 'Plan updated: 1/2 completed; in progress: Implement CLI.'),
      {
        type: 'plan',
        id: 'p2',
        steps: [
          { step: 'Inspect repo', status: 'completed' },
          { step: 'Implement CLI', status: 'in_progress' },
        ],
      },
    ];

    const items = groupEvents(events);
    expect(items.map((item) => item.type)).toEqual(['user', 'plan', 'toolGroup']);
    expect(items[1]).toMatchObject({
      type: 'plan',
      steps: [
        { step: 'Inspect repo', status: 'completed' },
        { step: 'Implement CLI', status: 'in_progress' },
      ],
    });
    const group = items[2] as ToolGroupDisplayItem;
    expect(group.calls.map((call) => call.name)).toEqual(['read_file']);
  });

  it('starts a new plan card after the next user message', () => {
    const items = groupEvents([
      { type: 'user_message', text: 'First' },
      { type: 'plan', id: 'p1', steps: [{ step: 'One', status: 'completed' }] },
      { type: 'assistant_text', text: 'Done.' },
      { type: 'user_message', text: 'Second' },
      { type: 'plan', id: 'p2', steps: [{ step: 'Two', status: 'in_progress' }] },
    ]);

    expect(items.map((item) => item.type)).toEqual([
      'user',
      'plan',
      'assistant',
      'user',
      'plan',
    ]);
    expect(items.filter((item) => item.type === 'plan')).toMatchObject([
      { id: 'plan-p1', steps: [{ step: 'One', status: 'completed' }] },
      { id: 'plan-p2', steps: [{ step: 'Two', status: 'in_progress' }] },
    ]);
  });

  it('ignores results for unknown calls and preserves item order for other events', () => {
    const events: UiEvent[] = [
      { type: 'user_message', text: 'Hello' },
      result('ghost', true, 'ignored'),
      { type: 'assistant_text', text: 'Hi' },
      { type: 'compacted' },
      { type: 'error', message: 'Something broke' },
      { type: 'done' },
    ];

    expect(groupEvents(events).map((item) => item.type)).toEqual([
      'user',
      'assistant',
      'divider',
      'error',
    ]);
    expect(groupEvents(events)).toMatchObject([
      { type: 'user', text: 'Hello' },
      { type: 'assistant', text: 'Hi' },
      { type: 'divider', label: 'Compacted' },
      { type: 'error', message: 'Something broke' },
    ]);
  });
});

describe('groupLabel and toolDisplayName', () => {
  const call = (id: string, name: string): ToolCallLike => ({
    id,
    name,
    args: {},
    status: 'success',
    result: { ok: true, output: '' },
    permission: null,
  });

  type ToolCallLike = ToolGroupDisplayItem['calls'][number];

  it('formats "Used 3 Read, Write, Edit"', () => {
    const calls = [
      call('1', 'read_file'),
      call('2', 'write_file'),
      call('3', 'edit_file'),
    ];
    expect(groupLabel(calls)).toBe('Used 3 Read, Write, Edit');
  });

  it('uses unique names in first-use order while counting every call', () => {
    const calls = [
      call('1', 'read_file'),
      call('2', 'read_file'),
      call('3', 'list_dir'),
      call('4', 'write_file'),
      call('5', 'read_file'),
    ];
    expect(groupLabel(calls)).toBe('Used 5 Read, List, Write');
  });

  it('handles a group with a single repeated name', () => {
    expect(groupLabel([call('1', 'read_file'), call('2', 'read_file')])).toBe('Used 2 Read');
  });

  it('maps known tools and humanizes future tool names', () => {
    expect(toolDisplayName('list_dir')).toBe('List');
    expect(toolDisplayName('read_file')).toBe('Read');
    expect(toolDisplayName('write_file')).toBe('Write');
    expect(toolDisplayName('edit_file')).toBe('Edit');
    expect(toolDisplayName('delete_path')).toBe('Delete');
    expect(toolDisplayName('shell')).toBe('Shell');
    expect(toolDisplayName('update_plan')).toBe('Plan');
    expect(toolDisplayName('web_fetch')).toBe('Web fetch');
    expect(toolDisplayName('')).toBe('Tool');
    expect(groupLabel([call('1', 'web_fetch')])).toBe('Used 1 Web fetch');
  });

  it('counts running shell commands once approved and clears them when they finish', () => {
    expect(toolDisplayName('shell')).toBe('Shell');

    const pending = groupEvents([
      start('s1', 'shell', { command: 'npm test' }),
      permission('s1', 'shell', 'Run shell command\n$ npm test'),
    ]);
    expect(countRunningShells(pending)).toBe(0);

    const allowed = groupEvents([
      start('s1', 'shell', { command: 'npm test' }),
      permission('s1', 'shell', 'Run shell command\n$ npm test'),
      { type: 'permission_decision', id: 's1', decision: 'allow_once' },
    ]);
    expect(countRunningShells(allowed)).toBe(1);

    const another = groupEvents([
      start('s2', 'shell', { command: 'ls' }),
    ]);
    expect(countRunningShells(another)).toBe(1);

    const finished = groupEvents([
      start('s1', 'shell', { command: 'npm test' }),
      result('s1', true, 'ok'),
    ]);
    expect(countRunningShells(finished)).toBe(0);

    const denied = groupEvents([
      start('s2', 'shell', { command: 'rm -rf tmp' }),
      permission('s2', 'shell'),
      { type: 'permission_decision', id: 's2', decision: 'deny' },
    ]);
    expect(countRunningShells(denied)).toBe(0);
  });

  it('formats shell finished, stopped, and failed notices', () => {
    expect(
      shellNoticeLabel({ id: 's1', command: 'npm run dev', status: 'finished', exitCode: 0 }),
    ).toBe('Shell finished: npm run dev');
    expect(
      shellNoticeLabel({ id: 's1', command: 'npm run dev', status: 'stopped', exitCode: null }),
    ).toBe('Shell stopped: npm run dev');
    expect(
      shellNoticeLabel({ id: 's1', command: 'npm test', status: 'failed', exitCode: 2 }),
    ).toBe('Shell failed (exit 2): npm test');
  });
});

describe('question events', () => {
  it('renders ask_user as a question card instead of a tool group', () => {
    const events: UiEvent[] = [
      { type: 'user_message', text: 'Add auth' },
      start('q1', 'ask_user', {
        question: 'Which auth approach?',
        options: ['OAuth', 'JWT'],
      }),
      result('q1', true, 'Asked: ... (Awaiting user response.)'),
      {
        type: 'question',
        id: 'q1',
        question: 'Which auth approach?',
        options: ['OAuth', 'JWT'],
      },
    ];
    const items = groupEvents(events);
    expect(items.map((item) => item.type)).toEqual(['user', 'question']);
    expect(items[1]).toMatchObject({
      type: 'question',
      question: 'Which auth approach?',
      options: ['OAuth', 'JWT'],
    });
  });
});

describe('out-of-order assistant text and tool events', () => {
  it('keeps one assistant message and finishes the tool when tool_start arrives before final assistant_text', () => {
    const events: UiEvent[] = [
      { type: 'user_message', text: 'Check server.py' },
      { type: 'assistant_delta', text: 'Great! Found it.' },
      start('r1', 'read_file', { path: 'proxy/server.py' }),
      { type: 'assistant_text', text: 'Great! Found it.' },
      result('r1', true, '1: print("hi")'),
      {
        type: 'usage',
        promptTokens: 100,
        evalTokens: 20,
        totalTokens: 120,
        durationMs: 7429,
        tokensPerSecond: 14,
      },
    ];

    const items = groupEvents(events);
    expect(items.map((item) => item.type)).toEqual(['user', 'assistant', 'toolGroup']);
    expect(items.filter((item) => item.type === 'assistant')).toHaveLength(1);
    expect(items[1]).toMatchObject({
      type: 'assistant',
      text: 'Great! Found it.',
      streaming: false,
      durationMs: 7429,
      tokensPerSecond: 14,
    });
    const group = items[2] as ToolGroupDisplayItem;
    expect(group.calls[0]).toMatchObject({
      id: 'r1',
      status: 'success',
      result: { ok: true },
    });
    expect(isGroupRunning(group)).toBe(false);
  });

  it('handles legacy stored events where tool_start precedes assistant_text without leaving the tool running', () => {
    const events: UiEvent[] = [
      { type: 'user_message', text: 'Check server.py' },
      start('r1', 'read_file', { path: 'proxy/server.py' }),
      { type: 'assistant_text', text: 'Great! Found it.' },
      result('r1', true, '1: print("hi")'),
      {
        type: 'usage',
        promptTokens: 100,
        evalTokens: 20,
        totalTokens: 120,
        durationMs: 7429,
        tokensPerSecond: 14,
      },
    ];
    const items = groupEvents(events);
    expect(items.filter((item) => item.type === 'assistant')).toHaveLength(1);
    const group = items.find(
      (item): item is ToolGroupDisplayItem => item.type === 'toolGroup',
    )!;
    expect(group.calls[0]!.status).toBe('success');
    expect(isGroupRunning(group)).toBe(false);
    expect(items.find((item) => item.type === 'assistant')).toMatchObject({
      durationMs: 7429,
      tokensPerSecond: 14,
    });
  });

  it('applies usage after assistant_text to that message, not the next one', () => {
    const events: UiEvent[] = [
      { type: 'user_message', text: 'Start server' },
      { type: 'assistant_text', text: 'Now let me start the server:' },
      start('s1', 'shell', { command: 'python3 proxy/server.py' }),
      result('s1', true, 'started'),
      {
        type: 'usage',
        promptTokens: 10,
        evalTokens: 2,
        totalTokens: 12,
        durationMs: 7400,
        tokensPerSecond: 13.9,
      },
      { type: 'assistant_text', text: 'The server is running.' },
      {
        type: 'usage',
        promptTokens: 10,
        evalTokens: 2,
        totalTokens: 12,
        durationMs: 19200,
        tokensPerSecond: 13.6,
      },
      { type: 'done' },
    ];
    const items = groupEvents(events);
    const assistants = items.filter((item) => item.type === 'assistant');
    expect(assistants).toMatchObject([
      { text: 'Now let me start the server:', durationMs: 7400, tokensPerSecond: 13.9 },
      { text: 'The server is running.', durationMs: 19200, tokensPerSecond: 13.6 },
    ]);
    const group = items.find((item) => item.type === 'toolGroup') as ToolGroupDisplayItem;
    expect(group.calls[0]!.status).toBe('success');
  });
});

describe('thinking events', () => {
  it('streams thinking deltas, finalizes duration, and keeps thinking before the answer', () => {
    const events: UiEvent[] = [
      { type: 'user_message', text: 'Explain this' },
      { type: 'thinking_delta', text: 'First thought. ' },
      { type: 'thinking_delta', text: 'Second thought.' },
      {
        type: 'thinking',
        text: 'First thought. Second thought.',
        durationMs: 1234,
      },
      { type: 'assistant_delta', text: 'Here is the answer.' },
      { type: 'assistant_text', text: 'Here is the answer.' },
      { type: 'done' },
    ];
    const items = groupEvents(events);
    expect(items.map((item) => item.type)).toEqual(['user', 'thinking', 'assistant']);
    expect(items[1]).toEqual({
      type: 'thinking',
      id: 'thinking-1',
      text: 'First thought. Second thought.',
      durationMs: 1234,
      streaming: false,
    });
    expect(items[2]).toMatchObject({ type: 'assistant', text: 'Here is the answer.' });

    const partial = groupEvents(events.slice(0, 3));
    expect(partial[1]).toMatchObject({
      type: 'thinking',
      text: 'First thought. Second thought.',
      streaming: true,
    });
  });

  it('supports persisted thinking events without prior deltas', () => {
    const items = groupEvents([
      { type: 'user_message', text: 'Hi' },
      { type: 'thinking', text: 'A saved thought.', durationMs: 500 },
      { type: 'assistant_text', text: 'Hello.' },
    ]);
    expect(items.map((item) => item.type)).toEqual(['user', 'thinking', 'assistant']);
    expect(items[1]).toMatchObject({
      type: 'thinking',
      text: 'A saved thought.',
      durationMs: 500,
      streaming: false,
    });
  });

  it.each([
    ['done', { type: 'done' } satisfies UiEvent],
    ['error', { type: 'error', message: 'Boom' } satisfies UiEvent],
    ['interrupted', { type: 'interrupted' } satisfies UiEvent],
  ])('finishes a streamed assistant item on %s', (_name, terminal) => {
    const items = groupEvents([
      { type: 'assistant_delta', text: '```ts\nconst a = 1;' },
      terminal,
    ]);
    expect(items[0]).toMatchObject({
      type: 'assistant',
      text: '```ts\nconst a = 1;',
      streaming: false,
    });
  });

  it('finishes streamed thinking when a run is interrupted', () => {
    const items = groupEvents([
      { type: 'thinking_delta', text: 'Still thinking' },
      { type: 'interrupted' },
      { type: 'done' },
    ]);
    expect(items[0]).toMatchObject({
      type: 'thinking',
      text: 'Still thinking',
      streaming: false,
    });
  });
});
