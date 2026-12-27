# cli-bridge

Use **Claude**, **OpenAI (Codex)**, and **Gemini** from your own scripts and tools through local **OpenAI**- and **Anthropic**-compatible HTTP APIs. Existing code switches over by changing only its base URL.

```text
your script / SDK ──HTTP──▶ cli-bridge (127.0.0.1:8787) ──▶ claude  (Claude Code)
                                                        ├──▶ codex   (OpenAI Codex CLI)
                                                        └──▶ agy     (Antigravity CLI / Gemini)
```

Every request runs an official, unmodified CLI signed in on your machine. **Zero runtime dependencies** — just Node.js 22+ and whichever CLI(s) you use.

```bash
curl -s http://127.0.0.1:8787/ask \
  -H 'Content-Type: application/json' \
  -d '{"prompt": "Explain compound interest in one sentence", "model": "haiku"}'
```

```json
{"reply":"Compound interest is interest earned on both your original principal and the interest it has already accumulated.","model":"claude-haiku-4-5-20251001","usage":{"prompt_tokens":15,"completion_tokens":20,"total_tokens":35},"duration_ms":2410}
```

> [!IMPORTANT]
> **Personal use only.** Your Claude, ChatGPT, and Google AI subscriptions are for **you**. Use `cli-bridge` only for your own local scripts and personal tools — don't expose it to the internet, share it, or back apps that serve other users. Routing other people's traffic through a personal plan violates provider terms and puts your account at risk. For multi-user apps, use official API keys directly; your client code stays identical.

---

## Contents

- [Quick Start](#quick-start)
- [Connect Your Apps](#connect-your-apps)
- [Providers & Model Routing](#providers--model-routing)
- [Features](#features)
- [API Endpoints](#api-endpoints)
- [Configuration](#configuration)
- [Privacy & Limits](#privacy--limits)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

---

## Quick Start

### 1. Prerequisites

Install [Node.js 22+](https://nodejs.org/) and sign in to at least one supported CLI:

```bash
# Claude (default backend) — https://docs.claude.com/en/docs/claude-code
claude          # type /login, finish in browser, then /exit

# OpenAI / Codex (optional) — https://github.com/openai/codex
npm install -g @openai/codex
codex login     # sign in with your ChatGPT account

# Gemini (optional) — https://antigravity.google/docs/cli/install/
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy             # sign in with your Google account, then quit
```

### 2. Start the Server

```bash
git clone https://github.com/Xiao215/cli-bridge && cd cli-bridge
cp .env.example .env    # optional — defaults work out of the box
npm start
```

At startup, `cli-bridge` checks each CLI's sign-in status and prints the URLs for your apps:

```text
cli-bridge listening on http://127.0.0.1:8787
  Signed in to Claude (max plan) as you@example.com
  Gemini via the Antigravity CLI: gemini-3.8-flash-high, ...
  OpenAI via the Codex CLI: codex

  OpenAI SDKs      base_url = http://127.0.0.1:8787/v1
  Anthropic SDKs   base_url = http://127.0.0.1:8787
  api_key          any value (no API_KEY set)
```

### 3. Run in the Background (optional)

Install a login service (macOS `launchd` or Linux `systemd --user`; requires `claude` on `PATH` and automatically includes `codex` and `agy` if present):

```bash
npm run install-service      # remove with: npm run uninstall-service
```

- **macOS logs:** `tail -f ~/Library/Logs/cli-bridge.log`
- **Linux logs:** `journalctl --user -u cli-bridge -f`
- **Windows:** `npm start` should work but is untested; WSL is recommended.

---

## Connect Your Apps

### Python

```python
# OpenAI SDK
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="unused")
r = client.chat.completions.create(
    model="sonnet",  # or "haiku", "opus", "codex", "gpt-5.4", "gemini", ...
    messages=[
        {"role": "system", "content": "You are a concise assistant."},
        {"role": "user", "content": "Summarize this data..."},
    ],
)
print(r.choices[0].message.content)
```

```python
# Anthropic SDK
import anthropic

client = anthropic.Anthropic(base_url="http://127.0.0.1:8787", api_key="unused")
msg = client.messages.create(
    model="sonnet",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Hello"}],
)
print(msg.content[0].text)
```

### JavaScript / TypeScript

```js
import OpenAI from "openai";
const openai = new OpenAI({ baseURL: "http://127.0.0.1:8787/v1", apiKey: "unused" });

import Anthropic from "@anthropic-ai/sdk";
const anthropic = new Anthropic({ baseURL: "http://127.0.0.1:8787", apiKey: "unused" });
```

### Environment Variables (no code changes)

```bash
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1 OPENAI_API_KEY=unused
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787 ANTHROPIC_API_KEY=unused
```

`cli-bridge` strips these variables before spawning `claude` and `codex`, so the underlying CLIs stay on your subscription login and never loop back into the bridge.

### OpenCode

[OpenCode](https://opencode.ai) is a terminal coding agent that reads/edits files and runs commands locally while `cli-bridge` answers its model requests. Install it with `npm install -g opencode-ai`, then save this to `~/.config/opencode/opencode.json` (or `opencode.json` in a project):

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

Run `opencode` in your project and switch models with `/models`. List only the models whose CLI you've set up (`GET /v1/models` shows available names). If `API_KEY` is set, pass it in `apiKey` (or use `"{env:CLI_BRIDGE_KEY}"` to read it from an environment variable). Claude receives OpenCode's tools natively; Gemini and Codex receive them described in the prompt, so they may be less reliable on long agent tasks.

**Running `cli-bridge` on another machine** (such as a Raspberry Pi): set `API_KEY` there, keep `HOST=127.0.0.1`, and expose the port privately on your [Tailscale](https://tailscale.com/) network:

```bash
tailscale serve --bg 8787
```

Then set `baseURL` to `https://<machine>.<tailnet>.ts.net/v1`. Your files remain on the machine running OpenCode, though what the agent reads is sent to the model as usual. Use `serve`, never `funnel` (which exposes the port to the public internet).

---

## Providers & Model Routing

Every model name routes to **exactly one CLI**, with **no cross-provider fallback**:

- If the model's CLI isn't installed or signed in, the request fails with **`503`** explaining how to fix it.
- Unknown model names fail with **`404`**.
- To intentionally map one name to another provider (e.g., for tools that hardcode OpenAI names), set `MODEL_ALIASES` in `.env` (for example `MODEL_ALIASES=gpt-4o-mini=haiku,gpt-4o=sonnet`). Aliases take precedence over built-in routing.

### Capability Comparison

| | Claude (`claude`) | OpenAI (`codex`) | Gemini (`agy`) |
|---|---|---|---|
| **Model names** | `haiku`, `sonnet`, `opus`, `fable`, `claude-*` | `codex`, `codex/*`, `openai/*`, `*-codex`, `gpt-*`, `chatgpt-*`, `o1`/`o3`/`o4-*` | `gemini`, `gemini-*` |
| **Streaming** | Yes | Yes | Yes |
| **Tool calling** | Native via MCP (emulated when required) | Emulated (JSON schema) | Emulated (JSON schema) |
| **Structured JSON** | Yes | Yes (strict-schema normalized) | Yes |
| **Images & PDFs** | Native content blocks | `--image` + temp folder for PDFs | Temp folder (`--sandbox`) |
| **`max_tokens`** | Enforced | Warns (uncapped) | Warns (uncapped) |
| **Web search** | Per-request or `TOOLS` | Per-request (disabled by default) | Always reachable (prompt-guided) |
| **Thinking summaries** | Yes | Yes | No |
| **Effort levels** | `low`–`max` | `low`–`xhigh` (`max` → `xhigh`) | `low`–`max` |
| **`mcp_servers` / `max_turns`** | Supported | Refused (`400`) | Refused (`400`) |
| **Local session files** | None (`--no-session-persistence`) | None (`--ephemeral`) | DB deleted; transcript kept |

### Provider Notes

- **Claude Code (`claude`):** Default backend (`DEFAULT_MODEL=sonnet`). Runs in an isolated empty temp directory with `--strict-mcp-config`, `--setting-sources ""`, and no built-in tools unless requested.
- **OpenAI Codex (`codex`):** Runs `codex exec` in a fresh temp folder with `--sandbox read-only`, `--skip-git-repo-check`, and `--ephemeral`. Use `codex` for the CLI's default model or an explicit id (`codex/gpt-5.4`, `gpt-4o`, `o3`). Web search is explicitly disabled (`web_search="disabled"`) unless requested (`web_search="live"`).
- **Gemini / Antigravity (`agy`):** Runs in a fresh temp folder with `--sandbox` and `--disable-slash-commands`. Run `agy models` (or check `GET /v1/models`) to see the model IDs available on your account, or use `gemini` for the CLI default. Because `agy` is a coding agent without a system-prompt flag, your system prompt is prepended to the message alongside `agy`'s own instructions (~12k input tokens overhead). `cli-bridge` deletes each request's ~0.5 MB conversation database in `~/.gemini/antigravity-cli/conversations` afterward, while readable transcripts remain in `brain/<conversation-id>`. *(Note: Google's terms forbid third-party tools using Antigravity's sign-in directly; `cli-bridge` only runs the unmodified `agy` binary in headless mode, and Google has not explicitly stated how local wrappers are treated.)*

---

## Features

### Tool / Function Calling

Pass `tools` and `tool_choice` (`auto`, `none`, `required`/`any`, named tool, parallel toggle) just as you would to OpenAI or Anthropic.

```python
tools = [{
    "type": "function",
    "function": {
        "name": "get_weather",
        "parameters": {"type": "object", "properties": {"city": {"type": "string"}}},
    },
}]
r = client.chat.completions.create(model="haiku", messages=msgs, tools=tools)
call = r.choices[0].message.tool_calls[0]
msgs += [r.choices[0].message, {"role": "tool", "tool_call_id": call.id, "content": "-3C, snowing"}]
final = client.chat.completions.create(model="haiku", messages=msgs, tools=tools)
```

- **Native tool execution (Claude default):** `cli-bridge` exposes your tools to `claude` over an ephemeral localhost MCP endpoint (`mcp__caller__<name>`, mapped back to your tool names in responses). When Claude calls a tool, its process pauses for up to `PAUSE_SECONDS` (default `300s`, up to `MAX_PAUSED=4` concurrent paused runs) and returns `paused_run` in the response. Sending the tool results on the next request resumes that exact process; late results or changed settings fall back seamlessly to replaying the transcript in a new process. If you won't send results back, release the waiting process immediately with `DELETE /v1/paused_runs/<id>`.
- **Schema emulation:** Used automatically for Gemini, Codex, `NATIVE_TOOLS=0`, forced `tool_choice` (`required`/`any`/named tool), `parallel_tool_calls: false`, or when combining `tools` with a JSON response schema. Tools are described in the system prompt and validated through a structured JSON schema (delivering the reply at the end even when streaming).

### Per-Request Web Search

Enable web search for a single request without turning it on globally:

- **OpenAI:** `web_search_options: {}`
- **Anthropic:** server tool `{"type": "web_search_20250305", "name": "web_search"}` (or `web_fetch_*`)
- **`/ask`:** `"web_search": true`

During streaming:
- **Anthropic** emits standard `server_tool_use` (`web_search` / `web_fetch`) and `web_search_tool_result` / `web_fetch_tool_result` completion blocks.
- **OpenAI** emits a non-standard `web_tool` delta (`running` → `done` | `failed`) that clients unaware of it safely ignore.

To enable Claude's `WebSearch` and `WebFetch` on *every* request, set `TOOLS=WebSearch,WebFetch` in `.env`.

### Images & PDFs

Send inline base64 data (remote URLs and uploaded file IDs are not supported):

| Media | OpenAI format | Anthropic format |
|---|---|---|
| **Images** (PNG, JPEG, GIF, WebP) | `{"type": "image_url", "image_url": {"url": "data:image/png;base64,..."}}` | `{"type": "image", "source": {"type": "base64", ...}}` |
| **PDFs** | `{"type": "file", "file": {"filename": "a.pdf", "file_data": "data:application/pdf;base64,..."}}` | `{"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "..."}}` |

### Structured JSON Output

- **OpenAI:** `response_format={"type": "json_schema", "json_schema": {"name": "...", "schema": {...}}}` (or `{"type": "json_object"}`)
- **Anthropic:** `output_config={"format": {"type": "json_schema", "schema": {...}}}`
- **`/ask`:** `"json_schema": {...}`

Works alongside `tools`: the model can call tools first and return the final answer matching your schema.

### Thinking Effort & Reasoning Summaries

Set per-request effort (`low` | `medium` | `high` | `xhigh` | `max`) via OpenAI's `reasoning_effort`, Anthropic's `output_config.effort`, or `/ask`'s `effort` (default from `EFFORT`).

- On **OpenAI**, thinking summaries are returned beside `content` in `reasoning_content` (and as `reasoning_content` deltas when streaming).
- On **Anthropic** (streaming), thinking arrives as `thinking` blocks with `thinking_delta` events.
- Set `THINKING_SUMMARIES=0` to omit reasoning output.

### `max_tokens` & Unsupported Parameters

- **`max_tokens`** (`max_completion_tokens` takes precedence on OpenAI) caps replies on **Claude** (`finish_reason: "length"` / `stop_reason: "max_tokens"`). On **Codex** and **Gemini**, the request still runs uncapped with a warning.
- **Unsupported sampling parameters** (`temperature`, `top_p`, `top_k`, `stop`/`stop_sequences`, `seed`, penalties, `logit_bias`, `logprobs`, `n > 1`, Anthropic `thinking`) cannot be set on the CLIs. Requests still run, and ignored settings are reported via the `Warning` HTTP header (`299 cli-bridge "..."`), a `warnings` array in non-streaming JSON responses, and server logs.

### Local MCP Agent Mode (Claude Extension)

All three generation endpoints accept two non-standard fields for **Claude** models:

- `mcp_servers`: up to 4 Streamable HTTP MCP servers on localhost (`[{"name": "finstore", "url": "http://127.0.0.1:4700/mcp/..."}]`). Only `http://` loopback URLs are allowed (never shell commands), and their tools are pre-approved so Claude Code runs the entire agent loop itself.
- `max_turns`: integer `1`–`40` capping agent steps (exceeding it returns HTTP `422`).

---

## API Endpoints

| Method & Path | Description |
|---|---|
| `POST /v1/chat/completions` | OpenAI Chat Completions API (streaming & non-streaming) |
| `POST /v1/messages` | Anthropic Messages API (streaming & non-streaming) |
| `POST /ask` | Minimal JSON endpoint: `{"prompt", "system"?, "model"?, "json_schema"?, "effort"?, "web_search"?, "max_tokens"?, "mcp_servers"?, "max_turns"?}` |
| `DELETE /v1/paused_runs/<id>` | Release a Claude process waiting for tool results (`204` or `404`) |
| `GET /v1/models` | Available models in OpenAI shape, or Anthropic shape when `anthropic-version` header is sent |
| `GET /stats` | Request/error counts, token usage per model, uptime, and Claude plan window utilization (`plan.windows`) |
| `GET /health` | Unauthenticated status check (`ok`, `default_model`, `tools`, `running`, `queued`, `paused`) |

---

## Configuration

Settings are loaded from `.env` in the working directory at startup; real environment variables override `.env`.

| Variable | Default | Description |
|---|---|---|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Bind address. Binding outside loopback requires `API_KEY`. |
| `API_KEY` | *(none)* | Checked via `Authorization: Bearer <key>` or `x-api-key`. |
| `DEFAULT_MODEL` | `sonnet` | Model used when a request omits `model`. |
| `MODEL_ALIASES` | *(none)* | Comma-separated overrides, e.g. `gpt-4o-mini=haiku,gpt-4o=sonnet`. |
| `TOOLS` | *(none)* | Built-in Claude tools enabled for every request (e.g. `WebSearch,WebFetch`). Files/shell are never enabled. |
| `EFFORT` | *(CLI default)* | Default thinking effort: `low`, `medium`, `high`, `xhigh`, or `max`. |
| `THINKING_SUMMARIES` | `1` | Include reasoning summaries (`0` to disable). |
| `MAX_CONCURRENT` | `2` | Max simultaneous CLI processes across all providers; extras queue. |
| `TIMEOUT_SECONDS` | `300` | Per-request timeout. |
| `NATIVE_TOOLS` | `1` | Serve caller tools natively to Claude via MCP (`0` forces schema emulation). |
| `PAUSE_SECONDS` | `300` | How long a Claude process waits for tool results. |
| `MAX_PAUSED` | `4` | Max simultaneously paused Claude processes (oldest evicted first). |
| `ALLOWED_ORIGINS` | *(none)* | Comma-separated `Origin` allowlist (e.g. `http://localhost:5173,tauri://localhost`). Unlisted browser/desktop-app origins are blocked; listed origins get CORS headers and still require `API_KEY` when set. |
| `CLAUDE_CLI` | `claude` | Path to the Claude Code binary. |
| `CODEX_CLI` | `codex` | Path to the OpenAI Codex binary. |
| `CODEX_MODELS` | *(none)* | Extra Codex model IDs (comma-separated) to advertise in `GET /v1/models`. |
| `AGY_CLI` | `agy` | Path to the Antigravity CLI binary. |

> [!TIP]
> To reach `cli-bridge` from your other devices, keep `HOST=127.0.0.1` and tunnel over Tailscale/SSH, or bind `HOST=0.0.0.0` with a strong `API_KEY` (`openssl rand -hex 24`) on a trusted network only.

---

## Privacy & Limits

### Privacy

Prompts and replies are sent to whichever provider handles the requested model (**Anthropic**, **OpenAI**, or **Google**) under that account's privacy settings. On your machine, `cli-bridge`:

- Disables Claude Code telemetry, error reporting, feedback surveys, and non-essential traffic (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `DISABLE_TELEMETRY=1`, `DO_NOT_TRACK=1`).
- Persists no Claude or Codex session history (`--no-session-persistence`, `--ephemeral`), deletes Gemini's per-request `.db` files, and never logs prompt contents (only route, status, and timing).
- Runs every CLI in an empty sandboxed temp folder with no filesystem/shell tools by default, and rejects requests from browser pages or desktop app windows unless their `Origin` is explicitly listed in `ALLOWED_ORIGINS`.

> Before sending personal data, review your provider's data-sharing/training toggle (for example, **claude.ai → Settings → Privacy → Help improve Claude → off**). For data that must never leave your machine, use a local server such as [Ollama](https://ollama.com/) (`http://127.0.0.1:11434/v1`).

### Limits Compared with Direct APIs

- **~2–5s startup overhead per request** (a fresh CLI process is spawned each time). Batch bulk workloads rather than making tiny per-item requests.
- **Subscription usage windows apply.** Hitting your plan's quota returns HTTP `429` (check `GET /stats` → `plan.windows` for Claude window reset times).
- **Stateless history:** Send full conversation history on each turn; multi-turn chats are flattened into a single prompt (except when resuming a paused native Claude tool run).
- **Not supported:** Sampling controls (`temperature`, `top_p`, `stop`, `seed`, `n > 1`), audio, non-PDF files, uploaded file IDs, remote image/PDF URLs, `/v1/messages/count_tokens`, and Anthropic server tools other than `web_search` / `web_fetch`.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `503` … "run `claude` then `/login`" | Claude Code is signed out. Run `claude`, type `/login`, then `/exit`. |
| `503` … "run `codex login` on the host" | Codex CLI is signed out. Run `codex login`. |
| `503` … "run `agy` on the host to sign in" | Antigravity CLI is signed out. Run `agy` and complete sign-in. |
| `503` … "isn't installed on the host" | Install that provider's CLI or set `CLAUDE_CLI` / `CODEX_CLI` / `AGY_CLI` to its full path. |
| `404` "The model … does not exist here" | Use a supported Claude, OpenAI, or Gemini model name, or map custom names with `MODEL_ALIASES`. |
| `429` | Plan rate/usage limit hit. Check `GET /stats` → `plan.windows` for reset time. |
| `502` "Gemini tried to use …" | Gemini attempted a tool requiring permission (denied in headless mode). Retry or rephrase. |
| `Could not run "claude"` | Binary isn't on the service's `PATH`. Set `CLAUDE_CLI` to `which claude` or rerun `npm run install-service`. |
| `403` "Requests from web pages" | Calls from a browser page or desktop app window are blocked by default. Add the origin named in the error to `ALLOWED_ORIGINS` if intended. |
| `504` | Request exceeded `TIMEOUT_SECONDS`. |
| `Port 8787 is already in use` | Another instance (or the background service) is running, or change `PORT`. |

---

## Development

Tests run completely offline using fake CLI binaries (`test/fake-claude.mjs`, `test/fake-codex.mjs`, `test/fake-agy.mjs`) — no accounts or network calls required:

```bash
npm test
```

### Project Layout

| File | Role |
|---|---|
| `server.mjs` | HTTP server, auth, CORS/origin guard, routes, startup banner |
| `lib/openai.mjs` | `POST /v1/chat/completions` request parsing & SSE/JSON formatting |
| `lib/anthropic.mjs` | `POST /v1/messages` request parsing & SSE/JSON formatting |
| `lib/conversation.mjs` | Shared message normalization, transcript flattening, and emulated tool schemas |
| `lib/backends.mjs` | Model-to-provider routing and CLI readiness checks |
| `lib/claude.mjs`, `lib/claude-run.mjs` | Claude Code runner, native MCP tool server, and paused-run lifecycle |
| `lib/codex.mjs` | OpenAI Codex (`codex exec`) runner and strict JSON Schema normalization |
| `lib/gemini.mjs` | Antigravity (`agy`) runner and conversation DB cleanup |
| `lib/cli.mjs` | Shared subprocess streaming, concurrency semaphore, and `/stats` tracking |
| `lib/params.mjs`, `lib/web-events.mjs` | `max_tokens`/parameter warnings and streamed web-tool event translation |
| `lib/config.mjs`, `lib/http.mjs` | `.env` configuration loader and HTTP/SSE helpers |
