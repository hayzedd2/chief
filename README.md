# Chief

Chief is a small, local coding assistant for your computer. It runs entirely against [Ollama](https://ollama.com) models on your own machine, works inside whatever project folder you pick, and asks for your permission before it changes files or runs commands. You can use it from a terminal or from a browser-based chat UI that looks and feels a bit like an IDE.

In plain terms: you tell Chief what you want, it reads the project, proposes changes, runs tools, and shows you the result — while keeping every chat saved locally so you can come back to it later.

## What it can do

- **Chat in the browser or terminal.** The web UI supports streaming replies, a Stop button while the model is writing, model selection, a token counter, and an optional "thinking" mode for models that support it.
- **Work in any project folder.** Each chat is tied to one project folder. Before a chat starts, you pick a folder from your recent projects or use a native folder picker (macOS) to add a new one.
- **Keep a chat history.** Sessions are stored in a local SQLite database. You can switch between chats, start new ones, and delete old ones from the sidebar. New chats show a placeholder until Chief generates a short title in the background after the first reply. Chief keeps the model loaded for 30 minutes between requests, so follow-up questions skip model reload delays.
- **Get replies quickly.** Streamed text is batched before rendering, older messages are not redrawn as new text arrives, and code blocks are syntax-highlighted once a reply finishes streaming. The base system prompt and tool definitions stay consistent to support Ollama's prompt cache.
- **Browse your project files.** A side panel shows the project's file tree, lets you preview files with syntax highlighting, refresh the listing, and attach files to your message with the paperclip button or by typing `@`. Slash commands like `/new`, `/think`, and `/files` are built into the composer.
- **Plan multi-step work.** For larger tasks the model can call `update_plan` to keep a short task list with one step in progress at a time. The plan appears as a card in the transcript, updates in place as work progresses, and is included in the system prompt so the model stays on track.
- **Search and read efficiently.** `grep` finds matching lines across the project without needing approval, skipping `node_modules`, `.git`, and build output. `read_file` reads a known file, and `list_dir` lists a folder.
- **Make safe, visible edits.** `write_file`, `edit_file`, and `delete_path` require your approval. File tools are locked inside the chosen project folder, so paths with `../` or absolute paths outside the project are rejected. Changes are shown as syntax-highlighted code and diffs.
- **Run commands and dev servers.** The shell tools can run one-off commands and long-running processes such as dev servers. Running shells appear in a floating chip above the composer; clicking it opens a popover with live logs, uptime, a Stop button, and an Open button for localhost URLs. When a shell stops or crashes, a notice appears under the reply.
- **Ask before acting.** Every permission prompt offers three choices: allow once, always allow that tool for this session, or deny. If you deny, the model is told `"User denied this action."` and can try another approach. `list_dir`, `grep`, `read_file`, `update_plan`, `shell_output`, and `shell_stop` never need approval.
- **Debug if you need to.** Every raw model response is written to `logs/session-<timestamp>.jsonl`.

## Requirements

- Node.js 22 or newer
- Ollama running locally with a model that supports tool calling (default: `qwen3.5:4b`)

```bash
ollama pull qwen3.5:4b
ollama serve
```

Chief sends `num_ctx: 16384` and `temperature: 0.2` with each request. If you start Ollama with a custom context size, keep it at 16K or higher.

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
3. **Review the plan and tool calls.** A plan card shows completed, in-progress, and pending steps for multi-step tasks. Each tool call can be expanded to show its input and result. File edits show highlighted diffs, and shell calls show the `$` command, a status badge (`Exited 0`, `Failed (code N)`, `Running`, or `Stopped`), and a scrollable output tail. A past result that says `Running` updates to `No longer running` if that shell no longer exists (for example after a server restart).
4. **Approve or deny changes.** A permission card appears for actions that need approval. "Always allow" lasts for the current session only.
5. **Watch running shells.** While any shell is running — or a crashed shell has not been dismissed — a chip floats above the composer. The popover shows each shell's command, status dot, uptime, last 20 log lines (auto-scrolled), and a Stop button. Servers that print a `http://localhost` address get an Open button. Crashed shells stay listed as `Exited (code N)` until you dismiss them.
6. **Manage chats.** The sidebar lists recent sessions; the session menu lets you delete a chat after confirming. Deleting a chat also stops any shells that chat started.
7. **Open settings.** The **CN** avatar at the bottom of the sidebar opens a settings page. It is a placeholder for now.

The UI checks shell status every 2 seconds only while a shell is running, and refreshes immediately when shell tools finish or change state. When the server shuts down (`SIGINT` or `SIGTERM`), it stops all running shells.

## How the shell tools work

The `shell` tool runs commands with `/bin/sh -c` from the project folder. It is **not** OS-sandboxed, so commands can access things outside the project — only run Chief in folders and with commands you trust.

- **Automatic backgrounding.** Commands that try to background themselves with a trailing `&`, `nohup`, `disown`, or `setsid` are rejected. Chief handles long-running processes itself.
- **Smart return.** A command returns when it exits, when its output has been quiet for 1.5 seconds (after at least one chunk), or when `yield_ms` expires (default 10 seconds, max 120 seconds). If it is still running, you get status `running` and a shell id to check on it later.
- **Waiting for servers.** Pass `ready: { port }` (preferred) or `ready: { match }` (plain text) so Chief waits until a server is actually ready. `ready.timeout_ms` defaults to 30 seconds (max 120 seconds).
- **Reading and stopping.** `shell_output` returns only new output since the last read and accepts an optional `wait_ms` (max 30 seconds). `shell_stop` ends the whole process group, sending `SIGTERM` first and `SIGKILL` after 3 seconds.
- **Output limits.** The model sees at most 12,000 characters per result: the first 2,000 characters, a note showing how much was skipped, and the last 10,000 characters. Internally each shell keeps the last 1 MB of output in memory.
- **Resource limits.** Up to 3 shells can run per chat and 5 in total. Shells that keep running after a reply are stopped automatically after 30 minutes.

## Limits and safeguards

- `list_dir` stops after 200 entries; `grep` stops after 50 matches and clips very long lines.
- `read_file` stops after 20,000 characters.
- `edit_file` requires the file to be read (or created by `write_file`) first, and the old text to match exactly once; otherwise the model is told to read the file again.
- `write_file` refuses to rewrite a file with content it already has, and points the model to `read_file` and `edit_file`.
- `update_plan` accepts 1–12 steps and rejects plans with more than one `in_progress` step.
- Before changing a project, Chief detects its real verification commands (`go test`, `go build`, `npm run typecheck`, `npm test`, `npm run build`, and similar scripts) and tells the model to run them and report exact results instead of claiming unverified success.
- Invalid tool arguments produce a readable error that includes a valid example call.
- Three identical tool calls in a row stop the run with a loop error.
- The agent continues until it answers, is stopped, encounters an error, repeats the same tool call three times, or reaches a 50-iteration safety limit.
- Selecting a project sets the working directory for tools. Chief reads project files on demand and includes explicitly attached files. The base instructions and tool definitions stay consistent across requests; only the current plan and detected verification commands are refreshed.

## Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `OLLAMA_MODEL` | `qwen3.5:4b` | Which local Ollama model to use. |
| `CHIEF_THINK` | off | Set to `1`, `true`, `on`, or `yes` to ask the model to think. Thinking is never shown as assistant text; it is only saved to the session log. |
| `CHIEF_DEBUG` | on | Set to `0`, `false`, `off`, or `no` to disable server console diagnostics. |
| `CHIEF_LOG_REQUESTS` | off | Set to `1` to print full outgoing model requests to the server console. |
| `CHIEF_TITLES` | `llm` | Set to `first-message` to skip background model titles and use the trimmed first message as the title. |
| `CHIEF_TITLE_MODEL` | active model | Optional Ollama model for background title generation. |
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

Chief keeps the full transcript in SQLite and builds a smaller view for each
model request. File writes stay intact while the estimated input fits within
12,000 tokens. Once it exceeds that target, older large writes are summarized
with their paths and results (so the model knows those files already exist),
and then older turns are excerpted. The estimate uses character counts and is
approximate. A large current prompt can still exceed the target.

Project snapshots are never automatically added to model requests. Explicit requests such as
`Do not use tools` prevent tool execution for that run. The
`model.context` and `model.response` debug entries report estimated input
size, compaction counts, cached prompt tokens when reported by Ollama, and
timings. `model.first_output` reports the time until the first content,
thinking, or tool-call chunk.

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
  agent.ts        message loop, safety guards, and session logging
  cli.ts          terminal interface
  db.ts           SQLite storage for sessions, messages, events, settings
  events.ts       shared event types used by the agent and UI
  permissions.ts  allow once / always / deny handling
  project.ts      folder validation and file listing
  server.ts       HTTP/SSE API and static UI server
  sessions.ts     session event and message bookkeeping
  titleQueue.ts   background session title scheduling and retries
  titles.ts       title prompt, sanitizer, and model request
  shells.ts       background process manager, output buffers, stop handling
  smoke.ts        real-model tool-calling check
  tools.ts        file sandbox and all tool definitions
  web/            React browser UI (components, hooks, helpers)
test/             Vitest unit tests, including UI helper tests in test/web/
eval/             evaluation harnesses for real-model tasks
logs/             raw model session logs (not committed)
data/             local SQLite database (not committed)
```

## Notes

- `data/`, `logs/`, `dist/`, `node_modules/`, and local `workspace/` contents are gitignored.
- Chats, messages, and tool events are saved in SQLite and stay available across restarts. Shell process state and live output live in memory only, so after a server restart old shell ids are gone and the UI labels them `No longer running`.
- Project folders are remembered in the browser, so recent projects are available the next time you open the UI on the same machine and browser.
