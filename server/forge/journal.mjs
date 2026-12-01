import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function forgeJournals(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  function path(id) {
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new Error("Invalid Forge table ID.");
    return join(directory, `${id}.json`);
  }
  return {
    has: (id) => existsSync(path(id)),
    load: (id) => JSON.parse(readFileSync(path(id), "utf8")),
    save(id, journal) {
      const file = path(id), temporary = `${file}.tmp`;
      writeFileSync(temporary, JSON.stringify(journal), { mode: 0o600, flush: true });
      renameSync(temporary, file);
    },
    discard: (id) => rmSync(path(id), { force: true })
  };
}
