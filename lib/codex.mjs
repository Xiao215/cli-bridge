// Running OpenAI models through the official Codex CLI (`codex exec`): one
// headless process per request, signed in with your own ChatGPT account.
// Personal use only, as with Claude and Gemini.
//
// Like `agy`, `codex` is a coding agent rather than a bare model, so each
// request runs in its own empty folder with `--sandbox read-only`,
// `--skip-git-repo-check`, and `--ephemeral` (no session history written to
// ~/.codex). The caller's system prompt goes at the top of the message, images
// are passed via `--image`, PDFs are saved into that folder for Codex to read,
// and web search is disabled unless the request asks for it.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inSlot, runJsonLines } from "./cli.mjs";
import { CODEX_CLI, CODEX_MODELS, EFFORT, THINKING_SUMMARIES, TIMEOUT_MS } from "./config.mjs";
import { HttpError } from "./http.mjs";

const ROOT = path.join(tmpdir(), "cli-bridge-codex");

const EXTENSIONS = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

// Codex here uses your ChatGPT login (`codex login`). Strip exported OpenAI
// credentials/base URLs so SDK env vars pointing at this bridge never cause
// Codex to bill an API key or loop back into cli-bridge.
const CODEX_ENV = { ...process.env };
for (const name of ["OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY"]) delete CODEX_ENV[name];

// Models advertised in GET /v1/models when `codex` is signed in.
export const codexModels = [];

// --- sign-in check -------------------------------------------------------------------

// `codex login status` exits 0 when signed in and reports whether it's using
// ChatGPT or an API key. Resolves with { missing: true }, { loggedIn: false },
// { loggedIn: true, authMethod, models }, or null when codex can't say.
export function checkCodexLogin() {
  return new Promise((resolve) => {
    const child = execFile(CODEX_CLI, ["login", "status"], { env: CODEX_ENV, cwd: tmpdir(), timeout: 15000 }, (err, stdout, stderr) => {
      if (err?.code === "ENOENT") return resolve({ missing: true });
      const text = `${stdout}\n${stderr}`.trim();
      if (/not logged in|logged out|unauthenticated/i.test(text)) return resolve({ loggedIn: false });
      if (err) return resolve(text ? { loggedIn: false } : null);
      const authMethod = /api.?key/i.test(text) ? "api_key" : /chatgpt/i.test(text) ? "chatgpt" : "";
      const models = [...new Set(["codex", ...CODEX_MODELS])];
      codexModels.splice(0, Infinity, ...models);
      resolve({ loggedIn: true, authMethod, models });
    });
    child.stdin?.end();
  });
}

// --- model name & schema helpers ----------------------------------------------------

// "codex/gpt-5.4" or "openai/gpt-5.4" -> "gpt-5.4"; "codex" or "openai" -> "" (CLI default).
export function codexModelName(model) {
  const m = String(model || "").trim();
  if (/^(codex|openai)$/i.test(m)) return "";
  return m.replace(/^(codex|openai)\//i, "");
}

// OpenAI's --output-schema validator enforces strict JSON Schema: every object
// must set additionalProperties: false and list all property keys in required
// (optional properties become nullable), and `const` becomes single-value `enum`.
export function strictSchema(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "const") {
      out.type = typeof v;
      out.enum = [v];
    } else if (k === "properties" || k === "required" || k === "additionalProperties") {
      // handled below
    } else if (k === "items") {
      out.items = strictSchema(v);
    } else if (k === "anyOf" || k === "oneOf" || k === "allOf") {
      out[k] = Array.isArray(v) ? v.map(strictSchema) : v;
    } else {
      out[k] = v;
    }
  }
  if (node.properties && typeof node.properties === "object") {
    const req = new Set(Array.isArray(node.required) ? node.required : []);
    const props = {};
    for (const [key, prop] of Object.entries(node.properties)) {
      const normalized = strictSchema(prop);
      props[key] = req.has(key) ? normalized : nullable(normalized);
    }
    out.type = out.type || "object";
    out.properties = props;
    out.required = Object.keys(props);
    out.additionalProperties = false;
  } else if (node.type === "object") {
    out.additionalProperties = false;
  }
  return out;
}

function nullable(schema) {
  if (!schema || typeof schema !== "object") return schema;
  if (schema.type === "null" || (Array.isArray(schema.type) && schema.type.includes("null"))) return schema;
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.some((s) => s?.type === "null")
      ? schema
      : { ...schema, anyOf: [...schema.anyOf, { type: "null" }] };
  }
  if (typeof schema.type === "string" && !schema.enum) {
    return { ...schema, type: [schema.type, "null"] };
  }
  return { anyOf: [schema, { type: "null" }] };
}

// --- the prompt --------------------------------------------------------------------

// Saves images and PDFs into `dir`. Images are also passed natively via --image;
// PDFs stay in the folder for Codex to read in read-only sandbox mode.
function saveAttachments(content, dir) {
  const images = [];
  const pdfs = [];
  const files = [];
  let idx = 0;
  for (const b of content) {
    if (b.type === "text") continue;
    idx++;
    const ext = EXTENSIONS[b.source.media_type] || "bin";
    const name = `attachment-${idx}.${ext}`;
    const full = path.join(dir, name);
    writeFileSync(full, Buffer.from(b.source.data, "base64"));
    files.push(name);
    if (b.type === "image") images.push(full);
    else pdfs.push(name);
  }
  return { images, pdfs, files };
}

function prompt({ system, content, webSearch, pdfs, files }) {
  const rules = [
    "You are answering as a chat model through an API, not working as a coding agent.",
    webSearch
      ? "You may search the web when that helps."
      : "Don't search the web or open URLs; answer from what you know.",
    pdfs.length
      ? `Don't modify files or run unrelated commands. The PDF file(s) attached below (${pdfs.join(", ")}) are in your current folder if you need to read them.`
      : "Don't run shell commands or inspect, create or edit files: your current folder is empty.",
  ];
  let i = 0;
  const body = content
    .map((b) => (b.type === "text" ? b.text : `[attached: ${files[i++]}${b.title ? ` (${b.title})` : ""}]`))
    .join("\n");
  return `${rules.join(" ")}\n\n<instructions>\n${system}\n</instructions>\n\n${body}`;
}

// --- running the CLI ---------------------------------------------------------------

function codexEffort(effort) {
  if (!effort) return "";
  // Codex supports minimal | low | medium | high | xhigh (not "max").
  return effort === "max" ? "xhigh" : effort;
}

function codexArgs({ model, schemaFile, effort, webSearch, images }) {
  const args = [
    "exec",
    "--json",
    "--sandbox", "read-only",
    "--skip-git-repo-check",
    "--ephemeral",
    "-c", 'approval_policy="never"',
    "-c", `web_search="${webSearch ? "live" : "disabled"}"`,
  ];
  const bare = codexModelName(model);
  if (bare) args.push("--model", bare);
  const eff = codexEffort(effort);
  if (eff) args.push("-c", `model_reasoning_effort="${eff}"`);
  for (const img of images) args.push("--image", img);
  if (schemaFile) args.push("--output-schema", schemaFile);
  args.push("-"); // read prompt from stdin
  return args;
}

// Same arguments and result shape as runClaude / runGemini. Emits Claude-shaped
// stream events so OpenAI and Anthropic streaming work unchanged.
export function runCodex({
  system, content, model, jsonSchema = null, signal, onEvent,
  mcpServers = [], maxTurns = null, effort = EFFORT, webSearch = false,
}) {
  if (mcpServers.length) throw new HttpError(400, "mcp_servers isn't supported with Codex models");
  if (maxTurns != null) throw new HttpError(400, "max_turns isn't supported with Codex models");

  return inSlot(signal, async () => {
    const dir = path.join(ROOT, randomUUID());
    mkdirSync(dir, { recursive: true });
    const started = Date.now();
    try {
      const { images, pdfs, files } = saveAttachments(content, dir);
      const schemaFile = jsonSchema ? path.join(dir, "schema.json") : null;
      if (schemaFile) writeFileSync(schemaFile, JSON.stringify(strictSchema(jsonSchema)));
      const text = prompt({ system, content, webSearch, pdfs, files });

      let shownModel = codexModelName(model) || model;
      let initSent = false;
      let completed = false;
      let usage = null;
      let turnError = null;
      let lastError = null;

      // Track streamed text/reasoning per item id so cumulative item.updated +
      // item.completed events emit only incremental deltas.
      let blockIdx = 0;
      const seenText = new Map(); // item.id -> string sent so far
      const textBlocks = new Map(); // item.id -> { index, text }
      const seenReasoning = new Map(); // item.id -> string sent so far
      const reasoningBlocks = new Map(); // item.id -> { index, text }
      const completedMessages = [];
      const completedReasoning = [];
      const openSearches = new Map(); // item.id -> { blockIndex, started }

      const emitInit = (m) => {
        if (m) shownModel = m;
        if (initSent) return;
        initSent = true;
        onEvent?.({ type: "system", subtype: "init", model: shownModel });
      };

      const emitText = (item, done) => {
        const id = item.id || `msg_${textBlocks.size}`;
        const full = typeof item.text === "string" ? item.text : "";
        let state = textBlocks.get(id);
        if (!state) {
          state = { index: blockIdx++, text: "" };
          textBlocks.set(id, state);
          if (full) {
            onEvent?.({
              type: "stream_event",
              parent_tool_use_id: null,
              event: { type: "content_block_start", index: state.index, content_block: { type: "text", text: "" } },
            });
          }
        }
        const prev = seenText.get(id) || "";
        const delta = full.startsWith(prev) ? full.slice(prev.length) : full;
        if (delta) {
          if (!prev && !state.started) {
            state.started = true;
            if (!full) {
              onEvent?.({
                type: "stream_event",
                parent_tool_use_id: null,
                event: { type: "content_block_start", index: state.index, content_block: { type: "text", text: "" } },
              });
            }
          }
          seenText.set(id, full);
          state.text = full;
          onEvent?.({
            type: "stream_event",
            parent_tool_use_id: null,
            event: { type: "content_block_delta", index: state.index, delta: { type: "text_delta", text: delta } },
          });
        }
        if (done) {
          if (full) completedMessages.push(full);
          if (seenText.has(id)) {
            onEvent?.({
              type: "stream_event",
              parent_tool_use_id: null,
              event: { type: "content_block_stop", index: state.index },
            });
          }
        }
      };

      const emitReasoning = (item, done) => {
        if (!THINKING_SUMMARIES) return;
        const id = item.id || `reason_${reasoningBlocks.size}`;
        const full = typeof item.text === "string" ? item.text : "";
        let state = reasoningBlocks.get(id);
        if (!state && full) {
          state = { index: blockIdx++, text: "" };
          reasoningBlocks.set(id, state);
          onEvent?.({
            type: "stream_event",
            parent_tool_use_id: null,
            event: { type: "content_block_start", index: state.index, content_block: { type: "thinking", thinking: "", signature: "" } },
          });
        }
        if (state) {
          const prev = seenReasoning.get(id) || "";
          const delta = full.startsWith(prev) ? full.slice(prev.length) : full;
          if (delta) {
            seenReasoning.set(id, full);
            state.text = full;
            onEvent?.({
              type: "stream_event",
              parent_tool_use_id: null,
              event: { type: "content_block_delta", index: state.index, delta: { type: "thinking_delta", thinking: delta } },
            });
          }
          if (done) {
            onEvent?.({
              type: "stream_event",
              parent_tool_use_id: null,
              event: { type: "content_block_stop", index: state.index },
            });
          }
        }
        if (done && full) completedReasoning.push(full);
      };

      const emitSearch = (item, done) => {
        const id = item.id || `ws_${openSearches.size}`;
        if (!openSearches.has(id)) {
          const index = blockIdx++;
          openSearches.set(id, { index });
          const query = item.query ?? item.action?.query ?? "";
          onEvent?.({
            type: "stream_event",
            parent_tool_use_id: null,
            event: { type: "content_block_start", index, content_block: { type: "tool_use", id, name: "WebSearch", input: {} } },
          });
          onEvent?.({
            type: "stream_event",
            parent_tool_use_id: null,
            event: { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify({ query }) } },
          });
          onEvent?.({
            type: "stream_event",
            parent_tool_use_id: null,
            event: { type: "content_block_stop", index },
          });
        }
        if (done) {
          openSearches.delete(id);
          onEvent?.({
            type: "user",
            parent_tool_use_id: null,
            message: { content: [{ type: "tool_result", tool_use_id: id, is_error: item.status === "failed" }] },
          });
        }
      };

      const { stderr, timedOut } = await runJsonLines(
        CODEX_CLI,
        codexArgs({ model, schemaFile, effort, webSearch, images }),
        {
          cwd: dir,
          env: CODEX_ENV,
          stdin: text,
          signal,
          onEvent: (event) => {
            if (event.type === "thread.started") {
              emitInit(event.model);
            } else if (event.type === "turn.started") {
              emitInit(event.model);
            } else if (event.type === "item.started" || event.type === "item.updated" || event.type === "item.completed") {
              emitInit();
              const item = event.item || {};
              const done = event.type === "item.completed";
              if (item.type === "agent_message") emitText(item, done);
              else if (item.type === "reasoning") emitReasoning(item, done);
              else if (item.type === "web_search") emitSearch(item, done);
            } else if (event.type === "turn.completed") {
              completed = true;
              usage = event.usage || {};
            } else if (event.type === "turn.failed") {
              turnError = event.error?.message || event.message || "Codex turn failed";
            } else if (event.type === "error") {
              lastError = event.message || event.error?.message || "Codex returned an error";
            }
          },
        },
      );

      if (turnError) throw codexError(turnError);
      if (!completed) {
        if (timedOut) throw new HttpError(504, `Timed out after ${TIMEOUT_MS / 1000}s`, "server_error");
        if (lastError) throw codexError(lastError);
        const why = stderr || "The codex CLI exited without a result";
        throw codexError(why);
      }

      const reply = (completedMessages.length ? completedMessages.join("\n\n") : [...seenText.values()].join("\n\n")).replace(/\n$/, "");
      const reasoning = (completedReasoning.length ? completedReasoning : [...seenReasoning.values()]).join("\n\n").trim();

      let structured;
      if (jsonSchema) {
        try {
          structured = JSON.parse(reply);
        } catch {
          throw new HttpError(502, "Codex didn't reply in the requested JSON schema", "server_error");
        }
      } else if (!reply.trim()) {
        throw new HttpError(502, "Codex returned an empty reply", "server_error");
      }

      return claudeShaped({ reply, structured, reasoning, usage, model: shownModel, duration_ms: Date.now() - started });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

function claudeShaped({ reply, structured, reasoning, usage, model, duration_ms }) {
  const u = usage || {};
  const cached = u.cached_input_tokens || 0;
  return {
    result: reply,
    ...(structured !== undefined ? { structured_output: structured } : {}),
    ...(reasoning ? { reasoning } : {}),
    usage: {
      input_tokens: Math.max(0, (u.input_tokens || 0) - cached),
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: 0,
      output_tokens: u.output_tokens || 0,
    },
    modelUsage: { [model]: {} },
    duration_ms,
  };
}

function codexError(message = "Codex returned an error") {
  if (/not logged in|logged out|sign in|login|unauthorized|unauthenticated|authentication|refresh token|\b401\b/i.test(message)) {
    return new HttpError(503, `${message} — run \`codex login\` on the host`, "authentication_error");
  }
  if (/model.+not found|unknown model|invalid model|not supported.+model|does not exist/i.test(message)) {
    return new HttpError(400, message.split("\n")[0], "invalid_request_error");
  }
  if (/disabled|forbidden|permission|policy|violation|\b403\b/i.test(message)) {
    return new HttpError(403, message, "permission_error");
  }
  if (/usage limit|rate.?limit|quota|too many requests|limit reached|\b429\b/i.test(message)) {
    return new HttpError(429, message, "rate_limit_error");
  }
  return new HttpError(502, message, "server_error");
}
