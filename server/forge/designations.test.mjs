import assert from "node:assert/strict";
import { startForge } from "./worker.mjs";

const decks = [{ Plains: 22, "Palace Sentinels": 9, "Trailblazer's Torch": 9 }, { Mountain: 22, "Raging Goblin": 18 }];
await new Promise((resolve, reject) => {
  let ready = false, attacked = false, prompts = 0;
  const worker = startForge({ format: "cube", replaySeed: "94".repeat(32),
    seats: decks.map((cards, index) => ({ id: index ? "rival" : "pilot", controlled: true,
      deck: Object.entries(cards).map(([name, count]) => ({ name, count })) })) }, (state) => {
    try {
      const { type, seat, phase, activeSeat, choices = [], stack = [], instruction = "" } = state;
      assert.ok(++prompts < 450 && !["error", "finished", "reject"].includes(type), state.message ?? `No transfer at ${type} / ${phase} / ${state.turn}`);
      const [pilot, rival] = state.players;
      assert.ok(state.players.filter((p) => p.monarch).length <= 1);
      assert.ok(state.players.filter((p) => p.initiative).length <= 1);
      const decide = (action) => {
        assert.ok(choices.includes(action), `${instruction} · ${action} is not in ${choices.join(", ")}`);
        assert.ok(worker.decide(state.prompt, action));
      };
      if (pilot.monarch && pilot.initiative && pilot.dungeon) ready = true;
      if (ready && attacked && rival.monarch && rival.initiative && rival.dungeon?.room) {
        assert.ok(!pilot.monarch && !pilot.initiative);
        assert.match(rival.dungeon.name, /Undercity/);
        assert.match(rival.dungeon.room, /Secret Entrance/i);
        assert.ok(pilot.dungeon?.room, "The original holder keeps their own dungeon progress");
        worker.close(); return resolve();
      }
      if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
      if (type === "openingHand") return decide("keep");
      if (type === "blockers") return decide("confirmCombat");
      if (type === "attackers") {
        const attack = choices.find((key) => key.startsWith("attack:") && key.endsWith(`p:${pilot.forgeId}`));
        if (ready && seat === "rival" && attack && !attacked) { attacked = true; return decide(attack); }
        return decide("confirmCombat");
      }
      if (type === "effect") {
        return decide(choices.find((key) => ["confirmOrder", "confirmSelection", "declineTrigger"].includes(key)) ?? choices[0]);
      }
      if (type === "target") return decide(choices.find((key) => key.startsWith("target:")));
      assert.equal(type, "priority");
      if (phase !== "MAIN1" || activeSeat !== seat || stack.length) return decide("pass");
      const land = choices.find((key) => key.startsWith("land:"));
      if (land) return decide(land);
      const names = seat === "rival" ? ["Raging Goblin"] : ["Palace Sentinels", "Trailblazer's Torch"];
      const owner = seat === "pilot" ? pilot : rival;
      for (const name of names) {
        if (owner.battlefield.some((card) => card.name === name)) continue;
        const cast = choices.find((key) => state.hands[seat].some((card) => card.name === name && key.startsWith(`cast:${card.id}:`)));
        if (cast) return decide(cast);
      }
      decide("pass");
    } catch (error) { worker.close(); reject(error); }
  });
});
console.log("Forge confirms both designation transfers on combat damage, with separate dungeon progress.");
