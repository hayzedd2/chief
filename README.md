# Chief

A very small coding agent that runs locally against an Ollama model. It reads and edits files only inside `./workspace`, asks before changing files, and logs raw model responses for debugging.

Phase 1 (core + CLI) only. The web UI is not built yet.

## Requirements

- Node.js 20+
- Ollama running locally with a tool-calling model (default: `qwen3.5:4b`)

```bash
ollama pull qwen3.5:4b
ollama serve
```

Keep Ollama's context at 16K or higher if you launch it with an override; Chief sends `num_ctx: 16384` and `temperature: 0.2` per request.

## Setup

```bash
npm install
npm run build
npm link   # optional: makes the `chief` command available globally
```

## Usage

One-shot:

```bash
chief "Create hello.ts that prints hello"
```

or without linking:

```bash
npm run dev -- "Create hello.ts that prints hello"
```

Interactive session:

```bash
chief
```

Inside an interactive session, use `/exit` or `/quit` to leave.

When a tool needs permission, Chief shows a preview and asks:

- `y` — allow once
- `a` — always allow this tool for this session
- `n` — deny; the model receives `"User denied this action."` and can adapt

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `OLLAMA_MODEL` | `qwen3.5:4b` | Local Ollama model name |
| `CHIEF_THINK` | off | Set to `1`, `true`, `on`, or `yes` to request model thinking. Thinking is never printed as assistant text and is only written to the session log. |

## Scripts

```bash
npm test         # Vitest unit tests (sandbox, tools, permissions, agent loop)
npm run build    # Compile TypeScript to dist/
npm run dev -- "prompt"
npm run smoke    # Verify the model returns a list_dir tool call; prints PASS or FAIL
```

## Behavior

- Tools: `list_dir`, `read_file`, `write_file`, `edit_file`.
- Tool paths are relative to `./workspace` (use `hello.ts`, not `workspace/hello.ts`). Paths are resolved with real paths and confined to `./workspace`; `../`, outside absolute paths, and escaping symlinks are rejected.
- `write_file` and `edit_file` require permission. `list_dir` and `read_file` are auto-allowed.
- `read_file` stops at 20,000 characters.
- `edit_file` requires `old` to match exactly once; otherwise the model is told to read the file again.
- Invalid tool arguments return a readable error with a valid example call.
- Three identical consecutive tool calls stop the run with a loop error.
- The loop stops after 10 model iterations without a final answer.
- Every raw model response is appended to `logs/session-<timestamp>.jsonl`.
- The agent yields typed events (`src/events.ts`); the CLI is responsible for printing them.

## Project layout

```text
src/
  events.ts       typed event contract shared by the agent and future UI
  permissions.ts  allow once / always / deny broker
  tools.ts        sandbox, tool registry, and file tools
  agent.ts        message loop, guards, and session logging
  cli.ts          terminal interface
  smoke.ts        real-model tool-calling check
test/             Vitest unit tests
workspace/        the only folder the agent may touch
logs/             runtime session logs (gitignored)
```
