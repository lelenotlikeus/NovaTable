import assert from "node:assert/strict";
import { createForgeSessions } from "./sessions.mjs";
import { startForge } from "./worker.mjs";

for (const [source, land, removal, color] of [
  ["Mother of Runes", "Mountain", "Lightning Bolt", "red"],
  ["Giver of Runes", "Wastes", "Spatial Contortion", "colorless"]
]) {
  await new Promise((resolve, reject) => {
    let startedRemoval = false, activated = false, chosen = false, protectedTurn;
    let prompts = 0, victim;
    const gameId = "protection";
    const sessions = createForgeSessions({ launch: (setup, emit) => {
      const worker = startForge({ ...setup, replaySeed: "68".repeat(32) }, (event) => {
        try {
          if (event.type === "error") throw new Error(event.message);
          emit(event);
          const { type, prompt, seat, phase, turn } = event;
          const current = sessions.read(gameId, seat);
          const other = sessions.read(gameId, seat === "a" ? "b" : "a");
          assert.ok(++prompts <= 350, `${source}: ${type} / ${phase} / turn ${turn} / ${current.instruction}; removal: ${startedRemoval}; ability: ${activated}`);
          const { players: [a, b], choices, labels, hand, stack, instruction } = current;
          const decide = (action) => {
            assert.ok(choices.includes(action), `${source} · ${type} · ${instruction}: ${action}`);
            sessions.decide(gameId, seat, { prompt, action });
          };
          if (type === "startChoice") return decide(seat === "a" ? "startPlay" : "startDraw");
          if (type === "openingHand") return decide("keep");
          if (type === "attackers" || type === "blockers") return decide("confirmCombat");
          if (type === "target") return decide(`target:c:${victim}`);
          if (type === "effect" && instruction.startsWith("Discard down to")) {
            return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
          }
          if (type === "effect") {
            assert.equal(instruction, `Choose protection · ${source}`);
            assert.equal(seat, "a");
            assert.equal(activated, true);
            assert.equal(choices.length, color === "colorless" ? 6 : 5);
            assert.equal(Object.values(labels).includes("Protection from colorless"), color === "colorless");
            assert.equal(other.instruction, "");
            assert.deepEqual(other.choices, []);
            assert.deepEqual(other.labels, {});
            assert.throws(() => sessions.decide(gameId, "b", { prompt, action: choices[0] }), /Wait/);
            chosen = true;
            protectedTurn = turn;
            return decide(choices.find((key) => labels[key] === `Protection from ${color}`));
          }
          assert.equal(type, "priority");
          if (chosen) {
            const protectedCard = a.battlefield.find((card) => card.id === victim);
            assert.ok(protectedCard, `Protection should have stopped ${removal}`);
            if (turn === protectedTurn) assert.deepEqual(protectedCard.protection, [color]);
            else {
              assert.equal(protectedCard.protection, undefined, "Temporary protection ends with the turn");
              assert.ok(b.graveyard.some((card) => card.name === removal), "Forge resolved and discarded the removal spell");
              worker.close(); return resolve();
            }
            return decide("pass");
          }
          const guardian = a.battlefield.find((card) => card.name === source);
          const namedCast = (name) => choices.find((key) => hand.some((card) => card.name === name && key.startsWith(`cast:${card.id}:`)));
          if (stack.length) {
            const activation = stack[0].source === removal && !activated && seat === "a" && choices.find((key) => key.startsWith(`activate:${guardian?.id}:`));
            if (activation) { activated = true; return decide(activation); }
            return decide("pass");
          }
          if (phase === "MAIN1" && current.activeSeat === seat) {
            const playLand = choices.find((key) => key.startsWith("land:"));
            if (playLand) return decide(playLand);
            if (seat === "a") {
              const playGuardian = !guardian && namedCast(source);
              const playVictim = !a.battlefield.some((card) => card.name === "Memnite") && namedCast("Memnite");
              if (playGuardian || playVictim) return decide(playGuardian || playVictim);
            } else if (guardian && !guardian.tapped && turn >= 4 && !startedRemoval) {
              const target = a.battlefield.find((card) => card.name === "Memnite");
              const spell = namedCast(removal);
              if (target && spell) { victim = target.id; startedRemoval = true; return decide(spell); }
            }
          }
          return decide("pass");
        } catch (error) { worker.close(); reject(error); }
      });
      return worker;
    } });
    const deck = (cards) => Object.entries(cards).map(([name, quantity]) => ({ name, quantity }));
    sessions.start({ id: gameId, format: "Vintage Cube", players: [
      { userId: "a", cards: deck({ Plains: 20, [source]: 10, Memnite: 10 }) },
      { userId: "b", cards: deck({ [land]: 22, [removal]: 18 }) }
    ] });
  });
  console.log(`Forge protection: ${source} lets its controller choose ${color}; ${removal} fizzles and protection expires at end of turn.`);
}
