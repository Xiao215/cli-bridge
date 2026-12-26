#!/usr/bin/env node
// cli-bridge: a small local service that lets your own scripts and tools use
// Claude Code (and, optionally, Gemini through the Antigravity CLI) through the
// OpenAI and Anthropic API formats, so they work by changing only their base URL.
//
// Every request runs an official, unmodified CLI on this machine (`claude`, or
// `agy` for gemini-* models), signed in with your own account. Personal use
// only: your plan is for you, so don't serve other people's requests through
// it (see README).

import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import {
  AGY_CLI, ALLOWED_ORIGINS, API_KEY, CLAUDE_CLI, CODEX_CLI, DEFAULT_MODEL, DEFAULT_SYSTEM, HOST, MAX_CONCURRENT, MODELS, PORT, TOOLS,
} from "./lib/config.mjs";
import { checkLogin, effortOf, maxTurnsOf, toolServers } from "./lib/claude.mjs";
import { liveStats, modelOf, outputOf, stats, usageOf } from "./lib/cli.mjs";
import { isCodex, isGemini, modelOwner, resolveModel, runModel } from "./lib/backends.mjs";
import { checkCodexLogin, codexModels } from "./lib/codex.mjs";
import { checkGeminiLogin, geminiModels } from "./lib/gemini.mjs";
import { anthropicErrorType, messages } from "./lib/anthropic.mjs";
import { chatCompletions } from "./lib/openai.mjs";
import { HttpError, disconnectSignal, readJson, sendJson } from "./lib/http.mjs";
import { handleMcp, pausedCount, releasePaused } from "./lib/claude-run.mjs";
import { maxTokensOf, warn } from "./lib/params.mjs";

const LOOPBACK = ["127.0.0.1", "localhost", "::1"];
if (!LOOPBACK.includes(HOST) && !API_KEY) {
  console.error(`Refusing to listen on ${HOST} without API_KEY set. Set API_KEY, or keep HOST=127.0.0.1.`);
  process.exit(1);
}

// --- small routes ----------------------------------------------------------------

// Simplest possible endpoint: {"prompt": "...", "system"?: "...", "model"?: "...", "web_search"?: true}
async function ask(req, res) {
  const body = await readJson(req);
  if (!body.prompt || typeof body.prompt !== "string") throw new HttpError(400, 'Send JSON like {"prompt": "hi"}');
  const model = resolveModel(body.model);
  const warnings = [];
  const maxTokens = maxTokensOf(body.max_tokens, { gemini: isGemini(model), codex: isCodex(model), warnings });
  warn(res, warnings);
  const result = await runModel({
    system: body.system || DEFAULT_SYSTEM,
    content: [{ type: "text", text: body.prompt }],
    model,
    jsonSchema: body.json_schema || null,
    signal: disconnectSignal(res),
    mcpServers: toolServers(body.mcp_servers),
    maxTurns: maxTurnsOf(body.max_turns),
    effort: effortOf(body.effort),
    webSearch: body.web_search === true,
    maxTokens,
  });
  const u = usageOf(result);
  sendJson(res, 200, {
    reply: outputOf(result),
    model: modelOf(result, model),
    usage: { prompt_tokens: u.input, completion_tokens: u.output, total_tokens: u.input + u.output },
    duration_ms: result.duration_ms,
    ...(result.stop === "length" ? { stop_reason: "length" } : {}),
    ...(warnings.length ? { warnings } : {}),
  });
}

// The Anthropic SDKs send an anthropic-version header and expect their own shape.
function models(req, res) {
  const ids = [...new Set([DEFAULT_MODEL, ...MODELS, ...geminiModels, ...codexModels])];
  if (req.headers["anthropic-version"]) {
    const created_at = new Date().toISOString();
    return sendJson(res, 200, {
      data: ids.map((id) => ({ type: "model", id, display_name: id, created_at })),
      has_more: false,
      first_id: ids[0],
      last_id: ids.at(-1),
    });
  }
  const created = Math.floor(Date.now() / 1000);
  sendJson(res, 200, { object: "list", data: ids.map((id) => ({ id, object: "model", created, owned_by: modelOwner(id) })) });
}

const responses = {};
function statsReport(res) {
  sendJson(res, 200, {
    ...stats,
    ...liveStats(),
    uptime_seconds: Math.round(process.uptime()),
    responses,
  });
}

// --- HTTP plumbing -------------------------------------------------------------------

function authorized(req) {
  if (!API_KEY) return true;
  // OpenAI clients send `Authorization: Bearer`, Anthropic clients `x-api-key`.
  const key = req.headers["x-api-key"] || (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const given = Buffer.from(key);
  const expected = Buffer.from(API_KEY);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function sendError(res, e, anthropic) {
  const status = e.status || 500;
  if (status !== 499) console.error(`[${status}] ${e.message}`);
  if (res.headersSent) return res.end();
  const type = e.type || "server_error";
  sendJson(
    res,
    status,
    anthropic
      ? { type: "error", error: { type: anthropicErrorType(type), message: e.message } }
      : { error: { message: e.message, type } },
  );
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const route = `${req.method} ${url.pathname.replace(/\/+$/, "")}`;
  const started = Date.now();
  res.on("finish", () => {
    if (route === "GET /health" || url.pathname.startsWith("/mcp/")) return;
    responses[res.statusCode] = (responses[res.statusCode] || 0) + 1;
    console.log(`${route} ${res.statusCode} ${Date.now() - started}ms`);
  });
  try {
    if (route === "GET /health" || route === "GET ") {
      return sendJson(res, 200, { ok: true, default_model: DEFAULT_MODEL, tools: TOOLS || "none", ...liveStats(), paused: pausedCount() });
    }
    // The MCP server that serves a run's own tools to its claude process.
    const mcp = /^\/mcp\/([0-9a-f]{32})$/.exec(url.pathname);
    if (mcp) return handleMcp(req, res, mcp[1]);
    const origin = req.headers.origin;
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      throw new HttpError(403, `Requests from web pages (${origin}) are refused; add it to ALLOWED_ORIGINS to allow`, "permission_error");
    }
    if (origin) {
      // Lets the page read every reply, errors included. The preflight a browser sends
      // first never carries the API key, so it's answered before the key is checked.
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") {
        return void res.writeHead(204, {
          "Access-Control-Allow-Methods": "GET, POST, DELETE",
          "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] || "authorization, x-api-key, content-type",
          "Access-Control-Max-Age": "600",
        }).end();
      }
    }
    if (req.method === "POST" && !/^application\/json\b/i.test(req.headers["content-type"] || "")) {
      throw new HttpError(415, "Content-Type must be application/json");
    }
    if (!authorized(req)) throw new HttpError(401, "Missing or invalid API key", "authentication_error");

    if (route === "POST /v1/chat/completions") await chatCompletions(req, res);
    else if (route === "POST /v1/messages") await messages(req, res);
    else if (route === "POST /ask") await ask(req, res);
    else if (route === "GET /v1/models") models(req, res);
    else if (route === "GET /stats") statsReport(res);
    else if (req.method === "DELETE" && /^\/v1\/paused_runs\/[0-9a-f]{24}$/.test(url.pathname)) {
      // A caller that won't send a paused run's results lets it go now, not after PAUSE_SECONDS.
      if (!releasePaused(url.pathname.split("/").at(-1))) throw new HttpError(404, "No paused run with that id", "not_found_error");
      res.writeHead(204).end();
    }
    else throw new HttpError(404, `No route for ${req.method} ${url.pathname}`, "not_found_error");
  } catch (e) {
    sendError(res, e, url.pathname.startsWith("/v1/messages"));
  }
});

server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is already in use — is cli-bridge already running? Set PORT to pick another.` : e.message);
  process.exit(1);
});
server.listen(PORT, HOST, async () => {
  console.log(banner(...(await Promise.all([checkLogin(), checkGeminiLogin(), checkCodexLogin()]))));
});

// What to paste into your app, and anything that will stop requests working.
function banner(login, gemini, codex) {
  const local = ["0.0.0.0", "::"].includes(HOST) ? "127.0.0.1" : HOST.includes(":") ? `[${HOST}]` : HOST;
  const url = `http://${local}:${PORT}`;
  const lines = [`cli-bridge listening on ${url}`];

  if (login?.missing) {
    lines.push(
      `  ⚠ Could not find "${CLAUDE_CLI}". Install Claude Code (https://docs.claude.com/en/docs/claude-code)`,
      "    or set CLAUDE_CLI to its full path. Requests will fail until then.",
    );
  } else if (login && !login.loggedIn) {
    lines.push("  ⚠ Claude Code isn't signed in. Run `claude`, type /login, then /exit — no restart needed.");
  } else if (login) {
    const plan = login.subscriptionType ? ` (${login.subscriptionType} plan)` : "";
    lines.push(`  Signed in to Claude${plan}${login.email ? ` as ${login.email}` : ""}`);
    if (/api.?key/i.test(login.authMethod || "")) {
      lines.push("  ⚠ Claude Code is using an API key, so requests are billed per token, not to your subscription.");
    }
  }

  // Gemini is optional, so a missing agy is just a hint.
  if (gemini?.missing) {
    lines.push(`  Gemini: optional. Install the Antigravity CLI ("${AGY_CLI}") to use gemini-* models too.`);
  } else if (gemini && !gemini.loggedIn) {
    lines.push("  ⚠ The Antigravity CLI isn't signed in, so gemini-* models will fail. Run `agy` once to sign in.");
  } else if (gemini) {
    lines.push(`  Gemini via the Antigravity CLI: ${gemini.models.join(", ") || "gemini"}`);
  }

  // OpenAI Codex is optional too.
  if (codex?.missing) {
    lines.push(`  OpenAI: optional. Install the Codex CLI ("${CODEX_CLI}") to use codex / codex/* models too.`);
  } else if (codex && !codex.loggedIn) {
    lines.push("  ⚠ The Codex CLI isn't signed in, so codex models will fail. Run `codex login` once to sign in.");
  } else if (codex) {
    lines.push(`  OpenAI via the Codex CLI: ${codex.models.join(", ") || "codex"}`);
    if (codex.authMethod === "api_key") {
      lines.push("  ⚠ The Codex CLI is using an API key, so requests are billed per token, not to your ChatGPT plan.");
    }
  }

  lines.push(
    "",
    `  OpenAI SDKs      base_url = ${url}/v1`,
    `  Anthropic SDKs   base_url = ${url}`,
    `  api_key          ${API_KEY ? "your API_KEY from .env" : "any value (no API_KEY set)"}`,
    "",
    `  Try it:  curl -s ${url}/ask -H 'Content-Type: application/json'${API_KEY ? ` -H "Authorization: Bearer $API_KEY"` : ""} -d '{"prompt": "hi"}'`,
    "",
    `  model=${DEFAULT_MODEL} tools=${TOOLS || "none"} concurrency=${MAX_CONCURRENT}`,
  );
  return lines.join("\n");
}
