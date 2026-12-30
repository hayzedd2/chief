#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const server = new Server(
  { name: 'chief-test-mcp', version: '1.0.0' },
  { capabilities: { tools: {} } },
);

let stored = '';

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    {
      name: 'echo',
      description: 'Echo text back.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          loud: { type: 'boolean' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    {
      name: 'set_value',
      description: 'Store a value on the test server.',
      inputSchema: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    {
      name: 'fail',
      description: 'Return a tool error.',
      inputSchema: { type: 'object', properties: {} },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, (request) => {
  const { name, arguments: rawArgs } = request.params;
  const args =
    rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  if (name === 'echo') {
    const text = typeof args.text === 'string' ? args.text : '';
    return {
      content: [{ type: 'text', text: args.loud === true ? text.toUpperCase() : text }],
    };
  }
  if (name === 'set_value') {
    stored = typeof args.value === 'string' ? args.value : '';
    return {
      content: [{ type: 'text', text: JSON.stringify({ stored }) }],
      structuredContent: { stored },
    };
  }
  if (name === 'fail') {
    return {
      isError: true,
      content: [{ type: 'text', text: '{"error":"test failure"}' }],
    };
  }
  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool "${name}".` }],
  };
});

await server.connect(new StdioServerTransport());
