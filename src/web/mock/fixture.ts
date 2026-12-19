import {
  DENIED_TOOL_OUTPUT,
  type PermissionDecision,
  type UiEvent,
} from '../lib/types';

export const MOCK_MODEL = 'qwen3.5:4b';
export const MOCK_FIRST_PROMPT =
  'Review the greeting helper and suggest a small improvement.';
export const MOCK_INTERACTIVE_PERMISSION_ID = 'mock-write-demo';

const GREETING_TS = [
  'export function greet(name: string): string {',
  '  return `Hello, ${name}!`;',
  '}',
].join('\n');

const GREETING_EDIT_OLD = '  return `Hello, ${name}!`;';
const GREETING_EDIT_NEW = [
  '  const trimmed = name.trim();',
  "  return trimmed ? `Hello, ${trimmed}!` : 'Hello!';",
].join('\n');

const GREETING_EDIT_PREVIEW = [
  'Edit src/greeting.ts',
  `- ${GREETING_EDIT_OLD}`,
  '+   const trimmed = name.trim();',
  "+   return trimmed ? `Hello, ${trimmed}!` : 'Hello!';",
].join('\n');

const README_MD = [
  '# Example Project',
  '',
  'A tiny TypeScript project used to demo Chief.',
  '',
  '## Scripts',
  '',
  '- `npm run build`',
  '- `npm test`',
  '',
].join('\n');

const DEPLOY_SCRIPT = [
  '#!/usr/bin/env bash',
  'set -euo pipefail',
  'echo "deploying"',
  '',
].join('\n');

const DEMO_CONTENT = [
  "import { greet } from './greeting';",
  '',
  "const name = process.argv[2] ?? 'world';",
  'console.log(greet(name));',
  '',
].join('\n');

function lineCount(content: string): number {
  if (content === '') return 0;
  return content.replace(/\n$/, '').split('\n').length;
}

function writePreview(path: string, content: string): string {
  const lines = content === '' ? [] : content.replace(/\n$/, '').split('\n');
  const shown = lines.slice(0, 15).map((line) => `+ ${line}`);
  if (lines.length > 15) {
    shown.push(`... (${lines.length - 15} more lines)`);
  }
  return [`Write ${path} (${lines.length} ${lines.length === 1 ? 'line' : 'lines'})`, ...shown].join(
    '\n',
  );
}

const INTRO_MARKDOWN = [
  '## Quick review',
  '',
  'I read the existing helper and the README. The plan is small:',
  '',
  '1. Keep `greet` typed and trim the name.',
  '2. Add a runnable demo file once the helper is updated.',
  '3. Leave the build setup alone.',
  '',
  '| File | What it does |',
  '| --- | --- |',
  '| `src/greeting.ts` | Exports `greet(name)` |',
  '| `README.md` | Usage notes and scripts |',
  '',
  '```ts',
  'export function greet(name: string): string {',
  '  const trimmed = name.trim();',
  "  return trimmed ? `Hello, ${trimmed}!` : 'Hello!';",
  '}',
  '```',
  '',
  'See the [TypeScript handbook](https://www.typescriptlang.org/docs/handbook/intro.html) for the utility types used here.',
].join('\n');

function featureSource(n: number): string {
  return [
    `export interface Feature${n} {`,
    '  id: number;',
    '  name: string;',
    '}',
    '',
    `export const feature${n}: Feature${n} = {`,
    `  id: ${n},`,
    `  name: 'Feature ${n}',`,
    '};',
    '',
  ].join('\n');
}

/** A long, mixed run: 10 Read, 10 List, 10 Write and 10 Edit calls. */
function buildLongGroupEvents(): UiEvent[] {
  const events: UiEvent[] = [];

  for (let index = 0; index < 40; index += 1) {
    const id = `mock-long-${index + 1}`;
    const n = index + 1;
    const kind = index % 4;

    if (kind === 0) {
      const path = index === 32 ? 'src/legacy/missing.ts' : `src/features/feature-${n}.ts`;
      const ok = index !== 32;
      events.push(
        { type: 'tool_start', id, name: 'read_file', args: { path } },
        {
          type: 'tool_result',
          id,
          ok,
          output: ok ? featureSource(n) : `File not found: ${path}`,
        },
      );
    } else if (kind === 1) {
      const path = `src/features/feature-${n}`;
      events.push(
        { type: 'tool_start', id, name: 'list_dir', args: { path } },
        {
          type: 'tool_result',
          id,
          ok: true,
          output: [`feature-${n}.ts`, `feature-${n + 1}.ts`, 'index.ts'].join('\n'),
        },
      );
    } else if (kind === 2) {
      const path = `src/generated/generated-${n}.ts`;
      const content = `export const generatedFile${n} = ${n};\n`;
      const decision: PermissionDecision = n % 8 === 0 ? 'allow_always' : 'allow_once';
      events.push(
        { type: 'tool_start', id, name: 'write_file', args: { path, content } },
        {
          type: 'permission_request',
          id,
          name: 'write_file',
          preview: writePreview(path, content),
        },
        { type: 'permission_decision', id, decision },
        {
          type: 'tool_result',
          id,
          ok: true,
          output: `Wrote ${content.length} characters to ${path} (${lineCount(content)} lines).`,
        },
      );
    } else {
      const path = `src/features/feature-${n}.ts`;
      const oldText = `export const value = ${n};`;
      const newText = `export const value = ${n + 1};`;
      const decision: PermissionDecision = n % 8 === 0 ? 'allow_always' : 'allow_once';
      events.push(
        {
          type: 'tool_start',
          id,
          name: 'edit_file',
          args: { path, old: oldText, new: newText },
        },
        {
          type: 'permission_request',
          id,
          name: 'edit_file',
          preview: `Edit ${path}\n- ${oldText}\n+ ${newText}`,
        },
        { type: 'permission_decision', id, decision },
        {
          type: 'tool_result',
          id,
          ok: true,
          output: `Edited ${path} (replaced 1 match).`,
        },
      );
    }
  }

  return events;
}

/**
 * Builds the mock conversation. The stream stops at the interactive
 * write_file permission request; `mockDecisionEvents` supplies the tail.
 */
export function buildFixture(firstPrompt: string = MOCK_FIRST_PROMPT): UiEvent[] {
  return [
    { type: 'user_message', text: firstPrompt },

    { type: 'assistant_text', text: INTRO_MARKDOWN },

    { type: 'tool_start', id: 'mock-read-greeting', name: 'read_file', args: { path: 'src/greeting.ts' } },
    { type: 'tool_result', id: 'mock-read-greeting', ok: true, output: GREETING_TS },
    { type: 'tool_start', id: 'mock-read-readme', name: 'read_file', args: { path: 'README.md' } },
    { type: 'tool_result', id: 'mock-read-readme', ok: true, output: README_MD },

    {
      type: 'assistant_text',
      text: "The helper always appends an exclamation mark. I'll trim the name and add a small runnable demo after that.",
    },

    {
      type: 'tool_start',
      id: 'mock-edit-greeting',
      name: 'edit_file',
      args: { path: 'src/greeting.ts', old: GREETING_EDIT_OLD, new: GREETING_EDIT_NEW },
    },
    {
      type: 'permission_request',
      id: 'mock-edit-greeting',
      name: 'edit_file',
      preview: GREETING_EDIT_PREVIEW,
    },
    { type: 'permission_decision', id: 'mock-edit-greeting', decision: 'allow_once' },
    {
      type: 'tool_result',
      id: 'mock-edit-greeting',
      ok: true,
      output: 'Edited src/greeting.ts (replaced 1 match).',
    },

    {
      type: 'assistant_text',
      text: [
        'Updated `src/greeting.ts` so `greet` trims the name and handles an empty string.',
        '',
        'I also tried to add a deploy script, but that write was denied.',
      ].join('\n'),
    },

    {
      type: 'tool_start',
      id: 'mock-denied-deploy',
      name: 'write_file',
      args: { path: 'scripts/deploy.sh', content: DEPLOY_SCRIPT },
    },
    {
      type: 'permission_request',
      id: 'mock-denied-deploy',
      name: 'write_file',
      preview: writePreview('scripts/deploy.sh', DEPLOY_SCRIPT),
    },
    { type: 'permission_decision', id: 'mock-denied-deploy', decision: 'deny' },
    { type: 'tool_result', id: 'mock-denied-deploy', ok: false, output: DENIED_TOOL_OUTPUT },

    {
      type: 'assistant_text',
      text: "Since the write was denied, `scripts/deploy.sh` was not created. I'll take a quick pass over the rest of the workspace now.",
    },

    ...buildLongGroupEvents(),

    {
      type: 'assistant_text',
      text: 'The scan is done: 40 tool calls covered reads, listings, writes, and edits. One read failed because `src/legacy/missing.ts` does not exist.',
    },

    { type: 'error', message: 'Ollama request failed: mock connection reset while finishing the scan.' },

    { type: 'user_message', text: 'Thanks. Now create src/demo.ts with a short example that uses greet.' },
    { type: 'compacted' },
    {
      type: 'assistant_text',
      text: "I'll create a small runnable demo that imports `greet` and prints the greeting.",
    },

    {
      type: 'tool_start',
      id: MOCK_INTERACTIVE_PERMISSION_ID,
      name: 'write_file',
      args: { path: 'src/demo.ts', content: DEMO_CONTENT },
    },
    {
      type: 'permission_request',
      id: MOCK_INTERACTIVE_PERMISSION_ID,
      name: 'write_file',
      preview: writePreview('src/demo.ts', DEMO_CONTENT),
    },
  ];
}

/** Events emitted after the user decides the interactive write_file request. */
export function mockDecisionEvents(decision: PermissionDecision): UiEvent[] {
  const id = MOCK_INTERACTIVE_PERMISSION_ID;
  const events: UiEvent[] = [{ type: 'permission_decision', id, decision }];

  if (decision === 'deny') {
    events.push(
      { type: 'tool_result', id, ok: false, output: DENIED_TOOL_OUTPUT },
      {
        type: 'assistant_text',
        text: "I didn't create `src/demo.ts` because permission was denied, so the workspace was left unchanged. Let me know if you'd like to try again.",
      },
    );
  } else {
    events.push(
      {
        type: 'tool_result',
        id,
        ok: true,
        output: `Wrote ${DEMO_CONTENT.length} characters to src/demo.ts (${lineCount(DEMO_CONTENT)} lines).`,
      },
      {
        type: 'assistant_text',
        text: [
          'Created `src/demo.ts` with a short, runnable example.',
          '',
          'Run it with:',
          '',
          '```bash',
          'npx tsx src/demo.ts Ada',
          '```',
          '',
          'It should print `Hello, Ada!`.',
        ].join('\n'),
      },
    );
  }

  events.push({ type: 'done' });
  return events;
}
