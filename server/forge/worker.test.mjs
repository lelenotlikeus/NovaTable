import assert from "node:assert/strict";
import { startForge } from "./worker.mjs";

function smoke(setup, verify, maxEvents = 80, chooseStart = (event) =>
  event.choices.find((choice) => event.labels[choice] === "Play first")) {
  return new Promise((resolve, reject) => {
    let count = 0;
    const worker = startForge(setup, (event) => {
      try {
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "startChoice") {
          const choice = chooseStart(event);
          assert.ok(event.choices.includes(choice));
          worker.decide(event.prompt, choice);
          return;
        }
        if (verify(event, worker)) { worker.close(); resolve(); }
        else if (++count > maxEvents) throw new Error(`Forge did not reach the expected state at ${event.type} / ${event.phase} / turn ${event.turn}.`);
      } catch (error) { worker.close(); reject(error); }
    });
  });
}

const seats = ["Swamp", "Ornithopter"].map((name, n) => ({ id: `seat-${n}`, deck: [{ name, count: 40 }], controlled: true }));
let rejectedStale = false;
let firstPrompt;
let drawFirstSeat;
let playedLandId;
let castSpell = false;
let spellOnStack = false;
let bothPlaysSeen = false;
const openingSeats = new Set();
await smoke({ format: "cube", seats }, (event, worker) => {
  if (event.type === "finished") {
    assert.ok(bothPlaysSeen);
    assert.deepEqual(event.plays, { "seat-0": 1, "seat-1": 1 });
    return true;
  }
  if (event.type === "openingHand") {
    assert.equal(event.hands[event.seat].length, 7);
    assert.ok(event.players.every((p) => !Object.hasOwn(p, "hand")));
    openingSeats.add(event.seat);
    worker.decide(event.prompt, "keep");
    return false;
  }
  if (!firstPrompt) {
    assert.equal(event.type, "priority");
    assert.notEqual(event.activeSeat, drawFirstSeat);
    assert.deepEqual(event.players.map((p) => p.life), [20, 20]);
    assert.equal(event.hands[event.seat].length, 7);
    assert.ok(event.players.every((p) => !Object.hasOwn(p, "hand")));
    firstPrompt = event;
    worker.decide(event.prompt + 1, "pass");
    return false;
  }
  if (!rejectedStale) {
    assert.equal(event.type, "reject");
    assert.equal(event.prompt, firstPrompt.prompt);
    rejectedStale = true;
    worker.decide(event.prompt, "pass");
    return false;
  }
  assert.ok(event.prompt > firstPrompt.prompt);
  assert.equal(openingSeats.size, 2);
  spellOnStack ||= event.stack.some((item) => item.description.includes("Ornithopter"));
  if (spellOnStack && !event.stack.length && event.players.some((p) => p.battlefield.some((c) => c.name === "Ornithopter")) &&
      playedLandId && event.players.some((p) => p.battlefield.some((c) => c.id === playedLandId && c.name === "Swamp"))) {
    bothPlaysSeen = true;
    worker.decide(event.prompt, "concede");
    return false;
  }
  const land = !playedLandId && event.choices.find((choice) => choice.startsWith("land:"));
  if (land) {
    assert.equal(event.activeSeat, event.seat);
    playedLandId = Number(land.slice(5));
    assert.ok(event.hands[event.seat].some((card) => card.id === playedLandId));
  }
  const spell = !castSpell && event.choices.find((choice) => choice.startsWith("cast:"));
  if (!land && spell) castSpell = true;
  worker.decide(event.prompt, land || spell || "pass");
  return false;
}, 80, (event) => {
  assert.deepEqual(event.choices, ["startPlay", "startDraw"]);
  assert.ok(Object.values(event.hands).every((hand) => hand.length === 0));
  drawFirstSeat = event.seat;
  return "startDraw";
});
console.log("Forge duel: Draw first chooses the opponent as starter, private hands and stale decisions are enforced, and real plays are counted.");

const combatSeats = [
  { id: "red", deck: [{ name: "Mountain", count: 18 }, { name: "Lightning Bolt", count: 12 }, { name: "Memnite", count: 10 }], controlled: true },
  { id: "artifact", deck: [{ name: "Ornithopter", count: 40 }], controlled: true },
];
let combatAttacker;
let combatBlocker;
let cancelledTarget = false;
let selectedTarget = false;
let assignedBlock = false;
let confirmedBlockVisible = false;
await smoke({ format: "cube", seats: combatSeats }, (event, worker) => {
  const { type, seat, choices, prompt } = event;
  if (type === "openingHand") { worker.decide(prompt, "keep"); return false; }
  if (type === "target") {
    assert.match(event.instruction, /Lightning Bolt/);
    const opponent = choices.find((key) => key.startsWith("target:p:") && event.labels[key] === "artifact");
    assert.ok(opponent);
    if (!cancelledTarget) { cancelledTarget = true; worker.decide(prompt, "cancel"); }
    else { selectedTarget = true; worker.decide(prompt, opponent); }
    return false;
  }
  if (type === "attackers") {
    assert.deepEqual(event.combat, [], "Staged attacks must not be public");
    const attack = seat === "red" && event.players.some((p) => p.id === "artifact" && p.life === 17) && !assignedBlock && !event.selection.length && choices.find((key) => key.startsWith("attack:"));
    if (attack) {
      const [, attacker, kind, defender] = attack.split(":");
      assert.equal(kind, "p");
      assert.equal(Number(defender), event.players.find((p) => p.id === "artifact").forgeId);
      assert.ok(event.players.find((p) => p.id === "red").battlefield.some((card) => card.id === Number(attacker)));
      combatAttacker = attacker;
    }
    worker.decide(prompt, attack || "confirmCombat");
    return false;
  }
  if (type === "blockers") {
    const block = choices.find((key) => key.startsWith("block:") && key.endsWith(`:${combatAttacker}`));
    assert.deepEqual(event.combat, [{ attacker: Number(combatAttacker), defenderKind: "player",
      defender: event.players.find((p) => p.id === "artifact").forgeId, blocked: false, blockers: [] }]);
    if (!event.selection.length && block) {
      combatBlocker = Number(block.split(":")[1]);
      worker.decide(prompt, block);
    }
    else {
      assignedBlock ||= event.selection.some((selection) => selection.includes("Ornithopter") && selection.includes("Memnite"));
      worker.decide(prompt, "confirmCombat");
    }
    return false;
  }
  if (type === "effect" && event.instruction.startsWith("Discard down to")) {
    const picks = choices.filter((key) => key.startsWith("choose:"));
    worker.decide(prompt, choices.includes("confirmSelection") ? "confirmSelection"
      : picks.find((key) => event.labels[key] === "Mountain" || event.labels[key] === "Ornithopter") ?? picks[0]);
    return false;
  }
  assert.equal(type, "priority", event.instruction);
  const opponent = event.players.find((p) => p.id === "artifact");
  if (event.phase === "COMBAT_DAMAGE" && assignedBlock) {
    assert.equal(opponent.life, 17);
    assert.ok(selectedTarget);
    assert.deepEqual(event.combat, [{ attacker: Number(combatAttacker), defenderKind: "player",
      defender: opponent.forgeId, blocked: true, blockers: [combatBlocker] }]);
    confirmedBlockVisible = true;
  }
  if (event.phase === "MAIN2" && confirmedBlockVisible) {
    assert.deepEqual(event.combat, [], "The combat display clears in the next main phase");
    return true;
  }
  const hand = event.hands[seat];
  const cast = (name) => choices.find((key) => key.startsWith("cast:") && hand.some((c) => c.name === name && c.id === Number(key.split(":")[1])));
  const mine = event.players.find((p) => p.id === seat);
  const action = seat === "red"
    ? (!selectedTarget && cast("Lightning Bolt")) || (!mine.battlefield.some((c) => c.name === "Memnite") && cast("Memnite")) || choices.find((key) => key.startsWith("land:"))
    : !mine.battlefield.some((c) => c.name === "Ornithopter") && cast("Ornithopter");
  worker.decide(prompt, action || "pass");
  return false;
}, 220);
console.log("Forge duel: targeting, blocker legality, private drafts and the public combat view through end of combat passed.");

const publicPod = ["red", "first", "second", "watching"].map((id) => ({
  id, commander: "Tatyova, Benthic Druid", controlled: true, deck: [{ name: id === "red" ? "Memnite" : "Ornithopter", count: 99 }],
}));
const podAttackers = new Map(), podBlockers = new Map(), podConfirmed = new Set();
let sawPodWithOneConfirmed = false;
await smoke({ format: "commander", seats: publicPod }, (event, worker) => {
  const { type, seat, prompt, choices, players, hands, combat, phase, stack } = event;
  const decide = (key) => { assert.ok(choices.includes(key), `${type}: ${key}`); worker.decide(prompt, key); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "effect" && event.instruction.startsWith("Discard down to")) {
    return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
  }
  const byId = (id) => players.find((p) => p.id === id);
  if (type === "attackers") {
    assert.deepEqual(combat, []);
    if (seat === "red" && byId("first").battlefield.length && byId("second").battlefield.length) {
      const [next] = ["first", "second"].filter((id) => !podAttackers.has(id));
      const key = next && choices.find((action) => action.startsWith("attack:") && action.endsWith(`:p:${byId(next).forgeId}`));
      if (key) { podAttackers.set(next, Number(key.split(":")[1])); return decide(key); }
      assert.ok(podAttackers.size === 0 || podAttackers.size === 2, "Pick both legal attackers before confirmation");
    }
    return decide("confirmCombat");
  }
  if (type === "blockers") {
    const attacker = podAttackers.get(seat);
    if (attacker == null) return decide("confirmCombat");
    assert.equal(combat.length, 2);
    for (const [defender, card] of podAttackers) {
      const attack = combat.find((item) => item.attacker === card);
      assert.equal(attack.defender, byId(defender).forgeId);
      assert.deepEqual(attack.blockers, podConfirmed.has(defender) ? [podBlockers.get(defender)] : []);
    }
    sawPodWithOneConfirmed ||= podConfirmed.size === 1;
    const block = choices.find((key) => key.startsWith("block:") && key.endsWith(`:${attacker}`));
    if (!podBlockers.has(seat) && block) {
      podBlockers.set(seat, Number(block.split(":")[1]));
      return decide(block);
    }
    assert.ok(podBlockers.has(seat));
    podConfirmed.add(seat);
    return decide("confirmCombat");
  }
  assert.equal(type, "priority", event.instruction);
  if (phase === "COMBAT_DAMAGE" && podConfirmed.size === 2) {
    assert.ok(sawPodWithOneConfirmed);
    assert.equal(combat.length, 2);
    for (const [defender, card] of podAttackers) {
      assert.deepEqual(combat.find((item) => item.attacker === card).blockers, [podBlockers.get(defender)]);
      assert.equal(byId(defender).life, 40);
    }
    return true;
  }
  const cast = !stack.length && byId(seat).battlefield.length < (seat === "red" ? 2 : seat === "watching" ? 0 : 1)
    && choices.find((key) => key.startsWith("cast:") && hands[seat].some((card) => key.startsWith(`cast:${card.id}:`)));
  return decide(cast || "pass");
}, 310);
console.log("Forge Commander: previously confirmed blocks are public while the next defender's choices stay private.");

const trampleSeats = [
  { id: "green", deck: [{ name: "Forest", count: 24 }, { name: "Iwamori of the Open Fist", count: 16 }], controlled: true },
  { id: "artifact", deck: [{ name: "Ornithopter", count: 40 }], controlled: true },
];
let splitStep = 0, trampler, blockingIds = [];
await smoke({ format: "cube", seats: trampleSeats }, (event, worker) => {
  const { type, seat, prompt, choices, players, selection, instruction, phase, hands } = event;
  const decide = (choice) => { assert.ok(choices.includes(choice), `Missing ${choice} in ${choices}`); worker.decide(prompt, choice); return false; };
  if (type === "openingHand") return decide("keep");
  const opponent = players.find((p) => p.id === "artifact");
  if (type === "attackers") {
    const attack = seat === "green" && opponent.battlefield.length === 2 && !selection.length &&
      choices.find((key) => key.startsWith(`attack:${trampler}:`));
    return decide(attack || "confirmCombat");
  }
  if (type === "blockers") {
    const block = choices.find((key) => key.startsWith("block:") && key.endsWith(`:${trampler}`));
    if (block) blockingIds.push(Number(block.split(":")[1]));
    return decide(block || "confirmCombat");
  }
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) {
      return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    }
    assert.equal(seat, "green");
    assert.match(instruction, /Assign combat damage · Iwamori of the Open Fist/);
    assert.equal(blockingIds.length, 2);
    switch (splitStep++) {
      case 0:
        assert.ok(!choices.includes("damage:2") && !choices.includes("confirmDamage"));
        return decide("damage:1");
      case 1:
        assert.ok(!choices.includes("damage:2"));
        return decide("undoDamage");
      case 2: return decide("damage:0:lethal");
      case 3:
        assert.ok(!choices.includes("damage:2"));
        return decide("damage:1:lethal");
      case 4: return decide("damage:2");
      case 5:
        assert.deepEqual(selection, ["1. Ornithopter · 2 / 2 lethal", "2. Ornithopter · 2 / 2 lethal", "artifact · 1"]);
        return decide("confirmDamage");
      default: assert.fail("Unexpected extra damage prompt");
    }
  }
  assert.equal(type, "priority");
  if (splitStep === 6 && phase === "COMBAT_DAMAGE") {
    assert.equal(opponent.life, 19);
    assert.ok(blockingIds.every((id) => opponent.graveyard.some((card) => card.id === id)));
    assert.ok(players.find((p) => p.id === "green").battlefield.some((card) => card.id === trampler));
    return true;
  }
  const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
    hands[seat].some((card) => card.name === name && card.id === Number(key.split(":")[1])));
  if (seat === "artifact" && opponent.battlefield.length + event.stack.length < 2) return decide(cast("Ornithopter") || "pass");
  if (seat === "green") {
    const land = choices.find((key) => key.startsWith("land:"));
    if (land) return decide(land);
    const spell = !trampler && cast("Iwamori of the Open Fist");
    if (spell) { trampler = Number(spell.split(":")[1]); return decide(spell); }
  }
  return decide("pass");
}, 400);
console.log("Forge duel: humans split combat damage, undo an assignment and trample only after lethal to both blockers.");

const multiSeats = [
  { id: "white", deck: [{ name: "Plains", count: 20 }, { name: "Dauntless Onslaught", count: 10 }, { name: "Memnite", count: 10 }], controlled: true },
  { id: "artifact", deck: [{ name: "Ornithopter", count: 40 }], controlled: true }
];
let mulliganed = false, bottomed = false, checkedHand = false, undone = false, confirmed = false;
let bottomId;
await smoke({ format: "cube", seats: multiSeats }, (event, worker) => {
  const { type, seat, choices, prompt, selection, labels, hands, players } = event;
  if (type === "openingHand") {
    if (seat === "white" && !mulliganed) { mulliganed = true; worker.decide(prompt, "mulligan"); }
    else worker.decide(prompt, "keep");
    return false;
  }
  if (type === "bottom") {
    assert.equal(seat, "white");
    assert.equal(hands.white.length, 7);
    if (!selection.length) {
      assert.ok(!choices.includes("confirmBottom"));
      const choice = choices.find((key) => key.startsWith("bottom:"));
      assert.ok(choice);
      bottomId = Number(choice.split(":")[1]);
      assert.ok(hands.white.some((card) => card.id === bottomId));
      worker.decide(prompt, choice);
    } else {
      assert.equal(selection.length, 1);
      assert.deepEqual(choices, ["undoChoice", "confirmBottom"]);
      bottomed = true;
      worker.decide(prompt, "confirmBottom");
    }
    return false;
  }
  if (type === "target") {
    assert.match(event.instruction, /Dauntless Onslaught/);
    const own = choices.find((key) => key.startsWith("target:c:") && labels[key].includes("Memnite"));
    const other = choices.find((key) => key.startsWith("target:c:") && labels[key].includes("Ornithopter"));
    if (!selection.length) {
      assert.ok(own && other);
      worker.decide(prompt, own);
    } else if (selection.length === 1) {
      assert.ok(!own);
      worker.decide(prompt, other);
    } else if (!undone) {
      undone = true;
      worker.decide(prompt, "undoChoice");
    } else {
      assert.ok(choices.includes("confirmTargets"));
      confirmed = true;
      worker.decide(prompt, "confirmTargets");
    }
    return false;
  }
  if (type === "attackers" || type === "blockers") {
    worker.decide(prompt, "confirmCombat");
    return false;
  }
  if (type === "effect" && event.instruction.startsWith("Discard down to")) {
    worker.decide(prompt, choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    return false;
  }
  assert.equal(type, "priority");
  if (!checkedHand) {
    assert.ok(bottomed);
    assert.equal(hands.white.length, 6);
    assert.ok(!hands.white.some((card) => card.id === bottomId));
    checkedHand = true;
  }
  const white = players.find((p) => p.id === "white");
  const artifact = players.find((p) => p.id === "artifact");
  const memnite = white.battlefield.find((c) => c.name === "Memnite");
  const ornithopter = artifact.battlefield.find((c) => c.name === "Ornithopter");
  if (confirmed && !event.stack.length && memnite?.power === 3 && ornithopter?.power === 2) return true;
  const cast = (name) => choices.find((key) => key.startsWith("cast:") && hands[seat].some((c) => c.name === name && c.id === Number(key.split(":")[1])));
  const action = seat === "white"
    ? (!memnite && cast("Memnite")) || (!confirmed && memnite && ornithopter && cast("Dauntless Onslaught")) || choices.find((key) => key.startsWith("land:"))
    : !ornithopter && cast("Ornithopter");
  worker.decide(prompt, action || "pass");
  return false;
}, 230);
console.log("Forge duel: player-selected London mulligan bottom card, multi-target selection/undo, and both buffs resolved.");

const effectSeats = [
  { id: "black", deck: [{ name: "Swamp", count: 20 }, { name: "Demonic Tutor", count: 8 }, { name: "Innocent Blood", count: 6 }, { name: "Mind Rot", count: 6 }], controlled: true },
  { id: "artifact", deck: [{ name: "Memnite", count: 20 }, { name: "Ornithopter", count: 20 }], controlled: true },
];
let fetchedId;
let sacrificeId;
let searched = false;
let sacrificed = false;
let castTutor = false;
let castBlood = false;
let castRot = false;
const discarded = [];
await smoke({ format: "cube", seats: effectSeats }, (event, worker) => {
  const { type, prompt, seat, choices, labels, instruction, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), action); worker.decide(prompt, action); return false; };
  const chooseCard = (name) => choices.find((key) => key.startsWith("choose:") && labels[key] === name);
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  if (type === "target") return decide(choices.find((key) => key.startsWith("target:p:") && labels[key] === "artifact") ?? "confirmTargets");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) {
      return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    }
    if (castTutor && !searched) {
      assert.equal(seat, "black");
      if (!fetchedId) {
        const names = choices.filter((key) => key.startsWith("choose:")).map((key) => labels[key]);
        assert.deepEqual(names, [...names].sort());
        const card = chooseCard("Swamp");
        assert.ok(card);
        fetchedId = Number(card.split(":")[1]);
        assert.ok(!hands.black.some((c) => c.id === fetchedId));
        return decide(card);
      }
      searched = true;
      return decide("confirmSelection");
    }
    assert.equal(seat, "artifact");
    if (!sacrificed) {
      assert.match(instruction, /sacrifice/);
      if (!sacrificeId) {
        const card = chooseCard("Ornithopter");
        assert.ok(card);
        sacrificeId = Number(card.split(":")[1]);
        assert.ok(!choices.includes("confirmSelection"));
        return decide(card);
      }
      sacrificed = true;
      return decide("confirmSelection");
    }
    assert.match(instruction, /discard/);
    if (!choices.includes("confirmSelection")) {
      const card = choices.find((key) => key.startsWith("choose:"));
      discarded.push(Number(card.split(":")[1]));
      return decide(card);
    }
    return decide("confirmSelection");
  }
  assert.equal(type, "priority");
  const artifact = players.find((p) => p.id === "artifact");
  if (searched && !castBlood) assert.ok(hands.black.some((c) => c.id === fetchedId));
  if (sacrificed) assert.ok(artifact.graveyard.some((c) => c.id === sacrificeId));
  if (discarded.length === 2 && !stack.length && discarded.every((id) => artifact.graveyard.some((c) => c.id === id))) return true;
  const cast = (name) => choices.find((key) => key.startsWith("cast:") && hands[seat].some((c) => c.name === name && c.id === Number(key.split(":")[1])));
  const hasCreature = (name) => artifact.battlefield.some((c) => c.name === name);
  if (seat === "artifact") return decide((!sacrificed && ((!hasCreature("Memnite") && cast("Memnite")) || (!hasCreature("Ornithopter") && cast("Ornithopter")))) || "pass");
  const tutor = !castTutor && cast("Demonic Tutor");
  if (tutor) { castTutor = true; return decide(tutor); }
  const blood = searched && !castBlood && hasCreature("Memnite") && hasCreature("Ornithopter") && cast("Innocent Blood");
  if (blood) { castBlood = true; return decide(blood); }
  const rot = sacrificed && !castRot && cast("Mind Rot");
  if (rot) { castRot = true; return decide(rot); }
  // Leave the fetched copy identifiable in hand until its arrival has been checked.
  return decide(choices.find((key) => key.startsWith("land:") && Number(key.split(":")[1]) !== fetchedId) || "pass");
}, 350);
console.log("Forge duel: private tutor options, chosen sacrifice, and two player-selected discards resolved.");

const variableCostSeats = [
  { id: "green", deck: [{ name: "Misty Rainforest", count: 12 }, { name: "Forest", count: 16 }, { name: "Hangarback Walker", count: 12 }], controlled: true },
  { id: "artifact", deck: [{ name: "Ornithopter", count: 40 }], controlled: true },
];
let fetched;
let fetchOnStack = false;
let floatedMana = false;
let canceledX = false;
let castX = false;
await smoke({ format: "cube", seats: variableCostSeats }, (event, worker) => {
  const { type, prompt, seat, choices, labels, instruction, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${action} · ${type} · ${instruction}`); worker.decide(prompt, action); return false; };
  const green = players.find((p) => p.id === "green");
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  if (type === "effect" && instruction.startsWith("Discard down to")) {
    return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
  }
  if (type === "effect") {
    assert.equal(seat, "green");
    assert.equal(green.life, 19);
    assert.ok(green.graveyard.some((card) => card.name === "Misty Rainforest"));
    if (fetched) return decide("confirmSelection");
    const pick = choices.find((key) => key.startsWith("choose:") && labels[key] === "Forest");
    assert.ok(pick);
    fetched = Number(pick.split(":")[1]);
    return decide(pick);
  }
  if (type === "castX") {
    assert.equal(seat, "green");
    assert.match(instruction, /Hangarback Walker/);
    assert.ok(choices.includes("x:0"));
    assert.ok(choices.includes("x:1"));
    assert.ok(!choices.includes("x:2"));
    if (!canceledX) { canceledX = true; return decide("cancel"); }
    castX = true;
    return decide("x:1");
  }
  assert.equal(type, "priority");
  fetchOnStack ||= stack.some((item) => /Forest or Island|Misty Rainforest/.test(item.description));
  const walker = green.battlefield.find((card) => card.name === "Hangarback Walker");
  if (castX && walker && !stack.length) {
    assert.ok(fetchOnStack);
    assert.equal(green.life, 19);
    assert.equal(walker.power, 1);
    assert.equal(walker.toughness, 1);
    assert.equal(green.mana.G || 0, 0);
    assert.equal(green.battlefield.filter((card) => card.name === "Forest" && card.tapped).length, 2);
    return true;
  }
  if (seat !== "green" || stack.length) return decide("pass");
  const fetch = green.battlefield.find((card) => card.name === "Misty Rainforest");
  const fetchAction = !fetched && fetch && choices.find((choice) => choice.startsWith(`activate:${fetch.id}:`));
  if (fetchAction) return decide(fetchAction);
  if (fetched) assert.ok(green.battlefield.some((card) => card.id === fetched && card.name === "Forest"));
  const forests = green.battlefield.filter((card) => card.name === "Forest" && !card.tapped);
  const walkerAction = choices.find((key) => key.startsWith("cast:") &&
    hands.green.some((card) => card.id === Number(key.split(":")[1]) && card.name === "Hangarback Walker"));
  const manaAction = !floatedMana && fetched && walkerAction && forests.length === 2 && choices.find((key) => key.startsWith(`activate:${forests[0].id}:`));
  if (manaAction) { floatedMana = true; return decide(manaAction); }
  if (floatedMana && !castX) {
    assert.equal(green.mana.G, 1);
    return decide(walkerAction);
  }
  const land = (name) => choices.find((key) => key.startsWith("land:") &&
    hands.green.some((card) => card.id === Number(key.split(":")[1]) && card.name === name));
  return decide((!fetch && !fetched && land("Misty Rainforest")) || (forests.length < (fetched ? 2 : 1) && land("Forest")) || "pass");
}, 160);
console.log("Forge duel: fetch land pays life and sacrifices itself, player searches, cancels an X spell, then pays XX for their chosen value.");

for (const { spell, land, source, lands, float } of [
  { spell: "Crop Rotation", land: "Forest", source: "Forest", lands: 1, float: false },
  { spell: "Tinker", land: "Island", source: "Lotus Petal", lands: 3, float: true },
]) {
  const seatDeck = [{ name: land, count: float ? 22 : 25 }, { name: spell, count: float ? 8 : 15 }];
  if (float) seatDeck.push({ name: source, count: 10 });
  const seats = [{ id: "caster", deck: seatDeck, controlled: true },
    { id: "opponent", deck: [{ name: "Plains", count: 40 }], controlled: true }];
  let paymentId, foundId, cancelled = false, committed = false, blockedBeforeFloat = false;
  await smoke({ format: "cube", seats }, (event, worker) => {
    const { type, seat, prompt, choices, labels, instruction, players, hands, stack } = event;
    const decide = (action) => { assert.ok(choices.includes(action), `${spell}: ${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
    if (type === "openingHand") return decide("keep");
    if (type === "attackers" || type === "blockers") return decide("confirmCombat");
    const own = players.find((player) => player.id === "caster");
    const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
      hands[seat].some((card) => card.name === name && card.id === Number(key.split(":")[1])));
    if (type === "effect") {
      if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
      assert.equal(seat, "caster");
      if (instruction.startsWith("Pay cost")) {
        assert.match(instruction, new RegExp(spell));
        assert.ok(own.battlefield.some((card) => card.id === paymentId));
        assert.ok(!own.graveyard.some((card) => card.id === paymentId));
        assert.deepEqual(own.mana, float ? { U: 3 } : {});
        if (choices.includes(`choose:${paymentId}`)) return decide(`choose:${paymentId}`);
        assert.ok(choices.includes("confirmSelection"));
        if (!cancelled) { cancelled = true; return decide("cancel"); }
        committed = true;
        return decide("confirmSelection");
      }
      assert.ok(committed);
      assert.ok(own.graveyard.some((card) => card.id === paymentId), "Sacrifice is paid before the tutor resolves");
      const find = choices.find((key) => key.startsWith("choose:") && labels[key] === source);
      if (!foundId) { foundId = Number(find.split(":")[1]); return decide(find); }
      return decide("confirmSelection");
    }
    assert.equal(type, "priority");
    if (foundId && !stack.length) {
      assert.ok(own.battlefield.some((card) => card.id === foundId));
      assert.ok(own.graveyard.some((card) => card.id === paymentId) && paymentId !== foundId);
      assert.ok(!float || blockedBeforeFloat);
      return true;
    }
    if (seat !== "caster" || stack.length || float && (event.activeSeat !== seat || !["MAIN1", "MAIN2"].includes(event.phase))) return decide("pass");
    const ourLands = own.battlefield.filter((card) => card.name === land);
    if (float && !own.battlefield.some((card) => card.name === source) && cast(source)) return decide(cast(source));
    if (ourLands.length < lands) return decide(choices.find((key) => key.startsWith("land:")) || "pass");
    const permanent = own.battlefield.find((card) => card.name === source);
    if (!permanent) return decide("pass");
    paymentId = permanent.id;
    if (float && (own.mana.U ?? 0) < 3) {
      assert.equal(cast(spell), undefined);
      blockedBeforeFloat = true;
      const untapped = ourLands.find((card) => !card.tapped);
      return decide(untapped ? choices.find((key) => key.startsWith(`activate:${untapped.id}:`)) : "pass");
    }
    return decide(cast(spell) || "pass");
  }, 430);
  console.log(`Forge duel: ${spell} cancels without paying, sacrifices the chosen ${source}, and puts the selected library card in play.`);
}

const delugeSeats = [
  { id: "black", deck: [{ name: "Swamp", count: 24 }, { name: "Toxic Deluge", count: 16 }], controlled: true },
  { id: "opponent", deck: [{ name: "Memnite", count: 40 }], controlled: true },
];
let cancelledDeluge = false, rejectedDelugeAmount = false, paidDeluge = false, delugeOnStack = false, delugeVictim;
await smoke({ format: "cube", seats: delugeSeats }, (event, worker) => {
  const { type, prompt, seat, choices, instruction, hands, players, stack, amountMax } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "reject") {
    assert.ok(cancelledDeluge && !rejectedDelugeAmount);
    rejectedDelugeAmount = paidDeluge = true;
    worker.decide(prompt, "amount:2");
    return false;
  }
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  if (type === "effect" && instruction.startsWith("Discard down to")) {
    return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
  }
  const black = players.find((p) => p.id === "black"), other = players.find((p) => p.id === "opponent");
  if (type === "castX") {
    assert.equal(seat, "black");
    assert.match(instruction, /Toxic Deluge.*Life to pay/);
    assert.equal(black.life, 20);
    assert.equal(amountMax, 20);
    assert.ok(choices.includes("x:0"));
    assert.ok(black.battlefield.every((land) => !land.tapped));
    if (!cancelledDeluge) { cancelledDeluge = true; return decide("cancel"); }
    delugeVictim = other.battlefield[0].id;
    worker.decide(prompt, "amount:21");
    return false;
  }
  assert.equal(type, "priority");
  if (paidDeluge) {
    assert.equal(black.life, 18);
    if (stack.some((item) => item.source === "Toxic Deluge")) {
      delugeOnStack = true;
      assert.ok(other.battlefield.some((card) => card.id === delugeVictim));
      assert.equal(black.battlefield.filter((land) => land.tapped).length, 3);
      return decide("pass");
    }
    assert.ok(delugeOnStack);
    assert.ok(!other.battlefield.some((card) => card.id === delugeVictim));
    assert.ok(other.graveyard.some((card) => card.id === delugeVictim));
    return true;
  }
  const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
    hands[seat].some((card) => card.id === Number(key.split(":")[1]) && card.name === name));
  return decide((seat === "black" && other.battlefield.length && !stack.length && cast("Toxic Deluge"))
    || (seat === "opponent" && !other.battlefield.length && !stack.length && cast("Memnite"))
    || (seat === "black" && choices.find((key) => key.startsWith("land:"))) || "pass");
}, 380);
console.log("Forge duel: Toxic Deluge cancels for free, rejects an unaffordable X, then pays two life and three mana and resolves with X=2.");

const colorManaSeats = [
  { id: "mana", deck: [{ name: "Mana Confluence", count: 16 }, { name: "Lotus Petal", count: 12 }, { name: "Black Lotus", count: 12 }], controlled: true },
  { id: "opponent", deck: [{ name: "Island", count: 40 }], controlled: true },
];
const manaSources = ["Mana Confluence", "Lotus Petal", "Black Lotus"];
const manaChoices = ["mana:G", "mana:U", "mana:W"];
const manaPools = [{}, { G: 1 }, { G: 1, U: 1 }, { G: 1, U: 1, W: 3 }];
let manaStep = 0, manaCancelled = false, manaCommitted = false;
await smoke({ format: "cube", seats: colorManaSeats }, (event, worker) => {
  const { type, prompt, seat, choices, instruction, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const own = players.find((p) => p.id === "mana");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    assert.equal(seat, "mana");
    assert.equal(instruction, `Choose mana color · ${manaSources[manaStep]}`);
    assert.deepEqual(new Set(choices), new Set(["mana:W", "mana:U", "mana:B", "mana:R", "mana:G", "cancelMana"]));
    assert.deepEqual(own.mana, manaPools[manaStep]);
    assert.equal(own.life, manaStep ? 19 : 20);
    assert.ok(!own.battlefield.find((card) => card.name === manaSources[manaStep]).tapped);
    if (!manaCancelled) { manaCancelled = true; return decide("cancelMana"); }
    manaCommitted = true;
    return decide(manaChoices[manaStep]);
  }
  assert.equal(type, "priority");
  if (manaCommitted) {
    assert.deepEqual(stack, [], "Mana abilities do not wait on the stack");
    assert.deepEqual(own.mana, manaPools[++manaStep]);
    assert.equal(own.life, 19);
    if (manaStep === 1) assert.ok(own.battlefield.find((card) => card.name === "Mana Confluence").tapped);
    else assert.ok(own.graveyard.some((card) => card.name === manaSources[manaStep - 1]));
    if (manaStep === manaSources.length) return true;
    manaCommitted = false;
  }
  if (seat !== "mana" || stack.length) return decide("pass");
  if (manaCancelled || manaSources.every((source) => own.battlefield.some((card) => card.name === source))) {
    const source = own.battlefield.find((card) => card.name === manaSources[manaStep]);
    return decide(choices.find((key) => key.startsWith(`activate:${source.id}:`)));
  }
  const play = choices.find((key) => key.startsWith("land:") && !own.battlefield.some((card) => card.name === "Mana Confluence")
    || key.startsWith("cast:") && hands.mana.some((card) => card.id === Number(key.split(":")[1]) && !own.battlefield.some((permanent) => permanent.name === card.name)));
  return decide(play || "pass");
}, 400);
console.log("Forge duel: manual Confluence, Petal and Black Lotus announce color, cancel before payment and produce the chosen mana immediately.");

const automaticManaSeats = [
  { id: "mana", deck: [{ name: "Mana Confluence", count: 25 }, { name: "Dark Ritual", count: 15 }], controlled: true },
  colorManaSeats[1],
];
await smoke({ format: "cube", seats: automaticManaSeats }, (event, worker) => {
  const { type, prompt, seat, choices, players, hands, stack, instruction } = event;
  if (type === "openingHand") { worker.decide(prompt, "keep"); return false; }
  if (type === "attackers" || type === "blockers") { worker.decide(prompt, "confirmCombat"); return false; }
  if (type === "effect" && instruction.startsWith("Discard down to")) {
    worker.decide(prompt, choices.includes("confirmSelection") ? "confirmSelection" : choices.find((choice) => choice.startsWith("choose:")));
    return false;
  }
  assert.equal(type, "priority", `Auto-paying a spell must not ask for a second color decision: ${instruction}`);
  const own = players.find((p) => p.id === "mana");
  if (stack.some((item) => item.source === "Dark Ritual")) {
    assert.deepEqual(own.mana, {});
    assert.equal(own.life, 19);
    assert.ok(own.battlefield.some((card) => card.name === "Mana Confluence" && card.tapped));
    return true;
  }
  const action = seat === "mana" && !stack.length && (own.battlefield.some((card) => card.name === "Mana Confluence")
    ? choices.find((key) => key.startsWith("cast:") &&
        hands.mana.some((card) => card.id === Number(key.split(":")[1]) && card.name === "Dark Ritual"))
    : choices.find((key) => key.startsWith("land:")));
  worker.decide(prompt, action || "pass");
  return false;
}, 240);
console.log("Forge duel: normal spell payment still chooses the needed mana automatically, without a manual activation prompt.");

const alternativeCostSeats = [
  { id: "blue", deck: [{ name: "Force of Will", count: 10 }, { name: "Daze", count: 10 }, { name: "Ponder", count: 10 }, { name: "Island", count: 10 }], controlled: true },
  { id: "artifact", deck: [{ name: "Swamp", count: 20 }, { name: "Ornithopter", count: 20 }], controlled: true },
];
let pickedPitch;
let canceledPitch = false;
let paidForce = false;
let paidDaze = false;
let returnedIsland;
let paidTax = false;
await smoke({ format: "cube", seats: alternativeCostSeats }, (event, worker) => {
  const { type, prompt, seat, choices, labels, instruction, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${action} · ${type} · ${instruction}`); worker.decide(prompt, action); return false; };
  const blue = players.find((p) => p.id === "blue");
  const artifact = players.find((p) => p.id === "artifact");
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  if (type === "target") {
    assert.equal(seat, "blue");
    return decide(choices.find((key) => key.startsWith("target:s:") && labels[key] === "Ornithopter") ?? "confirmTargets");
  }
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) {
      const surplus = choices.find((key) => key.startsWith("choose:") &&
        hands[seat].filter((card) => card.name === labels[key]).length > (labels[key] === "Ornithopter" ? 2 : 1));
      return decide(choices.includes("confirmSelection") ? "confirmSelection" : surplus);
    }
    if (instruction.startsWith("Resolve Daze")) {
      assert.equal(seat, "artifact");
      paidTax = true;
      return decide("confirmPayment");
    }
    assert.equal(seat, "blue");
    assert.match(instruction, /Pay cost/);
    if (instruction.includes("Force of Will")) {
      assert.equal(blue.life, 20);
      assert.equal(blue.exile.length, 0);
      assert.ok(!Object.entries(labels).some(([key, label]) => key.startsWith("choose:") && label === "Island"));
      if (!choices.includes("confirmSelection")) {
        const pick = choices.find((key) => key.startsWith("choose:") && labels[key] === "Ponder");
        assert.ok(pick);
        pickedPitch = Number(pick.split(":")[1]);
        return decide(pick);
      }
      if (!canceledPitch) { canceledPitch = true; return decide("cancel"); }
      paidForce = true;
      return decide("confirmSelection");
    }
    assert.match(instruction, /Daze/);
    if (!choices.includes("confirmSelection")) {
      const pick = choices.find((key) => key.startsWith("choose:") && labels[key] === "Island");
      assert.ok(pick);
      returnedIsland = Number(pick.split(":")[1]);
      return decide(pick);
    }
    paidDaze = true;
    return decide("confirmSelection");
  }
  assert.equal(type, "priority");
  if (paidForce) {
    assert.equal(blue.life, 19);
    assert.ok(blue.exile.some((c) => c.name === "Ponder" && c.id === pickedPitch));
    if (!stack.length) assert.ok(artifact.graveyard.some((c) => c.name === "Ornithopter"), "Force of Will must counter the first cast");
  }
  if (paidDaze) assert.ok(hands.blue.some((c) => c.id === returnedIsland) && !blue.battlefield.some((c) => c.id === returnedIsland));
  if (paidDaze && !stack.length) {
    assert.ok(paidTax, "Daze must offer its opponent a payment when they have an untapped Swamp");
    assert.ok(artifact.battlefield.some((c) => c.name === "Ornithopter"), "Paying for Daze must preserve the second cast");
    assert.ok(artifact.battlefield.some((c) => c.name === "Swamp" && c.tapped));
    return true;
  }
  const play = (kind, name) => choices.find((key) => key.startsWith(`${kind}:`) && hands[seat].some((c) => c.id === Number(key.split(":")[1]) && c.name === name));
  if (!stack.length && seat === "blue") return decide((!paidDaze && !blue.battlefield.some((c) => c.name === "Island") && play("land", "Island")) || "pass");
  if (seat === "artifact" && !stack.length) {
    const swamp = play("land", "Swamp");
    const ready = paidForce
      ? artifact.battlefield.some((c) => c.name === "Swamp" && !c.tapped) && blue.battlefield.some((c) => c.name === "Island") && hands.blue.some((c) => c.name === "Daze")
      : ["Force of Will", "Ponder"].every((name) => hands.blue.some((c) => c.name === name));
    return decide((ready && !paidDaze && play("cast", "Ornithopter")) || swamp || "pass");
  }
  if (seat === "blue" && stack.some((entry) => entry.description.includes("Ornithopter"))) {
    if (!paidForce) return decide(play("cast", "Force of Will"));
    if (!paidDaze && artifact.graveyard.some((c) => c.name === "Ornithopter")) return decide(play("cast", "Daze"));
  }
  return decide("pass");
}, 360);
console.log("Forge duel: alternate Force of Will cancels then exiles the chosen card and counters; Daze returns the chosen Island and offers the opponent the mana payment.");

for (const { spell, land, victim, option, total, destination } of [
  { spell: "Bloodchief's Thirst", land: "Swamp", victim: "Juggernaut", option: "Kicker", total: 4, destination: "graveyard" },
  { spell: "Capsize", land: "Island", victim: "Memnite", option: "Buyback", total: 6, destination: "hand" },
]) {
  const seats = [
    { id: "caster", deck: [{ name: land, count: 27 }, { name: spell, count: 13 }], controlled: true },
    { id: "other", deck: [{ name: "Wastes", count: 26 }, { name: victim, count: 14 }], controlled: true },
  ];
  let cancelled = false, choseCost = false, sawStack = false, cardId, victimId;
  await smoke({ format: "cube", seats }, (event, worker) => {
    const { type, seat, prompt, choices, labels, instruction, players, hands, stack } = event;
    const decide = (action) => { assert.ok(choices.includes(action), `${spell}: ${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
    if (type === "openingHand") return decide("keep");
    if (type === "attackers" || type === "blockers") return decide("confirmCombat");
    const own = players.find((player) => player.id === "caster"), other = players.find((player) => player.id === "other");
    if (type === "effect") {
      if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
      assert.ok(instruction.startsWith("Optional costs"));
      assert.match(instruction, option === "Kicker" ? /Bloodchief/ : /Capsize/);
      assert.equal(seat, "caster");
      assert.equal(own.battlefield.filter((card) => card.tapped).length, 0, "Announcement cannot pay any cost");
      assert.equal(choices.includes("normalCast"), option === "Buyback");
      if (!cancelled) { cancelled = true; return decide("cancel"); }
      choseCost = true;
      return decide(choices.find((key) => labels[key].startsWith("Cast with " + option)));
    }
    if (type === "target") {
      assert.ok(choseCost);
      const target = other.battlefield.find((card) => card.name === victim);
      assert.ok(target);
      victimId = target.id;
      return decide(`target:c:${victimId}`);
    }
    assert.equal(type, "priority");
    if (victimId) {
      if (stack.some((item) => item.source === spell)) {
        sawStack = true;
        assert.equal(own.battlefield.filter((card) => card.tapped).length, total);
        return decide("pass");
      }
      assert.ok(sawStack);
      if (destination === "hand") {
        assert.ok(hands.other.some((card) => card.id === victimId));
        assert.ok(hands.caster.some((card) => card.id === cardId));
      } else {
        assert.ok(other.graveyard.some((card) => card.id === victimId));
        assert.ok(own.graveyard.some((card) => card.id === cardId));
      }
      return true;
    }
    if (stack.length) return decide("pass");
    const cast = (name) => choices.find((key) => key.startsWith("cast:") && hands[seat].some((card) => card.name === name && card.id === Number(key.split(":")[1])));
    if (seat === "caster" && other.battlefield.some((card) => card.name === victim)
        && own.battlefield.filter((card) => !card.tapped).length >= total && cast(spell)) {
      cardId = Number(cast(spell).split(":")[1]);
      return decide(cast(spell));
    }
    if (seat === "other" && !other.battlefield.some((card) => card.name === victim) && cast(victim)) return decide(cast(victim));
    return decide(choices.find((key) => key.startsWith("land:")) || "pass");
  }, 550);
  console.log(`Forge duel: ${spell} supports cancellable ${option}, pays the correct total and resolves with the optional cost applied.`);
}

const publicCastSeats = (name) => [
  { id: "red", deck: [{ name: "Mountain", count: 26 }, { name, count: 14 }], controlled: true },
  { id: "opponent", deck: [{ name: "Island", count: 40 }], controlled: true },
];
let looting, flashback = false, checkedOtherSeat = false;
await smoke({ format: "cube", seats: publicCastSeats("Faithless Looting") }, (event, worker) => {
  const { type, prompt, seat, choices, players, hands, stack, instruction } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  if (type === "effect") {
    assert.match(instruction, /discard/i);
    return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
  }
  assert.equal(type, "priority");
  const red = players.find((p) => p.id === "red");
  const playsCard = (id) => choices.find((key) => key.startsWith(`cast:${id}:`));
  if (red.exile.some((card) => card.id === looting)) {
    assert.ok(flashback && checkedOtherSeat);
    assert.equal(playsCard(looting), undefined, "A flashed-back spell cannot be cast again from exile");
    return true;
  }
  const inGraveyard = red.graveyard.some((card) => card.id === looting);
  if (seat !== "red" && inGraveyard) {
    assert.equal(playsCard(looting), undefined, "Flashback only belongs to the player with permission");
    checkedOtherSeat = true;
  }
  if (seat !== "red" || stack.length) return decide("pass");
  if (!looting) {
    const cast = hands.red.filter((card) => card.name === "Faithless Looting").map((card) => playsCard(card.id)).find(Boolean);
    if (cast) { looting = Number(cast.split(":")[1]); return decide(cast); }
  }
  if (inGraveyard && checkedOtherSeat && playsCard(looting)) {
    flashback = true;
    return decide(playsCard(looting));
  }
  return decide(choices.find((key) => key.startsWith("land:")) || "pass");
}, 380);
console.log("Forge duel: Faithless Looting can be flashed back only by its pilot, resolves and is then exiled.");

let adventure, recastAdventure = false;
await smoke({ format: "cube", seats: publicCastSeats("Bonecrusher Giant") }, (event, worker) => {
  const { type, prompt, seat, choices, labels, players, hands, stack, instruction } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const red = players.find((p) => p.id === "red"), other = players.find((p) => p.id === "opponent");
  if (type === "target") return decide(`target:p:${other.forgeId}`);
  if (type === "effect" && /discard/i.test(instruction)) {
    return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
  }
  assert.equal(type, "priority");
  if (red.battlefield.some((card) => card.id === adventure)) {
    assert.ok(recastAdventure && other.life === 18);
    assert.ok(!red.exile.some((card) => card.id === adventure));
    return true;
  }
  if (seat !== "red" || stack.length) return decide("pass");
  if (!adventure) {
    const stomp = choices.find((key) => key.startsWith("cast:") && /damage can't be prevented|Stomp deals/i.test(labels[key])
      && hands.red.some((card) => card.id === Number(key.split(":")[1]) && card.name === "Bonecrusher Giant"));
    if (stomp) { adventure = Number(stomp.split(":")[1]); return decide(stomp); }
  } else if (red.exile.some((card) => card.id === adventure)) {
    const legal = choices.filter((key) => key.startsWith(`cast:${adventure}:`));
    if (legal.length) {
      assert.equal(legal.length, 1);
      assert.ok(!/Stomp deals/i.test(labels[legal[0]]));
      recastAdventure = true;
      return decide(legal[0]);
    }
  }
  return decide(choices.find((key) => key.startsWith("land:")) || "pass");
}, 380);
console.log("Forge duel: Stomp resolves and exiles Bonecrusher Giant, then only the creature is castable from exile.");

const escapeSeats = [
  { id: "red", deck: [{ name: "Mountain", count: 22 }, { name: "Faithless Looting", count: 10 }, { name: "Phoenix of Ash", count: 8 }], controlled: true },
  publicCastSeats("Faithless Looting")[1],
];
let phoenix, escapeCancelled = false, escapePaid = false;
const fuel = [];
await smoke({ format: "cube", seats: escapeSeats }, (event, worker) => {
  const { type, prompt, seat, choices, players, hands, stack, instruction } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const red = players.find((p) => p.id === "red");
  if (type === "effect") {
    if (instruction.startsWith("Pay cost")) {
      assert.match(instruction, /Phoenix of Ash/);
      assert.ok(red.graveyard.some((card) => card.id === phoenix));
      assert.ok(!red.exile.length);
      assert.ok(!choices.includes(`choose:${phoenix}`));
      if (!escapeCancelled) { escapeCancelled = true; return decide("cancel"); }
      if (choices.includes("confirmSelection")) {
        assert.equal(fuel.length, 3);
        escapePaid = true;
        return decide("confirmSelection");
      }
      const choice = choices.findLast((key) => key.startsWith("choose:"));
      const id = Number(choice.split(":")[1]);
      assert.ok(red.graveyard.some((card) => card.id === id));
      fuel.push(id);
      return decide(choice);
    }
    assert.match(instruction, /discard/i);
    if (choices.includes("confirmSelection")) return decide("confirmSelection");
    if (seat === "red" && !phoenix) {
      const card = hands.red.find((card) => card.name === "Phoenix of Ash" && choices.includes(`choose:${card.id}`));
      if (card) { phoenix = card.id; return decide(`choose:${phoenix}`); }
    }
    return decide(choices.find((key) => key.startsWith("choose:")));
  }
  assert.equal(type, "priority");
  if (escapePaid && !stack.length) {
    assert.deepEqual(new Set(red.exile.map((card) => card.id)), new Set(fuel));
    assert.equal(red.battlefield.find((card) => card.id === phoenix)?.power, 3);
    return true;
  }
  if (seat !== "red" || stack.length) return decide("pass");
  const escape = phoenix && choices.find((key) => key.startsWith(`cast:${phoenix}:`));
  if (escape) return decide(escape);
  const land = choices.find((key) => key.startsWith("land:"));
  const looting = choices.find((key) => key.startsWith("cast:") &&
    hands.red.some((card) => card.name === "Faithless Looting" && card.id === Number(key.split(":")[1])));
  return decide(land || (red.graveyard.length < 5 || !phoenix ? looting : undefined) || "pass");
}, 500);
console.log("Forge duel: Escape cancels without paying, then exiles exactly three selected other cards and applies the escape bonus.");

const librarySeats = [
  { id: "blue", deck: [{ name: "Island", count: 24 }, { name: "Preordain", count: 8 }, { name: "Consider", count: 8 }], controlled: true },
  { id: "other", deck: [{ name: "Plains", count: 40 }], controlled: true },
];
let bottom;
let keep;
let bin;
let checkedScry = false;
await smoke({ format: "cube", seats: librarySeats }, (event, worker) => {
  const { type, prompt, seat, choices, labels, instruction, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) {
      const picks = choices.filter((key) => key.startsWith("choose:"));
      return decide(choices.includes("confirmSelection") ? "confirmSelection"
        : picks.find((key) => labels[key] === (seat === "blue" ? "Island" : "Plains")) ?? picks[0]);
    }
    assert.equal(seat, "blue");
    if (instruction.startsWith("Scry")) {
      if (!keep) {
        const top = choices.filter((choice) => choice.startsWith("choose:top:"));
        assert.equal(top.length, 2);
        bottom = Number(top[0].split(":").at(-1));
        keep = Number(top[1].split(":").at(-1));
        assert.ok(!hands.blue.some((c) => c.id === keep || c.id === bottom));
        return decide(top[1]);
      }
      if (choices.includes(`choose:away:${bottom}`)) return decide(`choose:away:${bottom}`);
      assert.equal(event.selection.length, 2);
      return decide("confirmArrangement");
    }
    assert.match(instruction, /^Surveil/);
    if (!bin) {
      const choice = choices.find((key) => key.startsWith("choose:away:"));
      bin = Number(choice.split(":").at(-1));
      assert.match(labels[choice], /^Graveyard · /);
      return decide(choice);
    }
    return decide("confirmArrangement");
  }
  assert.equal(type, "priority");
  if (keep && !checkedScry && !stack.length) {
    assert.ok(hands.blue.some((c) => c.id === keep));
    assert.ok(!hands.blue.some((c) => c.id === bottom));
    checkedScry = true;
  }
  if (bin && !stack.length) {
    assert.ok(players.find((p) => p.id === "blue").graveyard.some((c) => c.id === bin));
    assert.ok(!hands.blue.some((c) => c.id === bin));
    return true;
  }
  const spell = seat === "blue" && choices.find((key) => key.startsWith("cast:") &&
    hands.blue.some((card) => card.id === Number(key.split(":")[1]) && card.name === (checkedScry ? "Consider" : "Preordain")));
  return decide(spell || choices.find((key) => key.startsWith("land:")) || "pass");
}, 400);
console.log("Forge duel: players reorder the cards seen with Preordain and put the selected card in the graveyard with Consider.");

const triggerSeats = [
  { id: "white", deck: [{ name: "Plains", count: 12 }, { name: "Soul Warden", count: 14 }, { name: "Lunarch Veteran", count: 14 }], controlled: true },
  { id: "other", deck: [{ name: "Plains", count: 40 }], controlled: true },
];
let choseTrigger = false;
let confirmedTriggers = false;
let lifeWithBothTriggers;
await smoke({ format: "cube", seats: triggerSeats }, (event, worker) => {
  const { type, prompt, seat, choices, labels, instruction, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    assert.match(instruction, /^Order simultaneous triggers/);
    assert.equal(seat, "white");
    if (!choseTrigger) {
      assert.ok(choices.some((key) => labels[key].startsWith("Soul Warden · ")));
      choseTrigger = true;
      return decide(choices.find((key) => labels[key].startsWith("Lunarch Veteran · ")));
    }
    assert.match(event.selection[0], /^Lunarch Veteran · /);
    confirmedTriggers = true;
    return decide("confirmOrder");
  }
  assert.equal(type, "priority");
  if (confirmedTriggers) {
    const life = players.find((p) => p.id === "white").life;
    if (stack.length === 2) {
      assert.deepEqual(stack.map((item) => item.source), ["Lunarch Veteran", "Soul Warden"]);
      lifeWithBothTriggers ??= life;
      return decide("pass");
    }
    assert.equal(stack.length, 1);
    assert.equal(stack[0].source, "Soul Warden");
    assert.equal(life, lifeWithBothTriggers + 1);
    return true;
  }
  const white = players.find((p) => p.id === "white");
  const next = white.battlefield.some((c) => c.name === "Soul Warden") && !white.battlefield.some((c) => c.name === "Lunarch Veteran")
    ? "Lunarch Veteran" : "Soul Warden";
  const spell = seat === "white" && choices.find((key) => key.startsWith("cast:") &&
    hands.white.some((card) => card.id === Number(key.split(":")[1]) && card.name === next));
  return decide(spell || choices.find((key) => key.startsWith("land:")) || "pass");
}, 240);
console.log("Forge duel: the chosen simultaneous trigger resolves first, while the other remains on the stack.");

const mayTriggerSeats = [
  { id: "green", deck: [{ name: "Forest", count: 24 }, { name: "Reclamation Sage", count: 16 }], controlled: true },
  { id: "artifacts", deck: [{ name: "Memnite", count: 40 }], controlled: true },
];
let chosenArtifact, sparedArtifact, targetsChosen = 0, accepted = false, sawSageTrigger = false;
await smoke({ format: "cube", seats: mayTriggerSeats }, (event, worker) => {
  const { type, prompt, seat, choices, instruction, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const other = players.find((p) => p.id === "artifacts");
  if (type === "target") {
    assert.equal(seat, "green");
    assert.match(instruction, /Reclamation Sage/);
    assert.equal(other.battlefield.length, 2);
    assert.equal(choices.length, 2);
    chosenArtifact = other.battlefield[targetsChosen++].id;
    return decide(`target:c:${chosenArtifact}`);
  }
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    assert.equal(seat, "green");
    assert.match(instruction, /you may destroy target artifact/i);
    assert.ok(other.battlefield.some((card) => card.id === chosenArtifact));
    if (!sparedArtifact) { sparedArtifact = chosenArtifact; return decide("declineTrigger"); }
    accepted = true;
    return decide("confirmTrigger");
  }
  assert.equal(type, "priority");
  sawSageTrigger ||= stack.some((item) => item.source === "Reclamation Sage" && /you may destroy/i.test(item.description));
  if (accepted && !stack.length) {
    assert.ok(sawSageTrigger);
    assert.equal(targetsChosen, 2);
    assert.ok(other.graveyard.some((card) => card.id === chosenArtifact));
    assert.deepEqual(other.battlefield.map((card) => card.id), [sparedArtifact]);
    return true;
  }
  const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
    hands[seat].some((card) => card.id === Number(key.split(":")[1]) && card.name === name));
  const sage = seat === "green" && other.battlefield.length === 2 && targetsChosen === Number(Boolean(sparedArtifact))
    && !stack.length && cast("Reclamation Sage");
  const artifact = seat === "artifacts" && other.battlefield.length < 2 && !stack.length && cast("Memnite");
  return decide(sage || artifact || (seat === "green" && choices.find((key) => key.startsWith("land:"))) || "pass");
}, 380);
console.log("Forge duel: target chosen on stack, declining keeps it in play, and accepting destroys only the chosen artifact.");

const modalTriggerSeats = [
  { id: "blue", deck: [{ name: "Island", count: 24 }, { name: "Aether Channeler", count: 16 }], controlled: true },
  { id: "artifacts", deck: [{ name: "Memnite", count: 40 }], controlled: true },
];
let drawHandSize, drawChecked = false, bouncedId, bounceOnStack = false;
await smoke({ format: "cube", seats: modalTriggerSeats }, (event, worker) => {
  const { type, prompt, seat, choices, labels, instruction, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const other = players.find((p) => p.id === "artifacts");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    assert.equal(seat, "blue");
    assert.match(instruction, /^Choose 1 trigger mode.*Aether Channeler/);
    const bounce = choices.find((choice) => /Return another/.test(labels[choice]));
    assert.ok(choices.some((choice) => /Bird creature token/.test(labels[choice])));
    assert.ok(!choices.includes("cancel"), "A required triggered ability cannot be cancelled");
    if (drawChecked) { assert.ok(bounce); return decide(bounce); }
    assert.equal(bounce, undefined, "Cannot choose a mode without a legal target");
    drawHandSize = hands.blue.length;
    return decide(choices.find((choice) => /Draw a card/.test(labels[choice])));
  }
  if (type === "target") {
    assert.equal(seat, "blue");
    assert.match(instruction, /Aether Channeler.*Return another/);
    assert.equal(choices.length, 2, "The other Channeler and the opposing Memnite are legal");
    bouncedId = other.battlefield[0].id;
    return decide(`target:c:${bouncedId}`);
  }
  assert.equal(type, "priority");
  if (bouncedId) {
    bounceOnStack ||= stack.some((item) => item.source === "Aether Channeler" && /Return another|Memnite/i.test(item.description));
    if (!stack.length) {
      assert.ok(bounceOnStack);
      assert.ok(!other.battlefield.length);
      assert.ok(hands.artifacts.some((card) => card.id === bouncedId));
      assert.equal(players.find((p) => p.id === "blue").battlefield.filter((card) => card.name === "Aether Channeler").length, 2);
      return true;
    }
    return decide("pass");
  }
  if (drawHandSize !== undefined && !drawChecked && !stack.length) {
    assert.equal(hands.blue.length, drawHandSize + 1);
    drawChecked = true;
  }
  const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
    hands[seat].some((card) => card.id === Number(key.split(":")[1]) && card.name === name));
  return decide((seat === "blue" && (drawHandSize === undefined || other.battlefield.length) && !stack.length && cast("Aether Channeler"))
    || (seat === "artifacts" && drawChecked && !other.battlefield.length && !stack.length && cast("Memnite"))
    || (seat === "blue" && choices.find((key) => key.startsWith("land:"))) || "pass");
}, 400);
console.log("Forge duel: Channeler hides an illegal mode, draws on the first trigger, then chooses and bounces the chosen opposing permanent.");

const doubleModeSeats = [
  { id: "green", deck: [{ name: "Forest", count: 26 }, { name: "Titan of Industry", count: 14 }], controlled: true },
  { id: "artifacts", deck: [{ name: "Memnite", count: 40 }], controlled: true },
];
let undidTitanMode = false, destroyedByTitan, titanLifeTarget = false, titanOnStack = false;
await smoke({ format: "cube", seats: doubleModeSeats }, (event, worker) => {
  const { type, prompt, seat, choices, labels, instruction, selection, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const green = players.find((p) => p.id === "green"), other = players.find((p) => p.id === "artifacts");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    assert.equal(seat, "green");
    assert.match(instruction, /^Choose 2 trigger mode.*Titan of Industry/);
    assert.equal(choices.includes("confirmModes"), selection.length === 2);
    if (selection.length === 2) return decide("confirmModes");
    if (!selection.length) return decide(choices.find((choice) => /gains 5 life/.test(labels[choice])));
    if (!undidTitanMode) { undidTitanMode = true; return decide("undoMode"); }
    return decide(choices.find((choice) => /Destroy target/.test(labels[choice])));
  }
  if (type === "target") {
    assert.equal(seat, "green");
    if (!destroyedByTitan) {
      assert.match(instruction, /Destroy target/);
      destroyedByTitan = other.battlefield[0].id;
      return decide(`target:c:${destroyedByTitan}`);
    }
    assert.match(instruction, /gains 5 life/);
    titanLifeTarget = true;
    return decide(`target:p:${green.forgeId}`);
  }
  assert.equal(type, "priority");
  if (titanLifeTarget) {
    const item = stack.find((item) => item.source === "Titan of Industry");
    if (item) {
      assert.match(item.description, /Destroy[\s\S]*gains 5 life/i);
      titanOnStack = true;
      return decide("pass");
    }
    assert.ok(titanOnStack);
    assert.equal(green.life, 25);
    assert.ok(other.graveyard.some((card) => card.id === destroyedByTitan));
    return true;
  }
  const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
    hands[seat].some((card) => card.id === Number(key.split(":")[1]) && card.name === name));
  return decide((seat === "green" && other.battlefield.length && !stack.length && cast("Titan of Industry"))
    || (seat === "artifacts" && !other.battlefield.length && !stack.length && cast("Memnite"))
    || (seat === "green" && choices.find((key) => key.startsWith("land:"))) || "pass");
}, 540);
console.log("Forge duel: Titan requires two modes, can undo, and announces and resolves both chosen targets in card order.");

let titanModesConfirmed = false, shieldRecipient;
await smoke({ format: "cube", seats: doubleModeSeats }, (event, worker) => {
  const { type, prompt, seat, choices, labels, instruction, selection, hands, players, stack } = event;
  const decide = (action) => { assert.ok(choices.includes(action), `${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const green = players.find((p) => p.id === "green");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    assert.equal(seat, "green");
    if (!titanModesConfirmed) {
      if (!selection.length) return decide(choices.find((choice) => /shield counter/.test(labels[choice])));
      if (selection.length === 1) return decide(choices.find((choice) => /Rhino Warrior/.test(labels[choice])));
      assert.ok(!green.battlefield.some((card) => /Rhino/.test(card.name)));
      titanModesConfirmed = true;
      return decide("confirmModes");
    }
    assert.match(instruction, /Choose a creature you control.*shield/i);
    const titan = green.battlefield.find((card) => card.name === "Titan of Industry");
    const rhino = green.battlefield.find((card) => /Rhino/.test(card.name));
    assert.ok(rhino, "The earlier mode just created a new legal choice");
    assert.deepEqual(new Set(choices), new Set([`choose:${titan.id}`, `choose:${rhino.id}`]));
    shieldRecipient = rhino.id;
    return decide(`choose:${rhino.id}`);
  }
  assert.equal(type, "priority", "Picking a creature at resolution must not ask for a target");
  if (shieldRecipient && !stack.length) {
    const rhino = green.battlefield.find((card) => card.id === shieldRecipient);
    assert.ok(Object.entries(rhino.counters).some(([name, amount]) => /shield/i.test(name) && amount === 1));
    assert.equal(green.battlefield.find((card) => card.name === "Titan of Industry").counters, undefined);
    return true;
  }
  const titan = seat === "green" && !titanModesConfirmed && !stack.length && choices.find((key) => key.startsWith("cast:") &&
    hands.green.some((card) => card.id === Number(key.split(":")[1]) && card.name === "Titan of Industry"));
  return decide(titan || (seat === "green" && choices.find((key) => key.startsWith("land:"))) || "pass");
}, 540);
console.log("Forge duel: creature chosen on resolution can be the newly created Rhino and only that card shows a shield counter.");

const commandSeats = [
  { id: "caster", deck: [{ name: "Badlands", count: 24 }, { name: "Kolaghan's Command", count: 16 }], controlled: true },
  { id: "artifact", deck: [{ name: "Ornithopter", count: 40 }], controlled: true },
];
let commandInHand, destroyedId, commandCancelled = false, confirmCommand = false, commandOnStack = false;
await smoke({ format: "cube", seats: commandSeats }, (event, worker) => {
  const { type, seat, prompt, choices, labels, instruction, selection, players, hands, stack } = event;
  const decide = (key) => { assert.ok(choices.includes(key), `${type} ${instruction} missing ${key}: ${choices}`); worker.decide(prompt, key); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const own = players.find((p) => p.id === "caster");
  const opponent = players.find((p) => p.id === "artifact");
  if (type === "effect" && instruction.startsWith("Discard down to")) {
    return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
  }
  if (type === "effect") {
    assert.equal(seat, "caster");
    assert.match(instruction, /Choose 2 mode\(s\) · Kolaghan's Command/);
    assert.ok(hands.caster.some((card) => card.id === commandInHand) && !stack.length);
    assert.ok(!choices.some((key) => labels[key]?.includes("from your graveyard")));
    if (!selection.length) {
      assert.ok(!choices.includes("confirmModes"));
      return decide(choices.find((key) => labels[key]?.includes("2 damage")));
    }
    if (selection.length === 1) {
      assert.ok(!choices.some((key) => labels[key]?.includes("2 damage")));
      return decide(choices.find((key) => labels[key]?.includes("Destroy target artifact")));
    }
    return decide("confirmModes");
  }
  if (type === "target") {
    assert.ok(hands.caster.some((card) => card.id === commandInHand) && !stack.length);
    if (instruction.includes("Destroy target artifact")) {
      assert.ok(choices.every((key) => !key.startsWith("target:p:")));
      destroyedId = opponent.battlefield.at(-1).id;
      return decide(`target:c:${destroyedId}`);
    }
    assert.match(instruction, /2 damage/);
    if (!commandCancelled) {
      commandCancelled = true;
      return decide("cancel");
    }
    confirmCommand = true;
    return decide(choices.find((key) => key.startsWith("target:p:") && labels[key] === "artifact"));
  }
  assert.equal(type, "priority");
  if (commandOnStack && !stack.length) {
    assert.equal(opponent.life, 18);
    assert.ok(opponent.graveyard.some((card) => card.id === destroyedId));
    assert.ok(opponent.battlefield.some((card) => card.name === "Ornithopter"));
    assert.ok(own.graveyard.some((card) => card.id === commandInHand));
    return true;
  }
  if (commandCancelled && !confirmCommand) {
    assert.ok(own.battlefield.every((card) => !card.tapped));
    assert.ok(hands.caster.some((card) => card.id === commandInHand));
  }
  if (stack.some((item) => item.source === "Kolaghan's Command")) {
    assert.ok(confirmCommand);
    commandOnStack = true;
    return decide("pass");
  }
  const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
    hands[seat].some((card) => card.name === name && card.id === Number(key.split(":")[1])));
  if (seat === "artifact" && !commandInHand && opponent.battlefield.length + stack.length < 2) return decide(cast("Ornithopter") || "pass");
  if (seat === "caster") {
    const command = opponent.battlefield.length >= 2 && cast("Kolaghan's Command");
    if (command) { commandInHand = Number(command.split(":")[1]); return decide(command); }
    return decide(choices.find((key) => key.startsWith("land:")) || "pass");
  }
  return decide("pass");
}, 320);
console.log("Forge duel: pick two modes of Kolaghan's Command, cancel privately, then resolve both target groups in printed order.");

const confluenceSeats = [
  { id: "blue", deck: [{ name: "Island", count: 27 }, { name: "Mystic Confluence", count: 13 }], controlled: true },
  { id: "white", deck: [{ name: "Plains", count: 40 }], controlled: true },
];
let handAfterConfluence;
await smoke({ format: "cube", seats: confluenceSeats }, (event, worker) => {
  const { type, seat, prompt, choices, labels, instruction, selection, hands, players, stack } = event;
  const decide = (key) => { assert.ok(choices.includes(key), `${type} ${instruction} missing ${key}: ${choices}`); worker.decide(prompt, key); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    assert.equal(seat, "blue");
    assert.match(instruction, /Choose 3 mode\(s\) · Mystic Confluence/);
    if (selection.length < 3) {
      assert.equal(choices.filter((key) => key.startsWith("mode:")).length, 1);
      assert.ok(!choices.includes("confirmModes"));
      return decide(choices.find((key) => labels[key] === "Draw a card."));
    }
    assert.deepEqual(selection, ["Draw a card.", "Draw a card.", "Draw a card."]);
    return decide("confirmModes");
  }
  assert.equal(type, "priority");
  if (stack.some((item) => item.source === "Mystic Confluence")) {
    handAfterConfluence ??= hands.blue.length;
    return decide("pass");
  }
  if (handAfterConfluence !== undefined) {
    assert.equal(hands.blue.length, handAfterConfluence + 3);
    assert.ok(players.find((p) => p.id === "blue").graveyard.some((card) => card.name === "Mystic Confluence"));
    return true;
  }
  const spell = seat === "blue" && choices.find((key) => key.startsWith("cast:") &&
    hands.blue.some((card) => card.name === "Mystic Confluence" && card.id === Number(key.split(":")[1])));
  return decide(spell || choices.find((key) => key.startsWith("land:")) || "pass");
}, 360);
console.log("Forge duel: Mystic Confluence allows a mode to be chosen three times and actually draws three cards.");

const seedsSeats = [
  { id: "caster", deck: [{ name: "Savannah", count: 24 }, { name: "Seeds of Strength", count: 16 }], controlled: true },
  { id: "artifact", deck: [{ name: "Ornithopter", count: 40 }], controlled: true },
];
let groupsChosen = 0, seedsOnStack = false;
await smoke({ format: "cube", seats: seedsSeats }, (event, worker) => {
  const { type, seat, prompt, choices, players, hands, instruction, stack } = event;
  const decide = (key) => { assert.ok(choices.includes(key), `${type} ${instruction} missing ${key}: ${choices}`); worker.decide(prompt, key); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  if (type === "effect" && instruction.startsWith("Discard down to")) {
    return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
  }
  const field = players.find((p) => p.id === "artifact").battlefield;
  if (type === "target") {
    assert.equal(seat, "caster");
    assert.ok(instruction.includes(`(${groupsChosen + 1})`));
    const selected = field[groupsChosen === 1 ? 1 : 0];
    groupsChosen++;
    return decide(`target:c:${selected.id}`);
  }
  assert.equal(type, "priority");
  if (seedsOnStack && !stack.length) {
    assert.equal(groupsChosen, 3);
    assert.deepEqual(field.map((card) => card.power), [2, 1]);
    return true;
  }
  if (stack.some((item) => item.source === "Seeds of Strength")) {
    seedsOnStack = true;
    return decide("pass");
  }
  const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
    hands[seat].some((card) => card.name === name && card.id === Number(key.split(":")[1])));
  if (seat === "artifact" && field.length + stack.length < 2) return decide(cast("Ornithopter") || "pass");
  if (seat === "caster") return decide((field.length === 2 && cast("Seeds of Strength")) || choices.find((key) => key.startsWith("land:")) || "pass");
  return decide("pass");
}, 280);
console.log("Forge duel: three separate target groups in one nonmodal spell, with the same creature chosen twice.");

const escalateSeats = [
  { id: "caster", deck: [{ name: "Swamp", count: 26 }, { name: "Collective Brutality", count: 14 }], controlled: true },
  { id: "opponent", deck: [{ name: "Memnite", count: 40 }], controlled: true },
];
let brutalityOnStack = false, cancelledEscalate = false, checkedCancel = false;
let discardedForModes = [], brutalityId, killedByBrutality;
await smoke({ format: "cube", seats: escalateSeats }, (event, worker) => {
  const { type, seat, prompt, choices, players, hands, instruction, stack, labels, selection } = event;
  const decide = (key) => { assert.ok(choices.includes(key), `${type} ${instruction} missing ${key}: ${choices}`); worker.decide(prompt, key); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const caster = players.find((p) => p.id === "caster");
  const opponent = players.find((p) => p.id === "opponent");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((key) => key.startsWith("choose:")));
    if (instruction.startsWith("Pay cost")) {
      const count = cancelledEscalate ? 2 : 1;
      assert.match(instruction, cancelledEscalate ? /Collective Brutality.*Discard two cards/ : /Collective Brutality.*Discard a card/);
      assert.ok(!stack.length && caster.battlefield.every((card) => !card.tapped), "The cost prompt does not pay or reveal the spell");
      assert.ok(!choices.includes(`choose:${brutalityId}`), "It cannot pay for itself");
      if (!selection.length) discardedForModes = [];
      if (selection.length < count) {
        const pick = choices.find((key) => key.startsWith("choose:") && labels[key] === "Swamp") || choices.find((key) => key.startsWith("choose:"));
        discardedForModes.push(Number(pick.split(":")[1]));
        return decide(pick);
      }
      if (!cancelledEscalate) { cancelledEscalate = true; return decide("cancel"); }
      return decide("confirmSelection");
    }
    assert.match(instruction, /Choose 1–3 mode\(s\) · Collective Brutality/);
    if (selection.length === 0) return decide(choices.find((key) => labels[key]?.includes("loses 2 life")));
    if (selection.length === 1) return decide(choices.find((key) => labels[key]?.includes("-2/-2")));
    if (cancelledEscalate && selection.length === 2) return decide(choices.find((key) => labels[key]?.includes("reveals their hand")));
    assert.match(instruction, cancelledEscalate ? /Cost:.*Discard two cards/ : /Cost:.*Discard a card/);
    return decide("confirmModes");
  }
  if (type === "target") {
    if (instruction.includes("-2/-2")) {
      killedByBrutality = opponent.battlefield[0].id;
      return decide(`target:c:${killedByBrutality}`);
    }
    return decide(choices.find((key) => key.startsWith("target:p:") && labels[key] === "opponent"));
  }
  assert.equal(type, "priority");
  if (cancelledEscalate && !checkedCancel) {
    assert.ok(discardedForModes.every((id) => hands.caster.some((c) => c.id === id)) && hands.caster.some((c) => c.id === brutalityId));
    assert.ok(caster.battlefield.every((card) => !card.tapped) && !stack.length && !caster.graveyard.length);
    checkedCancel = true;
  }
  if (stack.some((item) => item.source === "Collective Brutality")) {
    assert.deepEqual(caster.graveyard.map((card) => card.id).toSorted(), discardedForModes.toSorted());
    assert.equal(discardedForModes.length, 2);
    assert.equal(caster.battlefield.filter((card) => card.tapped).length, 2);
    brutalityOnStack = true; return decide("pass");
  }
  if (brutalityOnStack) {
    assert.ok(checkedCancel);
    assert.equal(caster.life, 22);
    assert.equal(opponent.life, 18);
    assert.ok(opponent.graveyard.some((card) => card.id === killedByBrutality));
    return true;
  }
  const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
    hands[seat].some((card) => card.name === name && card.id === Number(key.split(":")[1])));
  if (seat === "opponent") return decide((!opponent.battlefield.length && !stack.length && cast("Memnite")) || "pass");
  const brutality = opponent.battlefield.length && hands.caster.length >= 3 && cast("Collective Brutality");
  if (brutality) { brutalityId = Number(brutality.split(":")[1]); return decide(brutality); }
  return decide(choices.find((key) => key.startsWith("land:")) || "pass");
}, 280);
console.log("Forge duel: a two-mode Collective Brutality is cancelled for free; a three-mode cast pays exactly the two chosen cards.");

const spreeSeats = [
  { id: "blue", deck: [{ name: "Island", count: 26 }, { name: "Memnite", count: 7 }, { name: "Three Steps Ahead", count: 7 }], controlled: true },
  { id: "opponent", deck: [{ name: "Plains", count: 40 }], controlled: true },
];
let checkedSpreeLimit = false, showedSpreeCost = false, lootedSpree = false, spreeStack = false;
await smoke({ format: "cube", seats: spreeSeats }, (event, worker) => {
  const { type, seat, prompt, choices, labels, instruction, selection, players, hands, stack } = event;
  const decide = (key) => { assert.ok(choices.includes(key), `${type} ${instruction} missing ${key}: ${choices}`); worker.decide(prompt, key); return false; };
  if (type === "openingHand") return decide("keep");
  if (type === "attackers" || type === "blockers") return decide("confirmCombat");
  const blue = players.find((p) => p.id === "blue");
  const lands = blue.battlefield.filter((c) => c.name === "Island");
  const creatures = blue.battlefield.filter((c) => c.name === "Memnite");
  if (type === "effect") {
    if (instruction.startsWith("Discard down to") || instruction.startsWith("Choose cards to discard")) {
      if (instruction.startsWith("Choose cards to discard")) lootedSpree = true;
      return decide(choices.includes("confirmSelection") ? "confirmSelection"
        : choices.find((key) => key.startsWith("choose:") && labels[key] === "Island") || choices.find((key) => key.startsWith("choose:")));
    }
    assert.match(instruction, /Three Steps Ahead.*Cost:/);
    const mode = (phrase) => choices.find((key) => key.startsWith("mode:") && labels[key].includes(phrase));
    if (!selection.length) {
      assert.match(labels[mode("Draw two cards")], /^\+/);
      assert.ok(mode("a token that's a copy"), "Each mode is affordable on its own");
      assert.ok(!choices.includes("confirmModes"));
      return decide(mode("Draw two cards"));
    }
    if (selection.length === 1 && lands.length === 4) {
      assert.equal(mode("a token that's a copy"), undefined, "The two additional costs are not affordable together");
      checkedSpreeLimit = true;
      return decide("cancel");
    }
    if (selection.length === 1) return decide(mode("a token that's a copy"));
    showedSpreeCost = true;
    return decide("confirmModes");
  }
  if (type === "target") return decide(`target:c:${creatures[0].id}`);
  assert.equal(type, "priority", instruction);
  if (stack.some((item) => item.source === "Three Steps Ahead")) {
    assert.equal(lands.filter((card) => card.tapped).length, 6, "Base and both additional mana costs are paid once");
    spreeStack = true;
    return decide("pass");
  }
  if (spreeStack && !stack.length) {
    assert.ok(checkedSpreeLimit && showedSpreeCost && lootedSpree);
    assert.equal(creatures.length, 2);
    return true;
  }
  if (seat !== "blue") return decide("pass");
  const cast = (name) => choices.find((key) => key.startsWith("cast:") && hands.blue.some((card) =>
    card.name === name && card.id === Number(key.split(":")[1])));
  if (lands.length < 3) assert.equal(cast("Three Steps Ahead"), undefined);
  const required = checkedSpreeLimit ? 6 : 4;
  if (lands.filter((card) => !card.tapped).length === required && creatures.length && cast("Three Steps Ahead")) return decide(cast("Three Steps Ahead"));
  return decide((!creatures.length && cast("Memnite")) || (lands.length < required && choices.find((key) => key.startsWith("land:"))) || "pass");
}, 400);
console.log("Forge duel: Three Steps Ahead rejects unaffordable Spree combinations and pays six mana for two selected modes.");

for (const { spell, land, creature, size, withX, lethal, damage } of [
  { spell: "Rolling Thunder", land: "Mountain", creature: "Ornithopter", size: 5, withX: true, lethal: 2, damage: 3 },
  { spell: "Electrolyze", land: "Volcanic Island", creature: "Memnite", size: 3, withX: false, lethal: 1, damage: 2 },
]) {
  const splitSeats = [
    { id: "red", deck: [{ name: land, count: 30 }, { name: spell, count: 10 }], controlled: true },
    { id: "opponent", deck: [{ name: creature, count: 40 }], controlled: true },
  ];
  let spellInHand, creatureId, handOnStack, retryPrompt, back = false, undid = false;
  await smoke({ format: "cube", seats: splitSeats }, (event, worker) => {
    const { type, seat, prompt, choices, players, hands, instruction, stack, labels, selection, amountMax } = event;
    const decide = (key) => { assert.ok(choices.includes(key), `${type} ${instruction} missing ${key}: ${choices}`); worker.decide(prompt, key); return false; };
    if (type === "reject") {
      assert.equal(prompt, retryPrompt);
      back = true;
      worker.decide(prompt, "backToTargets");
      return false;
    }
    if (type === "openingHand") return decide("keep");
    if (type === "attackers" || type === "blockers") return decide("confirmCombat");
    if (type === "effect" && instruction.startsWith("Discard down to")) {
      const picks = choices.filter((key) => key.startsWith("choose:"));
      return decide(choices.includes("confirmSelection") ? "confirmSelection" : picks.find((key) => labels[key] === land) ?? picks[0]);
    }
    if (type === "castX") {
      assert.ok(withX);
      return decide("x:3");
    }
    const own = players.find((p) => p.id === "red");
    const opposing = players.find((p) => p.id === "opponent");
    if (type === "target") {
      assert.equal(seat, "red");
      assert.match(instruction, new RegExp(`${damage} to divide`));
      assert.ok(hands.red.some((card) => card.id === spellInHand) && !stack.length);
      assert.equal(own.battlefield.filter((card) => !card.tapped).length, size);
      if (back && !undid) {
        undid = true;
        assert.equal(selection.length, 2);
        return decide("undoChoice");
      }
      if (!selection.length) {
        creatureId = opposing.battlefield[0].id;
        return decide(`target:c:${creatureId}`);
      }
      if (selection.length === 1) return decide(choices.find((key) => key.startsWith("target:p:") && labels[key] === "opponent"));
      if (!withX) assert.ok(choices.every((key) => !key.startsWith("target:")));
      return decide("confirmTargets");
    }
    if (type === "effect") {
      assert.ok(withX, "If every chosen target gets one, no amount prompt is needed");
      assert.match(instruction, new RegExp(`Assign damage to ${creature}`));
      assert.equal(amountMax, 2);
      assert.ok(hands.red.some((card) => card.id === spellInHand) && !stack.length);
      if (!retryPrompt) {
        retryPrompt = prompt;
        worker.decide(prompt, "amount:3");
      } else {
        assert.ok(back && undid);
        worker.decide(prompt, "amount:2");
      }
      return false;
    }
    assert.equal(type, "priority");
    const spellOnStack = stack.find((item) => item.source === spell);
    if (spellOnStack) {
      assert.match(spellOnStack.description, new RegExp(`${creature}.*\\(${lethal} damage\\)`));
      assert.match(spellOnStack.description, /opponent.*\(1 damage\)/);
      handOnStack ??= hands.red.length;
      return decide("pass");
    }
    if (handOnStack !== undefined) {
      assert.equal(opposing.life, 19);
      assert.ok(opposing.graveyard.some((card) => card.id === creatureId));
      assert.ok(own.graveyard.some((card) => card.id === spellInHand));
      assert.equal(hands.red.length, handOnStack + (withX ? 0 : 1));
      return true;
    }
    const cast = (name) => choices.find((key) => key.startsWith("cast:") &&
      hands[seat].some((card) => card.name === name && card.id === Number(key.split(":")[1])));
    if (seat === "opponent" && !opposing.battlefield.length && !stack.length) return decide(cast(creature) || "pass");
    if (seat === "red" && !stack.length) {
      const play = opposing.battlefield.length && own.battlefield.filter((card) => !card.tapped).length === size && cast(spell);
      if (play) { spellInHand = Number(play.split(":")[1]); return decide(play); }
      const addLand = own.battlefield.length < size && choices.find((key) => key.startsWith("land:"));
      return decide(addLand || "pass");
    }
    return decide("pass");
  }, 430);
  console.log(`Forge duel: ${spell} splits ${damage} damage; ${creature} gets ${lethal} and opponent gets 1.`);
}

const commanderName = "Isamaru, Hound of Konda";
for (const [removal, basic, destination, moveToCommand] of [
  ["Lightning Bolt", "Mountain", "graveyard", false],
  ["Swords to Plowshares", "Plains", "exile", true],
  ["Unsummon", "Island", "hand", true]
]) {
  const seats = ["attacker", "defender", "control", "other"].map((id) => ({
    id, commander: commanderName, controlled: true,
    deck: id === "control" ? [{ name: basic, count: 56 }, { name: removal, count: 43 }] : [{ name: "Plains", count: 99 }]
  }));
  let commanderId, removalCast = false, zoneChoice = false, trackedDamage = false;
  await smoke({ format: "commander", seats }, (event, worker) => {
    const { type, prompt, seat, choices, players, hands, stack, instruction, selection } = event;
    const decide = (action) => { assert.ok(choices.includes(action), `${removal}: ${type} ${instruction}: ${action}`); worker.decide(prompt, action); return false; };
    if (type === "openingHand") return decide("keep");
    const attacker = players.find((player) => player.id === "attacker");
    const defender = players.find((player) => player.id === "defender");
    const cast = (id) => choices.find((key) => key.startsWith(`cast:${id}:`));
    commanderId ??= attacker.commanders?.[0]?.id;
    assert.ok(commanderId);
    if (type === "attackers") {
      const attack = seat === "attacker" && !trackedDamage && !selection.length
        && choices.find((key) => key === `attack:${commanderId}:p:${defender.forgeId}`);
      return decide(attack || "confirmCombat");
    }
    if (type === "blockers") return decide("confirmCombat");
    if (type === "target") {
      assert.equal(seat, "control");
      return decide(`target:c:${commanderId}`);
    }
    if (type === "effect") {
      if (instruction.startsWith("Discard down to")) return decide(choices.includes("confirmSelection") ? "confirmSelection" : choices.find((choice) => choice.startsWith("choose:")));
      assert.equal(seat, "attacker");
      assert.match(instruction, /Move Isamaru.*to the command zone/);
      assert.ok(removalCast && trackedDamage && !zoneChoice);
      zoneChoice = true;
      return decide(moveToCommand ? "confirmCommandZone" : "declineCommandZone");
    }
    assert.equal(type, "priority");
    if (defender.life === 38) {
      assert.deepEqual(defender.commanderDamage, [{ commanderId, owner: "attacker", name: commanderName, damage: 2 }]);
      assert.equal(attacker.commanders[0].tax, 2);
      trackedDamage = true;
    }
    if (zoneChoice && !stack.length) {
      assert.ok(trackedDamage);
      assert.ok((moveToCommand ? attacker.command : attacker[destination]).some((card) => card.id === commanderId));
      assert.ok(!attacker.battlefield.some((card) => card.id === commanderId));
      return true;
    }
    if (stack.length) return decide("pass");
    if (seat === "attacker" && attacker.command.some((card) => card.id === commanderId) && cast(commanderId)) return decide(cast(commanderId));
    const shot = !removalCast && trackedDamage && seat === "control" && hands.control.filter((card) => card.name === removal).map((card) => cast(card.id)).find(Boolean);
    if (shot) { removalCast = true; return decide(shot); }
    return decide((seat === "attacker" || seat === "control") && choices.find((key) => key.startsWith("land:")) || "pass");
  }, 420, (event) => event.choices.find((choice) => event.labels[choice] === (event.seat === "attacker" ? "Play first" : "Start with attacker")));
  console.log(`Forge Commander: damage and tax tracked; owner chooses where Isamaru goes after ${removal}.`);
}

let commanderStarter;
await smoke({ format: "commander", seats: [0, 1, 2, 3].map((n) => ({ id: `seat-${n}`, commander: "Tatyova, Benthic Druid", deck: [{ name: "Island", count: 49 }, { name: "Forest", count: 50 }], controlled: true })) }, (event, worker) => {
  assert.deepEqual(event.players.map((p) => p.life), [40, 40, 40, 40]);
  assert.ok(event.players.every((p) => p.command.some((c) => c.name === "Tatyova, Benthic Druid")));
  if (event.type === "openingHand") { worker.decide(event.prompt, "keep"); return false; }
  assert.equal(event.type, "priority");
  assert.equal(event.activeSeat, commanderStarter);
  return true;
}, 15, (event) => {
  assert.equal(event.choices.length, 4);
  const choice = event.choices.find((key) => event.labels[key].startsWith("Start with "));
  commanderStarter = event.labels[choice].slice("Start with ".length);
  return choice;
});
console.log("Forge Commander: the chosen player starts at a four-seat table with 40 life and actual command zones.");
