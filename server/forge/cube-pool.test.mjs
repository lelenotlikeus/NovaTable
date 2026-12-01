import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startForge } from "./worker.mjs";

const { cards } = JSON.parse(readFileSync(new URL("../../shared/vintage-cube.json", import.meta.url), "utf8"));
assert.ok(cards.length >= 360 && new Set(cards).size === cards.length, "The Cube needs a unique eight-seat pool.");
for (let start = 0; start < cards.length; start += 200) {
  const seats = [start, start + 100].map((offset, index) => {
    const deck = cards.slice(offset, offset + 100).map((name) => ({ name, count: 1 }));
    if (deck.length < 40) deck.push({ name: "Plains", count: 40 - deck.length });
    return { id: `seat-${index}`, deck, controlled: true };
  });
  await new Promise((resolve, reject) => {
    const worker = startForge({ format: "cube", seats }, (event) => {
      worker.close();
      if (event.type === "startChoice") resolve();
      else reject(new Error(`Forge could not open Cube pool batch ${start + 1}–${Math.min(start + 200, cards.length)}: ${event.message || event.type}`));
    });
  });
}
console.log(`Forge Cube pool: all ${cards.length} draft cards loaded through the real deck and match startup path.`);
