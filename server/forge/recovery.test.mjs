import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { forgeJournals } from "./journal.mjs";

const temporaryRoot = resolve(tmpdir());
const data = mkdtempSync(join(temporaryRoot, "novatable-forge-recovery-"));
const file = join(data, "novatable.json");
const realForge = process.env.NOVATABLE_FORGE_PREVIEW === "1" && Boolean(process.env.NOVATABLE_FORGE_HOME);
let child, done, base;

async function listen() {
  child = spawn(process.execPath, ["server/server.mjs"], {
    cwd: new URL("../..", import.meta.url), stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", NOVATABLE_DATA: data, NOVATABLE_FORGE_PREVIEW: realForge ? "1" : "0", NOVATABLE_FORGE_MAX_ACTIVE: "2" }
  });
  done = once(child, "close");
  base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Recovery API did not start.")), realForge ? 65_000 : 5000);
    timer.unref();
    createInterface({ input: child.stdout }).on("line", (line) => {
      const port = /^NovaTable listening on (\d+)$/.exec(line)?.[1];
      if (port) { clearTimeout(timer); resolve(`http://127.0.0.1:${port}/api`); }
    });
    child.once("close", (code) => { clearTimeout(timer); reject(new Error(`Recovery API exited (${code}).`)); });
  });
}

async function stop() {
  if (!child) return;
  child.kill();
  await done;
  child = undefined;
}

async function api(path, token, input) {
  const response = await fetch(`${base}${path}`, {
    method: input === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

async function waitFor(path, token, condition) {
  for (let count = 0; count < 400; count++) {
    const state = await api(path, token);
    if (condition(state)) return state;
    assert.notEqual(state.status, "error", state.message);
    await delay(100);
  }
  assert.fail("Forge did not reach the expected checkpoint.");
}

try {
  await listen();
  assert.equal((await api("/health", "")).forge, realForge);
  const seats = [];
  for (let index = 0; index < 5; index++) seats.push(await api("/register", "", {
    email: `recovery${index}@example.com`, username: `recovery${index}`, password: "playtest123", displayName: `Seat ${index}`
  }));
  const [host, guest, , , outsider] = seats;
  const room = await api("/lobbies", host.token, { name: "Friday Pod", format: "Commander", privacy: "private",
    maxPlayers: 4, startingLife: 40, password: "friend-only", engine: realForge ? "forge" : "tabletop" });
  const actions = (id) => `/lobbies/${id}/actions`;
  const table = (id) => `/games/${id}/forge`;
  for (const seat of seats.slice(0, 4)) {
    if (seat !== host) await api(actions(room.id), seat.token, { action: "join", password: "friend-only" });
    await api(actions(room.id), seat.token, { action: "deck", deck: { id: `saved-${seat.user.id}`, name: "Local Deck",
      commander: "Atraxa, Praetors' Voice", cards: [{ name: "Wastes", quantity: 99 }] } });
    await api(actions(room.id), seat.token, { action: "ready", ready: true });
  }
  const start = await api(actions(room.id), host.token, { action: "start" });
  assert.equal(start.status, "in-game");
  const gamePath = table(room.id);
  const view = () => Promise.all(seats.slice(0, 4).map(({ token }) => api(gamePath, token)));
  let checkpoint;
  if (realForge) {
    let prompt = 0;
    for (let decision = 0; decision < 40; decision++) {
      const state = await waitFor(gamePath, host.token, (state) => state.status === "playing" && !state.pending && state.prompt > prompt);
      if (state.players.some(({ battlefield }) => battlefield.some(({ name }) => name === "Wastes"))) { checkpoint = await view(); break; }
      const actor = seats.find(({ user }) => user.id === state.seat);
      const options = await api(gamePath, actor.token);
      const action = state.type === "startChoice" ? options.choices.find((choice) => options.labels[choice] === "Play first")
        : state.type === "openingHand" ? "keep" : options.choices.find((choice) => choice.startsWith("land:")) || "pass";
      await api(gamePath, actor.token, { type: "decision", prompt: state.prompt, action });
      prompt = state.prompt;
    }
    assert.ok(checkpoint, "There must be a real permanent on the saved table.");
    assert.ok(checkpoint.every((state) => state.hand.length >= 6 && state.hands === undefined && state.replayDigest === undefined));
    await assert.rejects(api(actions(room.id), host.token, { action: "recover" }), /Only an interrupted game/);
  }
  await stop();

  const store = JSON.parse(readFileSync(file, "utf8"));
  // Without JDK, seed the same persisted state left by the real worker after an interruption.
  const closed = store.lobbies.find((lobby) => lobby.id === room.id);
  closed.engine = store.games[room.id].engine = "forge";
  const finished = { ...closed, id: "completed-example", code: "ENDED1" };
  store.lobbies.push(finished);
  store.games[finished.id] = { ...store.games[room.id], forgeResult: { winner: host.user.id, finishedAt: Date.now() } };
  const retryRoom = realForge ? { ...closed, id: "corrupted-example", code: "RETRY1" } : closed;
  if (realForge) {
    store.lobbies.push(retryRoom);
    store.games[retryRoom.id] = { ...store.games[room.id] };
    const journals = forgeJournals(join(data, "forge-replay"));
    const corrupt = journals.load(room.id);
    corrupt.rows[0].fingerprint = "0".repeat(64);
    journals.save(retryRoom.id, corrupt);
  }
  writeFileSync(file, JSON.stringify(store));
  await listen();
  assert.deepEqual(await api("/games/active", outsider.token), []);
  if (realForge) {
    const active = (await api("/games/active", guest.token)).find(({ id }) => id === room.id);
    assert.ok(active && !active.interrupted);
    await assert.rejects(api(gamePath, outsider.token), /not in this game/i);
    assert.equal((await api(gamePath, guest.token)).status, "starting");
    await waitFor(gamePath, guest.token, (state) => state.status === "playing");
    assert.deepEqual(await view(), checkpoint);
    const actor = seats.find(({ user }) => user.id === checkpoint[0].seat);
    await api(gamePath, actor.token, { type: "decision", prompt: checkpoint[0].prompt, action: "pass" });
    await waitFor(gamePath, guest.token, (state) => state.status === "playing" && state.prompt > checkpoint[0].prompt);
    await waitFor(table(retryRoom.id), guest.token, (state) => state.status === "error" && /could not verify/.test(state.message));
  } else assert.equal((await api(table(retryRoom.id), guest.token)).status, "available");
  assert.equal((await api("/games/active", guest.token)).find(({ id }) => id === retryRoom.id)?.interrupted, true);
  assert.equal((await api(table(finished.id), guest.token)).status, "finished");
  await assert.rejects(api(actions(finished.id), host.token, { action: "recover" }), /Only an interrupted game/);
  const recover = (token) => api(actions(retryRoom.id), token, { action: "recover" });
  await assert.rejects(recover(guest.token), /Only the host/);
  await assert.rejects(recover(outsider.token), /Only the host/);
  const [reopened, retry] = await Promise.all([recover(host.token), recover(host.token)]);
  assert.equal(reopened.id, retry.id);
  assert.notEqual(reopened.id, retryRoom.id);
  assert.equal(reopened.code, retryRoom.code);
  assert.equal(reopened.status, "waiting");
  assert.equal(reopened.privacy, "private");
  assert.equal(reopened.password, "__protected__");
  assert.deepEqual(reopened.players.map((seat) => [seat.userId, seat.deckId, seat.ready, seat.cards]),
    start.players.map((seat) => [seat.userId, seat.deckId, false, undefined]));
  assert.equal((await api(`/lobbies/code/${retryRoom.code}`, guest.token)).id, reopened.id);
  assert.deepEqual((await api("/games/active", guest.token)).filter(({ code }) => code === retryRoom.code).map(({ id, status }) => [id, status]), [[reopened.id, "waiting"]]);
  await assert.rejects(api(`/games/${retryRoom.id}/complete`, guest.token, { winnerUserId: host.user.id }), /Forge records/);
  await assert.rejects(api(table(retryRoom.id), guest.token, { type: "decision", prompt: 1, action: "concede" }), /no longer open|offline/);
  assert.equal((await api("/me", guest.token)).user.leaguePoints ?? 0, 0);
  assert.ok(JSON.parse(readFileSync(file, "utf8")).games[retryRoom.id].interruptedAt);
  if (realForge) {
    for (const seat of seats.slice(0, 4)) await api(actions(reopened.id), seat.token, { action: "ready", ready: true });
    assert.equal((await api(actions(reopened.id), host.token, { action: "start" })).status, "in-game");
    assert.equal((await api(table(reopened.id), guest.token)).status, "playing");
  }
  console.log(realForge ? "Forge recovery: API restart restored the same private Commander checkpoint for four players; corrupt replay recovered the lobby without scoring."
    : "Forge recovery: legacy fixture recovered the group, reset Ready, and isolated the cancelled game from results.");
} finally {
  await stop();
  if (dirname(data) === temporaryRoot) rmSync(data, { recursive: true, force: true });
}
