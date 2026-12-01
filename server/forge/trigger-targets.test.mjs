import assert from "node:assert/strict";
import { startForge } from "./worker.mjs";

const fury = "Fury", small = "Memnite", large = "Walking Bulwark";
const seats = [
  { id: "red", controlled: true, deck: [{ name: "Mountain", count: 24 }, { name: fury, count: 16 }] },
  { id: "defender", controlled: true, deck: [{ name: "Wastes", count: 14 }, { name: small, count: 13 }, { name: large, count: 13 }] }
];

await new Promise((resolve, reject) => {
  let prompts = 0, castCount = 0, backed = false, divided = false, sawAllocations = false, firstResolved = false, noTargets = false;
  const worker = startForge({ format: "cube", seats, replaySeed: "70".repeat(32) }, (event) => {
    try {
      if (event.type === "error") throw new Error(event.message);
      const { type, prompt, seat, activeSeat, phase, turn, players: [red, defender], stack, choices, labels, selection, instruction, amountMax } = event;
      assert.ok(++prompts <= 450, `${type} / ${phase} / turn ${turn}: ${instruction}; cast ${castCount}; divided ${divided}; zero ${noTargets}`);
      const decide = (action) => {
        assert.ok(choices.includes(action) || /^amount:\d+$/.test(action) && Number(action.slice(7)) <= amountMax, `${type} · ${instruction}: ${action}`);
        assert.ok(worker.decide(prompt, action));
      };
      if (type === "startChoice") return decide(seat === "red" ? "startPlay" : "startDraw");
      if (type === "openingHand") return decide("keep");
      if (type === "attackers" || type === "blockers") return decide("confirmCombat");
      if (type === "target" || type === "effect" && instruction.startsWith("Assign damage")) {
        assert.equal(seat, "red");
        assert.ok(!stack.some((item) => item.source === fury), "Choices are made before the trigger is on the stack");
        assert.ok(!choices.includes("cancel") && !choices.includes("pass"), "An obligatory trigger cannot be cancelled or passed");
        if (type === "effect") {
          assert.match(instruction, /Memnite/);
          assert.equal(amountMax, 3, "The other target must be assigned at least one point");
          if (!backed) { backed = true; return decide("backToTargets"); }
          divided = true;
          return decide("amount:1");
        }
        assert.match(instruction, /Fury.*4 to divide/);
        if (castCount === 2) {
          assert.deepEqual(selection, []);
          assert.equal(labels.confirmTargets, "Choose no targets");
          noTargets = true;
          return decide("confirmTargets");
        }
        if (selection.length === 2) return decide("confirmTargets");
        const victim = defender.battlefield.find(({ name }) => name === (selection.length ? large : small));
        return decide(`target:c:${victim.id}`);
      }
      if (type === "effect" && instruction.startsWith("Discard down to")) {
        return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
      }
      assert.equal(type, "priority");
      if (divided && !firstResolved) {
        const item = stack.find((item) => item.source === fury);
        if (item) {
          assert.match(item.description, /Memnite.*\(1 damage\)/);
          assert.match(item.description, /Walking Bulwark.*\(3 damage\)/);
          sawAllocations = true;
        } else {
          assert.ok(sawAllocations);
          assert.deepEqual(defender.graveyard.map(({ name }) => name).sort(), [small, large]);
          firstResolved = true;
        }
      }
      if (noTargets && !stack.length) {
        assert.equal(red.battlefield.filter(({ name }) => name === fury).length, 2, "Choosing zero targets preserves both creatures");
        worker.close(); return resolve();
      }
      if (phase !== "MAIN1" || activeSeat !== seat || stack.length) return decide("pass");
      const land = choices.find((key) => key.startsWith("land:"));
      if (land) return decide(land);
      const cast = (name) => choices.find((key) => event.hands[seat].some((card) => card.name === name && key.startsWith(`cast:${card.id}:`)));
      if (seat === "defender" && castCount === 0) {
        for (const name of [small, large]) if (!defender.battlefield.some((card) => card.name === name) && cast(name)) return decide(cast(name));
      }
      if (seat === "red" && red.battlefield.filter((card) => card.name === "Mountain" && !card.tapped).length >= 5
          && cast(fury) && (castCount === 0 && defender.battlefield.length >= 2 || castCount === 1 && firstResolved)) {
        castCount++;
        return decide(cast(fury));
      }
      return decide("pass");
    } catch (error) { worker.close(); reject(error); }
  });
});
console.log("Forge triggered targets: Fury announces a public 1/3 split, deals real damage to both targets and also accepts zero targets.");
