import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { forgeJar } from "../server/forge/worker.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const local = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "NovaTable") : null;
const forge = process.env.NOVATABLE_FORGE_HOME || (local && join(local, "forge-2.0.16"));
if (!forge || !existsSync(join(forge, forgeJar)) || !existsSync(join(forge, "res", "cardsfolder"))) {
  console.error("Forge 2.0.16 is missing. Set NOVATABLE_FORGE_HOME to the extracted Forge directory (see README).");
  process.exit(1);
}

const bundled = local && join(local, "jdk-21");
const java = process.env.NOVATABLE_FORGE_JAVA || (bundled && existsSync(bundled)
  ? readdirSync(bundled, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map((entry) => join(bundled, entry.name, "bin", "java.exe")).find(existsSync)
  : null) || "java";
const port = process.env.NOVATABLE_PLAYTEST_PORT || "4750";
if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) {
  console.error("NOVATABLE_PLAYTEST_PORT must be a port between 1 and 65535.");
  process.exit(1);
}
const web = join(root, ".playtest-web");
const npm = process.env.npm_execpath;
if (!npm) {
  console.error("Start this playtest with npm run playtest.");
  process.exit(1);
}
const build = spawnSync(process.execPath, [npm, "run", "build", "--", "--outDir", web], {
  cwd: root, env: { ...process.env, VITE_API_URL: "/api" }, stdio: "inherit"
});
if (build.status !== 0) process.exit(build.status ?? 1);

console.log(`After "NovaTable listening", open http://127.0.0.1:${port}/ (Ctrl+C stops the local playtest).`);
const server = spawn(process.execPath, ["server/server.mjs"], {
  cwd: root, stdio: "inherit",
  env: {
    ...process.env, HOST: "127.0.0.1", PORT: port, NOVATABLE_PUBLIC: web,
    NOVATABLE_DATA: join(root, ".playtest-data"), NOVATABLE_FORGE_PREVIEW: "1",
    NOVATABLE_FORGE_MAX_ACTIVE: process.env.NOVATABLE_FORGE_MAX_ACTIVE || (totalmem() >= 8 * 1024 ** 3 ? "4" : "1"),
    NOVATABLE_FORGE_HOME: forge, NOVATABLE_FORGE_JAVA: java
  }
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill());
server.on("error", (cause) => { console.error(cause.message); process.exitCode = 1; });
server.on("exit", (code) => { process.exitCode = code ?? 0; });
