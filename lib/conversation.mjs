// The shared middle: both API formats are parsed into one conversation shape,
// which this file turns into the single prompt the CLI takes.
//
// A conversation is { system, turns, tools, toolChoice }, where each turn is
// { role: "user" | "assistant", parts } and a part is one of
//   { type: "text", text }
//   { type: "image", media_type, data }            (base64)
//   { type: "document", media_type, data, title? } (base64 PDF)
//   { type: "tool_call", id, name, input }
//   { type: "tool_result", id, parts, is_error }
// tools are [{ name, description, parameters }] and toolChoice is
// { mode: "auto" | "required" | "none", name?, parallel? }. replySchema, when
// set, is the JSON Schema the final reply must follow while tools are offered
// (OpenAI's response_format, Anthropic's output format), as the real APIs allow.

import { randomBytes } from "node:crypto";
import { DEFAULT_SYSTEM, NATIVE_TOOLS } from "./config.mjs";
import { HttpError } from "./http.mjs";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export function imagePart(media_type, data) {
  if (!IMAGE_TYPES.includes(media_type)) throw new HttpError(400, `Images must be one of ${IMAGE_TYPES.join(", ")}`);
  if (typeof data !== "string" || !data) throw new HttpError(400, "Image data must be a base64 string");
  return { type: "image", media_type, data };
}

export function documentPart(media_type, data, title) {
  if (media_type !== "application/pdf") throw new HttpError(400, "Documents must be application/pdf");
  if (typeof data !== "string" || !data) throw new HttpError(400, "Document data must be a base64 string");
  return { type: "document", media_type, data, ...(title ? { title } : {}) };
}

// "data:application/pdf;base64,...." -> document part.
export function documentFromUrl(url, title) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url || "");
  if (!m) throw new HttpError(400, "Files must be sent inline as data: URLs (base64)");
  return documentPart(m[1], m[2], title);
}

// "data:image/png;base64,...." -> image part. Remote URLs aren't fetched.
export function imageFromUrl(url) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url || "");
  if (!m) throw new HttpError(400, "Images must be sent inline as data: URLs (base64); remote image URLs aren't fetched");
  return imagePart(m[1], m[2]);
}

export function toolDef(name, description, parameters) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name || "")) throw new HttpError(400, "Tool names must be 1-64 letters, digits, - or _");
  return { name, description: description || "", parameters: parameters || { type: "object", properties: {} } };
}

export function callId(prefix) {
  return `${prefix}${randomBytes(12).toString("hex")}`;
}

// --- conversation -> CLI input ----------------------------------------------------

// Returns { system, content, jsonSchema } for runModel. The CLI takes one
// system prompt and one user message, so a multi-turn chat is flattened into a
// transcript; images and PDFs stay in place as image and document blocks. When tools are offered,
// the model answers through a JSON schema that is either a reply or tool calls:
// Claude Code delivers it with its StructuredOutput tool, Gemini as its reply
// (`gemini`).
export function toClaudeInput({ system, turns, tools = [], toolChoice = { mode: "auto" }, replySchema = null, gemini = false, codex = false }) {
  if (!turns.some((t) => t.role === "user")) throw new HttpError(400, "Need at least one user message");
  const offered = toolChoice.mode === "none" ? [] : tools;
  if (toolChoice.name && !offered.some((t) => t.name === toolChoice.name)) {
    throw new HttpError(400, `tool_choice names "${toolChoice.name}", which isn't in tools`);
  }
  if (toolChoice.mode === "required" && !offered.length) throw new HttpError(400, "tool_choice requires a tool but no tools were given");

  let sys = system || DEFAULT_SYSTEM;
  if (offered.length) sys += toolInstructions(offered, toolChoice, replySchema, gemini || codex);
  return {
    system: sys,
    content: transcript(turns),
    jsonSchema: offered.length ? toolSchema(offered, toolChoice, replySchema) : null,
  };
}

function transcript(turns) {
  const blocks = [];
  const text = (s) => {
    const last = blocks.at(-1);
    if (last?.type === "text") last.text += s;
    else blocks.push({ type: "text", text: s });
  };
  // Images and PDFs go in as their own blocks.
  const media = (p) =>
    blocks.push({
      type: p.type,
      source: { type: "base64", media_type: p.media_type, data: p.data },
      ...(p.title ? { title: p.title } : {}),
    });
  const isMedia = (p) => p.type === "image" || p.type === "document";

  // A lone user message goes through as-is.
  const [first] = turns;
  if (turns.length === 1 && first.parts.every((p) => p.type === "text" || isMedia(p))) {
    first.parts.forEach((p, i) => {
      if (isMedia(p)) return media(p);
      text((i > 0 && first.parts[i - 1].type === "text" ? "\n" : "") + p.text);
    });
    return blocks;
  }

  text("<conversation>\n");
  for (const turn of turns) {
    text(`<${turn.role}>\n`);
    for (const p of turn.parts) {
      if (p.type === "text") text(`${p.text}\n`);
      else if (isMedia(p)) media(p);
      else if (p.type === "tool_call") text(`<tool_call id="${p.id}" name="${p.name}">${JSON.stringify(p.input ?? {})}</tool_call>\n`);
      else if (p.type === "tool_result") {
        text(`<tool_result id="${p.id}"${p.is_error ? ' error="true"' : ""}>\n`);
        for (const inner of p.parts) isMedia(inner) ? media(inner) : text(`${inner.text}\n`);
        text("</tool_result>\n");
      }
    }
    text(`</${turn.role}>\n`);
  }
  text(
    "</conversation>\n\n" +
      "Continue this conversation as the assistant. Don't wrap your reply in tags.",
  );
  return blocks;
}

// Neither CLI takes tool definitions, so the caller's tools are described in
// the system prompt and requested through the structured output. Left unsaid,
// Claude tries to call them as its own tools first, gets "No such tool
// available", and often gives up and says the tool is broken.
function toolInstructions(tools, choice, replySchema, gemini) {
  const must = choice.name
    ? ` You must call ${choice.name} now.`
    : choice.mode === "required" ? " You must call at least one tool now." : "";
  const list = tools
    .map((t) => `## ${t.name}\n${t.description}\nParameters (JSON Schema): ${JSON.stringify(t.parameters)}`)
    .join("\n\n");
  // How the answer is given: Claude Code calls its StructuredOutput tool, Gemini replies with the JSON.
  const answer = gemini ? "reply" : "call StructuredOutput";
  return (
    "\n\n# Tools\n" +
    (gemini
      ? "The caller has the tools below and runs them for you. They are not your own tools, so never try " +
        "to call them yourself. Your reply is JSON in the required schema. "
      : "The caller has the tools below and runs them for you. They are not in your own tool list (your only " +
        "tool is StructuredOutput), so never call them directly: that fails with \"No such tool available\". " +
        "Only what you pass to StructuredOutput reaches the caller. ") +
    `To use them, ${answer} with type "tool_calls" and list the calls with their arguments` +
    (gemini ? ", exactly as each tool's parameters define them" : "") +
    " (content may hold a short note); the caller runs them and sends the results back in a later message " +
    `as <tool_result>. Otherwise ${answer} with type "message" and your whole reply in ` +
    (replySchema
      ? "reply, as an object in the schema reply has (content may stay empty). "
      : "content: everything the caller should read, in the format the conversation asks for, and never a " +
        "note pointing to text written elsewhere. ") +
    `Whenever these instructions or the conversation mention tools, they mean these.${must}\n\n${list}`
  );
}

function toolSchema(tools, choice, replySchema) {
  const callable = choice.name ? tools.filter((t) => t.name === choice.name) : tools;
  const mustCall = Boolean(choice.name) || choice.mode === "required";
  return {
    type: "object",
    properties: {
      type: {
        enum: mustCall ? ["tool_calls"] : ["message", "tool_calls"],
        description: '"tool_calls" to have the caller run tools for you and send back the results; "message" to reply.',
      },
      content: { type: "string", description: "Your reply, or a short note alongside tool calls." },
      ...(replySchema
        ? { reply: { ...replySchema, description: 'Your whole reply when type is "message", in this schema.' } }
        : {}),
      tool_calls: {
        type: "array",
        description: `Calls for the caller to run, each one of: ${callable.map((t) => t.name).join(", ")}.`,
        minItems: 1,
        ...(choice.parallel === false ? { maxItems: 1 } : {}),
        items: {
          anyOf: callable.map((t) => ({
            type: "object",
            properties: { name: { const: t.name }, arguments: t.parameters },
            required: ["name", "arguments"],
          })),
        },
      },
    },
    required: mustCall ? ["type", "tool_calls"] : ["type"],
  };
}

// --- CLI output -> reply ----------------------------------------------------------

// With tools offered, the structured output is { type, content, tool_calls }
// (and `reply` when the caller set a reply schema); returns { text, calls } with
// fresh ids in the caller's id format. A schema reply is its JSON, as text.
// `written` is the text Claude wrote before calling StructuredOutput: it was
// written as part of the reply (often all of it, with content only a note
// such as "See the answer above."), so it goes before content.
export function readToolReply(output, idPrefix, written = "") {
  const calls = output?.type === "tool_calls" && Array.isArray(output.tool_calls) ? output.tool_calls : [];
  if (!calls.length && output?.reply !== undefined) {
    return { text: JSON.stringify(output.reply), calls: [] };
  }
  return {
    text: withWritten(written, typeof output?.content === "string" ? output.content : ""),
    calls: calls.map((c) => ({ id: callId(idPrefix), name: c.name, input: c.arguments ?? {} })),
  };
}

// The written text, then content, unless one already holds the other.
function withWritten(written, content) {
  const w = (written || "").trim();
  const c = content.trim();
  if (!w || c.includes(w)) return content;
  if (!c || w.includes(c)) return written;
  return `${written}\n\n${content}`;
}

// --- native tools ------------------------------------------------------------------

// Whether the caller's tools go to Claude as real tools (served over MCP, see
// claude-run.mjs) rather than described in the system prompt. Real tools can't
// be forced, limited to one call, or combined with a reply schema, so those
// requests, Gemini, and Codex keep the description.
export function nativeTools({ tools, toolChoice, replySchema, gemini, codex }) {
  return NATIVE_TOOLS && !gemini && !codex && tools.length > 0 && toolChoice.mode === "auto" && toolChoice.parallel !== false && !replySchema;
}

// The tool results a request ends with ([{ id, parts, is_error }]), when its
// last message holds nothing else: the continuation of a run paused on them.
export function toolResultsAtEnd(turns) {
  const last = turns.at(-1);
  if (last?.role !== "user" || !last.parts.length || !last.parts.every((p) => p.type === "tool_result")) return null;
  return last.parts.map((p) => ({ id: p.id, parts: p.parts, is_error: p.is_error }));
}
