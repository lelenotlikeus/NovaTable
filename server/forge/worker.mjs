import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const forgeJar = "forge-gui-desktop-2.0.16-jar-with-dependencies.jar";
const source = fileURLToPath(new URL("./NovaForge.java", import.meta.url));
export const forgeReplayRevision = createHash("sha256").update(forgeJar).update(readFileSync(source)).digest("hex");

export function forgeCheckpoint(event) {
  if (!/^[0-9a-f]{64}$/.test(event.replayDigest ?? "") || !Number.isSafeInteger(event.prompt) || !Array.isArray(event.choices)) {
    throw new Error("Forge did not provide a seeded checkpoint.");
  }
  const canonical = JSON.stringify(event, (_key, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value);
  return createHash("sha256").update(canonical).digest("hex");
}

export function replayForge(setup, journal, onEvent, options) {
  if (!/^[0-9a-f]{64}$/i.test(setup.replaySeed ?? "") || !Array.isArray(journal) || !journal.length || journal.some((entry, index) =>
    !entry || entry.prompt !== index + 1 || !/^[0-9a-f]{64}$/.test(entry.fingerprint ?? "") ||
    (entry.action === undefined ? index !== journal.length - 1 : typeof entry.action !== "string" || !/^[a-zA-Z0-9:]{1,48}$/.test(entry.action)))) {
    throw new Error("Invalid Forge replay journal.");
  }
  let index = 0;
  let restoring = true;
  function mismatch() {
    worker.close();
    onEvent({ type: "error", message: "Forge could not verify the saved match. No result was recorded." });
  }
  const worker = startForge(setup, (event) => {
    if (!restoring) { onEvent(event); return; }
    if (event.type === "reject") { mismatch(); return; }
    const expected = journal[index];
    if (expected) {
      let fingerprint;
      try { fingerprint = forgeCheckpoint(event); } catch { /* A terminal event cannot satisfy a pending checkpoint. */ }
      if (event.prompt !== expected.prompt || fingerprint !== expected.fingerprint) { mismatch(); return; }
    }
    if (expected?.action !== undefined) {
      const legalAmount = Number.isSafeInteger(event.amountMax) && /^amount:[1-9][0-9]*$/.test(expected.action)
        && Number(expected.action.slice(7)) <= event.amountMax;
      if (expected.action === "suggest" || !event.choices.includes(expected.action) && !legalAmount
          || !worker.decide(event.prompt, expected.action)) { mismatch(); return; }
      index++;
      return;
    }
    restoring = false;
    onEvent(event);
  }, options);
  return { decide: (...args) => !restoring && worker.decide(...args), close: () => worker.close() };
}

export function probeForge() {
  return new Promise((resolveReady, reject) => {
    const seats = ["probe-one", "probe-two"].map((id) => ({ id, controlled: true, deck: [{ name: "Island", count: 40 }] }));
    const worker = startForge({ format: "cube", seats }, (event) => {
      worker.close();
      if (event.type === "startChoice") resolveReady();
      else reject(new Error(event.message || `Forge returned ${event.type} instead of a starting decision.`));
    }, { timeoutMs: 60_000 });
  });
}

export function startForge(setup, onEvent, { home = process.env.NOVATABLE_FORGE_HOME, java = process.env.NOVATABLE_FORGE_JAVA || "java", timeoutMs = 90_000, idleMs = timeoutMs } = {}) {
  if (!home || !existsSync(join(home, forgeJar)) || !existsSync(join(home, "res", "cardsfolder"))) throw new Error("Set NOVATABLE_FORGE_HOME to the extracted Forge 2.0.16 distribution.");
  const profile = mkdtempSync(join(tmpdir(), "novatable-forge-"));
  const child = spawn(java, ["-Xmx1024m", "-Djava.awt.headless=true", "-Dfile.encoding=UTF-8", `-Duser.home=${profile}`, "--class-path", resolve(home, forgeJar), source], {
    cwd: resolve(home), windowsHide: true, env: { ...process.env, APPDATA: profile, LOCALAPPDATA: profile }, stdio: ["pipe", "pipe", "pipe"]
  });
  let ended = false;
  let diagnostics = "";
  const finish = (event) => { if (!ended) { ended = true; clearTimeout(timeout); onEvent(event); } };
  let timeout;
  function armTimeout(ms) {
    clearTimeout(timeout);
    timeout = setTimeout(() => { finish({ type: "error", message: "Forge worker timed out." }); child.kill(); }, ms);
    timeout.unref();
  }
  armTimeout(timeoutMs);
  child.stderr.setEncoding("utf8").on("data", (chunk) => { diagnostics = (diagnostics + chunk).slice(-3000); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (ended) return;
    let event;
    try { event = JSON.parse(line); }
    catch { finish({ type: "error", message: "Forge returned an invalid event." }); child.kill(); return; }
    if (event.type === "finished" || event.type === "error") finish(event);
    else { armTimeout(idleMs); onEvent(event); }
  });
  child.stdin.on("error", () => { /* The close event reports a crashed worker. */ });
  child.on("error", (err) => finish({ type: "error", message: err.message }));
  child.on("close", (code) => {
    lines.close();
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* Temp profile may still be locked on Windows. */ }
    finish({ type: "error", message: `Forge exited (${code}) without an outcome. ${diagnostics}` });
  });
  child.stdin.write(JSON.stringify(setup) + "\n");
  return {
    decide(prompt, action) {
      if (ended || !Number.isSafeInteger(prompt) || prompt < 1 || typeof action !== "string" || !/^[a-zA-Z0-9:]{1,48}$/.test(action)) return false;
      armTimeout(timeoutMs);
      child.stdin.write(JSON.stringify({ prompt, action }) + "\n"); return true;
    },
    close() { ended = true; clearTimeout(timeout); child.kill(); }
  };
}
