// Which CLI answers a request: Gemini models go to the Antigravity CLI,
// Codex models go to the OpenAI Codex CLI, everything else to Claude Code.

import { runClaude } from "./claude.mjs";
import { runCodex } from "./codex.mjs";
import { runGemini } from "./gemini.mjs";

export function isGemini(model) {
  return /^gemini(-|$)/.test(model);
}

export function isCodex(model) {
  return /^(codex|openai)(\/|$)|(^|-)codex($|-)/.test(model);
}

export function modelOwner(model) {
  if (isGemini(model)) return "google";
  if (isCodex(model)) return "openai";
  return "anthropic";
}

export function runModel(request) {
  if (isGemini(request.model)) return runGemini(request);
  if (isCodex(request.model)) return runCodex(request);
  return runClaude(request);
}
