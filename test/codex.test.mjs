// OpenAI models, through the official Codex CLI (test/fake-codex.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { strictSchema } from "../lib/codex.mjs";
import { KEY, PNG, parseSSE, startServer, startupMessage, useServer } from "./helpers.mjs";

const LOG = path.join(tmpdir(), `fake-codex-${process.pid}.log`);
writeFileSync(LOG, "");
const { base, post } = useServer(18802, {
  FAKE_CODEX_LOG: LOG,
  // Exported so OpenAI SDKs reach this service — must never reach `codex`.
  OPENAI_API_KEY: "sk-proj-test",
  OPENAI_BASE_URL: "http://127.0.0.1:18802/v1",
});
const chat = (body) => post("/v1/chat/completions", { model: "codex/gpt-5.4", ...body });
const user = (content) => [{ role: "user", content }];
const replyOf = async (r) => (await r.json()).choices[0].message.content;
const lastCall = () => JSON.parse(readFileSync(LOG, "utf8").trim().split("\n").at(-1));
const WEATHER = {
  type: "function",
  function: { name: "get_weather", description: "Weather for a city", parameters: { type: "object", properties: { city: { type: "string" } } } },
};

test("startup message reports Codex login status, API key warning, or optional hint", async () => {
  assert.match(await startupMessage(18803), /OpenAI via the Codex CLI: codex\n/);
  const apiKey = await startupMessage(18804, { FAKE_CODEX_API_KEY: "1" });
  assert.match(apiKey, /⚠ The Codex CLI is using an API key/);
  const signedOut = await startupMessage(18805, { FAKE_CODEX_LOGGED_OUT: "1" });
  assert.match(signedOut, /⚠ The Codex CLI isn't signed in/);
  const missing = await startupMessage(18806, { CODEX_CLI: "/nonexistent/codex" });
  assert.match(missing, /OpenAI: optional\. Install the Codex CLI/);
  assert.doesNotMatch(missing, /⚠/);
});

test("codex/* models run codex exec in a read-only sandbox, stripping OPENAI_* env vars", async () => {
  const r = await chat({ messages: [{ role: "system", content: "Be terse." }, ...user("hello")] });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.model, "gpt-5.4");
  assert.match(j.choices[0].message.content, /^echo model=gpt-5\.4 effort= sandbox=read-only web=disabled images=\[\] files=\[\] openai_env=\[\]/);
  assert.deepEqual(j.usage, { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23, prompt_tokens_details: { cached_tokens: 5 } });

  const { args, prompt, openaiEnv } = lastCall();
  assert.equal(args[0], "exec");
  assert.ok(args.includes("--json"));
  assert.ok(args.includes("--skip-git-repo-check"));
  assert.ok(args.includes("--ephemeral"));
  assert.equal(args.at(-1), "-");
  assert.deepEqual(openaiEnv, []);
  assert.match(prompt, /^You are answering as a chat model through an API/);
  assert.match(prompt, /Don't search the web/);
  assert.match(prompt, /<instructions>\nBe terse\.\n<\/instructions>\n\nhello$/);
});

test("model routing: codex, codex/*, openai/*, *-codex, gpt-*, o3 all go to Codex, never to Claude", async () => {
  assert.match(await replyOf(await chat({ model: "codex", messages: user("x") })), /model=gpt-5\.4-default /);
  assert.ok(!lastCall().args.includes("--model"));
  assert.match(await replyOf(await chat({ model: "openai/gpt-5.4-mini", messages: user("x") })), /model=gpt-5\.4-mini /);
  assert.match(await replyOf(await chat({ model: "gpt-5.3-codex", messages: user("x") })), /model=gpt-5\.3-codex /);
  assert.match(await replyOf(await chat({ model: "gpt-4o-mini", messages: user("x") })), /model=gpt-4o-mini /);
  assert.match(await replyOf(await chat({ model: "o3", messages: user("x") })), /model=o3 /);
});

test("effort (max -> xhigh), web search toggle, max_tokens warning; mcp_servers and max_turns refused", async () => {
  assert.match(await replyOf(await chat({ reasoning_effort: "high", messages: user("x") })), /effort=high /);
  assert.match(await replyOf(await chat({ reasoning_effort: "max", messages: user("x") })), /effort=xhigh /);

  await chat({ web_search_options: {}, messages: user("x") });
  assert.equal(lastCall().configs.web_search, "live");
  assert.match(lastCall().prompt, /You may search the web/);

  const capped = await chat({ max_tokens: 50, messages: user("x") });
  assert.equal(capped.status, 200);
  const cj = await capped.json();
  assert.match(cj.warnings.join(" "), /max_tokens isn't supported with Codex/);

  const mcp = await chat({ messages: user("x"), mcp_servers: [{ name: "a", url: "http://127.0.0.1:1/mcp" }] });
  assert.equal(mcp.status, 400);
  assert.equal((await chat({ messages: user("x"), max_turns: 3 })).status, 400);
});

test("images go via --image and PDFs stay in the request folder; temp dir is cleaned up", async () => {
  const content = await replyOf(
    await chat({
      messages: user([
        { type: "text", text: "compare" },
        { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
        { type: "file", file: { filename: "notes.pdf", file_data: "data:application/pdf;base64,JVBERi0=" } },
      ]),
    }),
  );
  assert.match(content, /images=\["attachment-1\.png"\]/);
  assert.match(content, /files=\["attachment-1\.png","attachment-2\.pdf"\]/);
  const { prompt } = lastCall();
  assert.match(prompt, /compare\n\[attached: attachment-1\.png\]\n\[attached: attachment-2\.pdf \(notes\.pdf\)\]$/);
  assert.match(prompt, /attachment-2\.pdf/);
  const root = path.join(tmpdir(), "cli-bridge-codex");
  assert.ok(!existsSync(root) || readdirSync(root).length === 0);
});

test("strictSchema normalizes optional properties and const for OpenAI --output-schema", () => {
  const s = strictSchema({
    type: "object",
    properties: {
      name: { const: "get_weather" },
      note: { type: "string" },
    },
    required: ["name"],
  });
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.required, ["name", "note"]);
  assert.deepEqual(s.properties.name, { type: "string", enum: ["get_weather"] });
  assert.deepEqual(s.properties.note, { type: ["string", "null"] });
});

test("tool calls work via --output-schema JSON and strict schema normalization", async () => {
  const j = await (await chat({ messages: user("CALL_TOOL weather?"), tools: [WEATHER] })).json();
  assert.equal(j.choices[0].finish_reason, "tool_calls");
  assert.equal(j.choices[0].message.tool_calls[0].function.name, "get_weather");
  assert.deepEqual(JSON.parse(j.choices[0].message.tool_calls[0].function.arguments), { city: "Paris" });
  const { schema, prompt } = lastCall();
  assert.equal(schema.additionalProperties, false);
  assert.ok(schema.required.includes("tool_calls"));
  assert.match(prompt, /To use them, reply with type "tool_calls"/);
});

test("/ask with json_schema, transient error tolerance, and /stats tracking", async () => {
  const j = await (await post("/ask", { prompt: "TRANSIENT_ERR hi", model: "codex/gpt-5.4", json_schema: { type: "object" } })).json();
  assert.deepEqual(j.reply, { ok: true });
  const stats = await (await fetch(`${base}/stats`, { headers: { Authorization: `Bearer ${KEY}` } })).json();
  assert.ok(stats.tokens["gpt-5.4"].requests >= 1);
});

test("streaming: OpenAI and Anthropic SSE stream text, reasoning, and web_search events", async () => {
  const openai = parseSSE(await (await chat({ stream: true, messages: user("WITH_REASONING WEB_SEARCH stream me"), web_search_options: {} })).text());
  const chunks = openai.slice(0, -1).map((e) => e.data);
  const text = chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("");
  const reasoning = chunks.map((c) => c.choices[0]?.delta?.reasoning_content ?? "").join("");
  const web = chunks.map((c) => c.choices[0]?.delta?.web_tool).filter(Boolean);
  assert.match(text, /stream me"$/s);
  assert.equal(reasoning, "Thinking carefully.");
  assert.deepEqual(web.map((w) => [w.name, w.status]), [["web_search", "running"], ["web_search", "done"]]);
  assert.deepEqual(web[0].input, { query: "Odda shops" });
  assert.equal(openai.at(-1).data, "[DONE]");

  const anthropic = parseSSE(
    await (await post("/v1/messages", { model: "codex/gpt-5.4", max_tokens: 100, stream: true, messages: user("WITH_REASONING stream me") })).text(),
  );
  const deltas = anthropic.filter((e) => e.event === "content_block_delta" && e.data.delta.type === "text_delta").map((e) => e.data.delta.text).join("");
  const thinking = anthropic.filter((e) => e.event === "content_block_delta" && e.data.delta.type === "thinking_delta").map((e) => e.data.delta.thinking).join("");
  assert.match(deltas, /stream me"$/);
  assert.equal(thinking, "Thinking carefully.");
  assert.equal(anthropic.at(-1).event, "message_stop");
});

test("errors: signed out -> 503, quota -> 429, forbidden -> 403, unknown model -> 400, empty -> 502, timeout -> 504", async () => {
  const login = await chat({ messages: user("FAIL_LOGIN") });
  assert.equal(login.status, 503);
  assert.match((await login.json()).error.message, /run `codex login` on the host/);
  const quota = await chat({ messages: user("FAIL_QUOTA") });
  assert.equal(quota.status, 429);
  assert.equal((await quota.json()).error.type, "rate_limit_error");
  assert.equal((await chat({ messages: user("FAIL_FORBIDDEN") })).status, 403);
  assert.equal((await chat({ model: "codex-nope", messages: user("x") })).status, 400);
  assert.equal((await chat({ messages: user("EMPTY_REPLY") })).status, 502);
  assert.equal((await chat({ messages: user("SLOW") })).status, 504);
});

test("streaming: a mid-stream failure ends with an error chunk", async () => {
  const events = parseSSE(await (await chat({ stream: true, messages: user("FAIL_MIDSTREAM") })).text());
  assert.match(events.at(-1).data.error.message, /codex CLI exited without a result/);
});

test("no fallback: OpenAI models with Codex signed out or not installed get a clear 503, never Claude", async () => {
  for (const [port, env, pattern, type] of [
    [18807, { FAKE_CODEX_LOGGED_OUT: "1" }, /OpenAI models aren't available: the CLI isn't signed in — run `codex login` on the host/, "authentication_error"],
    [18808, { CODEX_CLI: "/nonexistent/codex" }, /OpenAI models aren't available: "\/nonexistent\/codex" isn't installed on the host/, "server_error"],
  ]) {
    const server = await startServer(port, env);
    try {
      for (const model of ["gpt-4o", "o3", "codex", "openai/gpt-5.4"]) {
        const r = await server.post("/v1/chat/completions", { model, messages: user("x") });
        assert.equal(r.status, 503, model);
        const j = await r.json();
        assert.match(j.error.message, pattern);
        assert.equal(j.error.type, type);
      }
      const stream = await server.post("/v1/chat/completions", { model: "gpt-4o", stream: true, messages: user("x") });
      assert.equal(stream.status, 503);
      const anthropic = await server.post("/v1/messages", { model: "gpt-4o", max_tokens: 10, messages: user("x") }, { "anthropic-version": "2023-06-01" });
      assert.equal(anthropic.status, 503);
      assert.match((await anthropic.json()).error.message, pattern);
      // Claude still works on the same server.
      assert.equal((await server.post("/ask", { prompt: "hi", model: "haiku" })).status, 200);
    } finally {
      server.stop();
    }
  }
});
