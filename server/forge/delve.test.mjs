import assert from "node:assert/strict";
import { createForgeSessions } from "./sessions.mjs";
import { startForge } from "./worker.mjs";

const gameId = "delve";
const cruise = "Treasure Cruise";
const scour = "Thought Scour";
await new Promise((resolve, reject) => {
  let prompts = 0, scours = 0, attempts = 0, cancelled = false, undid = false, before;
  const selected = [], recent = [];
  const sessions = createForgeSessions({ launch: (setup, emit) => {
    const worker = startForge({ ...setup, replaySeed: "94".repeat(32) }, (event) => {
      try {
        if (event.type === "error") throw new Error(event.message);
        emit(event);
        const { type, phase, turn, seat, prompt } = event;
        const current = sessions.read(gameId, seat);
        const { players: [pilot], hand, choices, stack, instruction } = current;
        assert.ok(++prompts <= 500, `${type} / ${phase} / turn ${turn} / ${instruction}; ${scours} scours; ${attempts} casts\n${recent.join("\n")}`);
        const decide = (action) => {
          assert.ok(choices.includes(action), `${type} · ${instruction}: ${action}`);
          sessions.decide(gameId, seat, { prompt, action });
        };
        if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
        if (type === "openingHand") return decide("keep");
        if (type === "attackers" || type === "blockers") return decide("confirmCombat");
        if (type === "target") return decide(`target:p:${pilot.forgeId}`);
        if (type === "effect" && instruction.startsWith("Discard down to")) {
          return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
        }
        const board = () => [pilot.battlefield, pilot.graveyard, pilot.exile, pilot.libraryCount, hand, stack];
        if (type === "effect") {
          assert.equal(seat, "pilot");
          assert.ok(instruction.startsWith("Delve · Treasure Cruise ·"));
          assert.ok(instruction.endsWith(`(4–${Math.min(7, before[1].length)})`));
          assert.deepEqual(board(), before, "Picking and undoing must not spend cards or mana or reveal the cast on the stack");
          const opponent = sessions.read(gameId, "opponent");
          assert.deepEqual(opponent.choices, []);
          assert.deepEqual(opponent.selection, []);
          assert.equal(opponent.instruction, "");
          assert.equal(choices.includes("confirmSelection"), (current.selection?.length ?? 0) >= 4);
          const picks = choices.filter((key) => key.startsWith("choose:"));
          if (attempts === 1) {
            if (!current.selection?.length) return decide(picks[0]);
            cancelled = true; return decide("cancel");
          }
          if (!undid && selected.length === 1) {
            selected.pop(); undid = true; return decide("undoChoice");
          }
          if (selected.length === 5) return decide("confirmSelection");
          const choice = picks.find((key) => current.labels[key] !== scour) || picks[0];
          selected.push(Number(choice.split(":")[1]));
          return decide(choice);
        }
        assert.equal(type, "priority");
        if (attempts === 2 && selected.length === 5) {
          assert.deepEqual(pilot.exile.map((card) => card.id).sort((a, b) => a - b), [...selected].sort((a, b) => a - b));
          assert.equal(pilot.battlefield.filter((card) => !card.tapped).length, 1, "Five exiles save one of the four Islands");
          assert.ok(pilot.graveyard.some(({ name }) => name === scour), "The chosen cards preserve a Thought Scour");
          if (!stack.length && pilot.graveyard.some(({ name }) => name === cruise)) {
            assert.equal(pilot.libraryCount, before[3] - 3);
            assert.ok(cancelled && undid);
            worker.close(); return resolve();
          }
          return decide("pass");
        }
        if (seat !== "pilot" || current.activeSeat !== seat || phase !== "MAIN1" || stack.length) return decide("pass");
        const cast = (name) => choices.find((key) => hand.some((card) => card.name === name && key.startsWith(`cast:${card.id}:`)));
        recent.push(`${turn}: ${pilot.battlefield.filter((card) => !card.tapped).length} untapped, ${pilot.graveyard.length} in graveyard, ${hand.filter(({ name }) => name === cruise).length} Cruise in hand, ${Boolean(cast(cruise))} castable`);
        if (recent.length > 12) recent.shift();
        const land = choices.find((key) => key.startsWith("land:"));
        if (land && pilot.battlefield.length < 4) return decide(land);
        if (scours < 2 && cast(scour)) { scours++; return decide(cast(scour)); }
        if (scours === 2 && pilot.graveyard.length >= 6 && pilot.battlefield.filter((card) => !card.tapped).length === 4 && cast(cruise)) {
          if (cancelled) assert.deepEqual(board(), before, "Cancellation must restore the exact table and the Cruise remains castable");
          before = board(); attempts++; return decide(cast(cruise));
        }
        return decide("pass");
      } catch (error) { worker.close(); reject(error); }
    });
    return worker;
  } });
  sessions.start({ id: gameId, format: "Vintage Cube", players: [
    { userId: "pilot", cards: [{ name: "Island", quantity: 18 }, { name: scour, quantity: 16 }, { name: cruise, quantity: 6 }] },
    { userId: "opponent", cards: [{ name: "Swamp", quantity: 40 }] }
  ] });
});
console.log("Forge Delve: cancel and undo spend nothing, the chosen five cards are exiled, the remaining mana is paid and Treasure Cruise draws three.");
