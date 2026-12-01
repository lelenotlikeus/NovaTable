import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

const root = resolve(tmpdir());
const data = mkdtempSync(join(root, "novatable-readiness-"));
const server = spawn(process.execPath, ["server/server.mjs"], {
  cwd: new URL("../..", import.meta.url), stdio: ["ignore", "pipe", "pipe"], signal: AbortSignal.timeout(12_000),
  env: { ...process.env, HOST: "127.0.0.1", PORT: "0", NOVATABLE_DATA: data,
    NOVATABLE_FORGE_PREVIEW: "1", NOVATABLE_FORGE_HOME: join(data, "missing-forge") }
});
const exit = once(server, "close");
let diagnostics = "";
server.stderr.setEncoding("utf8").on("data", (chunk) => { diagnostics += chunk; });
try {
  const log = createInterface({ input: server.stdout });
  let port;
  for await (const line of log) {
    port = /^NovaTable listening on (\d+)$/.exec(line)?.[1];
    if (port) break;
  }
  assert.ok(port, diagnostics);
  const api = `http://127.0.0.1:${port}/api`;
  assert.deepEqual(await (await fetch(`${api}/health`)).json(), { status: "ok", forge: false });
  assert.match(diagnostics, /Forge startup check failed/);
  const register = await fetch(`${api}/register`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "probe", email: "probe@example.com", password: "playtest123", displayName: "Probe" }) });
  assert.equal(register.status, 201);
  const { token } = await register.json();
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
  const draft = await fetch(`${api}/cubes`, { method: "POST", headers, body: JSON.stringify({ name: "Cube", size: 2 }) });
  assert.equal(draft.status, 503);
  assert.match((await draft.json()).error, /Forge is unavailable/);
  const lobby = await fetch(`${api}/lobbies`, { method: "POST", headers,
    body: JSON.stringify({ name: "Manual", format: "Commander", maxPlayers: 4, startingLife: 40, engine: "tabletop" }) });
  assert.equal(lobby.status, 201);
  console.log("Forge readiness: invalid installation disables Forge, prevents silent Cube fallback and leaves tabletop available.");
} finally {
  server.kill();
  try { await exit; } finally {
    if (dirname(data) === root) rmSync(data, { recursive: true, force: true });
  }
}
