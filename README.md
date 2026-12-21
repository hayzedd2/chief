# Chief

A local coding agent that runs against an Ollama model with a browser UI. Chief works inside any project folder you choose, asks before changing files, keeps a persistent multi-session chat history, and logs raw model responses for debugging.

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

One-shot (defaults to the current directory; pass `--project` to choose a folder):

```bash
chief --project ~/code/my-app "Create hello.ts that prints hello"
```

or without linking:

```bash
npm run dev -- --project . "Create hello.ts that prints hello"
```

Interactive session:

```bash
chief --project ~/code/my-app
```

Web UI:

```bash
npm run dev:server   # backend on http://127.0.0.1:8787
npm run dev:ui       # Vite UI on http://127.0.0.1:5173
```

Each chat is locked to the project folder it was created in. In a new chat, click the project selector below the composer to open the project modal, search and choose a recent project, or choose Add project to open the native macOS folder picker. Recent projects are kept in the browser.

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
| `CHIEF_PROJECT` | current directory | Initial project folder for the server (overridden by `--project`). |
| `CHIEF_DB_PATH` | `./data/chief.db` | SQLite database path for the web server. |

## Scripts

```bash
npm test         # Vitest unit tests (sandbox, tools, permissions, agent loop)
npm run build    # Compile TypeScript to dist/
npm run dev -- "prompt"
npm run smoke    # Verify the model returns a list_dir tool call; prints PASS or FAIL
```

## Behavior

- Tools: `list_dir`, `read_file`, `write_file`, `edit_file`, `delete_path`, `shell`, `shell_output`, `shell_stop`.
- File tools work in the selected project folder. Tool paths are relative to that project root (use `src/index.ts` or `.` for the root). Paths are resolved with real paths and confined to the project root; `../`, outside absolute paths, and escaping symlinks are rejected.
- The `shell` tool runs commands with `/bin/sh -c` from the selected project folder (not OS-sandboxed, so shell commands can access outside the project). Every command starts the same way and returns when it exits, when output has been idle for 1.5s (after at least one chunk), or when `yield_ms` elapses (default 10s, max 120s). If it is still running you get status `running` and a shell id. Model-facing output is capped at 12,000 characters: the first 2,000, an omitted-count marker, and the last 10,000; the in-memory ring buffer keeps the last 1 MB.
- For servers, pass `ready: { port }` (preferred) or `ready: { match }` (plain substring) to wait for readiness. `ready.timeout_ms` defaults to 30s (max 120s) and replaces both `yield_ms` and idle-return while set. Result statuses are `exited`, `running`, `ready`, or `stopped`. `shell_output` reads only new output from a per-shell cursor (with optional `wait_ms`, max 30s), and `shell_stop` ends a shell's process group (SIGTERM, then SIGKILL after 3s). Commands that background themselves with a trailing `&`, `nohup`, `disown`, or `setsid` are rejected because backgrounding is automatic. Running shells are limited to 3 per session and 5 globally, and detached shells are auto-stopped after 30 minutes.
- The UI shows a floating shell chip above the composer while any shell is running or a crashed shell has not been dismissed. Clicking it opens a shadcn Popover listing each command with a status dot, uptime, the last 20 log lines (auto-scrolled), Stop for running shells, and an Open button when the output contains a localhost URL. Crashed shells stay listed as `Exited (code N)` until dismissed. Shell, shell_output, and shell_stop calls in the transcript render the `$` command, a status badge (`Exited 0`, `Failed (code N)`, `Running`, `Stopped`), a scrollable output tail, and a Stop button for running shells; a past `running` result whose shell no longer exists shows `No longer running`. Stopping or finishing a background shell shows a "Shell stopped" / "Shell finished" / "Shell failed" line beneath the response. Shell state is read from `GET /sessions/:id/shells` and stopped with session-checked `POST /shells/:id/stop`, polling every 2 seconds only while a shell is running and refreshing on shell events otherwise.
- Before each run, Chief refreshes a bounded project context snapshot (project tree and excerpts from key files such as `README.md`, `package.json`, `pyproject.toml`, `Cargo.toml`, and `go.mod`) in the system prompt.
- `write_file`, `edit_file`, `delete_path`, and `shell` require permission. `list_dir`, `read_file`, `shell_output`, and `shell_stop` are auto-allowed.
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
  events.ts       typed event contract shared by the agent and UI
  permissions.ts  allow once / always / deny broker
  project.ts      folder validation, project context, directory/file listing
  shells.ts       background/foreground shell process manager
  tools.ts        project sandbox, tool registry, and file/shell tools
  agent.ts        message loop, guards, and session logging
  db.ts           SQLite sessions, messages, events, and settings
  server.ts       HTTP/SSE API and static UI server
  cli.ts          terminal interface
  smoke.ts        real-model tool-calling check
  web/            React browser UI
test/             Vitest unit tests
logs/             runtime session logs (gitignored)
```
