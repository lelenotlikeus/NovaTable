import assert from "node:assert/strict";
import { startForge } from "./worker.mjs";

const freeze = "Brain Freeze";
const petal = "Lotus Petal";
const seats = [
  { id: "pilot", controlled: true, deck: [["Island", 19], [petal, 13], [freeze, 8]].map(([name, count]) => ({ name, count })) },
  { id: "other", controlled: true, deck: [{ name: "Forest", count: 40 }] }
];
let prompts = 0, landsPlayed = 0, petals = 0, copies = 0, casting = false, chosenTarget = false, resolved = false, startingLibraries;
await new Promise((resolve, reject) => {
  const worker = startForge({ format: "cube", seats }, (event) => {
    try {
      if (event.type === "error") throw new Error(event.message);
      const { type, seat, prompt, choices, instruction, players, hands, stack } = event;
      assert.ok(++prompts <= 470, `Forge did not finish the storm spell at ${type} / ${event.phase} / turn ${event.turn}`);
      if (type === "finished") {
        assert.ok(resolved);
        assert.equal(event.winner, "pilot");
        assert.deepEqual(event.plays, { pilot: landsPlayed + 3 }, "Only the two artifacts and the original spell count as casts");
        worker.close();
        return resolve();
      }
      const decide = (action) => {
        assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`);
        worker.decide(prompt, action);
      };
      if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
      if (type === "openingHand") return decide("keep");
      if (type === "attackers" || type === "blockers") return decide("confirmCombat");
      if (type === "effect" && instruction.startsWith("Discard down to")) {
        const discard = choices.find((key) => hands[seat].filter((card) => card.name === event.labels[key]).length > 2)
          ?? choices.find((key) => key.startsWith("choose:"));
        return decide(choices.includes("confirmSelection") ? "confirmSelection" : discard);
      }
      const pilot = players.find((player) => player.id === "pilot");
      const other = players.find((player) => player.id === "other");
      if (type === "target") {
        assert.equal(seat, "pilot");
        if (!chosenTarget) { chosenTarget = true; return decide(`target:p:${other.forgeId}`); }
        assert.match(instruction, /copy of Brain Freeze/);
        assert.deepEqual(event.selection, ["Original target: other"]);
        assert.deepEqual(choices, [`target:p:${pilot.forgeId}`, "keepTargets"]);
        return decide(++copies === 1 ? `target:p:${pilot.forgeId}` : "keepTargets");
      }
      assert.equal(type, "priority");
      if (!resolved && casting && chosenTarget && !stack.length) {
        assert.equal(copies, 2);
        assert.deepEqual([pilot.libraryCount, other.libraryCount], [startingLibraries[0] - 3, startingLibraries[1] - 6]);
        resolved = true;
      }
      if (resolved) return decide(seat === "other" ? "concede" : "pass");
      if (seat !== "pilot" || stack.length) return decide("pass");
      const cast = (name) => choices.find((key) => key.startsWith("cast:") && hands.pilot.some((card) =>
        card.name === name && key.startsWith(`cast:${card.id}:`)));
      const playLand = choices.find((key) => key.startsWith("land:"));
      if (!casting && event.activeSeat === "pilot" && event.phase === "MAIN1" && pilot.battlefield.filter((card) => card.name === "Island" && !card.tapped).length >= 2) {
        const spell = cast(freeze), zero = cast(petal);
        if (spell && zero && (petals === 1 || !petals && hands.pilot.filter(({ name }) => name === petal).length >= 2)) {
          petals++;
          return decide(zero);
        }
        if (petals === 2 && spell) {
          casting = true;
          startingLibraries = [pilot.libraryCount, other.libraryCount];
          return decide(spell);
        }
      }
      if (playLand) landsPlayed++;
      decide(playLand || "pass");
    } catch (error) { worker.close(); reject(error); }
  });
});
console.log("Forge duel: Brain Freeze copies accept a new target or keep the original, mill the selected players, and do not count as casts.");
