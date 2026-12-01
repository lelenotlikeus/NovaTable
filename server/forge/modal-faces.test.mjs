import assert from "node:assert/strict";
import { startForge } from "./worker.mjs";

const front = "Sink into Stupor";
const back = "Soporific Springs";
const seats = [["pilot", front], ["opponent", "Memnite"]].map(([id, name]) => ({
  id, controlled: true, deck: [{ name, count: 40 }]
}));
const chosen = [];
let prompts = 0, casts = false, targetId;
await new Promise((resolve, reject) => {
  const worker = startForge({ format: "cube", seats }, (event) => {
    try {
      const { type, seat, prompt, choices, instruction, players, hands, labels, stack } = event;
      if (type === "error") throw new Error(event.message);
      assert.ok(++prompts < 280, `Forge did not resolve the two faces at ${type} / ${event.phase} / turn ${event.turn}`);
      const decide = (action) => {
        assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`);
        worker.decide(prompt, action);
      };
      if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
      if (type === "openingHand") return decide("keep");
      if (type === "attackers" || type === "blockers") return decide("confirmCombat");
      if (type === "effect" && instruction.startsWith("Discard down to")) {
        return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
      }
      const pilot = players.find((player) => player.id === "pilot");
      const opponent = players.find((player) => player.id === "opponent");
      const lands = pilot.battlefield.filter((card) => card.name === back);
      if (type === "effect") {
        assert.equal(seat, "pilot");
        assert.match(instruction, /Soporific Springs/);
        assert.match(labels.confirmPayment, /3 life/i);
        const pay = chosen.length === 1;
        chosen.push(pay);
        return decide(pay ? "confirmPayment" : "declinePayment");
      }
      if (type === "target") {
        assert.match(instruction, /Sink into Stupor/);
        return decide(`target:c:${targetId}`);
      }
      assert.equal(type, "priority");
      if (lands.length && !stack.length) {
        assert.ok(chosen.length >= lands.length, "Each back-face land must ask its pilot whether to pay life");
        if (lands.length === 1 && event.phase === "MAIN1" && event.turn === 1) assert.equal(lands[0].tapped, true);
        if (lands.length === 2 && event.phase === "MAIN1" && event.turn === 3) {
          assert.equal(lands[1].tapped, false);
          assert.equal(pilot.life, 17);
        }
      }
      if (casts && !stack.length && opponent.battlefield.every(({ id }) => id !== targetId)) {
        assert.ok(hands.opponent.some(({ id, name }) => id === targetId && name === "Memnite"));
        assert.ok(pilot.graveyard.some(({ name }) => name === front));
        worker.close();
        return resolve();
      }
      if (stack.length) return decide("pass");
      if (seat === "opponent") {
        if (targetId != null) return decide("pass");
        const creature = opponent.battlefield.find(({ name }) => name === "Memnite");
        if (creature) { targetId = creature.id; return decide("pass"); }
        return decide(choices.find((key) => key.startsWith("cast:")) || "pass");
      }
      const land = choices.find((key) => key.startsWith("land:"));
      if (land && lands.length < 3) {
        assert.equal(hands.pilot.find(({ id }) => `land:${id}` === land)?.name, front);
        assert.match(labels[land], /Soporific Springs/);
        return decide(land);
      }
      const spell = choices.find((key) => key.startsWith("cast:"));
      if (!casts && targetId != null && spell) { casts = true; return decide(spell); }
      decide("pass");
    } catch (error) { worker.close(); reject(error); }
  });
});
console.log("Forge duel: Sink into Stupor can be played as Soporific Springs with a real life choice, or cast as the front face.");

await new Promise((resolve, reject) => {
  let count = 0;
  const bothLands = [["pilot", "Riverglide Pathway"], ["opponent", "Forest"]].map(([id, name]) => ({
    id, controlled: true, deck: [{ name, count: 40 }]
  }));
  const worker = startForge({ format: "cube", seats: bothLands }, (event) => {
    try {
      if (event.type === "error") throw new Error(event.message);
      const { type, seat, prompt, choices, players, hands, labels } = event;
      assert.ok(++count <= 30);
      if (type === "startChoice") return worker.decide(prompt, seat === "pilot" ? "startPlay" : "startDraw");
      if (type === "openingHand") return worker.decide(prompt, "keep");
      assert.equal(type, "priority");
      const pilot = players.find((player) => player.id === "pilot");
      if (pilot.battlefield.some((permanent) => permanent.name === "Lavaglide Pathway")) {
        worker.close();
        return resolve();
      }
      if (seat !== "pilot" || !choices.some((action) => action.startsWith("land:"))) return worker.decide(prompt, "pass");
      const id = hands.pilot[0].id;
      const landFaces = choices.filter((action) => action === `land:${id}` || action.startsWith(`land:${id}:`));
      assert.deepEqual(new Set(landFaces.map((action) => labels[action])), new Set(["Play land (Riverglide Pathway)", "Play land (Lavaglide Pathway)"]));
      return worker.decide(prompt, landFaces.find((action) => labels[action].includes("Lavaglide")));
    } catch (error) { worker.close(); reject(error); }
  });
});
console.log("Forge duel: both Pathway lands are offered and the selected reverse face enters the battlefield.");
