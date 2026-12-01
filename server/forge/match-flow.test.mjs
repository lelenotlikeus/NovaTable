import assert from "node:assert/strict";
import { createForgeSessions } from "./sessions.mjs";
import { startForge } from "./worker.mjs";

// One representative four-seat game tests the table contract, not each card's rules.
const id = "match-flow", pilot = "pilot", rival = "rival";
const warden = "Soul Warden", welcome = "Ajani's Welcome", creature = "Memnite", bolt = "Lightning Bolt", counter = "Counterspell";
const deck = (cards) => Object.entries(cards).map(([name, quantity]) => ({ name, quantity }));
const players = [
  { userId: pilot, commander: "Aurelia, the Warleader", cards: deck({ Plateau: 35, [warden]: 16, [welcome]: 16, [creature]: 16, [bolt]: 16 }) },
  { userId: rival, commander: "Grand Arbiter Augustin IV", cards: deck({ Tundra: 45, [warden]: 27, [counter]: 27 }) },
  { userId: "third", commander: "Isamaru, Hound of Konda", cards: deck({ Plains: 99 }) },
  { userId: "fourth", commander: "Baral, Chief of Compliance", cards: deck({ Island: 99 }) }
];

await new Promise((resolve, reject) => {
  let prompts = 0, playedCreature = false, ordered = false, resolvedTriggers = false, castBolt = false, responded = false;
  let before, boltItem, finalStack = false, replyPrompt;
  const passes = new Set(), gains = [];
  const sessions = createForgeSessions({ launch: (setup, emit) => {
    const worker = startForge({ ...setup, replaySeed: "52".repeat(32) }, (event) => {
      try {
        if (event.type === "error") throw new Error(event.message);
        emit(event);
        const { type, prompt, seat, turn, phase } = event;
        const state = sessions.read(id, seat);
        const { choices, labels, instruction, selection, stack, activeSeat } = state;
        assert.ok(++prompts <= 850, `${type} / ${phase} / turn ${turn} · ${instruction}; creature: ${playedCreature}; order: ${ordered}; reply: ${responded}`);
        const own = state.players.find(({ id }) => id === pilot), opponent = state.players.find(({ id }) => id === rival);
        const decide = (action) => {
          assert.ok(choices.includes(action), `${type} · ${instruction}: ${action}`);
          sessions.decide(id, seat, { prompt, action });
        };
        if (type === "startChoice") return decide(`start:p:${own.forgeId}`);
        if (type === "openingHand") return decide("keep");
        if (type === "attackers" || type === "blockers") return decide("confirmCombat");
        if (type === "effect" && instruction.startsWith("Discard down to")) {
          return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
        }
        if (type === "effect") {
          assert.ok(playedCreature && !resolvedTriggers);
          assert.equal(seat, pilot);
          assert.match(instruction, /Order simultaneous triggers/);
          assert.ok(!choices.includes("pass"));
          if (!selection.length) return decide(choices.find((key) => labels[key].startsWith(welcome)));
          ordered = true;
          return decide("confirmOrder");
        }
        if (type === "target") {
          if (seat === pilot) return decide(`target:p:${opponent.forgeId}`);
          assert.equal(seat, rival);
          assert.equal(activeSeat, pilot, "A response is legal on another player's turn");
          assert.equal(stack[0].id, boltItem);
          assert.ok(!sessions.read(id, pilot).choices.length, "Only the holder decides the target");
          assert.throws(() => sessions.decide(id, pilot, { prompt, action: `target:s:${boltItem}` }), /Wait for your decision/);
          replyPrompt = prompt;
          return decide(`target:s:${boltItem}`);
        }
        assert.equal(type, "priority");
        if (ordered && !resolvedTriggers) {
          const life = [own.life - before[0], opponent.life - before[1]];
          if (stack.length === 3) assert.deepEqual(stack.map(({ source }) => source), [warden, welcome, warden], "Nonactive player's trigger is placed on top of the active player's chosen order");
          if (!gains.length || gains.at(-1).join() !== life.join()) gains.push(life);
          if (!stack.length) {
            assert.deepEqual(gains, [[0, 0], [0, 1], [1, 1], [2, 1]], "Forge resolves one item at a time, in top-first order");
            resolvedTriggers = true;
          }
        }
        if (castBolt && stack.some(({ source }) => source === bolt)) {
          const sources = stack.map(({ source }) => source);
          boltItem ??= stack[0].id;
          if (sources[0] === counter) {
            assert.deepEqual(sources, [counter, bolt]);
            assert.deepEqual(sessions.read(id, pilot).stack, sessions.read(id, rival).stack);
            assert.throws(() => sessions.decide(id, rival, { prompt: replyPrompt, action: `target:s:${boltItem}` }), /no longer open/);
            finalStack = true;
            passes.add(seat);
            return decide("pass");
          }
          if (seat === rival && !responded) {
            assert.deepEqual(sources, [bolt]);
            const response = choices.find((key) => state.hand.some(({ id, name }) => name === counter && key.startsWith(`cast:${id}:`)));
            assert.ok(response);
            responded = true;
            return decide(response);
          }
          return decide("pass");
        }
        if (finalStack && !stack.length && own.graveyard.some(({ name }) => name === bolt)) {
          assert.equal(passes.size, 4, "All seats get priority before the response resolves");
          assert.ok(opponent.graveyard.some(({ name }) => name === counter));
          assert.equal(opponent.life, before[1] + 1, "The countered spell never deals damage");
          worker.close(); return resolve();
        }
        if (phase !== "MAIN1" || activeSeat !== seat || stack.length) return decide("pass");
        const land = choices.find((key) => key.startsWith("land:"));
        if (land) return decide(land);
        const cast = (wanted) => choices.find((key) => state.hand.some(({ id, name }) => name === wanted && key.startsWith(`cast:${id}:`)));
        if (seat === rival && !opponent.battlefield.some(({ name }) => name === warden) && cast(warden)) return decide(cast(warden));
        if (seat === pilot) {
          for (const permanent of [warden, welcome]) {
            if (!own.battlefield.some(({ name }) => name === permanent)) return decide(cast(permanent) || "pass");
          }
          const ready = opponent.battlefield.some(({ name }) => name === warden) && opponent.battlefield.filter(({ name, tapped }) => name === "Tundra" && !tapped).length >= 2;
          if (ready && !playedCreature && cast(creature)) { playedCreature = true; before = [own.life, opponent.life]; return decide(cast(creature)); }
          if (ready && resolvedTriggers && !castBolt && cast(bolt)) { castBolt = true; return decide(cast(bolt)); }
        }
        return decide("pass");
      } catch (error) { worker.close(); reject(error); }
    });
    return worker;
  } });
  sessions.start({ id, format: "Commander", engine: "forge", players });
});
console.log("Forge multiplayer contract: four seats receive priority; APNAP and player-selected triggers resolve in order; an opponent answers a spell and prevents the damage.");
