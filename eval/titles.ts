import { Ollama } from 'ollama';
import { performance } from 'node:perf_hooks';
import { buildTitleInput, extractTitle, qualityRequest, validateTitle, type TitleVariant } from '../src/titleQuality.js';

const cases: Array<{ input: string; keywords: string[]; files?: string[]; vague?: boolean; reply?: string }> = [
  { input: 'Run the unit tests for the parser', keywords: ['test', 'parser'] },
  { input: 'Fix the login form crash on submit', keywords: ['login', 'form', 'crash'] },
  { input: 'How does the request queue work?', keywords: ['request', 'queue'] },
  { input: 'Why does the build fail on macOS?', keywords: ['build', 'macos'] },
  { input: 'Update main.go imports', keywords: ['main.go', 'imports'], files: ['cmd/main.go'] },
  { input: 'Refactor src/cache.ts to use a bounded map', keywords: ['cache', 'map'], files: ['src/cache.ts'] },
  { input: 'TypeError: cannot read properties of undefined in parseConfig at config.ts:42', keywords: ['config', 'parseconfig', 'typeerror'] },
  { input: 'Fix ENOENT when the project directory is missing', keywords: ['enoent', 'directory', 'project'] },
  { input: 'Add pagination to the sessions API', keywords: ['pagination', 'sessions'] },
  { input: 'Explain the difference between merge sort and quicksort', keywords: ['merge', 'quicksort', 'sort'] },
  { input: 'Write a README for the command line application', keywords: ['readme', 'cli', 'command'] },
  { input: 'Review /src/components/SessionSidebar.tsx and /src/hooks/useChat.ts for duplicate rendering', keywords: ['sidebar', 'usechat', 'render'], files: ['src/components/SessionSidebar.tsx', 'src/hooks/useChat.ts'] },
  { input: 'Rename getSessionTitle to formatSessionTitle', keywords: ['sessiontitle', 'rename', 'format'] },
  { input: 'The background title job never finishes', keywords: ['title', 'background', 'job'] },
  { input: 'Show how to configure the database connection', keywords: ['database', 'connection'] },
  { input: 'Add a test for empty input in tokenizer.test.ts', keywords: ['test', 'tokenizer', 'empty'], files: ['tokenizer.test.ts'] },
  { input: 'Explain this code:\n\`\`\`ts\nconst sum = (a: number, b: number) => a + b;\n\`\`\`', keywords: ['sum', 'addition', 'code'] },
  { input: 'Corrige el error de carga del archivo settings.json', keywords: ['settings.json', 'error', 'archivo', 'carga'] },
  { input: 'Please investigate why the application starts slowly after a fresh install. '.repeat(20), keywords: ['start', 'slow', 'install'] },
  { input: 'Implement a retry for failed network requests with exponential backoff', keywords: ['retry', 'backoff', 'network'] },
  { input: 'hi', keywords: [], vague: true, reply: 'Hello! How can I help?' },
  { input: 'continue', keywords: [], vague: true, reply: 'I will finish updating the parser tests.' },
  { input: 'fix this', keywords: [], vague: true, reply: 'The session title queue is stuck.' },
  { input: 'help', keywords: [], vague: true, reply: 'What would you like help with?' },
  { input: 'test', keywords: [], vague: true, reply: 'The test suite passed.' },
];

const model = process.env.OLLAMA_MODEL?.trim() || 'qwen3.5:4b';
const variants: TitleVariant[] = ['plain', 'structured'];
const client = new Ollama();
for (const variant of variants) {
  const rows: Array<{input: string; output: string; result: string; words: number; ms: number}> = [];
  let passes = 0, eligible = 0, consistent = 0;
  for (const item of cases) {
    const outputs: string[] = [];
    const input = buildTitleInput(item.input, item.files, item.reply);
    for (let run = 0; run < 3; run++) {
      const start = performance.now();
      let output = '', result = 'error';
      try {
        const response = await client.chat(qualityRequest(model, input, variant));
        const validation = validateTitle(extractTitle(response.message.content, variant), item.input);
        output = validation.title ?? response.message.content;
        const match = validation.title && item.keywords.some(k => validation.title.toLowerCase().includes(k));
        result = validation.reason ?? (item.vague ? 'valid' : match ? 'pass' : 'keyword-miss');
        if (!item.vague) { eligible++; if (result === 'pass') passes++; }
      } catch (error) {
        output = error instanceof Error ? error.message : String(error);
        if (!item.vague) eligible++;
      }
      outputs.push(result === 'error' ? '' : output.toLowerCase());
      rows.push({ input: item.input.slice(0, 65), output, result, words: output.trim().split(/\s+/).length, ms: Math.round(performance.now() - start) });
    }
    if (outputs[0] && outputs.every(x => x === outputs[0])) consistent++;
  }
  console.log('\n' + variant);
  console.table(rows);
  const times = rows.map(r => r.ms).sort((a,b) => a-b);
  console.log(JSON.stringify({variant, model, passRate: passes / eligible, consistentCases: consistent, cases: cases.length, medianMs: (times[Math.floor((times.length - 1) / 2)]! + times[Math.floor(times.length / 2)]!) / 2}));
}
