import assert from "node:assert/strict";
import { createForgeSessions } from "./sessions.mjs";
import { startForge } from "./worker.mjs";

const caster = "Bloodbraid Challenger", hit = "Lightning Bolt", gameId = "cascade";
await new Promise((resolve, reject) => {
  let casts = 0, declined = false, accepted = false, targeted = false, sawFreeSpell = false, prompts = 0, beforePayment;
  const sessions = createForgeSessions({ launch: (setup, emit) => {
    const worker = startForge({ ...setup, replaySeed: "33".repeat(32) }, (event) => {
      try {
        if (event.type === "error") throw new Error(event.message);
        emit(event);
        const { type, prompt, seat, phase, turn } = event;
        const current = sessions.read(gameId, seat);
        const { players: [pilot, other], choices, labels, instruction, stack, hand } = current;
        assert.ok(++prompts <= 540, `${type} / ${phase} / turn ${turn} · ${instruction}; ${casts} casts; declined ${declined}; accepted ${accepted}; targeted ${targeted}`);
        const decide = (action) => {
          assert.ok(choices.includes(action), `${type} · ${instruction}: ${action}`);
          sessions.decide(gameId, seat, { prompt, action });
        };
        if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
        if (type === "openingHand") return decide("keep");
        if (type === "attackers" || type === "blockers") return decide("confirmCombat");
        if (type === "effect" && instruction.startsWith("Discard down to")) {
          return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
        }
        if (type === "effect") {
          assert.equal(seat, "pilot");
          assert.equal(instruction, "Cast Lightning Bolt without paying its mana cost?");
          assert.equal(labels.skipPlay, "Do not cast");
          assert.ok(pilot.exile.some(({ name }) => name === hit), "The offered card was revealed publicly before prompting");
          assert.deepEqual(sessions.read(gameId, "other").choices, []);
          assert.equal(sessions.read(gameId, "other").instruction, "");
          if (casts === 1) { declined = true; return decide("skipPlay"); }
          assert.equal(casts, 2);
          accepted = true;
          beforePayment = [pilot.battlefield.map(({ id, tapped }) => [id, tapped]), pilot.mana];
          return decide("acceptPlay");
        }
        if (type === "target") {
          assert.ok(accepted);
          assert.equal(seat, "pilot");
          assert.match(instruction, /Lightning Bolt/);
          targeted = true;
          return decide(`target:p:${pilot.forgeId}`);
        }
        assert.equal(type, "priority");
        if (declined && casts === 1) {
          assert.ok(!stack.some((item) => item.source === hit));
          assert.ok(!pilot.graveyard.some(({ name }) => name === hit));
          assert.ok(!pilot.exile.some(({ name }) => name === hit), "Cascade returns a declined card to the library");
        }
        if (stack[0]?.source === hit) {
          assert.ok(accepted && targeted);
          assert.equal(stack[1]?.source, caster, "The hit is above the original spell");
          assert.match(stack[0].description, /pilot/);
          assert.deepEqual([pilot.battlefield.map(({ id, tapped }) => [id, tapped]), pilot.mana], beforePayment, "The hit is cast without spending mana");
          sawFreeSpell = true;
        }
        if (targeted && pilot.graveyard.some(({ name }) => name === hit)) {
          assert.ok(sawFreeSpell);
          assert.equal(pilot.life, 17, "Forge resolves the deliberately chosen target, not an AI recommendation");
          assert.equal(other.life, 20);
          worker.close(); return resolve();
        }
        if (seat === "pilot" && current.activeSeat === seat && phase === "MAIN1" && !stack.length) {
          const land = choices.find((key) => key.startsWith("land:"));
          if (land && pilot.battlefield.filter(({ name }) => name === "Taiga").length < 5) return decide(land);
          const cast = choices.find((key) => hand.some((card) => card.name === caster && key.startsWith(`cast:${card.id}:`)));
          if (cast && casts < 2) { casts++; return decide(cast); }
        }
        return decide("pass");
      } catch (error) { worker.close(); reject(error); }
    });
    return worker;
  } });
  sessions.start({ id: gameId, format: "Vintage Cube", players: [
    { userId: "pilot", cards: [{ name: "Taiga", quantity: 20 }, { name: caster, quantity: 9 }, { name: hit, quantity: 11 }] },
    { userId: "other", cards: [{ name: "Wastes", quantity: 40 }] }
  ] });
});
console.log("Forge Cascade: the player declines the first hit, accepts the second, chooses the target and casts without paying mana.");

const etali = "Etali, Primal Conqueror", stolen = "Bonecrusher Giant";
const seats = [
  { id: "pilot", controlled: true, deck: [{ name: "Mountain", count: 24 }, { name: etali, count: 8 }, { name: hit, count: 8 }] },
  { id: "other", controlled: true, deck: [{ name: "Wastes", count: 20 }, { name: stolen, count: 20 }] }
];
await new Promise((resolve, reject) => {
  let prompts = 0, picked, choseAdventure = false, sawAdventure = false, passedOther = false, castEtali = false;
  const worker = startForge({ format: "cube", seats, replaySeed: "43".repeat(32) }, (event) => {
    try {
      if (event.type === "error") throw new Error(event.message);
      const { type, seat, prompt, choices, instruction, players: [pilot, other], stack, phase, activeSeat, turn } = event;
      assert.ok(++prompts <= 480, `${type} / ${phase} / turn ${turn} · ${instruction}; cast ${castEtali}; picked ${picked}`);
      const decide = (action) => {
        assert.ok(choices.includes(action), `${type} · ${instruction}: ${action}`);
        return worker.decide(prompt, action);
      };
      if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
      if (type === "openingHand") return decide("keep");
      if (type === "attackers" || type === "blockers") return decide("confirmCombat");
      if (type === "effect" && instruction.startsWith("Discard down to")) {
        const discard = choices.find((key) => event.labels[key] === hit) ?? choices.find((key) => key.startsWith("choose:"));
        return decide(choices.includes("confirmSelection") ? "confirmSelection" : discard);
      }
      if (type === "effect") {
        assert.equal(seat, "pilot");
        if (instruction.startsWith("Choose how to cast")) {
          assert.ok(picked);
          const adventure = choices.find((key) => /Stomp|deals 2 damage to any target/i.test(event.labels[key]));
          assert.ok(adventure, "Forge offers both the creature and its Adventure");
          choseAdventure = true;
          return decide(adventure);
        }
        if (!picked) {
          const fromOpponent = other.exile.find(({ name }) => name === stolen);
          assert.ok(fromOpponent && choices.filter((key) => key.startsWith("choose:")).length >= 2);
          picked = fromOpponent.id;
          return decide(`choose:${picked}`);
        }
        assert.ok(!choices.includes(`choose:${picked}`));
        passedOther = true;
        return decide("confirmSelection");
      }
      if (type === "target") {
        assert.ok(choseAdventure);
        return decide(`target:p:${other.forgeId}`);
      }
      assert.equal(type, "priority");
      if (stack[0]?.source === "Stomp") sawAdventure = true;
      if (passedOther && !stack.length && other.life === 18) {
        assert.ok(pilot.exile.some(({ name }) => name === hit || name === etali), "A spell not chosen stays exiled");
        assert.ok(sawAdventure && other.exile.some(({ id }) => id === picked), "The resolved Adventure returns to its owner's exile");
        worker.close(); return resolve();
      }
      if (!castEtali && seat === "pilot" && activeSeat === seat && phase === "MAIN1" && !stack.length) {
        const land = choices.find((key) => key.startsWith("land:"));
        if (land) return decide(land);
        const cast = choices.find((key) => event.hands.pilot.some((card) => card.name === etali && key.startsWith(`cast:${card.id}:`)));
        if (cast) { castEtali = true; return decide(cast); }
      }
      return decide("pass");
    } catch (error) { worker.close(); reject(error); }
  });
});
console.log("Forge Etali: a player casts Stomp rather than Bonecrusher Giant from an opponent's exile and leaves the other revealed spell uncast.");
