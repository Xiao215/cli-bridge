// Which CLI answers a request: Gemini models go to the Antigravity CLI,
// OpenAI models go to the OpenAI Codex CLI, Claude models to Claude Code.
// There is no fallback between them: a model name nobody serves is refused,
// and a backend whose CLI is missing or signed out answers with an error
// saying so, instead of quietly handing the request to another provider.

import { AGY_CLI, CLAUDE_CLI, CODEX_CLI, DEFAULT_MODEL, MODEL_ALIASES, MODELS } from "./config.mjs";
import { checkLogin, runClaude } from "./claude.mjs";
import { checkCodexLogin, runCodex } from "./codex.mjs";
import { checkGeminiLogin, runGemini } from "./gemini.mjs";
import { HttpError } from "./http.mjs";

export function isGemini(model) {
  return /^gemini(-|$)/.test(model);
}

// "codex", "codex/<model>", "openai/<model>", "*-codex", and OpenAI's own model
// names ("gpt-4o", "gpt-5.4-mini", "chatgpt-4o-latest", "o3", "o4-mini").
export function isCodex(model) {
  return /^(codex|openai)(\/|$)|(^|-)codex($|-)|^(gpt|chatgpt)-|^o\d+(-|$)/.test(model);
}

export function modelOwner(model) {
  if (isGemini(model)) return "google";
  if (isCodex(model)) return "openai";
  return "anthropic";
}

// Map the model name a client sends onto a backend. Your MODEL_ALIASES come
// first; then Claude names ("claude-*", "haiku", "sonnet", "opus", "fable"),
// Gemini names ("gemini", "gemini-3.8-flash-high"), and OpenAI names ("codex",
// "codex/gpt-5.4", "openai/gpt-5.4", "gpt-5.3-codex", "gpt-4o", "o3") each go to
// their own CLI. Anything else is refused rather than guessed at.
export function resolveModel(requested) {
  if (requested == null || requested === "") return DEFAULT_MODEL;
  if (typeof requested !== "string") throw new HttpError(400, "model must be a string");
  const m = requested.trim().toLowerCase();
  if (MODEL_ALIASES.has(m)) return MODEL_ALIASES.get(m);
  if (m.startsWith("claude-")) return requested.trim();
  if (isGemini(m)) return m;
  if (isCodex(m)) return m === "openai" ? "codex" : m;
  for (const alias of MODELS) if (m.includes(alias)) return alias;
  throw new HttpError(
    404,
    `The model "${requested}" does not exist here. Use a Claude model (${MODELS.join(", ")}, claude-*), ` +
      "a Gemini model (gemini, gemini-*), or an OpenAI model (codex, codex/*, openai/*, gpt-*, o3…), " +
      "or map your own name to one with MODEL_ALIASES.",
    "not_found_error",
  );
}

// --- is the backend ready? ----------------------------------------------------------

const BACKENDS = {
  anthropic: {
    name: "Claude",
    cli: () => CLAUDE_CLI,
    check: checkLogin,
    run: runClaude,
    install: "Install Claude Code (https://docs.claude.com/en/docs/claude-code) or set CLAUDE_CLI to its full path",
    login: "run `claude`, type /login, then /exit on the host",
  },
  google: {
    name: "Gemini",
    cli: () => AGY_CLI,
    check: checkGeminiLogin,
    run: runGemini,
    install: "Install the Antigravity CLI or set AGY_CLI to its full path",
    login: "run `agy` on the host to sign in",
  },
  openai: {
    name: "OpenAI",
    cli: () => CODEX_CLI,
    check: checkCodexLogin,
    run: runCodex,
    install: "Install the Codex CLI (npm install -g @openai/codex) or set CODEX_CLI to its full path",
    login: "run `codex login` on the host",
  },
};

// A good sign-in is trusted for a minute (a sign-out within that minute still
// shows up as the CLI's own error); a bad one is re-checked on every request,
// so signing in takes effect without a restart.
const READY_MS = 60_000;
const status = {};

async function ensureReady(owner) {
  const backend = BACKENDS[owner];
  const s = status[owner];
  if (s?.ok && Date.now() - s.at < READY_MS) return;
  if (!s?.pending) {
    const pending = backend.check().then(
      (r) => (status[owner] = { r, ok: !r || (!r.missing && r.loggedIn !== false), at: Date.now() }),
      () => (status[owner] = { r: null, ok: true, at: Date.now() }), // can't tell: let the CLI answer
    );
    status[owner] = { ...s, pending };
  }
  const { r } = await status[owner].pending;
  if (r?.missing) {
    throw new HttpError(
      503,
      `${backend.name} models aren't available: "${backend.cli()}" isn't installed on the host. ${backend.install}.`,
      "server_error",
    );
  }
  if (r && r.loggedIn === false) {
    throw new HttpError(503, `${backend.name} models aren't available: the CLI isn't signed in — ${backend.login}.`, "authentication_error");
  }
}

export async function runModel(request) {
  const owner = modelOwner(request.model);
  await ensureReady(owner);
  return BACKENDS[owner].run(request);
}
