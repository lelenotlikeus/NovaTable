import assert from "node:assert/strict";
import { forgeCheckpoint, replayForge, startForge } from "./worker.mjs";

const deck = (cards) => Object.entries(cards).map(([name, count]) => ({ name, count }));

function record(setup) {
  const journal = [], recent = [];
  let mulligans = 0, cast = false, arranged = false, stopped;
  return new Promise((resolve, reject) => {
    const worker = startForge(setup, (event) => {
      try {
        assert.ok(!["error", "finished"].includes(event.type), event.message ?? event.type);
        if (stopped) { worker.close(); resolve({ ...stopped, next: event, journal }); return; }
        if (event.seat === "blue" && event.phase === "MAIN1") {
          recent.push(`${event.turn}: ${event.type}; ${event.hands.blue.map((card) => card.name)}; ${event.choices}`);
          if (recent.length > 8) recent.shift();
        }
        assert.ok(journal.length < 260, `The replay fixture did not reach a decision (${cast}, ${arranged})\n${recent.join("\n")}`);
        const checkpoint = { prompt: event.prompt, fingerprint: forgeCheckpoint(event) };
        journal.push(checkpoint);
        const choose = (action) => {
          assert.ok(event.choices.includes(action), `${event.type} (${event.instruction}): ${action}`);
          checkpoint.action = action;
          assert.equal(worker.decide(event.prompt, action), true);
        };
        if (event.type === "startChoice") {
          if (setup.format === "commander") return choose(`start:p:${event.players.find(({ id }) => id === "blue").forgeId}`);
          return choose(event.seat === "blue" ? "startPlay" : "startDraw");
        }
        if (event.type === "openingHand") {
          if (event.seat === "blue" && mulligans < (setup.format === "commander" ? 2 : 1)) {
            mulligans++; return choose("mulligan");
          }
          return choose("keep");
        }
        if (event.type === "bottom") return choose(event.choices.includes("confirmBottom") ? "confirmBottom" : event.choices[0]);
        if (event.type === "attackers" || event.type === "blockers") return choose("confirmCombat");
        if (event.type === "effect") {
          assert.ok(cast);
          if (!arranged) {
            arranged = true;
            const move = event.choices.find((choice) => choice.startsWith("choose:"));
            assert.ok(move);
            return choose(move);
          }
          const action = event.choices.find((choice) => choice.startsWith("confirm"));
          assert.ok(action);
          stopped = { event, action };
          assert.equal(worker.decide(event.prompt, action), true);
          return;
        }
        assert.equal(event.type, "priority");
        if (event.seat === "blue" && event.activeSeat === "blue" && event.phase === "MAIN1" && !cast && !event.stack.length) {
          const land = event.choices.find((choice) => choice.startsWith("land:") && event.hands.blue.some((card) =>
            card.name === "Island" && choice === `land:${card.id}`));
          if (land) return choose(land);
          const spell = event.choices.find((choice) => choice.startsWith("cast:") && event.hands.blue.some((card) =>
            ["Ponder", "Opt"].includes(card.name) && choice.startsWith(`cast:${card.id}:`)));
          if (spell) { cast = true; return choose(spell); }
        }
        choose("pass");
      } catch (error) { worker.close(); reject(error); }
    });
  });
}

function resume(setup, rows, afterReplay) {
  return new Promise((resolve, reject) => {
    let first;
    const worker = replayForge(setup, rows, (event) => {
      try {
        if (!first && afterReplay) {
          first = event;
          assert.equal(event.type, "effect", event.message);
          assert.equal(worker.decide(event.prompt, afterReplay), true);
          return;
        }
        worker.close(); resolve(first ? { event: first, next: event } : event);
      } catch (error) { worker.close(); reject(error); }
    });
    assert.equal(worker.decide(1, "startPlay"), false, "No external actions are accepted during replay");
  });
}

for (const format of ["cube", "commander"]) {
  const commander = format === "commander";
  const setup = { format, handReveals: true, replaySeed: "b82f".repeat(16), seats: [
    { id: "blue", controlled: true, commander: "Talrand, Sky Summoner",
      deck: deck(commander ? { Island: 49, Mountain: 10, Ponder: 20, Opt: 20 } : { Island: 22, Mountain: 2, Ponder: 8, Opt: 8 }) },
    ...(commander ? ["green", "red", "west"] : ["green"]).map((id) => ({ id, controlled: true,
      commander: "Atraxa, Praetors' Voice", deck: deck(commander ? { Forest: 49, Swamp: 50 } : { Forest: 20, Swamp: 20 }) }))
  ] };
  const saved = await record(setup);
  const restored = await resume(setup, saved.journal, saved.action);
  assert.deepEqual(restored, { event: saved.event, next: saved.next }, "The restored worker must display the same prompt and accept the next decision");
  if (!commander) {
    const changed = saved.journal.map((row, index) => index === 1 ? { ...row, fingerprint: "f".repeat(64) } : row);
    const rejected = await resume(setup, changed);
    assert.deepEqual(rejected, { type: "error", message: "Forge could not verify the saved match. No result was recorded." });
    assert.throws(() => replayForge(setup, [{ ...saved.journal[0], prompt: 2 }], () => {}), /Invalid Forge replay journal/);
  }
  console.log(`Forge replay (${format}): independently restored the private decision and continued the game without changing the board.`);
}
