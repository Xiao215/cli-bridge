# cli-bridge

Use **Claude Code** from your own scripts and tools. A small local server speaks the
**OpenAI** and **Anthropic** API formats, so code that already talks to either one
switches over by changing its base URL. Requests run on your Claude Pro/Max
subscription.

```
your script ──HTTP──▶ cli-bridge (localhost:8787) ──▶ `claude` CLI (signed in as you) ──▶ Claude
```

Each request runs the official, unmodified `claude` CLI on your machine. No
dependencies: just Node 22+ and Claude Code. Optionally, `gemini-*` models run on your
Google account the same way, through the official Antigravity CLI (see [Gemini](#gemini-optional)).

```bash
$ curl -s localhost:8787/ask -H 'Content-Type: application/json' \
    -d '{"prompt": "Explain compound interest in one sentence", "model": "haiku"}'
{"reply":"Compound interest is interest earned on both your original money and the interest it has already earned.","model":"claude-haiku-4-5-20251001", ...}
```

## Personal use only

Your Pro/Max plan is for **you**. This is for your own scripts and projects that only
you use. Don't put it on the internet, share it, or connect apps that serve other
people. Routing other users' requests through your subscription breaks Anthropic's
terms and puts your account at risk. For anything with real users, get an API key from
[Claude Console](https://platform.claude.com/) instead. Your app code stays the same:
point it at Anthropic's API rather than at this service.

## What it supports

- **OpenAI** `POST /v1/chat/completions` and **Anthropic** `POST /v1/messages`, plus a
  minimal `POST /ask`
- Streaming (server-sent events, in each API's own event format)
- **Tool / function calling**: `tools`, `tool_choice`, tool results sent back in history.
  Claude gets your tools as real tools, not as a description
- `max_tokens`, with `finish_reason: "length"` / `stop_reason: "max_tokens"` when it's hit
- Settings the CLIs can't apply (`temperature`, `stop`, `seed`, …) come back as warnings
- **Images and PDFs** (base64 / `data:` URLs)
- **Structured JSON output** validated against a JSON Schema
- Thinking effort per request
- Attaching your own local MCP tool servers, so Claude runs a whole agent loop
- Model names mapped for you (`gpt-4o-mini` → haiku), or your own aliases
- Optionally, Gemini models (`gemini-*`) through the Antigravity CLI, in the same API formats
- `/stats`: tokens used since start, plus how much of your 5-hour and weekly plan
  windows you've used

## Setup

You need [Node.js](https://nodejs.org/) 22+ and
[Claude Code](https://docs.claude.com/en/docs/claude-code), signed in:

```bash
claude            # once: type /login, finish in the browser, then /exit
```

Then:

```bash
git clone https://github.com/Xiao215/cli-bridge && cd cli-bridge
cp .env.example .env    # optional: defaults are fine
npm start
```

It prints the base URLs to paste into your app, and warns if Claude Code isn't
installed or signed in:

```
cli-bridge listening on http://127.0.0.1:8787
  Signed in to Claude (max plan) as you@example.com

  OpenAI SDKs      base_url = http://127.0.0.1:8787/v1
  Anthropic SDKs   base_url = http://127.0.0.1:8787
  api_key          any value (no API_KEY set)
```

To run it in the background and start it at login (macOS via launchd, Linux via a
systemd user service):

```bash
npm run install-service      # undo: npm run uninstall-service
```

Logs: `~/Library/Logs/cli-bridge.log` on macOS, `journalctl --user -u cli-bridge -f`
on Linux. On Windows, `npm start` should work but is untested. WSL is the safer bet.

## Connect your apps

**OpenAI SDK (Python)**

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="unused")  # or your API_KEY

r = client.chat.completions.create(
    model="sonnet",  # haiku | sonnet | opus | fable | claude-* id; others are mapped
    messages=[{"role": "system", "content": "You are a finance assistant."},
              {"role": "user", "content": "Summarize my spending: ..."}],
)
print(r.choices[0].message.content)
```

**Anthropic SDK (Python)**

```python
import anthropic
client = anthropic.Anthropic(base_url="http://127.0.0.1:8787", api_key="unused")

msg = client.messages.create(model="sonnet", max_tokens=1024,
                             messages=[{"role": "user", "content": "Hello"}])
print(msg.content[0].text)
```

**JavaScript**

```js
import OpenAI from "openai";
const openai = new OpenAI({ baseURL: "http://127.0.0.1:8787/v1", apiKey: "unused" });

import Anthropic from "@anthropic-ai/sdk";
const anthropic = new Anthropic({ baseURL: "http://127.0.0.1:8787", apiKey: "unused" });
```

**No code change.** Many tools read these from the environment:

```bash
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1 OPENAI_API_KEY=unused
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787 ANTHROPIC_API_KEY=unused
```

(This doesn't affect cli-bridge itself: the `claude` it runs always uses your claude.ai
login and never sees these variables.)

### OpenCode: a coding agent with your choice of model

[OpenCode](https://opencode.ai) is a terminal coding agent, much like Claude Code. It reads
and edits files and runs commands on the machine you start it on; cli-bridge only answers
its model requests. Install it with `npm install -g opencode-ai`, then put this in
`~/.config/opencode/opencode.json` (or `opencode.json` in one project):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "bridge": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "cli-bridge",
      "options": {
        "baseURL": "http://127.0.0.1:8787/v1",
        "apiKey": "unused"
      },
      "models": { "haiku": {}, "sonnet": {}, "opus": {}, "codex": {}, "gemini": {} }
    }
  },
  "model": "bridge/sonnet"
}
```

Run `opencode` in your project and switch models with `/models`. List only the models whose
CLI you've set up; `GET /v1/models` shows the names. If you set `API_KEY`, use it as `apiKey`
(`"{env:CLI_BRIDGE_KEY}"` reads it from an environment variable instead). Claude gets
OpenCode's tools as real tools; Gemini and Codex get them described in the prompt, so expect
those to be less reliable at long agent tasks.

**With cli-bridge on another machine**, such as a Raspberry Pi, set `API_KEY` there, keep
`HOST=127.0.0.1`, and share the port inside your own [Tailscale](https://tailscale.com/)
network:

```bash
tailscale serve --bg 8787
```

Then use `https://<machine>.<tailnet>.ts.net/v1` as the `baseURL`. Your files stay on the
machine running OpenCode, though what the agent reads is sent to the model as usual. Use
`serve`, not `funnel`, which would put it on the public internet.

## Gemini (optional)

With the [Antigravity CLI](https://antigravity.google/docs/cli/install/) (`agy`) installed
and signed in, any request whose model starts with `gemini` runs on your Google account
instead of Claude, through the same endpoints:

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy            # once: sign in with your Google account in the browser, then quit
```

At startup cli-bridge lists the Gemini models your account has (`agy models` shows them
too), e.g. `gemini-3.8-flash-high`. Use one of those names, or just `gemini` to let agy
pick. They also appear in `GET /v1/models`.

```python
r = client.chat.completions.create(model="gemini-3.8-flash-medium", messages=[...])
```

The same personal-use rule applies: your Google AI plan is for you. cli-bridge only runs
the official, unmodified `agy` binary in its documented headless mode and never touches
its sign-in. Google's terms forbid third-party tools that use Antigravity's sign-in
directly, and Google hasn't said either way whether a local wrapper like this one is
allowed. (The older Gemini CLI no longer accepts personal Google accounts, which is why
this uses agy.)

agy is a coding agent, not a bare model, so a few things differ from Claude:

- Each request runs in its own empty folder with `--sandbox`: commands and file reads stay
  inside that folder, and anything needing permission is denied (headless mode can't ask).
  Images and PDFs are saved into that folder for Gemini to open, and the folder is deleted
  afterwards.
- agy has no system-prompt flag, so your system prompt goes at the top of the message,
  after a short note telling Gemini to answer as a chat model. agy's own instructions still
  apply, which adds roughly 12k input tokens to every request.
- Gemini can always reach agy's web search. Without `web_search_options` (or a web search
  tool, or `"web_search": true`), the message tells it not to use it, but nothing enforces that.
- Tool calling, structured JSON, images, PDFs, streaming and effort work. `mcp_servers` and
  `max_turns` are refused (HTTP 400).
- agy keeps a history of every conversation in `~/.gemini/antigravity-cli`, as it does for
  your own sessions, and has no flag to turn that off. cli-bridge deletes each request's
  database (about 0.5 MB) afterwards, so you can't resume it in agy; the readable transcript
  stays in `brain/<conversation id>`.

## OpenAI / Codex (optional)

With the [OpenAI Codex CLI](https://github.com/openai/codex) (`codex`) installed and
signed in with your ChatGPT account, requests whose model is `codex`, `codex/<model>`,
`openai/<model>`, `*-codex`, or an OpenAI model name (`gpt-*`, `o3`, …) run through `codex exec`:

```bash
npm install -g @openai/codex
codex login    # once: sign in with your ChatGPT account in the browser
```

Use `codex` to let Codex pick its default model, or name one explicitly (e.g.
`codex/gpt-5.4`, `openai/gpt-5.4-mini`, `gpt-5.3-codex`, `gpt-4o`, `o3`). OpenAI names are
never handed to Claude: if the Codex CLI isn't installed or signed in, those requests fail
with a `503` that says so. To send an OpenAI name to another model on purpose, map it with
`MODEL_ALIASES` (e.g. `gpt-4o=sonnet`).

A few things differ from Claude:

- Each request runs in its own empty folder with `--sandbox read-only`,
  `--skip-git-repo-check`, and `--ephemeral` (no session files written to `~/.codex`).
  Exported `OPENAI_API_KEY` / `OPENAI_BASE_URL` env vars are stripped so Codex stays on
  your ChatGPT login and never loops back into cli-bridge.
- Images are passed natively with `--image`; PDFs are saved into the request's temp
  folder for Codex to read, and the folder is deleted afterwards.
- Web search is off by default (`-c web_search="disabled"`) and turned on per request
  (`-c web_search="live"`) when `web_search_options` / `"web_search": true` is set.
- Tool calling, structured JSON (`--output-schema` with strict-schema normalization),
  streaming (including reasoning summaries and web search events), and effort (`low` …
  `xhigh`; `max` maps to `xhigh`) work. `max_tokens` warns (not capped); `mcp_servers`
  and `max_turns` are refused (HTTP 400).

## Features

### Tool calling

Pass `tools` exactly as you would to OpenAI or Anthropic. When Claude wants a tool, you
get back `tool_calls` (OpenAI, `finish_reason: "tool_calls"`) or `tool_use` blocks
(Anthropic, `stop_reason: "tool_use"`). Run the tool, append the result to the
messages, and call again. `tool_choice` (`auto`, `required`/`any`, a named tool,
`none`) and turning off parallel calls are supported. Agent frameworks built on
either SDK work this way.

```python
tools = [{"type": "function", "function": {"name": "get_weather",
          "parameters": {"type": "object", "properties": {"city": {"type": "string"}}}}}]
r = client.chat.completions.create(model="haiku", messages=msgs, tools=tools)
call = r.choices[0].message.tool_calls[0]   # get_weather {"city": "Toronto"}
msgs += [r.choices[0].message, {"role": "tool", "tool_call_id": call.id, "content": "-3C, snowing"}]
r = client.chat.completions.create(model="haiku", messages=msgs, tools=tools)
```

Claude gets your tools as real tools. Claude Code can't take tool definitions directly,
so this service serves them to it from a small MCP server of its own (Claude sees them
as `mcp__caller__<name>`; replies use your names). When Claude calls them, the calls come
back to you and its process waits. Your next request, carrying the results, continues
that same process, so Claude sees real tool calls and real results all the way through,
and the final reply is plain text, as on the API. Tool call ids are Claude's own
(`toolu_…`) in both formats.

A process waits `PAUSE_SECONDS` (default 300) for your results, and at most `MAX_PAUSED`
(default 4) wait at once, oldest stopped first, since each holds memory. Results that
arrive later, for calls no process is waiting on, or with different settings (model,
system prompt, tools, effort, `max_tokens`) still work: they start a new process with the
conversation so far as a transcript.

A reply that left a process waiting names it in `paused_run` (beside `choices`, or in
the last chunk and Anthropic's `message_delta` when streaming). A caller that won't send
those results, because a call ended its conversation or it gave up, can let the process
go at once with `DELETE /v1/paused_runs/<paused_run>` (204, or 404 once it's gone)
instead of leaving it to wait out `PAUSE_SECONDS`.

Real tools can't be forced, so `tool_choice` `required`/`any` or a named tool, turning
off parallel calls, and tools together with a reply schema use the older emulation:
your tools are described in the system prompt, Claude answers through a JSON schema that
is either a reply or a list of calls, and the arguments are validated against each tool's
`parameters`. Gemini models always use it, and `NATIVE_TOOLS=0` makes Claude use it too.
With the emulation, the reply arrives in one piece at the end even when streaming. If
Claude writes text before giving that answer (sometimes its whole reply, followed by
only a note like "See the answer above."), the text comes back first, then the note.

Tools and a structured reply work together, as on the real APIs: pass `tools` with
`response_format: {"type": "json_schema", …}` (or Anthropic's `output_config.format`) and
Claude may call tools first, then answers with JSON in your schema.

### Web search, per request

OpenAI's `web_search_options: {}` or Anthropic's server tools (`{"type":
"web_search_20250305", "name": "web_search"}`, `web_fetch_*`) let Claude search and read the
web for that request only, with Claude Code's own WebSearch and WebFetch. `/ask` takes
`"web_search": true`. Other requests stay without tools. `TOOLS=WebSearch,WebFetch` still turns
it on for every request.

When an Anthropic request streams, each search or fetch shows up live as a `server_tool_use` block
(`web_search` with its `query`, `web_fetch` with its `url`), followed by a `web_search_tool_result`
or `web_fetch_tool_result` block once it returns. Those result blocks only mark that it finished:
what Claude read stays inside Claude Code, and the reply text says what it found. Sent back in a
later request, these blocks are accepted and left out.

OpenAI's format has nothing for these, so a streamed `/v1/chat/completions` reply carries each one
as a non-standard `web_tool` delta, once as it starts and once as it returns:
`{"id", "name": "web_search", "input": {"query"}, "status": "running"}` (or `web_fetch` with
`{"url"}`), then `{"id", "name", "status": "done" | "failed"}`. Clients that don't know the field
ignore it.

### Images

OpenAI: `{"type": "image_url", "image_url": {"url": "data:image/png;base64,..."}}`.
Anthropic: `{"type": "image", "source": {"type": "base64", ...}}`. PNG, JPEG, GIF and
WebP. Remote image URLs aren't fetched, so send the bytes.

### PDFs

OpenAI: `{"type": "file", "file": {"filename": "a.pdf", "file_data": "data:application/pdf;base64,..."}}`.
Anthropic: `{"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "..."}}`.
Claude reads the text and the page images. Uploaded file ids and remote URLs aren't supported, so
send the bytes.

### Structured JSON

Pass a JSON Schema and get validated JSON back:

```python
r = client.chat.completions.create(model="haiku", messages=[...],
    response_format={"type": "json_schema", "json_schema": {"name": "tx", "schema": {...}}})
data = json.loads(r.choices[0].message.content)
```

Anthropic: `output_config={"format": {"type": "json_schema", "schema": {...}}}`.
`/ask`: `"json_schema": {...}`. OpenAI's `{"type": "json_object"}` is also accepted.

### max_tokens and settings that can't be applied

`max_tokens` (OpenAI's `max_completion_tokens` wins over it) caps each reply, as on the
API: a reply cut there ends with `finish_reason: "length"` (Anthropic: `stop_reason:
"max_tokens"`; `/ask`: `"stop_reason": "length"`). Claude Code would otherwise carry on
by itself after the cut, so the process is stopped there. Gemini models can't be capped.

Neither CLI can set `temperature`, `top_p`, `top_k`, `stop`/`stop_sequences`, `seed`,
penalties, `logit_bias`, log probabilities, `n` or Anthropic's `thinking` (use effort).
A request that sets one (to anything but the value that applies anyway, like
`temperature: 1`) still runs, and each is reported back as a warning: in a `Warning`
header (`299 cli-bridge "…"`), in a `warnings` list in the JSON reply, and in the log.

### Thinking effort

OpenAI's `reasoning_effort`, Anthropic's `output_config.effort`, or `effort` on `/ask`:
`low` | `medium` | `high` | `xhigh` | `max`. The default comes from `EFFORT`.

Claude's thinking comes back as a summary in `reasoning_content` (OpenAI format, beside
`content`, and as `reasoning_content` deltas when streaming). It is never part of the reply
text. On the Anthropic endpoint, a streamed reply carries it as `thinking` blocks with
`thinking_delta`s, as the real API does: between tool calls these are usually a sentence on what
Claude found and will do next, handy as a progress line. Set `THINKING_SUMMARIES=0` to leave it
out. Gemini models return no thinking text.

### Agents: attaching MCP tool servers (non-standard extension)

All three endpoints also accept:

- `mcp_servers: [{"name": "finstore", "url": "http://127.0.0.1:4700/mcp/…"}]`: MCP tool
  servers (Streamable HTTP) that Claude may call, as many times as it needs, before it
  answers. Only `http://` URLs on localhost are accepted, never commands, and every tool
  of an attached server is pre-approved (headless mode can't ask).
- `max_turns: 12`: a cap on agent steps. Exceeding it returns HTTP 422.

Unlike `tools`, here Claude Code runs the loop itself, and your server only answers
`tools/list` and `tools/call`. What a tool returns is what Claude sees, so the tool
server is where you decide how much of your data an agent can reach.

## Endpoints

| Endpoint | |
|---|---|
| `POST /v1/chat/completions` | OpenAI chat format |
| `POST /v1/messages` | Anthropic Messages format |
| `POST /ask` | `{"prompt", "system"?, "model"?, "json_schema"?, "effort"?, "web_search"?, "max_tokens"?}` → `{"reply", "model", "usage"}` |
| `DELETE /v1/paused_runs/<id>` | Stops a process waiting for tool results (`paused_run` in the reply that paused it); 204, or 404 |
| `GET /v1/models` | Model aliases, in OpenAI or Anthropic shape (by `anthropic-version` header) |
| `GET /stats` | Requests, errors, tokens per model, and your plan usage (`plan.windows`) as of the last request |
| `GET /health` | Status, no auth; `paused` is how many processes wait for tool results |

## Configuration (`.env`)

`.env` is read from the folder you start cli-bridge in. Real environment variables win.

| Variable | Default | |
|---|---|---|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Keep localhost unless you set `API_KEY` |
| `API_KEY` | none | Required as `Authorization: Bearer …` or `x-api-key` when set. Required to bind beyond localhost |
| `DEFAULT_MODEL` | `sonnet` | Used when a request doesn't name a model |
| `MODEL_ALIASES` | none | Your own names, e.g. `gpt-4o-mini=haiku,gpt-4o=sonnet` (these win over the built-in routing) |
| `TOOLS` | none | e.g. `WebSearch,WebFetch` to let Claude search the web. Files and shell are never enabled. |
| `EFFORT` | CLI default | `low` … `max` thinking effort |
| `THINKING_SUMMARIES` | on | Return summaries of Claude's thinking as `reasoning_content`; `0` to turn off |
| `MAX_CONCURRENT` | `2` | Extra requests wait in line |
| `TIMEOUT_SECONDS` | `300` | Per request |
| `NATIVE_TOOLS` | on | Your tools as real tools for Claude; `0` to describe them in the system prompt instead |
| `PAUSE_SECONDS` | `300` | How long a process waits for your tool results |
| `MAX_PAUSED` | `4` | How many processes may wait for tool results at once |
| `ALLOWED_ORIGINS` | none | Requests carrying a browser `Origin` are refused unless listed, so a web page can't spend your subscription. Comma-separated, e.g. `http://localhost:5173,tauri://localhost` (the second is any Tauri desktop app). Listed origins get CORS headers and still need `API_KEY` when it's set |
| `CLAUDE_CLI` | `claude` | Full path, if it isn't on `PATH` |
| `AGY_CLI` | `agy` | The Antigravity CLI, for `gemini-*` models. Full path if it isn't on `PATH` (e.g. `~/.local/bin/agy` under a background service) |
| `CODEX_CLI` | `codex` | The OpenAI Codex CLI, for `codex`, `codex/*`, `openai/*`, `*-codex`, `gpt-*`, and `o1`/`o3`/`o4-*` models. Full path if it isn't on `PATH` |
| `CODEX_MODELS` | none | Extra Codex model ids (comma-separated) to advertise in `GET /v1/models` alongside `codex` |

Each model name goes to exactly one CLI, with no fallback between them: Claude names
(`haiku`, `sonnet`, `opus`, `fable`, `claude-*`) to Claude Code, `gemini*` to the Antigravity
CLI, and OpenAI names (`codex`, `codex/*`, `openai/*`, `*-codex`, `gpt-*`, `o3`…) to the Codex
CLI. If that CLI isn't installed or signed in, the request fails with a `503` saying which
one and how to fix it. Any other name is refused with a `404` unless you map it with
`MODEL_ALIASES` (an alias can point at any backend, e.g. `gpt-4o=gemini-3.8-flash-high`).

To reach it from your other devices, keep `HOST=127.0.0.1` and use something like
Tailscale, or set `HOST=0.0.0.0` with a strong `API_KEY` on a trusted network only.

## Privacy: what reaches Anthropic

Claude runs on Anthropic's servers, so **the prompt and the reply of every request are
sent to Anthropic** (encrypted in transit). Nothing can change that short of a local
model. What this service does about everything else:

- Turns off Claude Code's usage metrics, error reports, feedback surveys and transcript
  uploads (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and friends).
- Writes no transcripts to `~/.claude` (`--no-session-persistence`) and never logs
  prompts, only route, status and timing.
- Gives Claude no built-in tools by default, so it can't fetch URLs or touch files. A request
  that asks for web search gets WebSearch and WebFetch for itself only; files and shell never.
  Nothing a prompt says can make it send your data anywhere else.

One setting only you can change: **claude.ai → Settings → Privacy → Help improve Claude → off**.
With it off, Anthropic keeps your chats 30 days and doesn't train on them. With it on,
it keeps them 5 years and may use them for training. Turn it off before sending
personal data.

Requests to `gemini-*` models go to Google instead, under your Google account's own
privacy settings.

For data that must never leave your machine, point your app at a local model instead
(e.g. Ollama, which serves an OpenAI-compatible API at `http://127.0.0.1:11434/v1`).

## Limits compared with a real API

- **About 2–5 s of startup per request** (a fresh `claude` process each time). Fine for
  interactive use. For bulk jobs, batch your data (one request per month of
  transactions, not one per transaction).
- **Your plan's usage limits apply** (5-hour and weekly windows). When you hit them,
  requests fail with HTTP 429. `/stats` shows how close you are.
- Conversations are stateless: send the full history each time, as with the real APIs.
  Multi-turn history is flattened into one prompt.
- Ignored: `temperature`, `top_p`, `max_tokens`, `stop`, `n` (only one choice).
  Not supported: audio, files other than PDFs, uploaded file ids, remote image/PDF URLs, Anthropic server tools other than
  web search and web fetch, `/v1/messages/count_tokens`.
- Runs only where `claude` (and `agy`, for Gemini) is signed in, i.e. your machine.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `503` … "run `claude` then /login" | The CLI is signed out. Run `claude`, type `/login`, then `/exit`. |
| `429` | You've reached your plan's usage window. Check `/stats` → `plan.windows` for when it resets. |
| `503` … "run `agy` on the host to sign in" | The Antigravity CLI is signed out. Run `agy` and sign in. |
| `503` … "run `codex login` on the host" | The Codex CLI is signed out, so OpenAI models (`gpt-*`, `codex`, …) can't run. Run `codex login`. |
| `503` … "isn't installed on the host" | The CLI for that model's provider isn't installed (or isn't on `PATH`). Install it or set `CLAUDE_CLI` / `AGY_CLI` / `CODEX_CLI`. |
| `404` "The model … does not exist here" | No CLI serves that name. Use a Claude, Gemini, or OpenAI model name, or map yours with `MODEL_ALIASES`. |
| `502` "Gemini tried to use RunCommand…" | Gemini tried a command that needs permission, which headless mode denies. Retry, or reword the request so it doesn't need one. |
| `Could not run "claude"` | `claude` isn't on `PATH` for this process (common under a background service). Set `CLAUDE_CLI` to the output of `which claude`, or rerun `npm run install-service`. |
| `403` "Requests from web pages" | Calls from a browser page or a desktop app's window are blocked by default. Add the origin the message names to `ALLOWED_ORIGINS` if you mean it. |
| `504` | The request took longer than `TIMEOUT_SECONDS`. |
| "Port 8787 is already in use" | It's already running (maybe as the background service), or set `PORT`. |

## Development

```bash
npm test   # offline: uses test/fake-claude.mjs and test/fake-agy.mjs, no accounts or requests
```

The code is small: `server.mjs` (routes), `lib/openai.mjs` and `lib/anthropic.mjs`
(the two API formats), `lib/conversation.mjs` (turning either into one prompt, and
tool calls), `lib/backends.mjs` (which CLI answers), `lib/claude.mjs` and
`lib/gemini.mjs` (running `claude` and `agy`), `lib/cli.mjs` (what they share:
processes, the concurrency limit, stats).
