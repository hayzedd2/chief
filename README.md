# Chief

Chief is a small, local coding assistant for your computer. It runs entirely against [Ollama](https://ollama.com) models on your own machine, works inside whatever project folder you pick, and asks for your permission before it changes files or runs commands. You can use it from a terminal or from a browser-based chat UI that looks and feels a bit like an IDE.

In plain terms: you tell Chief what you want, it reads the project, proposes changes, runs tools, and shows you the result — while keeping every chat saved locally so you can come back to it later.

## What it can do

- **Chat in the browser or terminal.** The web UI supports streaming replies, a Stop button while the model is writing, model selection, a token counter, and an optional "thinking" mode for models that support it. When thinking is enabled, reasoning streams in a collapsible Thought block above the answer.
- **Work in any project folder.** Each chat is tied to one project folder. Before a chat starts, you pick a folder from your recent projects or use a native folder picker (macOS) to add a new one.
- **Keep a chat history.** Sessions are stored in a local SQLite database. You can switch between chats, start new ones, and delete old ones from the sidebar. New chats show a placeholder until Chief generates a short title in the background after the first reply. Chief keeps the model loaded for 30 minutes between requests, so follow-up questions skip model reload delays.
- **Built on the Vercel AI SDK.** Chief runs its loop with AI SDK `ToolLoopAgent` and the Ollama provider, uses AI SDK tool definitions, and prunes stale tool results with `pruneMessages` before each model step.
- **Get replies quickly.** Streamed text is batched before rendering, older messages are not redrawn as new text arrives, and code blocks are syntax-highlighted once a reply finishes streaming. The base system prompt and tool definitions stay stable to support Ollama's prompt cache.
- **Browse your project files.** A side panel shows the project's file tree, lets you preview files with syntax highlighting, refresh the listing, and attach files to your message with the paperclip button or by typing `@`. Slash commands like `/new`, `/think`, and `/files` are built into the composer.
- **Plan multi-step work.** For larger tasks the model can call `update_plan` to keep a short task list with one step in progress at a time. The plan appears as a card in the transcript, updates in place as work progresses, and is included in the system prompt so the model stays on track.
- **Search and read efficiently.** `grep` finds matching lines across the project without needing approval, skipping `node_modules`, `.git`, and build output. `read_file` returns numbered lines with offset/limit pagination, and `list_dir` lists a folder.
- **Make safe, visible edits.** `write_file`, `edit_file`, and `delete_path` require your approval. File tools are locked inside the chosen project folder, so paths with `../` or absolute paths outside the project are rejected. Changes are shown as syntax-highlighted code and diffs.
- **Run commands and dev servers.** The shell tools can run one-off commands and long-running processes such as dev servers. Running shells appear in a floating chip above the composer; clicking it opens a popover with live logs, uptime, a Stop button, and an Open button for localhost URLs. When a shell stops or crashes, a notice appears under the reply.
- **Ask before acting.** Every permission prompt offers three choices: allow once, always allow that tool for this session, or deny. If you deny, the model is told `"User denied this action."` and can try another approach. Read-only tools (`list_dir`, `grep`, `read_file`, `update_plan`, `load_skill`, `ask_user`, `task`, `shell_output`, `shell_stop`) never need approval. In the default safe mode, simple read-only shell commands such as `git status`, `git diff`, and `ls` run without prompting; compound shell commands always ask. Settings lets you choose an approval mode and persistently allow specific protected tools across chats; the permission card’s “Always allow” remains session-only.
- **Follow project rules and skills.** If a project has an `AGENTS.md`, its instructions are injected into the prompt. Project skills in `skills/<name>/SKILL.md` and global skills in `~/.chief/skills/<name>/SKILL.md` are listed by name and loaded on demand with `load_skill`.
- **Ask structured questions.** For ambiguous work, `ask_user` lets the model present 2–4 options in a question card instead of guessing.
- **Get notified in the background.** Enable desktop notifications in Settings to get a browser notification when a reply finishes, Chief needs permission or asks a question, or a background shell ends while the tab or window is not focused. Event toggles and an optional sound are available too.
- **Delegate focused work.** The `task` tool can spawn an isolated read-only explorer subagent or an executor subagent with focused instructions and its own step budget.
- **Extend the harness.** Tools can be registered or wrapped through the tool registry, and a small ordered event bus exposes lifecycle hooks for cross-cutting extensions.
- **Debug if you need to.** Every raw model response is written to `logs/session-<timestamp>.jsonl`. The **Model debug** button in a session header shows recent run and title calls with latency, prompt-cache, validation, and retry details.

## Requirements

- Node.js 22 or newer
- Ollama running locally with a model that supports tool calling (default: `qwen3.5:4b`)

```bash
ollama pull qwen3.5:4b
ollama serve
```

Chief sends `num_ctx: 16384` with each request. The coding agent uses `temperature: 0.7` so retries do not deterministically repeat the same failed action; background title generation uses `temperature: 0.2`. If you start Ollama with a custom context size, keep it at 16K or higher.

## Install

```bash
npm install
npm run build
npm link   # optional: makes the `chief` command available anywhere
```

## Run Chief

### In the terminal

One-shot prompt (defaults to the current folder; use `--project` to pick another):

```bash
chief --project ~/code/my-app "Create hello.ts that prints hello"
```

Or without linking the command:

```bash
npm run dev -- --project . "Create hello.ts that prints hello"
```

Interactive chat session:

```bash
chief --project ~/code/my-app
```

Inside an interactive session, type `/exit` or `/quit` to leave. When a tool needs permission, answer `y` (allow once), `a` (always allow this tool for the session), or `n` (deny).

### In the browser

For development, run the backend and the Vite UI in two terminals:

```bash
npm run dev:server   # backend on http://127.0.0.1:8787
npm run dev:ui       # UI on http://127.0.0.1:5173
```

For a single production server after `npm run build`:

```bash
npm start            # serves the API and built UI on http://127.0.0.1:8787
```

## Using the web UI

1. **Start a chat.** Click **New chat** or use `/new` in the composer. From the project selector under the composer, choose a recent project or add a new folder.
2. **Ask for something.** Type your message, attach project files with the paperclip or `@` mentions, and send it. The reply streams in as it is generated; the square button stops generation if you change your mind.
3. **Review plans, questions, and tool calls.** A plan card shows completed, in-progress, and pending steps for multi-step tasks, and a question card shows multiple-choice questions from `ask_user`. Each tool call can be expanded to show its input and result. File edits show highlighted diffs, and shell calls show the `$` command, a status badge (`Exited 0`, `Failed (code N)`, `Running`, or `Stopped`), and a scrollable output tail. A past result that says `Running` updates to `No longer running` if that shell no longer exists (for example after a server restart).
4. **Approve or deny changes.** A permission card appears for actions that need approval. "Always allow" lasts for the current session only; manage approval modes and persistent allowed tools in Settings.
5. **Watch running shells.** While any shell is running — or a crashed shell has not been dismissed — a chip floats above the composer. The popover shows each shell's command, status dot, uptime, last 20 log lines (auto-scrolled), and a Stop button. Servers that print a `http://localhost` address get an Open button. Crashed shells stay listed as `Exited (code N)` until you dismiss them.
6. **Manage chats.** The sidebar lists recent sessions; the session menu in the header or sidebar lets you rename a chat, regenerate its title, export it as Markdown or JSON (optionally including thinking and tool calls/outputs), or delete it after confirming. Export is disabled while a chat's run is active. Deleting a chat also stops any shells that chat started.
7. **Open settings.** The **CN** avatar at the bottom of the sidebar opens Settings. Configure server-backed permissions (approval mode and persistently allowed tools), chat defaults (model and thinking mode), desktop notifications (event toggles, sound, and a test notification), and inspect read-only MCP/skills status plus data and diagnostics paths. Browser preferences can be cleared from the settings page.

The UI checks shell status every 2 seconds only while a shell is running, and refreshes immediately when shell tools finish or change state. When the server shuts down (`SIGINT` or `SIGTERM`), it stops all running shells.

## MCP servers

Chief can run Model Context Protocol servers over **stdio**, **Streamable HTTP**, or **SSE** and expose their tools to the agent. Configure them with the standard `mcpServers` JSON shape:

```json
{
  "mcpServers": {
    "docket": {
      "description": "Job, scholarship, and Masters application tracking. Use only for Docket profile, application, deadline, document, eligibility, and event requests.",
      "keywords": ["docket", "profile", "opportunity", "job", "scholarship", "program", "application", "deadline", "document", "referee", "eligibility", "submission"],
      "command": "node",
      "args": ["/absolute/path/to/docket/dist/index.js"],
      "env": {
        "DOCKET_DB_PATH": "/absolute/path/to/docket-data/docket.db",
        "DOCKET_TZ": "Africa/Lagos"
      }
    }
  }
}
```

By default Chief loads these files if present (later files override servers with the same name):

1. `~/.chief/mcp.json`
2. `<project>/.mcp.json`
3. `<project>/.chief/mcp.json`

Set `CHIEF_MCP_CONFIG=/path/to/mcp.json` or pass `chief --mcp-config /path/to/mcp.json` to load a single explicit config instead. Remote servers use `"url": "https://..."` with optional `"headers"`; the default remote transport is Streamable HTTP, or set `"type": "sse"` for SSE. Stdio servers also accept `"cwd"` and `"timeoutMs"`; set `"enabled": false` to disable one without removing it.

- MCP tools are namespaced `<server>__<tool>` — for example, Docket's `next_deadlines` becomes `docket__next_deadlines`. Set a server `"description"` (and optionally `"keywords"`) in its config so Chief only offers that server's tools on turns whose prompt matches its domain. Without description/keywords, its tools are always available.
- Tools with `readOnlyHint: true` run without a prompt; all other MCP tools go through Chief's normal permission flow (CLI prompt or web approval card, with allow-always support).
- Tool descriptions and input JSON Schemas are read from each server's `tools/list` response and sent to the model unchanged.
- MCP processes start with Chief and close on shutdown. Connection failures are reported on stderr and do not prevent Chief's built-in tools from working. Config changes take effect after restarting Chief.

## How the shell tools work

The `shell` tool runs commands with `/bin/sh -c` from the project folder. It is **not** OS-sandboxed, so commands can access things outside the project — only run Chief in folders and with commands you trust.

- **Automatic backgrounding.** Commands that try to background themselves with a trailing `&`, `nohup`, `disown`, or `setsid` are rejected. Chief handles long-running processes itself.
- **Smart return.** A command returns when it exits, when its output has been quiet for 1.5 seconds (after at least one chunk), or when `yield_ms` expires (default 10 seconds, max 120 seconds). If it is still running, you get status `running` and a shell id to check on it later.
- **Waiting for servers.** Pass `ready: { port }` (preferred) or `ready: { match }` (plain text) so Chief waits until a server is actually ready. `ready.timeout_ms` defaults to 30 seconds (max 120 seconds).
- **Reading and stopping.** `shell_output` returns only new output since the last read and accepts an optional `wait_ms` (max 30 seconds). `shell_stop` ends the whole process group, sending `SIGTERM` first and `SIGKILL` after 3 seconds.
- **Output limits.** The model sees at most the last 5,000 characters of a long result plus a note showing how much was omitted. Internally each shell keeps the last 1 MB of output in memory.
- **Resource limits.** Up to 3 shells can run per chat and 5 in total. Shells that keep running after a reply are stopped automatically after 30 minutes.

## Limits and safeguards

- `list_dir` stops after 200 entries; `grep` stops after 50 matches and clips very long lines.
- `read_file` returns numbered lines (`N: text`), accepts optional `offset` (1-indexed) and `limit`, and caps output at 500 lines / 20,000 characters with a visible truncation notice.
- `edit_file` requires the file to be read (or created by `write_file`) first, and the old text to match exactly once; otherwise the model is told to read the file again.
- `write_file` refuses to rewrite a file with content it already has, and points the model to `read_file` and `edit_file`.
- `update_plan` accepts 1–12 steps and rejects plans with more than one `in_progress` step.
- `ask_user` requires 2–4 options and renders a question card in the transcript.
- `load_skill` caps loaded skill content at 4,000 characters.
- Explorer subagents are limited to `list_dir`, `read_file`, and `grep` with a 5-step budget; executor subagents get the project tools with a 15-step budget and share the parent's permission policy.
- Before changing a project, Chief detects its real verification commands (`go test`, `go build`, `npm run typecheck`, `npm test`, `npm run build`, and similar scripts) and tells the model to run them and report exact results instead of claiming unverified success.
- Invalid tool arguments produce a readable error that includes a valid example call.
- Three identical tool calls in a row stop the run with a loop error.
- The agent continues until it answers, is stopped, encounters an error, repeats the same tool call three times, or reaches a 50-iteration safety limit.
- Selecting a project sets the working directory for tools. Chief reads project files on demand and includes explicitly attached files. The prompt is built from runtime context: working directory, tool names, git branch, current plan, `AGENTS.md` project instructions, available skills, and detected verification commands. Base instructions and tool definitions stay stable; only runtime context changes.

## Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `OLLAMA_MODEL` | `qwen3.5:4b` | Which local Ollama model to use. |
| `CHIEF_THINK` | off | Set to `1`, `true`, `on`, or `yes` to ask the model to think. Thinking streams separately in a collapsible Thought block and is never mixed into assistant text; it is also saved to the session log. |
| `CHIEF_APPROVAL` | `interactive` | Initial approval policy for the CLI or a server with no saved Settings: `interactive`, `background`, or `delegated:<comma-separated trusted tools/command prefixes>`. Once saved, web Settings controls server approval. |
| `CHIEF_EXPLORER_MODEL` | active model | Optional Ollama model for explorer subagents. |
| `CHIEF_EXECUTOR_MODEL` | active model | Optional Ollama model for executor subagents. |
| `CHIEF_DEBUG` | on | Set to `0`, `false`, `off`, or `no` to disable server console diagnostics. |
| `CHIEF_LOG_REQUESTS` | off | Set to `1` to print full outgoing model requests to the server console. |
| `CHIEF_TITLES` | `llm` | Set to `first-message` to skip background model titles and use the trimmed first message as the title. |
| `CHIEF_TITLE_MODEL` | active model | Optional Ollama model for background title generation. |
| `CHIEF_TITLE_VARIANT` | `plain` | Set to `structured` to request titles as JSON limited to a `title` field. |
| `CHIEF_TITLE_TIMEOUT_MS` | `20000` | Timeout in milliseconds for each background title attempt. |
| `CHIEF_PROJECT` | current folder | Starting project folder for the server (overridden by `--project`). |
| `CHIEF_DB_PATH` | `./data/chief.db` | Where the SQLite chat database is stored. |
| `PORT` | `8787` | Port the web server listens on. |

The web server prints timestamped `[chief]` diagnostics to its terminal. Run,
model, tool, permission, and shell events include identifiers and timing where
available. Long model, tool, and permission waits report progress every 10
seconds. Shell output is summarized by character count, at most once per 10
seconds while output is arriving. Prompt, file, shell command, and model text
are omitted from these diagnostics. Error messages may contain details from
the underlying operation.

To inspect the exact request, start the server with
`CHIEF_LOG_REQUESTS=1 npm run dev:server` and look for `model.request`.
These logs can contain prompts, source code, and secrets. Keep them private and
disable the flag when finished. Normal `model.context` logs contain size
estimates and tool counts without request contents.

### Model context

Chief keeps the full transcript in SQLite for history and the UI, while each
model request uses a pruned view. Before every step, `prepareStep` runs AI SDK
`pruneMessages` with `toolCalls: "before-last-3-messages"`, dropping older
tool call/result pairs while keeping the original user prompt and recent tool
activity. Tool outputs are bounded at the source as well, so a single result
cannot flood the context. Ollama does not expose provider-level cache
breakpoints, so Chief keeps the base instructions and tool definitions stable
and relies on Ollama's own prompt caching.

Explicit requests such as `Do not use tools` prevent tool execution for that
run. The `model.context` and `model.response` debug entries report estimated
input size, tool counts, cached prompt tokens when reported, and timings.
`model.first_output` reports the time until the first content, thinking, or
tool-call chunk.

## Evaluation harness

`npm run eval:commitmood` runs the CommitMood reference task against a real
Ollama model in a fresh workspace and records duration, first-answer latency,
model/tool calls, repeated file writes, build/test results, and per-trial
artifacts under `eval-results/`. Sampling can be varied without changing the
agent:

```bash
npm run eval:commitmood -- --label baseline
npm run eval:commitmood -- --label temp08 --temperature 0.8 --think false --trials 2
npm run eval:commitmood -- --label model-default --temperature default
```

Use `--help` for all options. The harness times out after 900 seconds per trial
by default and runs `go build ./...` and `go test ./...` on each result.

## Scripts

```bash
npm run dev             # CLI in development mode
npm run dev:server      # Backend API for the web UI
npm run dev:ui          # Vite dev server for the web UI
npm start               # Production server (API + built UI)
npm test                # Run all unit tests once
npm run test:watch      # Run tests in watch mode
npm run typecheck:ui    # Type-check the browser UI
npm run build           # Build the server and the browser UI
npm run smoke           # Ask the real model for a list_dir call; prints PASS or FAIL
npm run eval:commitmood # Run the CommitMood evaluation harness
```

## Project layout

```text
src/
  agent.ts        AI SDK ToolLoopAgent run loop, events, and session logging
  agentTools.ts   bridges Chief tools into AI SDK tools with permissions
  approval.ts     interactive / background / delegated approval policy
  context.ts      pruneMessages context pipeline and token estimates
  model.ts        Ollama provider + ChatClient test adapter
  messageStore.ts persisted messages <-> AI SDK model messages
  system.ts       typed runtime PromptContext and prompt builder
  projectContext.ts AGENTS.md and git branch discovery
  skills.ts       progressive-disclosure skill discovery and loading
  verification.ts verification gate discovery
  extensions.ts   ordered lifecycle event bus
  cli.ts          terminal interface
  db.ts           SQLite storage for sessions, messages, events, settings
  events.ts       shared event types used by the agent and UI
  mcp.ts          MCP config loading and stdio/HTTP/SSE client tools
  permissions.ts  allow once / always / deny handling
  project.ts      folder validation and file listing
  server.ts       HTTP/SSE API and static UI server
  sessionExport.ts Markdown/JSON session export formatting
  sessions.ts     session event and message bookkeeping
  titleQuality.ts title prompts, validation, structured output, and fallbacks
  titleQueue.ts   background session title scheduling and retries
  titles.ts       title model client type
  shells.ts       background process manager, output buffers, stop handling
  smoke.ts        real-model tool-calling check
  tools.ts        tool registry, file sandbox, and built-in tools
  web/            React browser UI (components, hooks, helpers)
brand/          Chief logo assets and brand guidelines
test/             Vitest unit tests, including UI helper tests in test/web/
eval/             evaluation harnesses for real-model tasks
logs/             raw model session logs (not committed)
data/             local SQLite database (not committed)
```

## Notes

- `data/`, `logs/`, `dist/`, `node_modules/`, and local `workspace/` contents are gitignored.
- Chats, messages, and tool events are saved in SQLite and stay available across restarts. Shell process state and live output live in memory only, so after a server restart old shell ids are gone and the UI labels them `No longer running`.
- Project folders are remembered in the browser, so recent projects are available the next time you open the UI on the same machine and browser.
