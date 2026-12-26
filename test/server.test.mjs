// Shared behaviour: auth, errors, safety checks, /ask, /v1/models, /stats.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { KEY, startServer, startupMessage, useServer } from "./helpers.mjs";

const LOG = path.join(tmpdir(), `fake-claude-${process.pid}.log`);
writeFileSync(LOG, "");
const { base, post } = useServer(18787, { MAX_CONCURRENT: "1", FAKE_CLAUDE_LOG: LOG, MODEL_ALIASES: "my-model=opus",
  // Exported so SDKs reach this service — must never reach the CLI.
  ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_BASE_URL: "http://127.0.0.1:18787",
});
const chat = (body) => post("/v1/chat/completions", { messages: [{ role: "user", content: "x" }], ...body });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("health needs no key", async () => {
  const r = await fetch(`${base}/health`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
});

test("startup message: who's signed in and the base URLs to paste", async () => {
  const out = await startupMessage(18790);
  assert.match(out, /Signed in to Claude \(max plan\) as me@example\.com/);
  assert.match(out, /OpenAI SDKs +base_url = http:\/\/127\.0\.0\.1:18790\/v1/);
  assert.match(out, /Anthropic SDKs +base_url = http:\/\/127\.0\.0\.1:18790\n/);
  assert.match(out, /api_key +any value/);
  assert.doesNotMatch(out, /⚠/);
});

test("startup message warns when Claude Code is signed out or missing", async () => {
  assert.match(await startupMessage(18791, { FAKE_CLAUDE_LOGGED_OUT: "1" }), /⚠ Claude Code isn't signed in/);
  assert.match(await startupMessage(18792, { CLAUDE_CLI: "/nonexistent/claude" }), /⚠ Could not find "\/nonexistent\/claude"/);
});

test("rejects missing or wrong API key; accepts Bearer and x-api-key", async () => {
  const send = (headers) =>
    fetch(`${base}/ask`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: '{"prompt":"hi"}' });
  assert.equal((await send({})).status, 401);
  assert.equal((await send({ Authorization: "Bearer nope" })).status, 401);
  assert.equal((await send({ "x-api-key": "nope" })).status, 401);
  assert.equal((await send({ Authorization: `Bearer ${KEY}` })).status, 200);
  assert.equal((await send({ "x-api-key": KEY })).status, 200);
});

test("/ask simple endpoint", async () => {
  const j = await (await post("/ask", { prompt: "hi", system: "S", model: "opus", effort: "low" })).json();
  assert.match(j.reply, /model=opus effort=low .*system="S" prompt="hi"/);
  assert.equal(j.usage.total_tokens, 20);
});

test("Claude Code always uses the claude.ai login: ANTHROPIC_* variables aren't passed on", async () => {
  const j = await (await post("/ask", { prompt: "hi" })).json();
  assert.match(j.reply, /anthropic_env=\[\]/);
});

test("model names: Claude names pass through, MODEL_ALIASES win, unknown names are refused (no fallback)", async () => {
  const modelOf = async (model) => /model=(\S+)/.exec((await (await chat({ model })).json()).choices[0].message.content)[1];
  assert.equal(await modelOf("claude-haiku-4-5"), "claude-haiku-4-5");
  assert.equal(await modelOf("haiku"), "haiku");
  assert.equal(await modelOf(undefined), "sonnet"); // no model named: DEFAULT_MODEL
  assert.equal(await modelOf("my-model"), "opus");
  for (const model of ["llama-3", "mistral-large", "some-mini"]) {
    const r = await chat({ model });
    assert.equal(r.status, 404);
    const j = await r.json();
    assert.equal(j.error.type, "not_found_error");
    assert.match(j.error.message, new RegExp(`The model "${model}" does not exist here`));
  }
  const anthropic = await post("/v1/messages", { model: "llama-3", max_tokens: 10, messages: [{ role: "user", content: "x" }] }, { "anthropic-version": "2023-06-01" });
  assert.equal(anthropic.status, 404);
  assert.equal((await anthropic.json()).error.type, "not_found_error");
});

test("errors: signed-out CLI -> 503, usage limit -> 429, timeout -> 504, bad input -> 400", async () => {
  const login = await post("/ask", { prompt: "FAIL_LOGIN" });
  assert.equal(login.status, 503);
  assert.match((await login.json()).error.message, /login/);
  const limit = await post("/ask", { prompt: "FAIL_LIMIT" });
  assert.equal(limit.status, 429);
  assert.equal((await limit.json()).error.type, "rate_limit_error");

  assert.equal((await post("/ask", { prompt: "SLOW" })).status, 504);
  assert.equal((await post("/ask", {})).status, 400);
  assert.equal((await post("/ask", { prompt: "x", effort: "turbo" })).status, 400);
  const notJson = await fetch(`${base}/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: "{oops",
  });
  assert.equal(notJson.status, 400);
  assert.equal((await fetch(`${base}/nope`, { headers: { Authorization: `Bearer ${KEY}` } })).status, 404);
});

test("a request abandoned while waiting in the queue never runs", async () => {
  const busy = post("/ask", { prompt: "SLOW" }); // holds the only slot until the 2s timeout
  await sleep(300);
  const controller = new AbortController();
  const queued = fetch(`${base}/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ prompt: "QUEUED_THEN_ABANDONED" }),
    signal: controller.signal,
  }).catch(() => {});
  await sleep(300);
  controller.abort();
  await queued;
  await busy;
  await sleep(500);
  assert.doesNotMatch(readFileSync(LOG, "utf8"), /QUEUED_THEN_ABANDONED/);
});

test("models list, in both formats, with Gemini and Codex models", async () => {
  const auth = { Authorization: `Bearer ${KEY}` };
  const openai = await (await fetch(`${base}/v1/models`, { headers: auth })).json();
  assert.deepEqual(openai.data.map((m) => m.id), ["sonnet", "haiku", "opus", "fable", "gemini-9-flash-high", "codex"]);
  assert.deepEqual(openai.data.map((m) => m.owned_by), ["anthropic", "anthropic", "anthropic", "anthropic", "google", "openai"]);
  const anthropic = await (await fetch(`${base}/v1/models`, { headers: { ...auth, "anthropic-version": "2023-06-01" } })).json();
  assert.equal(anthropic.data[0].type, "model");
  assert.equal(anthropic.has_more, false);
});

test("/stats reports token totals and the plan usage the CLI last saw", async () => {
  await post("/ask", { prompt: "count me" });
  const j = await (await fetch(`${base}/stats`, { headers: { Authorization: `Bearer ${KEY}` } })).json();
  assert.ok(j.requests >= 1);
  assert.ok(j.tokens["claude-sonnet-test"].output_tokens >= 7);
  assert.equal(j.plan.windows.five_hour.used_percent, 7);
  assert.ok(j.responses["200"] >= 1);
  assert.equal((await fetch(`${base}/stats`)).status, 401);
});

test("mcp_servers: loopback URLs become an --mcp-config and are pre-approved; max_turns passes through", async () => {
  const j = await (
    await chat({ mcp_servers: [{ name: "finstore", url: "http://127.0.0.1:4700/api/ai/mcp/abc" }], max_turns: 7 })
  ).json();
  const content = j.choices[0].message.content;
  assert.match(content, /mcp=\{"mcpServers":\{"finstore":\{"type":"http","url":"http:\/\/127\.0\.0\.1:4700\/api\/ai\/mcp\/abc"\}\}\}/);
  assert.match(content, /allowed="mcp__finstore"/);
  assert.match(content, /turns="7"/);
});

test("mcp_servers: anything but a named loopback http URL is refused", async () => {
  const bad = [
    [{ name: "x", url: "http://evil.example.com/mcp" }],
    [{ name: "x", url: "https://127.0.0.1/mcp" }],
    [{ name: "x", command: "rm", args: ["-rf", "/"] }],
    [{ name: "bad name!", url: "http://127.0.0.1:1/" }],
    "nope",
  ];
  for (const mcp_servers of bad) {
    assert.equal((await chat({ mcp_servers })).status, 400, JSON.stringify(mcp_servers));
  }
  assert.equal((await chat({ max_turns: 0 })).status, 400);
});

test("requests from web pages are refused (no browser can spend your subscription)", async () => {
  assert.equal((await post("/ask", { prompt: "hi" }, { Origin: "https://evil.example.com" })).status, 403);
  const plain = await fetch(`${base}/ask`, {
    method: "POST",
    headers: { "Content-Type": "text/plain", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ prompt: "hi" }),
  });
  assert.equal(plain.status, 415);
  const preflight = await fetch(`${base}/v1/models`, { method: "OPTIONS", headers: { Origin: "https://evil.example.com" } });
  assert.equal(preflight.status, 403);
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);
});

test("an origin in ALLOWED_ORIGINS can call it from a page, with the key", async () => {
  const Origin = "tauri://localhost";
  const server = await startServer(18809, { ALLOWED_ORIGINS: `http://localhost:5173,${Origin}` });
  try {
    const allowed = (res) => assert.equal(res.headers.get("access-control-allow-origin"), Origin);

    const preflight = await fetch(`${server.base}/v1/chat/completions`, {
      method: "OPTIONS",
      headers: { Origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type,x-stainless-lang" },
    });
    assert.equal(preflight.status, 204);
    allowed(preflight);
    assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
    assert.equal(preflight.headers.get("access-control-allow-headers"), "authorization,content-type,x-stainless-lang");

    const noKey = await fetch(`${server.base}/v1/models`, { headers: { Origin } });
    assert.equal(noKey.status, 401);
    allowed(noKey); // or the page couldn't read why it failed

    const body = { model: "haiku", messages: [{ role: "user", content: "hi" }] };
    for (const stream of [false, true]) {
      const reply = await server.post("/v1/chat/completions", { ...body, stream }, { Origin });
      assert.equal(reply.status, 200);
      allowed(reply);
      await reply.text();
    }
    const other = await server.post("/v1/chat/completions", body, { Origin: "https://evil.example.com" });
    assert.equal(other.status, 403);
  } finally {
    server.stop();
  }
});
