import { Ollama } from 'ollama';
import {
  DEFAULT_MODEL,
  NUM_CTX,
  TEMPERATURE,
  buildSystemPrompt,
  readThinkFlag,
} from './agent.js';
import { buildProjectContext, defaultProjectRoot } from './project.js';
import { createToolRegistry } from './tools.js';

async function main(): Promise<void> {
  const model = process.env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL;
  const projectRoot = defaultProjectRoot();
  const tools = createToolRegistry(projectRoot).toOllamaTools();
  const client = new Ollama();
  const projectContext = await buildProjectContext(projectRoot);
  const systemPrompt = buildSystemPrompt(projectRoot, projectContext);

  let response;
  try {
    response = await client.chat({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: 'List the files in the project' },
      ],
      tools,
      think: readThinkFlag(process.env.CHIEF_THINK),
      stream: false,
      options: {
        num_ctx: NUM_CTX,
        temperature: TEMPERATURE,
      },
    });
  } catch (error) {
    console.log('FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  const toolCalls = Array.isArray(response.message?.tool_calls) ? response.message.tool_calls : [];
  if (toolCalls.some((call) => call.function?.name === 'list_dir')) {
    console.log('PASS');
    return;
  }

  console.log('FAIL');
  console.error(
    `Expected a list_dir tool call from ${model}, got: ${
      toolCalls.length > 0
        ? toolCalls.map((call) => call.function?.name).join(', ')
        : JSON.stringify(response.message?.content ?? '')
    }`,
  );
  process.exitCode = 1;
}

void main();
