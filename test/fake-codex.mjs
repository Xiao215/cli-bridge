#!/usr/bin/env node
// Stand-in for the OpenAI Codex CLI (`codex`) so tests run offline without a
// ChatGPT/OpenAI account. Mirrors `codex login status` and `codex exec --json`.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
if (args[0] === "login" && args[1] === "status") {
  if (process.env.FAKE_CODEX_LOGGED_OUT) {
    console.log("Not logged in");
    process.exit(1);
  }
  if (process.env.FAKE_CODEX_API_KEY) {
    console.log("Logged in using an API key - sk-***");
    process.exit(0);
  }
  console.log("Logged in using ChatGPT");
  process.exit(0);
}

if (args[0] !== "exec") {
  process.stderr.write(`unexpected subcommand: ${args[0]}\n`);
  process.exit(2);
}

const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const optsAll = (name) => {
  const out = [];
  for (let i = 0; i < args.length; i++) if (args[i] === name && i + 1 < args.length) out.push(args[i + 1]);
  return out;
};
const configs = Object.fromEntries(
  optsAll("-c").map((kv) => {
    const idx = kv.indexOf("=");
    return [kv.slice(0, idx), kv.slice(idx + 1).replace(/^"|"$/g, "")];
  }),
);

const prompt = readFileSync(0, "utf8");
const model = opt("--model") ?? "gpt-5.4-default";
const schemaPath = opt("--output-schema");
const schema = schemaPath ? JSON.parse(readFileSync(schemaPath, "utf8")) : null;
const images = optsAll("--image").map((p) => path.basename(p));
const openaiEnv = Object.keys(process.env).filter((k) => /^(OPENAI_|CODEX_API_KEY)/.test(k)).sort();
const out = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");

if (process.env.FAKE_CODEX_LOG) {
  appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ args, configs, images, schema, prompt, openaiEnv }) + "\n");
}
if (prompt.includes("SLOW")) await new Promise((r) => setTimeout(r, 5000));

out({ type: "thread.started", thread_id: "thread_test_1" });
out({ type: "turn.started" });

const failTurn = (message) => {
  out({ type: "turn.failed", error: { message } });
  process.exit(1);
};
if (prompt.includes("FAIL_LOGIN")) failTurn("401 Unauthorized: Not logged in. Please sign in again.");
if (prompt.includes("FAIL_QUOTA")) failTurn("429 Too Many Requests: You have hit your usage limit.");
if (prompt.includes("FAIL_FORBIDDEN")) failTurn("403 Forbidden: Access disabled for this account.");
if (model === "codex-nope") failTurn(`The model \`${model}\` does not exist or you do not have access to it.`);

// Transient reconnect notice before succeeding should not fail the turn.
if (prompt.includes("TRANSIENT_ERR")) {
  out({ type: "error", message: "Reconnecting... 1/5" });
}

if (prompt.includes("WITH_REASONING")) {
  out({ type: "item.started", item: { id: "item_r1", type: "reasoning", text: "" } });
  out({ type: "item.updated", item: { id: "item_r1", type: "reasoning", text: "Thinking " } });
  out({ type: "item.completed", item: { id: "item_r1", type: "reasoning", text: "Thinking carefully." } });
}

if (prompt.includes("WEB_SEARCH")) {
  out({ type: "item.started", item: { id: "item_ws1", type: "web_search", query: "Odda shops", status: "in_progress" } });
  out({ type: "item.completed", item: { id: "item_ws1", type: "web_search", query: "Odda shops", status: "completed" } });
}

if (prompt.includes("EMPTY_REPLY")) {
  out({ type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 0 } });
  process.exit(0);
}

const files = readdirSync(".").filter((f) => f !== "schema.json").sort();
const text =
  `echo model=${model} effort=${configs.model_reasoning_effort ?? ""} ` +
  `sandbox=${opt("--sandbox") ?? ""} web=${configs.web_search ?? ""} ` +
  `images=${JSON.stringify(images)} files=${JSON.stringify(files)} ` +
  `openai_env=${JSON.stringify(openaiEnv)} prompt=${JSON.stringify(prompt)}`;

let structured;
if (schema?.properties?.tool_calls) {
  const toolItem = schema.properties.tool_calls.items?.anyOf?.[0]
    || schema.properties.tool_calls.anyOf?.find((x) => x.type === "array")?.items?.anyOf?.[0];
  const tool = toolItem.properties.name.enum?.[0] ?? toolItem.properties.name.const;
  const mustCall = !schema.properties.type.enum.includes("message");
  structured =
    prompt.includes("CALL_TOOL") || mustCall
      ? { type: "tool_calls", content: "Checking.", tool_calls: [{ name: tool, arguments: { city: "Paris" } }] }
      : { type: "message", content: text, tool_calls: null };
} else if (schema) {
  structured = { ok: true };
}

const reply = structured ? JSON.stringify(structured) : text;
const pieces = reply.match(/.{1,25}/gs) || [reply];
let soFar = "";
out({ type: "item.started", item: { id: "item_m1", type: "agent_message", text: "" } });
for (let i = 0; i < pieces.length; i++) {
  soFar += pieces[i];
  const last = i === pieces.length - 1;
  if (last && prompt.includes("FAIL_MIDSTREAM")) process.exit(1);
  out({ type: last ? "item.completed" : "item.updated", item: { id: "item_m1", type: "agent_message", text: soFar } });
}
out({ type: "turn.completed", usage: { input_tokens: 15, cached_input_tokens: 5, output_tokens: 8 } });
