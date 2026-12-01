import assert from "node:assert/strict";
import { createForgeSessions } from "./sessions.mjs";

let emit;
const submitted = [];
const history = new Map();
const loadResult = (id) => history.get(id);
let storedActivity;
const sessions = createForgeSessions({ loadResult, saveResult: (id, result, activity) => {
  history.set(id, result);
  storedActivity = activity;
}, launch: (_setup, listener) => {
  emit = listener;
  return { decide: (...args) => Boolean(submitted.push(args)) };
} });
assert.equal(sessions.isActive("game"), false);
sessions.start({ id: "game", format: "Vintage Cube", players: ["me", "them"].map((userId) => ({ userId })) });
assert.equal(sessions.isActive("game"), true);
emit({ type: "target", prompt: 7, seat: "me", hands: { me: ["Lightning Bolt"], them: ["Forest"] },
  instruction: "Choose a target for Lightning Bolt", choices: ["target:p:1", "cancel"], labels: { "target:p:1": "them" }, selection: ["private"],
  replayDigest: "private checkpoint" });
const other = sessions.read("game", "them");
assert.deepEqual(other.hand, ["Forest"]);
assert.deepEqual(other.choices, []);
assert.deepEqual(other.labels, {});
assert.deepEqual(other.selection, []);
assert.equal(other.instruction, "");
assert.equal(other.hands, undefined);
assert.equal(other.replayDigest, undefined);
assert.equal(sessions.read("game", "me").replayDigest, undefined);
assert.throws(() => sessions.decide("game", "them", { prompt: 7, action: "target:p:1" }), /Wait/);
assert.throws(() => sessions.decide("game", "me", { prompt: 7, action: "target:p:2" }), /not available/);
sessions.decide("game", "me", { prompt: 7, action: "target:p:1" });
assert.throws(() => sessions.decide("game", "me", { prompt: 7, action: "target:p:1" }), /no longer open/);
assert.deepEqual(submitted, [[7, "target:p:1"]]);
assert.deepEqual(sessions.read("game", "me").choices, []);
emit({ type: "effect", prompt: 8, seat: "me", hands: { me: [], them: ["Forest"] },
  choices: ["choose:91"], labels: { "choose:91": "Name from shuffled library" },
  instruction: "Search your library", selection: ["Another private name"] });
assert.deepEqual(sessions.read("game", "me").labels, { "choose:91": "Name from shuffled library" });
assert.doesNotMatch(JSON.stringify(sessions.read("game", "them")), /shuffled library|Search your library|Another private name|choose:91/);
assert.throws(() => sessions.decide("game", "them", { prompt: 8, action: "choose:91" }), /Wait/);
emit({ type: "effect", prompt: 9, seat: "me", hands: { me: [], them: ["Forest"] },
  choices: ["choose:top:44", "choose:away:44", "confirmArrangement"],
  labels: { "choose:top:44": "Top · Library card name", "choose:away:44": "Graveyard · Library card name" },
  handReveals: { them: { id: 1, owner: "another-seat", cards: ["Private hand card name"] } },
  instruction: "Surveil 1", selection: [] });
assert.match(JSON.stringify(sessions.read("game", "me")), /Library card name/);
assert.doesNotMatch(JSON.stringify(sessions.read("game", "them")), /Library card name|choose:top:44|Surveil 1/);
assert.equal(sessions.read("game", "them").handReveal.cards[0], "Private hand card name");
assert.doesNotMatch(JSON.stringify(sessions.read("game", "me")), /Private hand card name|handReveals/);
emit({ type: "effect", prompt: 10, seat: "me", hands: { me: ["Kolaghan's Command"], them: ["Forest"] },
  choices: ["mode:1", "cancel"], labels: { "mode:1": "Destroy target artifact" },
  instruction: "Choose two modes for Kolaghan's Command", selection: ["Deal 2 damage"] });
assert.match(JSON.stringify(sessions.read("game", "me")), /Kolaghan's Command/);
assert.doesNotMatch(JSON.stringify(sessions.read("game", "them")), /Kolaghan|Deal 2 damage|mode:1|Destroy target artifact/);
assert.throws(() => sessions.decide("game", "them", { prompt: 10, action: "mode:1" }), /Wait/);
emit({ type: "effect", prompt: 11, seat: "me", hands: { me: [], them: ["Forest"] },
  choices: ["backToTargets", "cancel"], instruction: "Assign damage", amountMax: 50 });
assert.equal(sessions.read("game", "me").amountMax, 50);
assert.equal(sessions.read("game", "them").amountMax, undefined);
assert.throws(() => sessions.decide("game", "them", { prompt: 11, action: "amount:50" }), /Wait/);
for (const action of ["amount:0", "amount:51", "amount:-1", "amount:1.5", "amount:010", "amount:1\n"]) {
  assert.throws(() => sessions.decide("game", "me", { prompt: 11, action }), /not available/);
}
sessions.decide("game", "me", { prompt: 11, action: "amount:50" });
assert.deepEqual(submitted.at(-1), [11, "amount:50"]);
assert.equal(sessions.read("game", "me").amountMax, undefined);
const combat = [{ attacker: 5, defenderKind: "player", defender: 2, blocked: false, blockers: [] }];
emit({ type: "blockers", prompt: 12, seat: "them", hands: { me: [], them: [] }, choices: ["unblock:8:5", "confirmCombat"],
  combat, instruction: "Declare blockers", selection: ["Private draft blocker"] });
assert.deepEqual(sessions.read("game", "me").combat, combat);
assert.deepEqual(sessions.read("game", "them").combat, combat);
assert.deepEqual(sessions.read("game", "me").selection, []);
assert.deepEqual(sessions.read("game", "me").choices, []);
assert.deepEqual(sessions.read("game", "them").selection, ["Private draft blocker"]);
emit({ type: "priority", prompt: 13, seat: "them", hands: { me: [], them: [] }, choices: ["pass"] });
emit({ type: "finished", winner: "them", plays: { me: 3, them: 4 } });
assert.equal(sessions.isActive("game"), false);
assert.equal(sessions.read("game", "me").winner, "them");
assert.ok(storedActivity.startedAt > 0);
assert.deepEqual(storedActivity.plays, { me: 3, them: 4 });
const recovered = createForgeSessions({ loadResult });
assert.deepEqual(recovered.read("game", "me"), { status: "finished", winner: "them", finishedAt: history.get("game").finishedAt });
recovered.start({ id: "game" });
console.log("Forge sessions: private decisions are seat-scoped and engine outcomes survive a new session manager.");

const workers = new Map();
const parallel = createForgeSessions({ maxActive: 2, launch: (setup, notify) => {
  workers.set(setup.seats[0].id, notify);
  return { decide: () => true };
} });
const table = (id) => ({ id, format: "Vintage Cube", players: [{ userId: id }, { userId: id + "-opponent" }] });
parallel.start(table("one"));
parallel.start(table("two"));
assert.throws(() => parallel.start(table("three")), /All Forge tables/);
workers.get("one")({ type: "priority", prompt: 1, seat: "one", hands: { one: ["Island"] }, choices: ["pass"] });
workers.get("two")({ type: "priority", prompt: 1, seat: "two", hands: { two: ["Forest"] }, choices: ["pass"] });
assert.deepEqual(parallel.read("one", "one").hand, ["Island"]);
assert.deepEqual(parallel.read("two", "two").hand, ["Forest"]);
assert.throws(() => parallel.decide("two", "one", { prompt: 1, action: "pass" }), /Wait/);
workers.get("one")({ type: "finished", winner: "one" });
for (let i = 0; i < 32; i++) {
  const id = "round-" + i;
  parallel.start(table(id));
  workers.get(id)({ type: "finished", winner: id });
}
assert.equal(parallel.read("two", "two").status, "playing");
console.log("Forge sessions: parallel workers isolate seats, release capacity, and never evict a live table.");

let saved, notify, writeError = false, removed = false;
const durable = createForgeSessions({ loadResult, journals: {
  save: (_id, journal) => {
    if (writeError) throw new Error("Simulated disk full");
    saved = structuredClone(journal);
  },
  discard: () => { removed = true; }
}, saveResult: (id, result) => history.set(id, result).get(id), launch: (setup, listener) => {
  assert.match(setup.replaySeed, /^[a-f0-9]{64}$/);
  notify = listener;
  return { decide: (_prompt, action) => { assert.equal(saved.rows.at(-1).action, action); return true; } };
} });
durable.start({ ...table("durable"), engine: "forge" });
notify({ type: "priority", prompt: 1, seat: "durable", hands: {}, choices: ["pass"], replayDigest: "1".repeat(64) });
assert.match(saved.rows[0].fingerprint, /^[a-f0-9]{64}$/);
assert.equal(saved.rows[0].action, undefined);
writeError = true;
assert.throws(() => durable.decide("durable", "durable", { prompt: 1, action: "pass" }), /could not be saved/);
assert.equal(saved.rows[0].action, undefined);
assert.equal(durable.read("durable", "durable").pending, false);
writeError = false;
durable.decide("durable", "durable", { prompt: 1, action: "pass" });
notify({ type: "finished", winner: "durable" });
assert.equal(loadResult("durable").winner, "durable");
assert.equal(removed, true);
console.log("Forge sessions: a decision only reaches Forge after its journal is saved; durable results release the journal.");

let late, closed = 0, discarded = 0;
const idle = createForgeSessions({
  journals: { discard: () => discarded++ },
  launch: (_setup, listener) => { late = listener; return { close: () => closed++ }; },
  saveResult: () => assert.fail("A cancelled worker must not record a result.")
});
idle.start(table("idle"));
idle.abort("idle");
late({ type: "finished", winner: "idle" });
assert.equal(closed, 1);
assert.equal(discarded, 1);
assert.equal(idle.read("idle", "idle").status, "available");
idle.abort("idle-on-disk");
assert.equal(discarded, 2, "An expired match does not need a live worker to discard its journal.");
