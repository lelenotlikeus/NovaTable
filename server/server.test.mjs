import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once as onceEvent } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const data = mkdtempSync(join(tmpdir(), "novatable-server-test-"));
const forgeChecks = globalThis.process.env.NOVATABLE_FORGE_PREVIEW === "1" && Boolean(globalThis.process.env.NOVATABLE_FORGE_HOME);
// Only the isolated test child has this IPC listener; the HTTP server has no clock override.
const testClock = `process.on("message", (message) => {
  if (!Number.isSafeInteger(message?.advance)) return;
  const now = Date.now;
  Date.now = () => now() + message.advance;
  process.send("clock advanced");
});`;
const process = spawn(globalThis.process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(testClock)}`, "server/server.mjs"], {
  cwd: new URL("..", import.meta.url),
  env: { ...globalThis.process.env, PORT: "0", HOST: "127.0.0.1", NOVATABLE_DATA: data,
    NOVATABLE_SMTP_HOST: "",
    NOVATABLE_FORGE_PREVIEW: forgeChecks ? "1" : "0",
    ...(forgeChecks ? { NOVATABLE_FORGE_MAX_ACTIVE: "4" } : {}) },
  stdio: ["ignore", "pipe", "inherit", "ipc"]
});
async function advanceClock(advance) {
  const advanced = onceEvent(process, "message", { signal: AbortSignal.timeout(3000) });
  process.send({ advance });
  assert.equal((await advanced)[0], "clock advanced");
}
const listening = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Test API did not start.")), forgeChecks ? 65_000 : 5000);
  timer.unref();
  const lines = createInterface({ input: process.stdout });
  lines.on("line", (line) => {
    const match = /^NovaTable listening on (\d+)$/.exec(line);
    if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}/api`); }
  });
  process.once("error", reject);
  process.once("exit", (code) => reject(new Error(`Test API exited (${code}).`)));
});
let base;
const base32Decode = (value) => { const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; const bits = value.split("").map((char) => alphabet.indexOf(char).toString(2).padStart(5, "0")).join(""); return Buffer.from((bits.match(/.{8}/g) || []).map((byte) => parseInt(byte, 2))); };
const totp = (secret) => { const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000))); const hash = createHmac("sha1", base32Decode(secret)).update(counter).digest(); const offset = hash[19] & 15; return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0"); };

async function request(path, token, input) {
  const response = await fetch(`${base}${path}`, {
    method: input ? "POST" : "GET",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(input ? { "Content-Type": "application/json" } : {}) },
    body: input ? JSON.stringify(input) : undefined
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

try {
  base = await listening;
  assert.deepEqual(await request("/health"), { status: "ok", forge: forgeChecks });
  await assert.rejects(request("/password-reset/request", "", { email: "test@example.com" }), /not available on this server/);
  const users = [];
  const usernames = ["lele", "ale_", "jackomo", "player3"];
  for (let index = 0; index < 4; index++) users.push(await request("/register", "", { email: `player${index}@example.com`, username: usernames[index], password: "playtest123", displayName: `Player ${index}` }));
  const [sender, recipient, stranger] = users;
  await assert.rejects(request("/friends"), /log in/);
  await assert.rejects(request("/friends", sender.token, { toId: sender.user.id }), /Choose another/);
  const outgoingRequest = await request("/friends", sender.token, { toId: recipient.user.id, fromId: stranger.user.id });
  assert.deepEqual(outgoingRequest.sent.map((user) => user.id), [recipient.user.id]);
  assert.equal(outgoingRequest.sent[0].email, undefined);
  const inbox = await request("/friends", recipient.token);
  assert.equal(inbox.requests[0].user.id, sender.user.id);
  const friendship = inbox.requests[0].friendship;
  assert.deepEqual(await request("/friends", recipient.token, { toId: sender.user.id }), inbox);
  assert.deepEqual(await request("/friends", sender.token, { toId: recipient.user.id }), outgoingRequest);
  await assert.rejects(request(`/friends/${friendship.id}`, sender.token, { accept: true }), /no longer available/);
  await assert.rejects(request(`/friends/${friendship.id}`, stranger.token, { accept: true }), /no longer available/);
  assert.deepEqual(await request("/friends", stranger.token), { friends: [], requests: [], sent: [] });
  const confirmedFriends = await request(`/friends/${friendship.id}`, recipient.token, { accept: true });
  assert.deepEqual(confirmedFriends.friends.map((user) => user.id), [sender.user.id]);
  assert.deepEqual(confirmedFriends.requests, []);
  assert.equal((await request("/friends", sender.token)).friends[0].id, recipient.user.id);
  assert.deepEqual((await request("/friends", sender.token)).sent, []);
  await request("/friends", stranger.token, { toId: recipient.user.id });
  const toDecline = (await request("/friends", recipient.token)).requests[0].friendship;
  await request(`/friends/${toDecline.id}`, recipient.token, { accept: false });
  assert.deepEqual((await request("/friends", stranger.token)).sent, []);
  assert.equal(JSON.parse(readFileSync(join(data, "novatable.json"), "utf8")).friendships[0].status, "accepted");
  await assert.rejects(request("/games/active"));
  assert.deepEqual(await request("/games/active", users[0].token), []);
  assert.equal(users[0].user.badge, "OWNER"); assert.equal(users[1].user.badge, "PIONEER"); assert.equal(users[2].user.badge, "PIONEER");
  const lobby = await request("/lobbies", users[0].token, { name: "Commander Night", format: "Commander", bracket: 3, privacy: "private", maxPlayers: 4, startingLife: 40, spectatorsAllowed: true, password: "pod", description: "test" });
  assert.equal(lobby.bracket, 3);
  for (let index = 1; index < 4; index++) await request(`/lobbies/${lobby.id}/actions`, users[index].token, { action: "join", password: "pod" });
  const deck = { id: "deck", name: "Test", commander: "Atraxa, Praetors' Voice", cards: [{ name: "Sol Ring", quantity: 1 }, { name: "Wastes", quantity: 98 }] };
  for (let index = 0; index < 4; index++) {
    await request(`/lobbies/${lobby.id}/actions`, users[index].token, { action: "deck", deck });
    await request(`/lobbies/${lobby.id}/actions`, users[index].token, { action: "ready", ready: true });
  }
  const started = await request(`/lobbies/${lobby.id}/actions`, users[0].token, { action: "start" });
  assert.equal(started.status, "in-game");
  assert.ok(started.gameSeed);
  await request(`/games/${lobby.id}/actions`, users[0].token, { action: { type: "DRAW_CARD", playerId: users[0].user.id } });
  await request(`/games/${lobby.id}/actions`, users[0].token, { action: { type: "CHANGE_MANA", playerId: users[0].user.id, color: "U", delta: 1 } });
  await assert.rejects(request(`/games/${lobby.id}/actions`, users[1].token, { action: { type: "CHANGE_MANA", playerId: users[0].user.id, color: "U", delta: 1 } }), /own player state/);
  await request(`/games/${lobby.id}/actions`, users[1].token, { action: { type: "TAP_CARD", cardId: `${users[0].user.id}-card-0` } });
  const events = await request(`/games/${lobby.id}/actions?after=0`, users[1].token);
  assert.deepEqual(events.map((event) => event.action.type), ["DRAW_CARD", "CHANGE_MANA", "TAP_CARD"]);
  for (let index = 0; index < 10; index++) await request(`/games/${lobby.id}/actions`, users[2].token, { action: { type: "NEXT_PHASE" } });
  await assert.rejects(request(`/games/${lobby.id}/actions`, users[0].token, { action: { type: "NEXT_PHASE" } }), /Only the next player/);
  await assert.rejects(request(`/games/${lobby.id}/actions`, users[2].token, { action: { type: "NEXT_PHASE" } }), /Only the next player/);
  await request(`/games/${lobby.id}/actions`, users[1].token, { action: { type: "NEXT_PHASE" } });
  const turnEvents = await request(`/games/${lobby.id}/actions?after=3`, users[0].token);
  assert.equal(turnEvents.length, 11);
  await assert.rejects(request(`/games/${lobby.id}/honor`, users[1].token, { targetUserId: users[0].user.id }), /confirms the result/);
  await assert.rejects(request(`/games/${lobby.id}/complete`, users[0].token, { winnerUserId: users[1].user.id }), /10 minutes/);
  const winner = await request(`/users/${users[1].user.username}`, users[0].token);
  assert.equal(winner.gamesPlayed, 0); assert.equal(winner.gamesWon, 0); assert.equal(winner.xp, 0); assert.equal(winner.level, 1); assert.equal(winner.email, undefined);
  assert.deepEqual(winner.leagueRank, { tier: "Unranked", remainingGames: 3, nextTier: null, pointsToNext: null });
  await request("/register", "", { email: "fake@test.invalid", username: "fake", password: "playtest123", displayName: "Fake" });
  const leaderboard = await request("/leaderboard", users[0].token);
  await assert.rejects(request("/leaderboard?format=cube"), /log in/);
  assert.deepEqual(await request("/leaderboard?format=cube", users[0].token), { leaders: [], self: null });
  assert.equal(leaderboard.length, 0);
  assert.ok(!leaderboard.some((entry) => entry.username === "fake")); assert.ok(leaderboard.every((entry) => entry.email === undefined));
  const setup = await request("/account/2fa/setup", users[0].token, { password: "playtest123" }); const code = totp(setup.secret);
  await request("/account/2fa/enable", users[0].token, { password: "playtest123", secret: setup.secret, code });
  assert.equal((await request("/login", "", { identity: "lele", password: "playtest123" })).twoFactorRequired, true);
  const securedLogin = await request("/login", "", { identity: "lele", password: "playtest123", code: totp(setup.secret) }); assert.ok(securedLogin.token);
  await request("/account/email", securedLogin.token, { email: "lele-new@example.com", password: "playtest123" });
  await request("/account/password", securedLogin.token, { currentPassword: "playtest123", newPassword: "new-playtest123" });
  assert.ok((await request("/login", "", { identity: "lele-new@example.com", password: "new-playtest123", code: totp(setup.secret) })).token);
  users[0].token = securedLogin.token;
  const devLobby = await request("/lobbies", users[0].token, { name: "Dev Commander Night", format: "Commander", bracket: 3, privacy: "private", maxPlayers: 4, startingLife: 40, spectatorsAllowed: true, password: "", description: "dev turn test" });
  for (let index = 0; index < 3; index++) await request(`/lobbies/${devLobby.id}/actions`, users[0].token, { action: "add-bot" });
  await request(`/lobbies/${devLobby.id}/actions`, users[0].token, { action: "deck", deck });
  await request(`/lobbies/${devLobby.id}/actions`, users[0].token, { action: "ready", ready: true });
  await request(`/lobbies/${devLobby.id}/actions`, users[0].token, { action: "start" });
  for (let index = 0; index < 22; index++) await request(`/games/${devLobby.id}/actions`, users[0].token, { action: { type: "NEXT_PHASE" } });
  const devTurnEvents = await request(`/games/${devLobby.id}/actions?after=0`, users[0].token);
  assert.equal(devTurnEvents.length, 22);
  const duplicate = { clientActionId: "retry-draw", action: { type: "DRAW_CARD", playerId: users[0].user.id, count: 7 } };
  const once = await request(`/games/${devLobby.id}/actions`, users[0].token, duplicate);
  const twice = await request(`/games/${devLobby.id}/actions`, users[0].token, duplicate);
  assert.equal(once.sequence, twice.sequence);
  assert.equal((await request(`/games/${devLobby.id}/actions?after=22`, users[0].token)).length, 1);
  if (forgeChecks) {
    const [host, rival, third] = users;
    const input = { name: "Commander with one opponent", format: "Commander", engine: "forge", maxPlayers: 4, startingLife: 40 };
    const room = await request("/lobbies", host.token, input);
    const actions = `/lobbies/${room.id}/actions`;
    const table = `/games/${room.id}/forge`;
    const duelDeck = { ...deck, commander: "Isamaru, Hound of Konda", cards: [{ name: "Plains", quantity: 99 }] };
    const ready = async (player) => {
      await request(actions, player.token, { action: "deck", deck: duelDeck });
      await request(actions, player.token, { action: "ready", ready: true });
    };
    await ready(host);
    await assert.rejects(request(actions, host.token, { action: "start" }), /two or four players/);
    await request(actions, rival.token, { action: "join" });
    await assert.rejects(request(actions, host.token, { action: "start" }), /all Ready/);
    await ready(rival);
    const threeSeats = await request(actions, third.token, { action: "join" });
    await ready(third);
    await assert.rejects(request(actions, host.token, { action: "start" }), /two or four players/);
    await request(actions, host.token, { action: "kick", playerId: threeSeats.players[2].id });
    await assert.rejects(request(actions, rival.token, { action: "start" }), /Only the host/);
    const started = await request(actions, host.token, { action: "start" });
    assert.equal(started.maxPlayers, 4);
    assert.equal(started.players.length, 2);
    assert.equal(started.leagueEligible, false);
    assert.equal(started.status, "in-game");
    await assert.rejects(request(actions, third.token, { action: "join" }), /already started/);
    for (const seat of [host, rival]) {
      const active = await request("/games/active", seat.token);
      assert.ok(active.some(({ id }) => id === room.id), "Both seats can resume the same room");
    }
    let prompt = 0, cast = false, landed = false, mulligans = 0, finished;
    const deadline = Date.now() + 65_000;
    while (Date.now() < deadline) {
      const state = await request(table, host.token);
      if (state.status === "error") throw new Error(state.message);
      if (state.status === "finished") { finished = state; break; }
      if (state.status !== "playing" || state.prompt <= prompt) { await new Promise((resolve) => setTimeout(resolve, 25)); continue; }
      const actor = [host, rival].find(({ user }) => user.id === state.seat);
      assert.ok(actor);
      const decision = actor === host ? state : await request(table, actor.token);
      assert.equal(state.players.length, 2);
      assert.ok(state.players.every((player) => player.life === 40));
      const pilot = state.players.find((player) => player.id === host.user.id);
      let action;
      if (state.type === "startChoice") {
        assert.ok(decision.choices.includes("startPlay") && decision.choices.includes("startDraw"));
        action = "startPlay";
      } else if (state.type === "openingHand") {
        assert.equal(decision.hand.length, 7); mulligans++;
        assert.ok(pilot.command.some((card) => card.name === duelDeck.commander));
        action = "keep";
      } else if (state.type === "attackers" || state.type === "blockers") action = "confirmCombat";
      else {
        assert.equal(state.type, "priority");
        const commander = pilot.command.find((card) => card.name === duelDeck.commander);
        const playCommander = commander && decision.choices.find((key) => key.startsWith(`cast:${commander.id}:`));
        const playLand = !landed && actor === host && decision.choices.find((key) => key.startsWith("land:"));
        if (playLand) { action = playLand; landed = true; }
        else if (actor === host && playCommander && !cast) { action = playCommander; cast = true; }
        else if (actor === rival && cast && pilot.battlefield.some((card) => card.name === duelDeck.commander)) action = "concede";
        else action = "pass";
      }
      prompt = state.prompt;
      await request(table, actor.token, { type: "decision", prompt, action });
    }
    assert.equal(mulligans, 2);
    assert.ok(cast);
    assert.equal(finished?.winner, host.user.id);
    assert.match(finished.league.reason, /four real players/);
    assert.equal(finished.leagueProgress, undefined);
    console.log("Forge Commander 1v1 API: starts the same four-slot room with two ready seats, casts from command, and saves an unranked result.");
  }
  const cube = await request("/cubes", users[0].token, { name: "Vintage Cube beta", size: 2 });
  assert.equal(cube.players.length, 1); assert.equal(cube.seed, undefined); assert.equal(cube.stock, undefined);
  await assert.rejects(request(`/cubes/${cube.id}`, users[1].token), /Join/);
  await request(`/cubes/${cube.id}/actions`, users[1].token, { type: "join" });
  await assert.rejects(request(`/cubes/${cube.id}/actions`, users[1].token, { type: "start" }), /Fill/);
  await request(`/cubes/${cube.id}/actions`, users[0].token, { type: "start" });
  for (let pick = 0; pick < 45; pick++) {
    const picks = await Promise.all(users.slice(0, 2).map(async (user) => {
      const view = await request(`/cubes/${cube.id}`, user.token);
      assert.equal(view.players.find((p) => p.id !== user.user.id).pool, undefined);
      assert.equal(view.packs, undefined);
      return { token: user.token, action: { type: "pick", round: view.round, pick: view.pick, card: view.pack[0] } };
    }));
    await Promise.all(picks.map(({token, action}) => request(`/cubes/${cube.id}/actions`, token, action)));
  }
  let cubeView = await request(`/cubes/${cube.id}`, users[0].token);
  assert.equal(cubeView.phase, "building"); assert.equal(cubeView.me.pool.length, 45);
  await assert.rejects(request(`/cubes/${cube.id}/actions`, users[0].token, { type: "deck", cards: Array(40).fill("Black Lotus") }), /did not draft/);
  await Promise.all(users.slice(0, 2).map((user, i) => request(`/cubes/${cube.id}/actions`, user.token, { type: "deck", cards: Array(40).fill(i === 0 ? "Island" : "Forest") })));
  cubeView = await request(`/cubes/${cube.id}`, users[0].token);
  const cubeMatch = cubeView.matches[0];
  assert.equal(cubeView.phase, "playing"); assert.equal(cubeMatch.players.length, 2);
  const entryPath = `/cubes/${cube.id}/matches/${cubeMatch.id}`;
  await assert.rejects(request(entryPath, users[2].token, {}), /not available/);
  const entries = await Promise.all(users.slice(0, 2).map((p) => request(entryPath, p.token, {})));
  assert.deepEqual(entries, users.slice(0, 2).map(() => ({ gameId: cubeMatch.id, engine: cube.engine, gameNumber: 1, gameSeed: cubeMatch.seed })));
  const cubeLobby = await request(`/lobbies/${cubeMatch.id}`, users[0].token);
  assert.equal(cubeLobby.players.length, 2); assert.equal(cubeLobby.startingLife, 20);
  const forgePath = `/games/${cubeMatch.id}/forge`;
  if (forgeChecks) {
    assert.equal(cube.engine, "forge");
    assert.equal(cubeMatch.decks, undefined);
    assert.ok(cubeLobby.players.every((p) => !Object.hasOwn(p, "cards")));
    assert.equal(cubeLobby.gameSeed, undefined);
    await assert.rejects(request(`/lobbies/${cubeMatch.id}`, users[2].token), /not in this game/);
    await assert.rejects(request(`/lobbies/${cubeMatch.id}/actions`, users[0].token, { action: "deck", deck }), /bracket/);
    await assert.rejects(request(forgePath, users[2].token), /not in this game/);
    await assert.rejects(request(forgePath, users[0].token, { type: "start" }), /from the Cube bracket/);
    await assert.rejects(request(`/games/${cubeMatch.id}/actions`, users[0].token, { action: { type: "DRAW_CARD", playerId: users[0].user.id } }), /not tabletop/);
    await assert.rejects(request(`/games/${cubeMatch.id}/complete`, users[0].token, { winnerUserId: users[0].user.id }), /Forge records/);
    await assert.rejects(request(`/cubes/${cube.id}/actions`, users[0].token, { type: "result", matchId: cubeMatch.id, winnerId: users[0].user.id }), /Manual voting is disabled/);
    async function waitForForge(olderPrompt = 0, path = forgePath) {
      const deadline = Date.now() + 65_000;
      while (Date.now() < deadline) {
        const state = await request(path, users[0].token);
        if (state.status === "error") throw new Error(state.message);
        if (state.status === "finished" || state.prompt > olderPrompt) return state;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error("Timed out waiting for the Forge preview.");
    }
    const start = await waitForForge();
    assert.equal(start.type, "startChoice");
    assert.equal(start.hand.length, 0);
    const chooser = users.slice(0, 2).find((p) => p.user.id === start.seat);
    const otherStarter = users.slice(0, 2).find((p) => p !== chooser);
    const deniedStart = await request(forgePath, otherStarter.token);
    assert.deepEqual(deniedStart.choices, []);
    await assert.rejects(request(forgePath, otherStarter.token, { type: "decision", prompt: start.prompt, action: "startPlay" }), /Wait for your decision/);
    await request(forgePath, chooser.token, { type: "decision", prompt: start.prompt, action: "startDraw" });
    const firstPrompt = await waitForForge(start.prompt);
    const otherView = await request(forgePath, users[1].token);
    assert.equal(firstPrompt.type, "openingHand");
    assert.equal(firstPrompt.hand.length, 7); assert.ok(firstPrompt.hand.every((card) => card.name === "Island"));
    assert.equal(otherView.hand.length, 7); assert.ok(otherView.hand.every((card) => card.name === "Forest"));
    assert.equal(firstPrompt.hands, undefined); assert.equal(otherView.hands, undefined);
    assert.ok(firstPrompt.players.every((seat) => !Object.hasOwn(seat, "hand")));
    const acting = users.find((p) => p.user.id === firstPrompt.seat);
    const waiting = users.slice(0, 2).find((p) => p !== acting);
    assert.equal((acting === users[0] ? otherView : firstPrompt).choices.length, 0);
    await assert.rejects(request(forgePath, waiting.token, { type: "decision", prompt: firstPrompt.prompt, action: "keep" }), /Wait for your decision/);
    await assert.rejects(request(forgePath, acting.token, { type: "decision", prompt: firstPrompt.prompt + 1, action: "keep" }), /no longer open/);
    await request(forgePath, acting.token, { type: "decision", prompt: firstPrompt.prompt, action: "keep" });
    const secondPrompt = await waitForForge(firstPrompt.prompt);
    assert.notEqual(secondPrompt.seat, firstPrompt.seat);
    await request(forgePath, waiting.token, { type: "decision", prompt: secondPrompt.prompt, action: "keep" });
    let priority = await waitForForge(secondPrompt.prompt);
    assert.equal(priority.type, "priority");
    assert.equal(priority.activeSeat, otherStarter.user.id);
    const losing = users.find((p) => p.user.id === priority.seat);
    const winning = users.slice(0, 2).find((p) => p !== losing);
    await request(forgePath, losing.token, { type: "decision", prompt: priority.prompt, action: "concede" });
    for (let i = 0; i < 5 && priority.status !== "finished"; i++) {
      priority = await waitForForge(priority.prompt);
      if (priority.status === "playing") {
        const passer = users.find((p) => p.user.id === priority.seat);
        await request(forgePath, passer.token, { type: "decision", prompt: priority.prompt, action: "pass" });
      }
    }
    assert.equal(priority.status, "finished");
    assert.equal(priority.winner, winning.user.id);
    const saved = JSON.parse(readFileSync(join(data, "novatable.json"), "utf8"));
    assert.equal(saved.games[cubeMatch.id].forgeResult.winner, winning.user.id);
    assert.equal(saved.games[cubeMatch.id].forgePreviewResult, undefined);
    assert.equal(saved.cubes[cube.id].championId, null);
    assert.deepEqual(saved.cubes[cube.id].matches[0].gameWins, { [winning.user.id]: 1 });
    for (const [number, loser] of [[2, winning], [3, losing]]) {
      const entry = await request(entryPath, winning.token, {});
      const { gameId } = entry;
      assert.equal(gameId, `${cubeMatch.id}-game-${number}`);
      assert.equal(entry.gameNumber, number);
      assert.deepEqual(await request(entryPath, losing.token, {}), entry);
      const path = `/games/${gameId}/forge`;
      let state = await waitForForge(0, path);
      while (state.status !== "finished") {
        const actor = users.find((p) => p.user.id === state.seat);
        const action = state.type === "startChoice" ? "startPlay" : state.type === "openingHand" ? "keep" : actor === loser ? "concede" : "pass";
        await request(path, actor.token, { type: "decision", prompt: state.prompt, action });
        state = await waitForForge(state.prompt, path);
      }
      if (number === 2) {
        const tied = await request(`/cubes/${cube.id}`, winning.token);
        assert.equal(tied.phase, "playing");
        assert.deepEqual(tied.matches[0].gameWins, { [winning.user.id]: 1, [losing.user.id]: 1 });
      }
    }
    assert.equal((await request("/me", winning.token)).user.leaguePoints ?? 0, 0);
    const finishedCube = await request(`/cubes/${cube.id}`, winning.token);
    assert.equal(finishedCube.phase, "finished");
    assert.equal(finishedCube.championId, winning.user.id);
    assert.deepEqual(finishedCube.matches[0].votes, {});
    assert.deepEqual(finishedCube.matches[0].gameWins, { [winning.user.id]: 2, [losing.user.id]: 1 });
    const cubeRanking = await request("/leaderboard?format=cube", losing.token);
    assert.deepEqual(cubeRanking.leaders.map(({ player, position, titles, wins, losses }) => [player.id, position, titles, wins, losses]),
      [[winning.user.id, 1, 1, 1, 0], [losing.user.id, 2, 0, 0, 1]]);
    assert.ok(cubeRanking.leaders.every(({ player }) => player.email === undefined));
    assert.equal(cubeRanking.self.position, 2);
    assert.equal((await request("/leaderboard?format=cube", users[2].token)).self, null);
    await assert.rejects(request(entryPath, winning.token, {}), /not available/);
    console.log("Forge API: draft → Forge duel → engine-certified champion; private decks and no manual result path.");
  } else {
    assert.equal(cube.engine, "tabletop");
    await assert.rejects(request(forgePath, users[0].token), /preview is disabled/);
    const activityBefore = (await request(`/cubes/${cube.id}`, users[0].token)).lastActivityAt;
    await advanceClock(60_000);
    await request(`/games/${cubeMatch.id}/actions`, users[0].token, { action: { type: "DRAW_CARD", playerId: users[0].user.id, count: 7 } });
    assert((await request(`/cubes/${cube.id}`, users[0].token)).lastActivityAt >= activityBefore + 60_000);
    assert.equal((await request(`/games/${cubeMatch.id}/actions?after=0`, users[1].token)).length, 1);
    await assert.rejects(request(`/games/${cubeMatch.id}/actions`, users[0].token, { expectedSequence: 0, action: { type: "NEXT_PHASE" } }), /table changed/);
    assert.equal((await request(`/games/${cubeMatch.id}/actions?after=0`, users[1].token)).length, 1);
    await assert.rejects(request(`/games/${cubeMatch.id}/actions`, users[0].token, { action: { type: "PASS_PRIORITY", playerId: users[1].user.id, itemId: 1 } }), /own priority/);
    await request(`/cubes/${cube.id}/actions`, users[0].token, { type: "result", matchId: cubeMatch.id, winnerId: users[0].user.id });
    assert.equal((await request(`/cubes/${cube.id}`, users[0].token)).phase, "playing");
    await request(`/cubes/${cube.id}/actions`, users[1].token, { type: "result", matchId: cubeMatch.id, winnerId: users[0].user.id });
    const underway = await request(`/cubes/${cube.id}`, users[0].token);
    assert.equal(underway.phase, "playing");
    const next = await request(entryPath, users[0].token, {});
    assert.equal(next.gameId, `${cubeMatch.id}-game-2`);
    assert.equal(next.gameNumber, 2);
    assert.notEqual(next.gameSeed, cubeMatch.seed);
    assert.deepEqual(await request(entryPath, users[1].token, {}), next);
    await assert.rejects(request(`/cubes/${cube.id}/actions`, users[0].token, { type: "result", matchId: cubeMatch.id, gameId: cubeMatch.id, winnerId: users[0].user.id }), /no longer active/);
    for (const { token } of users.slice(0, 2)) await request(`/cubes/${cube.id}/actions`, token,
      { type: "result", matchId: cubeMatch.id, gameId: next.gameId, winnerId: users[0].user.id });
    const finishedCube = await request(`/cubes/${cube.id}`, users[0].token);
    assert.equal(finishedCube.phase, "finished"); assert.equal(finishedCube.championId, users[0].user.id);
    assert.deepEqual(await request("/leaderboard?format=cube", users[0].token), { leaders: [], self: null });
    await assert.rejects(request(`/games/${cubeMatch.id}/actions`, users[0].token, { action: { type: "DRAW_CARD", playerId: users[0].user.id, count: 1 } }), /ended/);
  }
  if (forgeChecks) {
    const entrants = [...users];
    for (let i = 4; i < 8; i++) entrants.push(await request("/register", "", {
      email: `draft${i}@example.com`, username: `draft${i}`, password: "playtest123", displayName: `Drafter ${i}`
    }));
    const { id } = await request("/cubes", entrants[0].token, { name: "Eight-player Forge Cube", size: 8 });
    const path = `/cubes/${id}`;
    const view = (entrant = entrants[0]) => request(path, entrant.token);
    const apply = (entrant, action) => request(`${path}/actions`, entrant.token, action);
    const byId = Object.fromEntries(entrants.map((entrant) => [entrant.user.id, entrant]));
    await Promise.all(entrants.slice(1).map((entrant) => apply(entrant, { type: "join" })));
    await apply(entrants[0], { type: "start" });
    for (let i = 0; i < 45; i++) {
      const packs = await Promise.all(entrants.map(view));
      await Promise.all(entrants.map((entrant, index) => {
        const { round, pick, pack } = packs[index];
        return apply(entrant, { type: "pick", round, pick, card: pack[0] });
      }));
    }
    await Promise.all(entrants.map(async (entrant) => {
      const { me } = await view(entrant);
      assert.equal(me.pool.length, 45);
      await apply(entrant, { type: "deck", cards: [me.pool[0], ...Array(39).fill("Island")] });
    }));
    let previousWinners = [];
    for (const [index, expectedTables] of [4, 2, 1].entries()) {
      const matches = (await view()).matches.filter((match) => !match.winnerId);
      assert.equal(matches.length, expectedTables);
      const round = matches[0].round;
      assert.ok(matches.every((match) => match.round === round));
      if (index) assert.ok(matches.every((match) => match.players.every((player) => previousWinners.includes(player))));
      async function tablesFor(number) { return Promise.all(matches.map(async (match) => {
        const entry = await request(`${path}/matches/${match.id}`, byId[match.players[0]].token, {});
        assert.equal(entry.gameId, number === 1 ? match.id : `${match.id}-game-${number}`);
        assert.equal(entry.engine, "forge");
        assert.equal(entry.gameNumber, number);
        return { match, table: `/games/${entry.gameId}/forge` };
      })); }
      async function playTables(tables) { return Promise.all(tables.map(async ({ match, table }) => {
        const [winner, loser] = match.players.map((player) => byId[player]);
        const deadline = Date.now() + 95_000;
        let prompt = 0, played = false;
        while (Date.now() < deadline) {
          const state = await request(table, winner.token);
          if (state.status === "error") throw new Error(state.message);
          if (state.status === "finished") {
            assert.ok(played);
            assert.equal(state.winner, winner.user.id);
            return state.winner;
          }
          if (state.status !== "playing" || state.prompt <= prompt) {
            await new Promise((resolve) => setTimeout(resolve, 40));
            continue;
          }
          const actor = byId[state.seat];
          assert.ok(actor === winner || actor === loser);
          const decision = actor === winner ? state : await request(table, actor.token);
          assert.equal(state.hands, undefined);
          let action;
          if (state.type === "startChoice") action = "startPlay";
          else if (state.type === "openingHand") {
            assert.equal(decision.hand.length, 7);
            assert.ok(state.players.every((seat) => seat.life === 20));
            action = "keep";
          } else {
            assert.equal(state.type, "priority");
            played ||= state.players.some((seat) => seat.battlefield.some(({ name }) => name === "Island"));
            action = !played && decision.choices.find((choice) => choice.startsWith("land:")) || (played && actor === loser ? "concede" : "pass");
          }
          prompt = state.prompt;
          await request(table, actor.token, { type: "decision", prompt, action });
        }
        throw new Error(`Forge did not finish ${match.id}.`);
      })); }
      await playTables(await tablesFor(1));
      previousWinners = await playTables(await tablesFor(2));
      console.log(`Forge Cube API: ${expectedTables} parallel table(s) settled in round ${round}.`);
    }
    const finished = await view();
    assert.equal(finished.phase, "finished");
    assert.deepEqual(previousWinners, [finished.championId]);
    assert.equal(finished.matches.filter((match) => match.winnerId).length, 7);
    assert.equal((await request("/me", byId[finished.championId].token)).user.leaguePoints ?? 0, 0);
  }
  if (forgeChecks) for (const earnedGames of [0, 1, 2, 3]) {
    const qualifies = earnedGames > 0;
    const commanderLobby = await request("/lobbies", users[0].token, { name: "Forge Commander", format: "Commander", engine: "forge", maxPlayers: 4, startingLife: 40 });
    const roomPath = `/lobbies/${commanderLobby.id}/actions`;
    const gamePath = `/games/${commanderLobby.id}`;
    for (const player of users.slice(1)) await request(roomPath, player.token, { action: "join" });
    for (const player of users) {
      await request(roomPath, player.token, { action: "deck", deck: { ...deck, cards: [{ name: "Wastes", quantity: 99 }] } });
      await request(roomPath, player.token, { action: "ready", ready: true });
    }
    if (earnedGames === 0) {
      const rejected = users[3], unknown = "Undefined Test Spell";
      await request(roomPath, rejected.token, { action: "deck", deck: { ...deck, cards: [{ name: "Wastes", quantity: 98 }, { name: unknown, quantity: 1 }] } });
      await request(roomPath, rejected.token, { action: "ready", ready: true });
      await assert.rejects(request(roomPath, users[0].token, { action: "start" }), (error) => {
        assert.match(error.message, /Forge rejected Player 3/);
        assert.ok(!error.message.includes(unknown), "Host must not discover a private card in another player's deck");
        return true;
      });
      const room = await request(`/lobbies/${commanderLobby.id}`, users[0].token);
      assert.equal(room.status, "waiting");
      assert.deepEqual(room.players.map((seat) => seat.ready), [true, true, true, false]);
      assert.ok(room.players.every((seat) => seat.deckIssue === undefined && seat.cards === undefined));
      const ownRoom = await request(`/lobbies/${commanderLobby.id}`, rejected.token);
      assert.match(ownRoom.players[3].deckIssue, /Undefined Test Spell/);
      assert.equal(ownRoom.players[3].deckId, deck.id);
      assert.equal(JSON.parse(readFileSync(join(data, "novatable.json"), "utf8")).games[commanderLobby.id], undefined);
      await assert.rejects(request(roomPath, rejected.token, { action: "ready", ready: true }), /Undefined Test Spell/);
      await request(roomPath, rejected.token, { action: "deck", deck: { ...deck, cards: [{ name: "Wastes", quantity: 99 }] } });
      await request(roomPath, rejected.token, { action: "ready", ready: true });
      console.log("Forge Commander API: a rejected private deck leaves the same lobby open; only its owner sees the invalid card and can correct it.");
    }
    await assert.rejects(request(roomPath, users[1].token, { action: "start" }), /host/);
    const startedForge = await request(roomPath, users[0].token, { action: "start" });
    assert.equal(startedForge.engine, "forge");
    assert.equal(startedForge.leagueEligible, true);
    assert.equal(startedForge.gameSeed, undefined);
    assert.ok(startedForge.players.every((seat) => seat.cards === undefined));
    if (earnedGames === 0) {
      const outsider = await request("/register", "", { email: "visitor@example.com", username: "visitor", password: "playtest123", displayName: "Visitor" });
      assert.deepEqual(await request("/games/active", outsider.token), []);
      await assert.rejects(request(`${gamePath}/forge`, outsider.token), /not in this game/);
      const joined = await request("/login", "", { identity: users[3].user.username, password: "playtest123" });
      const active = await request("/games/active", joined.token);
      assert.deepEqual(active.map(({ id }) => id), [commanderLobby.id]);
      assert.equal(active[0].gameSeed, undefined);
      assert.ok(active[0].players.every((player) => !Object.hasOwn(player, "cards")));
      assert.deepEqual(active[0].messages, []);
      assert.ok(["starting", "playing"].includes((await request(`${gamePath}/forge`, joined.token)).status));
      console.log("Forge Commander API: a fresh login sees the same active table without exposing it or its decks to outsiders.");
    }
    await assert.rejects(request(`${gamePath}/complete`, users[0].token, { winnerUserId: users[0].user.id }), /Forge records/);
    await assert.rejects(request(`${gamePath}/actions`, users[0].token, { action: { type: "DRAW_CARD", playerId: users[0].user.id } }), /not tabletop/);
    const deadline = Date.now() + 125_000;
    const plays = Object.fromEntries(users.map(({ user }) => [user.id, 0]));
    let last = 0, clockAdvanced = 0, finished;
    while (Date.now() < deadline) {
      const state = await request(`${gamePath}/forge`, users[0].token);
      if (state.status === "error") throw new Error(state.message);
      if (state.status === "finished") { finished = state; break; }
      if (state.status !== "playing" || state.prompt <= last) { await new Promise((resolve) => setTimeout(resolve, 10)); continue; }
      assert.ok(state.players.every((seat) => seat.life === 40));
      const actor = users.find(({ user }) => user.id === state.seat);
      const current = actor === users[0] ? state : await request(`${gamePath}/forge`, actor.token);
      let action;
      if (state.type === "startChoice") action = current.choices.find((choice) => current.labels[choice] === "Play first");
      else if (state.type === "openingHand") action = "keep";
      else if (state.type === "attackers" || state.type === "blockers") action = "confirmCombat";
      else {
        assert.equal(state.type, "priority");
        if (qualifies && clockAdvanced < 3) { await advanceClock(201_000); clockAdvanced++; }
        const ready = qualifies ? Object.values(plays).every((count) => count >= 5) : Object.values(plays).some(Boolean);
        const land = !ready && plays[state.seat] < 5 && current.choices.find((choice) => choice.startsWith("land:"));
        if (land) { action = land; plays[state.seat]++; }
        else action = ready && actor !== users[0] ? "concede" : "pass";
      }
      last = state.prompt;
      await request(`${gamePath}/forge`, actor.token, { type: "decision", prompt: last, action });
    }
    assert.equal(finished?.winner, users[0].user.id);
    assert.deepEqual(await request("/games/active", users[3].token), []);
    const stored = JSON.parse(readFileSync(join(data, "novatable.json"), "utf8")).games[commanderLobby.id];
    assert.equal(stored.forgeResult.winner, finished.winner);
    assert.deepEqual(stored.forgeActivity.plays, Object.fromEntries(Object.entries(plays).filter(([, count]) => count)));
    if (qualifies) {
      assert.deepEqual(finished.league, { points: 10, winBonus: 20 });
      for (const [index, { token }] of users.entries()) {
        const { user } = await request("/me", token);
        const points = earnedGames * (index === 0 ? 30 : 10);
        assert.equal(user.leaguePoints, points);
        assert.equal(user.xp, earnedGames * (index === 0 ? 350 : 100));
        assert.equal(user.leagueRank.remainingGames, 3 - earnedGames);
        assert.equal(user.leagueRank.tier, earnedGames === 3 ? "Bronze" : "Unranked");
        const receipt = await request(`${gamePath}/forge`, token);
        assert.deepEqual(receipt.leagueProgress, { points, rank: user.leagueRank });
        assert.deepEqual(stored.forgeResult, { winner: receipt.winner, finishedAt: receipt.finishedAt, league: receipt.league });
      }
      const leaderboard = await request("/leaderboard", users[1].token);
      if (earnedGames === 3) {
        assert.equal(leaderboard.length, 4);
        assert.equal(leaderboard[0].id, users[0].user.id);
        assert.deepEqual(leaderboard.map((user) => user.leaguePosition), [1, 2, 3, 4]);
        assert.deepEqual(leaderboard.map((user) => user.leaguePoints), [90, 30, 30, 30]);
        assert.ok(leaderboard.every((user) => user.leagueRank.tier === "Bronze" && user.email === undefined));
        const profile = await request(`/users/${users[0].user.username}`, users[1].token);
        assert.equal(profile.leagueRank.tier, "Bronze");
        assert.equal(profile.email, undefined);
      } else assert.deepEqual(leaderboard, []);
      assert.deepEqual(await request(`${gamePath}/forge`, users[0].token), finished);
      assert.equal((await request("/me", users[0].token)).user.leaguePoints, earnedGames * 30);
      console.log(`Forge Commander API: eligible game ${earnedGames}/3 awarded 30/10 once; receipts and standings match the recorded rank.`);
    } else {
      assert.match(finished.league.reason, /ten minutes/);
      assert.equal(finished.leagueProgress, undefined);
      assert.equal((await request("/me", users[0].token)).user.leaguePoints ?? 0, 0);
      console.log("Forge Commander API: four real seats, legal decks, real play counted, early concession does not award league points.");
    }
  }
  const host = users[0], guest = users[1];
  const waiting = await request("/lobbies", host.token, { name: "Idle public table", format: "Commander", privacy: "public", maxPlayers: 4 });
  await request(`/lobbies/${waiting.id}/actions`, guest.token, { action: "join" });
  const botTable = await request("/lobbies", host.token, { name: "Idle bot table", format: "Commander", maxPlayers: 4 });
  const botLobby = `/lobbies/${botTable.id}/actions`, botGame = `/games/${botTable.id}/actions`;
  for (let i = 0; i < 3; i++) await request(botLobby, host.token, { action: "add-bot" });
  await request(botLobby, host.token, { action: "deck", deck });
  await request(botLobby, host.token, { action: "ready", ready: true });
  await request(botLobby, host.token, { action: "start" });
  const cubeIdle = await request("/cubes", host.token, { name: "Idle Cube", size: 2 });
  await request(`/cubes/${cubeIdle.id}/actions`, host.token, { type: "add-dev" });
  await request(`/cubes/${cubeIdle.id}/actions`, host.token, { type: "start" });
  await advanceClock(294_000);
  assert((await request("/lobbies", guest.token)).some(({ id }) => id === waiting.id));
  assert.deepEqual(await request(botGame, host.token), []);
  assert.equal((await request(`/cubes/${cubeIdle.id}`, host.token)).phase, "drafting");
  await assert.rejects(request(`/lobbies/${waiting.id}/actions`, guest.token, { action: "settings", patch: { name: "Not allowed" } }), /host/);
  const move = { action: { type: "NEXT_PHASE" }, clientActionId: "one-real-move" };
  await request(botGame, host.token, move);
  await advanceClock(6_100);
  assert(!(await request("/lobbies", guest.token)).some(({ id }) => id === waiting.id));
  const closed = await fetch(`${base}/lobbies/${waiting.id}`, { headers: { Authorization: `Bearer ${host.token}` } });
  assert.equal(closed.status, 410);
  assert.equal((await closed.json()).code, "TABLE_CLOSED");
  assert(!(await request("/cubes", host.token)).some(({ id }) => id === cubeIdle.id));
  await assert.rejects(request(`/cubes/${cubeIdle.id}/actions`, host.token, { type: "join" }), /5 minutes/);
  await advanceClock(287_000);
  assert.equal((await request(botGame, host.token)).length, 1);
  await request(botGame, host.token, move); // A retry is not new player activity.
  await advanceClock(7_100);
  await new Promise((resolve) => setTimeout(resolve, 1200)); // Idle cleanup runs without a client request.
  const persisted = JSON.parse(readFileSync(join(data, "novatable.json"), "utf8"));
  assert(!persisted.games[botTable.id] && !persisted.lobbies.some(({ id }) => id === botTable.id));
  await assert.rejects(request(botGame, host.token), /5 minutes/);
  assert(Object.values(persisted.games).some((game) => game.completedAt), "Confirmed results must survive cleanup");
  console.log("NovaTable idle expiry: public + bot tables, Cube drafts, reads/retries do not extend, confirmed results survive.");
  console.log("NovaTable server multiplayer flow passed");
} finally {
  process.kill();
  rmSync(data, { recursive: true, force: true });
}
