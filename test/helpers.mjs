// Starts the server against test/fake-claude.mjs and test/fake-agy.mjs, so tests run offline.
import { before, after } from "node:test";
import { spawn } from "node:child_process";
import { chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const FAKE_AGY = fileURLToPath(new URL("./fake-agy.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fake-codex.mjs", import.meta.url));
const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));
export const KEY = "test-key";

export function useServer(port, env = {}) {
  let server;
  before(async () => { server = await startServer(port, env); });
  after(() => server.stop());
  return { base: `http://127.0.0.1:${port}`, post: (...args) => server.post(...args) };
}

// Starts a server now (for tests that need one with different settings);
// call stop() when done.
export async function startServer(port, env = {}) {
  const base = `http://127.0.0.1:${port}`;
  chmodSync(FAKE, 0o755);
  chmodSync(FAKE_AGY, 0o755);
  chmodSync(FAKE_CODEX, 0o755);
  const server = spawn(process.execPath, [SERVER], {
    cwd: tmpdir(), // so a developer's own .env isn't picked up
    env: { ...process.env, PORT: String(port), API_KEY: KEY, CLAUDE_CLI: FAKE, AGY_CLI: FAKE_AGY, CODEX_CLI: FAKE_CODEX, DEFAULT_MODEL: "sonnet", TIMEOUT_SECONDS: "2", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on("data", (d) => d.toString().includes("listening") && resolve());
    server.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
  const post = (path, body, headers = {}) =>
    fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}`, ...headers },
      body: JSON.stringify(body),
    });
  return { base, post, stop: () => server.kill() };
}

// Starts a server just to read what it prints at startup, then stops it.
export async function startupMessage(port, env = {}) {
  chmodSync(FAKE, 0o755);
  chmodSync(FAKE_AGY, 0o755);
  chmodSync(FAKE_CODEX, 0o755);
  const server = spawn(process.execPath, [SERVER], {
    cwd: tmpdir(),
    env: { ...process.env, PORT: String(port), CLAUDE_CLI: FAKE, AGY_CLI: FAKE_AGY, CODEX_CLI: FAKE_CODEX, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  await new Promise((resolve) => {
    const read = (d) => {
      output += d;
      if (output.includes("concurrency=")) resolve();
    };
    server.stdout.on("data", read);
    server.stderr.on("data", read);
    server.on("exit", resolve);
  });
  server.kill();
  return output;
}

// Splits a server-sent-events body into [{ event, data }].
export function parseSSE(raw) {
  return raw
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return { event, data: data === "[DONE]" ? data : JSON.parse(data) };
    });
}

export const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
