# Chief

Chief is a local coding assistant powered by [Ollama](https://ollama.com). It works inside a project folder, reads and edits files through explicit tools, asks before protected actions, and keeps chat history locally in SQLite. Use it from the terminal or the browser UI.

## Features

- **Browser and terminal chat.** Streaming replies, model and thinking selection, plans, permission cards, structured questions, diffs, shell output, session history, rename/export/delete, and background title generation.
- **Project-aware tools.** Read, search, list, write, edit, and delete files inside the selected project; run shell commands and long-lived dev servers with live output and stop controls.
- **Permissions and approval modes.** Choose Ask every time, Allow safe read-only commands, or Trust all protected tools in Settings. Permission cards support allow once, always allow for the current session, or deny.
- **Settings.** Server-backed approval mode and default model/thinking preferences, desktop notifications for finished runs/permissions/questions/shells with optional sound, read-only MCP/skills status, and diagnostics/local preference controls.
- **MCP integration.** Connect stdio, Streamable HTTP, or SSE MCP servers; tools are namespaced and can be gated per turn with server descriptions/keywords.
- **Project context and skills.** `AGENTS.md`, project and global skills, verification-command discovery, subagents, and an ordered event bus for extensions.
- **Debugging.** Raw model responses are logged to `logs/session-<timestamp>.jsonl`, and the web UI’s Model debug drawer shows run/title call timing and retries.

## Requirements

- Node.js 22+
- Ollama running locally with a tool-calling model (default `qwen3.5:4b`)

```bash
ollama pull qwen3.5:4b
ollama serve
```

Chief requests `num_ctx: 16384`; keep Ollama’s configured context at 16K or higher.

## Install and run

```bash
npm install
npm run build
npm link   # optional: makes the `chief` command available globally
```

Terminal:

```bash
chief --project ~/code/my-app "Create hello.ts that prints hello"
chief --project ~/code/my-app          # interactive session
npm run dev -- --project . "Prompt"    # without linking
```

Browser development (two terminals):

```bash
npm run dev:server   # backend on http://127.0.0.1:8787
npm run dev:ui       # Vite UI on http://127.0.0.1:5173
```

Production server after building:

```bash
npm start            # API + built UI on http://127.0.0.1:8787
```

## Permissions and safety

- Protected tools require approval unless the active approval mode allows them: `write_file`, `edit_file`, `delete_path`, `shell`, and MCP tools without `readOnlyHint: true`.
- Read-only tools (`list_dir`, `grep`, `read_file`, `update_plan`, `load_skill`, `ask_user`, `task`, `shell_output`, `shell_stop`) do not prompt.
- **Allow safe read-only commands** (default) auto-runs simple shell commands such as `ls`, `pwd`, `cat`, `head`, `tail`, `wc`, `echo`, `git status`, `git diff`, `git log`, and `git branch`. Compound commands with shell operators always ask.
- File tools are restricted to the project folder, including symlink escape checks.
- The shell tool runs `/bin/sh -c` **without OS sandboxing**. Only run Chief in projects and with commands you trust.
- Shells that try to self-background with `&`, `nohup`, `disown`, or `setsid` are rejected. Chief manages long-running processes itself: commands return when finished, quiet for 1.5s, or at `yield_ms` (default 10s, max 120s); `ready: { port }` waits up to 30s by default.
- `shell_output` returns new output only and supports `wait_ms` (max 30s). `shell_stop` sends `SIGTERM`, then `SIGKILL` after 3s. Up to 3 shells run per chat and 5 total; long-running shells stop after 30 minutes, and model-visible output is capped at the last 5,000 characters.
- Permission card “Always allow” is session-only. Persistent trust is controlled by the overall approval mode in Settings.

## Settings and notifications

Open Settings from the sidebar avatar.

- **Permissions:** Ask every time, Allow safe read-only commands, or Trust all protected tools.
- **Chat defaults:** default model and thinking mode, persisted on the server.
- **Desktop notifications:** browser notifications when a reply finishes, permission is needed, a question is waiting, or a background shell ends — only while the tab/window is not focused. Event toggles, optional sound, and a test notification are available.
- **MCP and skills:** compact health status for configured MCP servers and discovered skills.
- **Data and diagnostics:** server status/version, project/database/log paths, refresh, clear recent projects, and reset browser preferences.

## MCP servers

Configure MCP servers with the standard `mcpServers` shape:

```json
{
  "mcpServers": {
    "my-server": {
      "description": "What this server is for and when to use it.",
      "keywords": ["domain", "terms"],
      "command": "node",
      "args": ["/absolute/path/to/server.js"],
      "env": { "EXAMPLE_TOKEN": "..." }
    }
  }
}
```

Chief loads these files when present, with later files overriding same-named servers:

1. `~/.chief/mcp.json`
2. `<project>/.mcp.json`
3. `<project>/.chief/mcp.json`

Set `CHIEF_MCP_CONFIG=/path/to/mcp.json` or `chief --mcp-config /path/to/mcp.json` to load one explicit config instead. Remote servers use `"url"` with optional `"headers"` (Streamable HTTP by default, or `"type": "sse"`). Stdio servers accept `"cwd"` and `"timeoutMs"`; set `"enabled": false` to disable a server without removing it.

- Tools are namespaced `<server>__<tool>`. Use `"description"` and optional `"keywords"` so a server’s tools are only offered on matching turns; without keywords, its tools are always available.
- `readOnlyHint: true` MCP tools skip approval; other MCP tools use the normal permission flow.
- Tool descriptions and JSON Schemas come from `tools/list` unchanged.
- MCP connection failures are reported on stderr and do not block built-in tools. Config changes require a Chief restart.

## Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `OLLAMA_MODEL` | `qwen3.5:4b` | Local Ollama model. |
| `CHIEF_THINK` | off | `1`/`true`/`on`/`yes` enables model thinking by default. |
| `CHIEF_APPROVAL` | `interactive` | Initial CLI/no-saved-Settings approval policy: `interactive`, `background`, or `delegated:<trusted tools/command prefixes>`. Web Settings then controls server approval. |
| `CHIEF_PROJECT` | current folder | Starting project (overridden by `--project`). |
| `CHIEF_DB_PATH` | `./data/chief.db` | SQLite database path. |
| `PORT` | `8787` | Web server port. |
| `CHIEF_MCP_CONFIG` | — | Explicit MCP config file path. |
| `CHIEF_EXPLORER_MODEL` / `CHIEF_EXECUTOR_MODEL` | active model | Optional subagent models. |
| `CHIEF_DEBUG` | on | Set `0`/`false`/`off`/`no` to disable server console diagnostics. |
| `CHIEF_LOG_REQUESTS` | off | Set `1` to print full model requests (may contain prompts, code, secrets). |
| `CHIEF_TITLES` | `llm` | Set `first-message` to skip model-generated titles. |
| `CHIEF_TITLE_MODEL` | active model | Background title model. |
| `CHIEF_TITLE_VARIANT` | `plain` | Set `structured` for JSON title output. |
| `CHIEF_TITLE_TIMEOUT_MS` | `20000` | Per-attempt title timeout. |

The server writes timestamped `[chief]` diagnostics without prompts/code/commands. Long waits report progress every 10s.

## Limits

- Context is pruned with AI SDK `pruneMessages` (`toolCalls: "before-last-3-messages"`); base instructions/tool definitions stay stable for Ollama prompt caching. `Do not use tools` disables tools for that run.
- `list_dir` caps at 200 entries; `grep` at 50 matches; `read_file` at 500 lines/20,000 chars; skills at 4,000 chars.
- `edit_file` requires a prior read and an exact single match. `write_file` refuses identical rewrites.
- `update_plan` accepts 1–12 steps with at most one `in_progress`; `ask_user` requires 2–4 options; invalid tool args return a valid example.
- Three identical tool calls in a row stop the run; the loop also stops on error, user stop, or 50 iterations.
- Explorer subagents are read-only with a 5-step budget; executor subagents have a 15-step budget and inherit permissions.
- Before changing a project, Chief detects verification commands and instructs the model to run and report them.

## Evaluation harness

```bash
npm run eval:commitmood -- --label baseline
npm run eval:commitmood -- --label temp08 --temperature 0.8 --think false --trials 2
```

Runs the CommitMood reference task against a real model, records artifacts under `eval-results/`, and defaults to a 900s timeout per trial.

## Scripts

```bash
npm run dev             # CLI (tsx)
npm run dev:server      # Backend for web UI
npm run dev:ui          # Vite web UI
npm start               # Production API + UI server
npm test                # Unit tests
npm run test:watch      # Watch tests
npm run typecheck:ui    # Type-check UI
npm run build           # Build server + UI
npm run smoke           # Real-model tool-call smoke check
npm run eval:commitmood # Evaluation harness
```

## Notes

- `data/`, `logs/`, `dist/`, `node_modules/`, and local `workspace/` contents are gitignored.
- Chats/messages/events persist in SQLite. Shell process state and output are memory-only, so old shell ids show `No longer running` after a server restart.
- Recent projects are remembered in browser localStorage.
