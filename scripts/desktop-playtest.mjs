import { spawnSync } from "node:child_process";
import { constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = fileURLToPath(new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url));
const config = fileURLToPath(new URL("../src-tauri/playtest.conf.json", import.meta.url));
const target = join(root, "src-tauri", "target");
const port = process.env.NOVATABLE_PLAYTEST_PORT || "4750";
if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) {
  console.error("NOVATABLE_PLAYTEST_PORT must be a port between 1 and 65535.");
  process.exit(1);
}
const result = spawnSync(process.execPath, [cli, "build", "--ci", "--bundles", "nsis", "--config", config], {
  cwd: root,
  env: { ...process.env, CARGO_TARGET_DIR: target, VITE_API_URL: `http://127.0.0.1:${port}/api` }, stdio: "inherit"
});
if (result.error) console.error(result.error.message);
if (result.status !== 0) process.exit(result.status ?? 1);

// Windows locks the running EXE, so never launch the mutable build output.
const artifacts = join(root, ".playtest-desktop");
mkdirSync(artifacts, { recursive: true });
const portable = join(mkdtempSync(join(artifacts, "NovaTable-")), "NovaTable Playtest.exe");
const { mainBinaryName } = JSON.parse(readFileSync(config, "utf8"));
copyFileSync(join(target, "release", `${mainBinaryName}.exe`), portable, constants.COPYFILE_EXCL);
console.log(`Portable playtest: ${portable}`);
