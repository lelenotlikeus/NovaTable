import assert from "node:assert/strict";
import { startForge } from "./worker.mjs";

const deck = (cards) => Object.entries(cards).map(([name, count]) => ({ name, count }));
function duel(first, second, play) {
  const seats = [first, second].map((cards, i) => ({ id: i ? "other" : "pilot", controlled: true, deck: deck(cards) }));
  return new Promise((resolve, reject) => {
    let prompts = 0;
    const worker = startForge({ format: "cube", seats, replaySeed: "37".repeat(32) }, (state) => {
      try {
        if (state.type === "error") throw new Error(state.message);
        const { type, seat, choices, phase, turn, instruction } = state;
        assert.ok(++prompts <= 480, `${type} · ${phase} · turn ${turn} · ${instruction}`);
        const decide = (action) => {
          assert.ok(choices.includes(action), `${type} · ${instruction}: ${action}`);
          assert.ok(worker.decide(state.prompt, action));
        };
        if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
        if (type === "openingHand") return decide("keep");
        if (type === "attackers" || type === "blockers") return decide("confirmCombat");
        if (type === "effect" && instruction.startsWith("Discard down to")) {
          return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
        }
        const cast = (name) => choices.find((key) => state.hands[seat].some((card) => card.name === name && key.startsWith(`cast:${card.id}:`)));
        const land = choices.find((key) => key.startsWith("land:"));
        const next = play(state, cast, land);
        if (next === true) { worker.close(); return resolve(); }
        return decide(next || "pass");
      } catch (error) { worker.close(); reject(error); }
    });
  });
}

const titan = "Ulamog, the Ceaseless Hunger";
let chosen, triggerFirst = false;
await duel({ "Ancient Tomb": 28, [titan]: 12 }, { Wastes: 20, Memnite: 20 },
  ({ type, seat, players: [pilot, other], choices, selection, stack, phase, activeSeat, instruction }, cast, land) => {
    if (type === "target") {
      assert.equal(seat, "pilot");
      assert.match(instruction, /Ulamog.*\(2–2\)/);
      assert.equal(choices.includes("confirmTargets"), selection.length === 2);
      assert.ok(!choices.includes("cancel"));
      if (selection.length === 2) return "confirmTargets";
      chosen ??= other.battlefield.slice(0, 2).map(({ id }) => id);
      return `target:c:${chosen[selection.length]}`;
    }
    assert.equal(type, "priority");
    if (chosen && stack.length === 2) {
      assert.ok(stack.every((item) => item.source === titan));
      assert.match(stack[0].description, /exile two target permanents/i);
      triggerFirst = true;
    }
    if (chosen && !stack.length && pilot.battlefield.some(({ name }) => name === titan)) {
      assert.ok(triggerFirst);
      assert.deepEqual(other.exile.map(({ id }) => id).sort(), [...chosen].sort());
      return true;
    }
    if (phase !== "MAIN1" || activeSeat !== seat || stack.length) return;
    if (seat === "other" && other.battlefield.length < 2) return land || cast("Memnite");
    if (seat === "pilot") return other.battlefield.length >= 2 && !chosen && cast(titan) || land;
  });
console.log("Forge mandatory pair: Ulamog requires two targets, the cast trigger appears above Ulamog and exiles exactly those permanents.");

const helix = "Spellweaver Helix", strike = "Strike It Rich";
let emptyPairSkipped = false, gotTargets = false, confirmed = false;
await duel({ Mountain: 22, [helix]: 8, [strike]: 10 }, { Mountain: 24, [strike]: 16 },
  ({ type, seat, players: [pilot, other], choices, selection, stack, phase, activeSeat, instruction }, cast, land) => {
    const from = (player) => player.graveyard.filter(({ name }) => name === strike);
    const own = from(pilot), their = from(other);
    if (type === "target") {
      assert.match(instruction, /Spellweaver Helix.*single graveyard/);
      assert.ok(emptyPairSkipped && their.length === 1 && own.length === 2);
      const eligible = choices.filter((key) => key.startsWith("target:c:"));
      assert.ok(!eligible.includes(`target:c:${their[0].id}`), "A singleton in another graveyard cannot begin or complete a legal pair");
      assert.equal(eligible.length, 2 - selection.length);
      assert.equal(choices.includes("confirmTargets"), selection.length === 2);
      if (selection.length === 2) { gotTargets = true; return "confirmTargets"; }
      return eligible[0];
    }
    if (type === "effect" && choices.includes("confirmTrigger")) {
      assert.ok(gotTargets);
      confirmed = true;
      return "confirmTrigger";
    }
    assert.equal(type, "priority");
    if (confirmed && !stack.length) {
      assert.equal(own.length, 0);
      assert.equal(their.length, 1);
      assert.equal(pilot.exile.filter(({ name }) => name === strike).length, 2);
      return true;
    }
    if (phase !== "MAIN1" || activeSeat !== seat || stack.length) return;
    if (land) return land;
    if (seat === "other") return their.length < 1 && cast(strike);
    const artifacts = pilot.battlefield.filter(({ name }) => name === helix).length;
    if (own.length === 0 || artifacts === 1 && own.length === 1) {
      if (artifacts === 1) emptyPairSkipped = true;
      return cast(strike);
    }
    if (artifacts < 2 && their.length === 1) return cast(helix);
  });
console.log("Forge constrained pair: Spellweaver Helix skips when no pair exists, excludes a singleton in another graveyard, then exiles the chosen pair.");
