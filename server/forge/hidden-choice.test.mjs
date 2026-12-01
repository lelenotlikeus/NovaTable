import assert from "node:assert/strict";
import { createForgeSessions } from "./sessions.mjs";
import { startForge } from "./worker.mjs";

const spell = "Show and Tell";
const permanent = "Darksteel Colossus";
const deck = (cards) => Object.entries(cards).map(([name, quantity]) => ({ name, quantity }));
const run = (gameId, pilotDeck, opponentDeck, check) => new Promise((resolve, reject) => {
  let prompts = 0;
  const recent = [];
  const sessions = createForgeSessions({ launch: (setup, listener) => {
    const worker = startForge(setup, (event) => {
      try {
        if (event.type === "error") throw new Error(event.message);
        listener(event);
        const { type, seat, prompt, instruction } = event;
        assert.ok(++prompts <= 450, `Forge did not finish ${gameId} at ${type} / ${event.phase} / turn ${event.turn}\n${recent.join("\n")}`);
        const state = sessions.read(gameId, seat);
        const other = sessions.read(gameId, seat === "pilot" ? "opponent" : "pilot");
        const decide = (action) => {
          assert.ok(state.choices.includes(action), `${type} · ${instruction}: ${action}`);
          sessions.decide(gameId, seat, { prompt, action });
        };
        if (type === "startChoice") return decide(seat === "pilot" ? "startPlay" : "startDraw");
        if (type === "openingHand") return decide("keep");
        if (type === "attackers" || type === "blockers") return decide("confirmCombat");
        if (type === "effect" && instruction.startsWith("Discard down to")) {
          const selection = state.choices.find((key) => state.hand.filter((card) => card.name === state.labels[key]).length > 1)
            ?? state.choices.find((key) => key.startsWith("choose:"));
          return decide(state.choices.includes("confirmSelection") ? "confirmSelection" : selection);
        }
        const pilot = state.players.find((player) => player.id === "pilot");
        const opponent = state.players.find((player) => player.id === "opponent");
        if (seat === "pilot" && state.activeSeat === seat && event.phase === "MAIN1") {
          recent.push(`${event.turn} ${type}: ${state.hand.map(({ name }) => name).join(", ")} (${pilot.battlefield.length} permanents; ${state.choices.join(", ")})`);
          if (recent.length > 12) recent.shift();
        }
        if (check({ type, seat, state, other, pilot, opponent, decide }) === true) { worker.close(); resolve(); }
      } catch (error) { worker.close(); reject(error); }
    });
    return worker;
  } });
  sessions.start({ id: gameId, format: "Vintage Cube", players: [
    { userId: "pilot", cards: deck(pilotDeck) }, { userId: "opponent", cards: deck(opponentDeck) }
  ] });
});

let cast = false, selected = false, declined = false;
await run("show-and-tell", { Island: 21, [spell]: 10, [permanent]: 9 }, { Swamp: 40 },
      ({ type, seat, state, other, pilot, opponent, decide }) => {
        if (type === "effect") {
          assert.ok(cast);
          assert.deepEqual(other.labels, {}, "The other player never sees the pending choice or another player's hand");
          assert.deepEqual(other.selection, []);
          assert.equal(state.handReveal, undefined, "This choice does not reveal either hand");
          if (seat === "opponent") {
            assert.ok(!pilot.battlefield.some((card) => card.name === permanent), "Both players choose before either permanent enters");
            assert.ok(!state.choices.some((key) => state.labels[key] === permanent), "Opponent never sees the selected card before choosing");
            declined = true;
            return decide("confirmSelection");
          }
          if (selected) return decide("confirmSelection");
          selected = true;
          return decide(state.choices.find((key) => state.labels[key] === permanent));
        }
        assert.equal(type, "priority");
        if (cast && pilot.battlefield.some((card) => card.name === permanent)) {
          assert.ok(selected && declined);
          assert.deepEqual(opponent.battlefield, []);
          return true;
        }
        if (seat !== "pilot" || state.stack.length) return decide("pass");
        const show = state.choices.find((key) => key.startsWith("cast:") && state.hand.some((card) =>
          card.name === spell && key.startsWith(`cast:${card.id}:`)));
        if (!cast && show && state.hand.some((card) => card.name === permanent)) { cast = true; return decide(show); }
        decide(state.choices.find((key) => key.startsWith("land:")) || "pass");
});
console.log("Forge duel: Show and Tell keeps both hand choices private until resolution and permits the opponent to decline.");

let seized = false, discarded;
await run("thoughtseize", { Swamp: 24, Thoughtseize: 16 }, { Swamp: 20, Memnite: 20 },
      ({ type, seat, state, other, pilot, opponent, decide }) => {
        if (type === "target") return decide(`target:p:${opponent.forgeId}`);
        if (type === "effect") {
          assert.equal(seat, "pilot");
          assert.deepEqual(state.handReveal?.cards, other.hand.map(({ name }) => name).sort());
          assert.equal(state.handReveal.owner, "opponent");
          assert.equal(other.handReveal, undefined);
          assert.equal(state.handReveals, undefined, "Only the viewer's authorized reveal is projected");
          assert.ok(state.handReveal.cards.includes("Swamp"), "Unselectable lands are still revealed");
          if (discarded) return decide("confirmSelection");
          const pick = state.choices.find((key) => state.labels[key] === "Memnite");
          assert.ok(!Object.values(state.labels).includes("Swamp"), "Thoughtseize cannot discard a land");
          discarded = Number(pick.split(":")[1]);
          return decide(pick);
        }
        assert.equal(type, "priority");
        if (discarded && opponent.graveyard.some(({ id }) => id === discarded)) {
          assert.equal(pilot.life, 18);
          return true;
        }
        if (seat !== "pilot" || state.stack.length) return decide("pass");
        const cast = state.choices.find((key) => key.startsWith("cast:") && state.hand.some((card) =>
          card.name === "Thoughtseize" && key.startsWith(`cast:${card.id}:`)));
        if (!seized && cast && new Set(other.hand.map(({ name }) => name)).size === 2) { seized = true; return decide(cast); }
        decide(state.choices.find((key) => key.startsWith("land:")) || "pass");
});
console.log("Forge duel: Thoughtseize reveals the entire hand but only the caster can select an eligible nonland card.");

let stage = "brainstorm", brainstormTop, ponderTop, reordered = false, kept = false, shuffled = false, finalHand;
const returning = new Set();
await run("brainstorm-ponder", { Island: 20, Brainstorm: 10, Ponder: 10 }, { Swamp: 40 },
      ({ type, seat, state, other, pilot, decide }) => {
        const cardKeys = state.choices.filter((key) => key.startsWith("choose:"));
        const cardId = (key) => Number(key.split(":")[1]);
        if (type === "effect") {
          assert.equal(seat, "pilot");
          assert.deepEqual(other.choices, []);
          assert.deepEqual(other.labels, {});
          assert.deepEqual(other.selection, []);
          if (state.instruction.startsWith("Order the top of the library")) {
            if (stage === "resolving Brainstorm") {
              if (brainstormTop) return decide("confirmOrder");
              assert.equal(cardKeys.length, 2);
              assert.deepEqual(new Set(cardKeys), returning, "The player chose both cards returned by Brainstorm");
              brainstormTop = cardId(cardKeys[1]);
              return decide(cardKeys[1]);
            }
            if (stage === "shuffling Ponder") return decide("confirmOrder");
            assert.equal(stage, "resolving Ponder");
            if (reordered) {
              assert.equal(state.selection.length, 1);
              return decide("confirmOrder");
            }
            assert.equal(cardKeys.length, 3);
            assert.equal(cardId(cardKeys[0]), brainstormTop, "Brainstorm put the selected card on top");
            assert.ok(cardKeys.every((key) => state.hand.every((card) => card.id !== cardId(key))));
            ponderTop = cardId(cardKeys[1]);
            reordered = true;
            return decide(cardKeys[1]);
          }
          if (state.choices.includes("shuffleLibrary")) {
            if (stage === "shuffling Ponder") {
              shuffled = true;
              finalHand = state.hand.length;
              return decide("shuffleLibrary");
            }
            assert.ok(reordered);
            kept = true;
            return decide("keepLibrary");
          }
          assert.equal(stage, "resolving Brainstorm", state.instruction);
          if (state.choices.includes("confirmSelection")) return decide("confirmSelection");
          const pick = cardKeys.find((key) => state.labels[key] !== "Ponder") ?? cardKeys[0];
          returning.add(pick);
          return decide(pick);
        }
        assert.equal(type, "priority");
        if (seat !== "pilot" || state.stack.length || state.activeSeat !== seat) return decide("pass");
        if (stage === "resolving Brainstorm" && brainstormTop) stage = "ponder";
        if (stage === "resolving Ponder" && kept) {
          assert.ok(state.hand.some((card) => card.id === ponderTop), "Ponder drew the card selected for the top");
          stage = "second ponder";
        }
        if (shuffled) {
          assert.equal(state.hand.length, finalHand + 1, "Ponder still draws one after shuffling");
          return true;
        }
        const name = stage === "brainstorm" ? "Brainstorm" : "Ponder";
        const spell = state.choices.find((key) => key.startsWith("cast:") && state.hand.some((card) =>
          card.name === name && key.startsWith(`cast:${card.id}:`)));
        const readyToBrainstorm = stage === "brainstorm" && state.phase === "MAIN1" && state.hand.some((card) => card.name === "Ponder")
          && pilot.battlefield.filter((card) => card.name === "Island" && !card.tapped).length >= 2;
        if (spell && (readyToBrainstorm || stage === "ponder" || stage === "second ponder")) {
          stage = stage === "second ponder" ? "shuffling Ponder" : `resolving ${name}`;
          return decide(spell);
        }
        decide(state.choices.find((key) => key.startsWith("land:")) || "pass");
});
console.log("Forge duel: Brainstorm and Ponder obey the player's private top order, including Ponder's shuffle choice.");

let digging;
const finishedDigs = new Set();
await run("dig-private-library", { Island: 22, "Stock Up": 9, Impulse: 9 }, { Swamp: 40 },
      ({ type, seat, state, other, pilot, decide }) => {
        const id = (key) => Number(key.split(":")[1]);
        if (type === "effect") {
          assert.ok(digging);
          assert.equal(seat, "pilot");
          assert.deepEqual(other.labels, {});
          assert.deepEqual(other.choices, []);
          assert.equal(other.instruction, "");
          const picks = state.choices.filter((key) => key.startsWith("choose:"));
          if (state.instruction.startsWith("Order the bottom of the library")) {
            assert.ok(digging.seen, `${digging.name} must let the player choose cards to keep before reordering the rest`);
            if (digging.bottomStarted) {
              assert.equal(state.selection.length, 1);
              digging.bottomDone = true;
              return decide("confirmOrder");
            }
            assert.deepEqual(new Set(picks.map(id)), new Set(digging.seen.filter((card) => !digging.kept.includes(card))));
            assert.equal(picks.length, 3);
            assert.ok(digging.kept.every((card) => state.hand.some((entry) => entry.id === card)));
            assert.equal(pilot.libraryCount, digging.before - digging.kept.length);
            digging.bottomStarted = true;
            return decide(picks[2]);
          }
          if (!digging.seen) {
            digging.seen = picks.map(id);
            assert.equal(picks.length, digging.name === "Stock Up" ? 5 : 4);
            assert.ok(picks.every((choice) => state.hand.every((card) => card.id !== id(choice))));
            assert.ok(!state.choices.includes("confirmSelection"), "Selecting fewer cards than required is not legal");
          }
          if (state.choices.includes("confirmSelection")) return decide("confirmSelection");
          assert.ok(picks.every((choice) => !digging.kept.includes(id(choice))));
          const pick = picks.at(-1);
          digging.kept.push(id(pick));
          return decide(pick);
        }
        assert.equal(type, "priority");
        if (seat !== "pilot" || state.stack.length || state.activeSeat !== seat) return decide("pass");
        if (digging) {
          assert.ok(digging.bottomDone, `${digging.name} must let the player order the remaining cards`);
          assert.equal(digging.kept.length, digging.name === "Stock Up" ? 2 : 1);
          assert.ok(digging.kept.every((card) => state.hand.some((entry) => entry.id === card)));
          finishedDigs.add(digging.name);
          digging = undefined;
          if (finishedDigs.size === 2) return true;
        }
        const name = finishedDigs.has("Stock Up") ? "Impulse" : "Stock Up";
        const spell = state.phase === "MAIN1" && state.choices.find((key) => key.startsWith("cast:") && state.hand.some((card) =>
          card.name === name && key.startsWith(`cast:${card.id}:`)));
        if (spell) {
          digging = { name, kept: [], before: pilot.libraryCount };
          return decide(spell);
        }
        decide(state.choices.find((key) => key.startsWith("land:")) || "pass");
});
console.log("Forge duel: Stock Up and Impulse let the player privately choose cards for their hand and order the rest at the bottom.");

const torbran = "Torbran, Thane of Red Fell", solphim = "Solphim, Mayhem Dominus";
let shocks = 0, replacementChoices = 0;
await run("damage-replacement-order", { Mountain: 20, [torbran]: 8, [solphim]: 7, Shock: 5 }, { Swamp: 40 },
      ({ type, seat, state, other, pilot, opponent, decide }) => {
        if (type === "target") {
          assert.equal(seat, "pilot");
          return decide(`target:p:${opponent.forgeId}`);
        }
        if (type === "effect") {
          assert.match(state.instruction, /replacement or prevention effect/);
          assert.equal(shocks, replacementChoices + 1, "Each Shock opens one order choice during resolution");
          assert.equal(seat, "opponent", "The player dealt damage chooses, not the caster of Shock");
          assert.deepEqual(other.choices, []);
          assert.equal(state.choices.length, 2);
          assert.ok(Object.values(state.labels).some((label) => label.startsWith(`${torbran} · `)));
          assert.ok(Object.values(state.labels).some((label) => label.startsWith(`${solphim} · `)));
          const first = replacementChoices++ === 0 ? solphim : torbran;
          assert.equal(opponent.life, first === solphim ? 20 : 14, "Doubling first deals 2×2+2 = 6");
          return decide(state.choices.find((choice) => state.labels[choice].startsWith(`${first} · `)));
        }
        assert.equal(type, "priority");
        if (seat !== "pilot" || state.stack.length || state.activeSeat !== seat) return decide("pass");
        if (replacementChoices === 2) {
          assert.equal(opponent.life, 6, "Adding first deals (2+2)×2 = 8");
          return true;
        }
        if (shocks > replacementChoices) assert.fail("Forge resolved Shock without asking who should go first");
        const missing = [torbran, solphim].filter((card) => !pilot.battlefield.some((entry) => entry.name === card));
        const wanted = missing.length ? missing : ["Shock"];
        const action = state.phase === "MAIN1" && state.choices.find((key) => key.startsWith("cast:") && state.hand.some((card) =>
          wanted.includes(card.name) && key.startsWith(`cast:${card.id}:`)));
        if (action) {
          if (!missing.length) shocks++;
          return decide(action);
        }
        decide(state.choices.find((key) => key.startsWith("land:")) || "pass");
});
console.log("Forge duel: the affected player orders damage replacements; both orders produce the expected damage.");

const jinnie = "Jinnie Fay, Jetmir's Second", fodder = "Dragon Fodder";
const tokenPlan = ["Dog", "Goblin", "Cat"];
let fodders = 0, confirmations = 0, tokenChoices = 0;
await run("optional-token-replacement", { Forest: 16, Mountain: 10, [jinnie]: 5, [fodder]: 9 }, { Swamp: 40 },
      ({ type, seat, state, other, pilot, decide }) => {
        if (type === "effect") {
          assert.equal(seat, "pilot");
          assert.deepEqual(other.choices, []);
          assert.match(state.instruction, /Jinnie Fay/);
          if (state.choices.includes("applyReplacement")) {
            assert.equal(fodders, ++confirmations);
            assert.ok(state.choices.includes("declineReplacement"));
            return decide(tokenPlan[fodders - 1] === "Goblin" ? "declineReplacement" : "applyReplacement");
          }
          assert.equal(confirmations, fodders);
          const token = tokenPlan[fodders - 1];
          assert.notEqual(token, "Goblin", "Declining the effect must not ask for a replacement token");
          const modes = state.choices.filter((choice) => choice.startsWith("resolve:"));
          assert.equal(modes.length, 2, `Expected Cat and Dog options for ${state.instruction}: ${state.choices}`);
          assert.ok(modes.some((choice) => /2\/2.*Cat.*haste/.test(state.labels[choice])));
          assert.ok(modes.some((choice) => /3\/1.*Dog.*vigilance/.test(state.labels[choice])));
          tokenChoices++;
          return decide(modes.find((choice) => state.labels[choice].includes(token)));
        }
        assert.equal(type, "priority");
        if (seat !== "pilot" || state.stack.length || state.activeSeat !== seat) return decide("pass");
        assert.equal(confirmations, fodders, "Each token event asks before applying the optional replacement");
        for (const [i, token] of tokenPlan.entries()) {
          const created = pilot.battlefield.filter((card) => card.name === `${token} Token`);
          assert.equal(created.length, i < fodders ? 2 : 0,
            `${token} after ${fodders} Dragon Fodder casts · board: ${pilot.battlefield.map(({ name }) => name).join(", ")}`);
          assert.ok(created.every(({ power, toughness }) => power === (token === "Dog" ? 3 : token === "Cat" ? 2 : 1)
            && toughness === (token === "Cat" ? 2 : 1)));
        }
        if (fodders === tokenPlan.length) {
          assert.equal(tokenChoices, 2);
          return true;
        }
        const name = pilot.battlefield.some((card) => card.name === jinnie) ? fodder : jinnie;
        const action = state.phase === "MAIN1" && state.choices.find((key) => key.startsWith("cast:") && state.hand.some((card) =>
          card.name === name && key.startsWith(`cast:${card.id}:`)));
        if (action) {
          if (name === fodder) fodders++;
          return decide(action);
        }
        decide(state.choices.find((key) => key.startsWith("land:")) || "pass");
});
console.log("Forge duel: Jinnie Fay offers an optional replacement and creates the chosen Dogs or Cats, or the original Goblins.");

const synthesizer = "Ichor Synthesizer", prologue = "Prologue to Phyresis", augury = "Experimental Augury";
const count = (entity, kind) => Object.entries(entity.counters ?? {}).find(([name]) => name.toLowerCase() === kind)?.[1] ?? 0;
let poisoned = false, auguries = 0, checked = 0, baseline;
await run("proliferate", { Island: 19, [synthesizer]: 8, [prologue]: 6, [augury]: 7 }, { Swamp: 40 },
      ({ type, seat, state, other, pilot, opponent, decide }) => {
        const permanents = pilot.battlefield.filter((card) => card.name === synthesizer);
        const opponentChoice = `choose:p:${opponent.forgeId}`;
        if (type === "effect") {
          assert.equal(seat, "pilot");
          const choices = state.choices.filter((key) => key.startsWith("choose:"));
          if (state.choices.includes("confirmOrder")) return decide("confirmOrder");
          if (!state.instruction.startsWith("Proliferate")) {
            assert.equal(auguries, checked + 1);
            return decide(state.choices.includes("confirmSelection") ? "confirmSelection" : choices[0]);
          }
          assert.deepEqual(other.choices, []);
          assert.equal(count(opponent, "poison"), auguries === 1 ? 1 : 2);
          assert.equal(permanents.length, 2);
          if (!baseline) {
            baseline = permanents.map((card) => count(card, "oil"));
            assert.ok(baseline.every((oil) => oil > 0));
            assert.deepEqual(new Set(choices), new Set([...permanents.map((card) => `choose:${card.id}`), opponentChoice]));
            assert.equal(state.labels.confirmSelection, "Choose none");
          }
          if (auguries === 2 || state.selection.length === 2) return decide("confirmSelection");
          if (!state.selection.length) return decide(opponentChoice);
          assert.ok(!state.choices.includes(opponentChoice), "The same player cannot be selected twice");
          return decide(`choose:${permanents[0].id}`);
        }
        assert.equal(type, "priority");
        if (seat !== "pilot" || state.stack.length || state.activeSeat !== seat) return decide("pass");
        if (auguries > checked) {
          assert.ok(baseline, "Proliferate must wait for the player's selections");
          assert.deepEqual(permanents.map((card) => count(card, "oil")), [baseline[0] + (auguries === 1 ? 1 : 0), baseline[1]]);
          assert.equal(count(opponent, "poison"), 2);
          baseline = undefined;
          if (++checked === 2) return true;
        }
        const name = permanents.length < 2 ? synthesizer : poisoned ? augury : prologue;
        const cast = state.phase === "MAIN1" && state.choices.find((key) => key.startsWith("cast:") && state.hand.some((card) =>
          card.name === name && key.startsWith(`cast:${card.id}:`)));
        if (cast) {
          if (name === prologue) poisoned = true;
          if (name === augury) auguries++;
          return decide(cast);
        }
        decide(state.choices.find((key) => key.startsWith("land:")) || "pass");
});
console.log("Forge duel: proliferate can add poison to a player and oil to one selected permanent, or select none.");

const judgment = "Council's Judgment", trespassers = "Trap the Trespassers", broker = "Ballot Broker";
let polling, judgmentResolved = false, extraVote = false, usedExtraVote = false;
const ballots = new Map();
await run("council-votes", { Plains: 12, Island: 10, [judgment]: 6, [trespassers]: 6, [broker]: 6 },
      { Swamp: 20, Ornithopter: 10, Memnite: 10 }, ({ type, seat, state, other, pilot, opponent, decide }) => {
        if (type === "effect") {
          const secret = polling === trespassers;
          if (state.choices.includes("extraVote")) {
            assert.ok(secret && seat === "pilot" && !extraVote);
            extraVote = true;
            return decide("extraVote");
          }
          assert.match(state.instruction, secret ? /^Secret vote/ : /^Vote/);
          if (ballots.has(seat)) {
            assert.ok(secret && seat === "pilot" && extraVote && !usedExtraVote);
            usedExtraVote = true;
          }
          assert.deepEqual(other.choices, []);
          assert.equal(state.voteReveal, undefined, "The reveal is not available while ballots are open");
          assert.equal(other.voteReveal, undefined);
          assert.ok(!state.choices.includes("abstain"), "These cards require a vote");
          const legal = state.choices.filter((choice) => choice.startsWith("choose:"));
          assert.ok(legal.length >= 2);
          if (secret) {
            assert.deepEqual(state.selection, [], "Earlier secret ballots are not projected to later voters");
            assert.deepEqual(other.selection, []);
          } else if (ballots.size) {
            assert.equal(seat, "opponent", "The caster has already voted first");
            assert.deepEqual(state.selection, [`pilot → ${state.labels[ballots.get("pilot")]}`]);
          } else {
            assert.equal(seat, "pilot");
            assert.deepEqual(state.selection, []);
          }
          const pick = secret ? legal[0] : legal.find((key) => ![...ballots.values()].includes(key));
          ballots.set(seat, pick);
          return decide(pick);
        }
        assert.equal(type, "priority");
        if (state.stack.length || state.activeSeat !== seat || state.phase !== "MAIN1") return decide("pass");
        if (polling) {
          assert.equal(ballots.size, 2);
          if (polling === trespassers) {
            assert.ok(extraVote && usedExtraVote);
            const id = Number(ballots.get("pilot").split(":")[1]);
            const chosen = opponent.battlefield.find((card) => card.id === id);
            assert.ok(chosen?.tapped);
            assert.equal(count(chosen, "stun"), 3);
            assert.ok(opponent.battlefield.some((card) => card.id !== id && count(card, "stun") === 0));
            assert.equal(state.voteReveal?.source, trespassers);
            assert.equal(state.voteReveal?.ballots.length, 3);
            assert.ok(state.voteReveal.ballots.every((line) => line.includes(chosen.name)));
            assert.deepEqual(other.voteReveal, state.voteReveal, "Forge reveals both ballots to the whole table");
            return true;
          }
          const exiled = [...ballots.values()].map((key) => Number(key.split(":")[1]));
          assert.equal(new Set(exiled).size, 2);
          assert.ok(exiled.every((id) => opponent.exile.some((card) => card.id === id)), "Both winners in the public tie are exiled");
          judgmentResolved = true;
          ballots.clear();
          polling = undefined;
        }
        const cast = (predicate) => state.choices.find((choice) => choice.startsWith("cast:") && state.hand.some((card) =>
          predicate(card.name) && choice.startsWith(`cast:${card.id}:`)));
        if (seat === "opponent") {
          const creature = cast((name) => name === "Ornithopter" || name === "Memnite");
          if (creature && opponent.battlefield.filter((card) => card.power !== undefined).length < 3) return decide(creature);
        } else if (opponent.battlefield.filter((card) => card.power !== undefined).length >= (judgmentResolved ? 2 : 3)) {
          const spell = !judgmentResolved ? judgment : pilot.battlefield.some((card) => card.name === broker) ? trespassers : broker;
          const play = cast((name) => name === spell);
          if (play) { if (spell !== broker) polling = spell; return decide(play); }
        }
        decide(state.choices.find((key) => key.startsWith("land:")) || "pass");
});
console.log("Forge duel: public votes inform later voters and resolve ties; secret ballots stay hidden until Forge reveals them and applies stun.");
