import { createServer } from "node:http";
import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { confirmResult, cubeLeaderboard, leagueLeaderboard, leagueRank, realCommanderPod, realUser, settleForgeCommander } from "./progression.mjs";
import { createCube, cubeAction, cubeGameId, cubeGameNumber, cubeGameSeed, cubeView, settleForgeCubeMatch } from "../shared/cube.mjs";
import { TABLE_IDLE_MS, TABLE_CLOSED_CODE, TABLE_CLOSED_MESSAGE } from "../shared/table-idle.mjs";
import { createForgeSessions } from "./forge/sessions.mjs";
import { forgeJournals } from "./forge/journal.mjs";
import { probeForge } from "./forge/worker.mjs";
import { createPasswordReset, resetEmail, smtpSender } from "./password-reset.mjs";

const port = Number(process.env.PORT || 4747);
const dataDir = process.env.NOVATABLE_DATA || join(process.cwd(), "data");
const publicDir = process.env.NOVATABLE_PUBLIC || join(process.cwd(), "public");
const dataFile = join(dataDir, "novatable.json");
const vintageCube = JSON.parse(readFileSync(new URL("../shared/vintage-cube.json", import.meta.url), "utf8"));
mkdirSync(dataDir, { recursive: true });

let data = existsSync(dataFile)
  ? JSON.parse(readFileSync(dataFile, "utf8"))
  : { accounts: [], sessions: {}, lobbies: [], games: {} };
const sendResetCode = await smtpSender();
const passwordReset = sendResetCode && createPasswordReset(sendResetCode);

const forgeRequested = process.env.NOVATABLE_FORGE_PREVIEW === "1";
let forgeReady = false;
if (forgeRequested) {
  console.log("Checking Forge startup…");
  try { await probeForge(); forgeReady = true; }
  catch (error) { console.error("Forge startup check failed:", error.message); }
}

const journals = forgeReady ? forgeJournals(join(dataDir, "forge-replay")) : null;
const forgeSessions = forgeReady ? createForgeSessions({
  journals,
  maxActive: Number(process.env.NOVATABLE_FORGE_MAX_ACTIVE || 1),
  loadResult: (gameId) => data.games[gameId]?.forgeResult ?? data.games[gameId]?.forgePreviewResult,
  saveResult: (gameId, result, activity) => {
    const game = data.games[gameId];
    if (!game || game.interruptedAt || game.forgeResult || game.forgePreviewResult) return game?.forgeResult ?? game?.forgePreviewResult;
    const lobby = data.lobbies.find((candidate) => candidate.id === gameId);
    if (!lobby || tableFor(lobby).lastActivityAt <= Date.now() - TABLE_IDLE_MS) return;
    const ref = game.forgeMatch;
    const cube = ref && data.cubes?.[ref.cubeId];
    const accounts = data.accounts;
    if (ref) {
      data.cubes[ref.cubeId] = settleForgeCubeMatch(cube, ref.matchId, gameId, result.winner);
      data.games[gameId] = { ...game, forgeResult: result };
    } else if (game.engine === "forge") {
      const seats = new Set(lobby?.players.map((seat) => seat.userId));
      const updates = accounts.map((account) => seats.has(account.user.id) ? { ...account, user: { ...account.user } } : account);
      const finished = { ...game, forgeActivity: activity };
      result = settleForgeCommander(finished, lobby, updates, result, activity);
      data.games[gameId] = finished;
      data.accounts = updates;
    } else data.games[gameId] = { ...game, forgePreviewResult: result };
    try { save(); } catch (error) {
      if (ref) data.cubes[ref.cubeId] = cube;
      data.games[gameId] = game;
      data.accounts = accounts;
      throw error;
    }
    return result;
  }
}) : null;

function save() {
  const temporary = `${dataFile}.tmp`;
  writeFileSync(temporary, JSON.stringify(data), { mode: 0o600 });
  renameSync(temporary, dataFile);
}

function send(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
  });
  response.end(JSON.stringify(body));
}

function body(request, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let value = "";
    request.on("data", (chunk) => {
      value += chunk;
      if (value.length > limit) request.destroy(new Error("Request too large"));
    });
    request.on("end", () => {
      try { resolve(value ? JSON.parse(value) : {}); } catch { reject(new Error("Invalid JSON")); }
    });
    request.on("error", reject);
  });
}

function sessionUser(request) {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  const userId = token && data.sessions[token];
  return data.accounts.find((account) => account.user.id === userId)?.user ?? null;
}

function passwordHash(password, salt) {
  return scryptSync(password, salt, 64).toString("hex");
}

const levelForXp = (xp = 0) => Math.floor(Math.sqrt(Math.max(0, xp) / 100)) + 1;
const officialBadge = (username) => username === "lele" ? "OWNER" : ["ale_", "jackomo"].includes(username) ? "PIONEER" : undefined;

function decorateUser(user) {
  user.xp = Number(user.xp) || 0;
  user.level = levelForXp(user.xp);
  user.gamesPlayed = Number(user.gamesPlayed) || 0;
  user.gamesWon = Number(user.gamesWon) || 0;
  user.honor = Number(user.honor) || 0;
  user.badge = officialBadge(user.username);
  user.leagueRank = leagueRank(user);
  user.twoFactorEnabled = Boolean(user.twoFactorEnabled);
  return user;
}

function publicUser(user) {
  const { email: _email, twoFactorEnabled: _twoFactorEnabled, ...safe } = decorateUser(structuredClone(user));
  return safe;
}

function accountFor(userId) { return data.accounts.find((account) => account.user.id === userId); }

function friendSnapshot(userId) {
  const friends = [], requests = [], sent = [];
  for (const friendship of data.friendships ?? []) {
    const incoming = friendship.toId === userId;
    if (!incoming && friendship.fromId !== userId) continue;
    const peer = accountFor(incoming ? friendship.fromId : friendship.toId)?.user;
    if (!peer || !realUser(peer)) continue;
    const profile = publicUser(peer);
    if (friendship.status === "accepted") friends.push(profile);
    else if (incoming) requests.push({ friendship, user: profile });
    else sent.push(profile);
  }
  return { friends, requests, sent };
}

function saveFriendships(friendships) {
  const previous = data.friendships;
  data.friendships = friendships;
  try { save(); } catch (error) { data.friendships = previous; throw error; }
}

function passwordMatches(account, password) {
  const actual = Buffer.from(passwordHash(String(password || ""), account.salt), "hex");
  const expected = Buffer.from(account.passwordHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function replaceAccountPassword(account, password, keepToken) {
  const nextSalt = randomBytes(16).toString("hex");
  const nextHash = passwordHash(password, nextSalt);
  const { salt, passwordHash: oldHash } = account;
  const sessions = data.sessions;
  account.salt = nextSalt;
  account.passwordHash = nextHash;
  data.sessions = Object.fromEntries(Object.entries(sessions).filter(([token, userId]) => userId !== account.user.id || token === keepToken));
  try { save(); }
  catch (cause) { account.salt = salt; account.passwordHash = oldHash; data.sessions = sessions; throw cause; }
  passwordReset?.clear(account.user.id);
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buffer) {
  let bits = ""; for (const byte of buffer) bits += byte.toString(2).padStart(8, "0");
  return bits.match(/.{1,5}/g)?.map((chunk) => BASE32[parseInt(chunk.padEnd(5, "0"), 2)]).join("") || "";
}
function base32Decode(value) {
  const bits = value.toUpperCase().replace(/[^A-Z2-7]/g, "").split("").map((char) => BASE32.indexOf(char).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) || []).map((byte) => parseInt(byte, 2)));
}
function totp(secret, timestamp = Date.now()) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(timestamp / 30_000)));
  const hash = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = hash[19] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
function validTotp(secret, code) {
  return [-30_000, 0, 30_000].some((offset) => totp(secret, Date.now() + offset) === String(code || "").replace(/\s/g, ""));
}

const pendingForgeStarts = new Set();
let nextExpiry = 0;

function cubeFor(lobby) {
  if (lobby.format !== "Vintage Cube") return undefined;
  return data.cubes?.[lobby.cubeId ?? data.games[lobby.id]?.forgeMatch?.cubeId ?? lobby.id.split("-r")[0]];
}

function tableFor(lobby) { return cubeFor(lobby) ?? lobby; }

function markActive(table) {
  table.lastActivityAt = Date.now();
  nextExpiry = Math.min(nextExpiry, table.lastActivityAt + TABLE_IDLE_MS);
}

function closeTable(response) {
  return send(response, 410, { code: TABLE_CLOSED_CODE, error: TABLE_CLOSED_MESSAGE });
}

function expireTables(now = Date.now()) {
  if (now < nextExpiry) return;
  nextExpiry = Infinity;
  const expiredCubes = new Set(), expiredLobbies = new Set();
  function expired(table) {
    const deadline = table.lastActivityAt + TABLE_IDLE_MS;
    if (now >= deadline) return true;
    nextExpiry = Math.min(nextExpiry, deadline);
    return false;
  }
  for (const cube of Object.values(data.cubes ?? {})) {
    if (!cube.archived && expired(cube)) expiredCubes.add(cube.id);
  }
  for (const lobby of data.lobbies) {
    const cube = cubeFor(lobby);
    if (cube ? expiredCubes.has(cube.id) || cube.archived : expired(lobby)) expiredLobbies.add(lobby.id);
  }
  if (!expiredCubes.size && !expiredLobbies.size) return;
  const previous = data;
  data = { ...data, lobbies: data.lobbies.filter(({ id }) => !expiredLobbies.has(id)), games: { ...data.games }, cubes: { ...data.cubes } };
  for (const id of expiredCubes) {
    const cube = data.cubes[id];
    if (cube.phase === "finished") data.cubes[id] = { ...cube, archived: true };
    else delete data.cubes[id];
  }
  for (const id of expiredLobbies) {
    const game = data.games[id];
    if (!game?.completedAt && !game?.forgeResult) delete data.games[id];
  }
  try { save(); } catch (error) {
    data = previous;
    nextExpiry = now + 1000;
    throw error;
  }
  for (const id of expiredLobbies) {
    try { forgeSessions?.abort(id); }
    catch (error) { console.error("Could not close an expired Forge table:", error.message); }
  }
}

// Existing data did not record idle time. Give legacy tables one full window, once.
const legacyTables = [...data.lobbies, ...Object.values(data.cubes ?? {})].filter(({ lastActivityAt }) => !Number.isFinite(lastActivityAt));
if (legacyTables.length) {
  for (const table of legacyTables) markActive(table);
  save();
}
expireTables();
setInterval(() => {
  try { expireTables(); } catch (error) { console.error("Could not expire inactive tables:", error.message); }
}, 1000).unref();

function forgeInterrupted(lobby) {
  const game = data.games[lobby.id];
  if (lobby.status !== "in-game" || !game || game.completedAt || game.forgeResult || game.recoveryLobbyId) return false;
  if (forgeSessions?.canResume(lobby.id)) return false;
  const status = forgeSessions?.read(lobby.id, lobby.hostId).status ?? "available";
  return status === "available" || status === "error";
}

function reopenForgeLobby(lobby, userId) {
  if (lobby.engine !== "forge" || lobby.format !== "Commander" || lobby.hostId !== userId) {
    throw new Error("Only the host can reopen an interrupted Forge Commander lobby.");
  }
  const game = data.games[lobby.id];
  if (game?.recoveryLobbyId) {
    const recovered = data.lobbies.find((room) => room.id === game.recoveryLobbyId);
    if (!recovered || data.games[recovered.id]?.recoveryLobbyId) throw new Error("This retry is no longer open. Return Home to see your tables.");
    return recovered;
  }
  if (!forgeInterrupted(lobby)) throw new Error("Only an interrupted game can be reopened.");
  const { gameSeed, leagueEligible, ...room } = structuredClone(lobby);
  const recovered = { ...room, id: `lobby-${randomUUID()}`, status: "waiting", recovered: true, createdAt: Date.now() };
  markActive(recovered);
  recovered.players.forEach((seat) => { seat.ready = Boolean(seat.bot); });
  recovered.messages = [...recovered.messages, { id: `message-${randomUUID()}`, author: "NovaTable",
    text: "The interrupted game did not award points. Ready up to start a new game with the same group.", createdAt: Date.now() }].slice(-100);
  data.games[lobby.id] = { ...game, interruptedAt: Date.now(), recoveryLobbyId: recovered.id };
  data.lobbies.push(recovered);
  try { save(); } catch (error) {
    data.lobbies.pop();
    data.games[lobby.id] = game;
    throw error;
  }
  try { journals?.discard(lobby.id); } catch (error) { console.error("Could not remove the archived Forge journal:", error.message); }
  return recovered;
}

function safeLobby(lobby, viewerId) {
  const visible = { ...structuredClone(lobby), password: lobby.password ? "__protected__" : "" };
  if (visible.engine === "forge") {
    delete visible.gameSeed;
    visible.players = visible.players.map(({ cards, deckIssue, ...player }) =>
      player.userId === viewerId && deckIssue ? { ...player, deckIssue } : player);
    if (lobby.format === "Commander") visible.leagueEligible = lobby.leagueEligible ?? realCommanderPod(lobby, data.accounts);
  }
  return visible;
}

function player(user, host = false) {
  decorateUser(user);
  return {
    id: `seat-${randomUUID()}`, userId: user.id, username: user.username,
    displayName: user.displayName, avatar: user.avatar, avatarImage: user.avatarImage,
    accentColor: user.accentColor, deckId: null, deckName: null, commander: null,
    cards: [], ready: false, host, bot: false, xp: user.xp, level: user.level,
    gamesPlayed: user.gamesPlayed, gamesWon: user.gamesWon, honor: user.honor, badge: user.badge
  };
}

async function lobbyAction(lobby, user, input) {
  if (pendingForgeStarts.has(lobby.id)) throw new Error("Forge is checking the decks. Wait for the start to finish.");
  if (lobby.status === "in-game" && input.action !== "join") throw new Error("This table is in a game. Use the game controls.");
  switch (input.action) {
    case "join":
      if (lobby.password && lobby.password !== String(input.password || "")) throw new Error("Lobby password is incorrect.");
      if (!lobby.players.some((candidate) => candidate.userId === user.id)) {
        if (lobby.status !== "waiting") throw new Error("This game has already started.");
        if (lobby.players.length >= lobby.maxPlayers) throw new Error("This lobby is full.");
        lobby.players.push(player(user));
      }
      break;
    case "leave":
      if (lobby.hostId === user.id) data.lobbies = data.lobbies.filter((candidate) => candidate.id !== lobby.id);
      else lobby.players = lobby.players.filter((candidate) => candidate.userId !== user.id);
      break;
    case "add-bot": {
      if (lobby.hostId !== user.id) throw new Error("Only the host can add development players.");
      if (lobby.players.length >= lobby.maxPlayers) throw new Error("Every player slot is occupied.");
      const index = lobby.players.length;
      const names = ["Mira Vale", "Orin", "Nia"];
      const commanders = ["Muldrotha, the Gravetide", "Isshin, Two Heavens as One", "Lathril, Blade of the Elves"];
      const name = names[Math.max(0, index - 1)] || `Player ${index + 1}`;
      lobby.players.push({ id: `seat-${randomUUID()}`, userId: `bot-${index}`, username: name.toLowerCase().replaceAll(" ", ""), displayName: name,
        avatar: name.slice(0, 2).toUpperCase(), deckId: `bot-deck-${index}`, deckName: `${name}'s Commander deck`,
        commander: commanders[Math.max(0, index - 1)] || "Atraxa, Praetors' Voice", cards: [], ready: true, host: false, bot: true });
      break;
    }
    case "deck": {
      const seat = lobby.players.find((candidate) => candidate.userId === user.id);
      const deck = input.deck;
      if (!seat || !deck?.id || !deck.commander || !Array.isArray(deck.cards)) throw new Error("Invalid deck selection.");
      seat.deckId = String(deck.id); seat.deckName = String(deck.name).slice(0, 80); seat.commander = String(deck.commander).slice(0, 120);
      seat.cards = deck.cards.slice(0, 200).map((card) => ({ name: String(card.name).slice(0, 120), quantity: Math.max(1, Math.min(99, Number(card.quantity) || 1)) }));
      seat.ready = false;
      delete seat.deckIssue;
      break;
    }
    case "ready": {
      const seat = lobby.players.find((candidate) => candidate.userId === user.id);
      if (input.ready && seat?.deckIssue) throw new Error(`Forge rejected your deck: ${seat.deckIssue} Select a corrected deck before becoming ready.`);
      if (!seat?.deckId) throw new Error("Choose a deck before becoming ready.");
      seat.ready = Boolean(input.ready);
      break;
    }
    case "message": {
      if (!lobby.players.some((candidate) => candidate.userId === user.id)) throw new Error("You are not in this lobby.");
      const text = String(input.text || "").trim().slice(0, 500);
      if (text) lobby.messages.push({ id: `message-${randomUUID()}`, author: user.displayName, text, createdAt: Date.now() });
      lobby.messages = lobby.messages.slice(-100);
      break;
    }
    case "settings":
      if (lobby.hostId !== user.id) throw new Error("Only the host can change lobby settings.");
      if (lobby.engine === "forge" && "startingLife" in (input.patch || {}) && input.patch.startingLife !== 40) {
        throw new Error("Forge Commander starts at 40 life.");
      }
      for (const key of ["name", "privacy", "startingLife", "spectatorsAllowed", "description", "bracket"]) if (key in (input.patch || {})) lobby[key] = input.patch[key];
      break;
    case "kick":
      if (lobby.hostId !== user.id) throw new Error("Only the host can remove players.");
      lobby.players = lobby.players.filter((candidate) => candidate.id !== input.playerId || candidate.host);
      break;
    case "start": {
      if (lobby.hostId !== user.id) throw new Error("Only the host can start the game.");
      const forgeCommander = lobby.engine === "forge" && lobby.format === "Commander";
      const allowedSize = forgeCommander ? [2, 4].includes(lobby.players.length) : lobby.players.length === lobby.maxPlayers;
      if (!allowedSize || lobby.players.some((candidate) => !candidate.ready)) {
        throw new Error(forgeCommander ? "Forge Commander needs two or four players, all Ready." : "Fill every seat and make sure every player is ready.");
      }
      if (lobby.engine === "forge") {
        if (!forgeSessions) throw new Error("Forge is offline on this server.");
        const leagueEligible = realCommanderPod(lobby, data.accounts);
        markActive(lobby);
        pendingForgeStarts.add(lobby.id);
        try {
          const failure = await forgeSessions.start({ ...lobby, leagueEligible });
          if (failure) {
            forgeSessions.abort(lobby.id);
            const rejected = lobby.players.find((seat) => seat.userId === failure.deckSeat && !seat.bot);
            if (!rejected) throw new Error("Forge could not open the game. The lobby is still open; try starting again.");
            rejected.ready = false;
            rejected.deckIssue = failure.message.slice(0, 320);
            save();
            if (rejected.userId === user.id) throw new Error(`Forge rejected your deck: ${rejected.deckIssue}`);
            throw new Error(`Forge rejected ${rejected.displayName}’s deck. They can see the reason and fix it in the lobby.`);
          }
        } finally { pendingForgeStarts.delete(lobby.id); }
        lobby.leagueEligible = leagueEligible;
      }
      lobby.status = "in-game";
      lobby.gameSeed = randomBytes(4).readUInt32LE() || 1;
      data.games[lobby.id] = { engine: lobby.engine, startedAt: Date.now(), sequence: 0, actions: [], activePlayerId: lobby.players[0].userId, phaseIndex: 0 };
      break;
    }
    default: throw new Error("Unknown lobby action.");
  }
}

function staticFile(pathname, response) {
  if (!existsSync(publicDir)) return false;
  const relative = pathname === "/" ? "index.html" : normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "").replace(/^[/\\]+/, "");
  let file = join(publicDir, relative);
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(publicDir, "index.html");
  if (!existsSync(file)) return false;
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
  response.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream" });
  response.end(readFileSync(file));
  return true;
}

createServer(async (request, response) => {
  try {
    if (request.method === "OPTIONS") return send(response, 204, {});
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/api/health") return send(response, 200, { status: "ok", forge: Boolean(forgeSessions) });

    if (request.method === "POST" && url.pathname === "/api/register") {
      const input = await body(request); const email = String(input.email || "").trim().toLowerCase(); const username = String(input.username || "").trim().toLowerCase();
      if (!email || !username || String(input.password || "").length < 8 || !String(input.displayName || "").trim()) throw new Error("Complete every field; the password must contain at least 8 characters.");
      if (process.env.NOVATABLE_RESERVE_OFFICIAL_HANDLES === "1" && officialBadge(username)) throw new Error("This username is reserved.");
      if (data.accounts.some((account) => account.user.email === email)) throw new Error("An account already uses this email.");
      if (data.accounts.some((account) => account.user.username === username)) throw new Error("This username is already taken.");
      const salt = randomBytes(16).toString("hex");
      const user = decorateUser({ id: `user-${randomUUID()}`, email, username, displayName: String(input.displayName).trim().slice(0, 40), avatar: String(input.displayName).trim().slice(0, 2).toUpperCase(), presence: "online", theme: "dark" });
      data.accounts.push({ user, salt, passwordHash: passwordHash(String(input.password), salt), createdAt: Date.now() });
      const token = randomBytes(32).toString("hex"); data.sessions[token] = user.id; save();
      return send(response, 201, { user, token });
    }

    if (request.method === "POST" && url.pathname === "/api/login") {
      const input = await body(request); const identity = String(input.identity || "").trim().toLowerCase();
      const account = data.accounts.find((candidate) => candidate.user.email === identity || candidate.user.username === identity);
      if (!account) throw new Error("Email/username or password is incorrect.");
      if (!passwordMatches(account, input.password)) throw new Error("Email/username or password is incorrect.");
      if (account.twoFactorSecret && !validTotp(account.twoFactorSecret, input.code)) return send(response, 202, { twoFactorRequired: true });
      const token = randomBytes(32).toString("hex"); data.sessions[token] = account.user.id; save();
      return send(response, 200, { user: decorateUser(account.user), token });
    }

    if (request.method === "POST" && ["/api/password-reset/request", "/api/password-reset/confirm"].includes(url.pathname)) {
      if (!passwordReset) return send(response, 503, { error: "Password recovery email is not available on this server yet." });
      const input = await body(request, 4_096);
      const email = resetEmail(input?.email);
      if (!email) throw new Error("Enter a valid email address.");
      const findAccount = () => data.accounts.find((account) => account.user.email === email);
      if (url.pathname === "/api/password-reset/request") {
        send(response, 202, { ok: true });
        setImmediate(() => {
          const account = findAccount();
          if (account) void passwordReset.request(account.user.id, email).catch(() => console.error("NovaTable password recovery: SMTP delivery failed."));
        });
        return;
      }
      if (typeof input.newPassword !== "string" || input.newPassword.length < 8 || input.newPassword.length > 256) {
        throw new Error("Use between 8 and 256 characters for your new password.");
      }
      const account = findAccount();
      if (!account || !passwordReset.matches(account.user.id, email, input.code)) throw new Error("The reset code is invalid or has expired.");
      replaceAccountPassword(account, input.newPassword);
      return send(response, 200, { ok: true });
    }

    const user = sessionUser(request);
    if (url.pathname.startsWith("/api/") && !user) return send(response, 401, { error: "Please log in again." });
    if (parts[0] === "api" && ["lobbies", "games", "cubes"].includes(parts[1])) expireTables();

    if (url.pathname === "/api/cubes" && request.method === "GET") {
      return send(response, 200, Object.values(data.cubes || {}).filter((c) => !c.archived && c.players.some((p) => p.id === user.id)).map((c) => ({ id: c.id, name: c.name, phase: c.phase })));
    }
    if (url.pathname === "/api/cubes" && request.method === "POST") {
      if (forgeRequested && !forgeSessions) return send(response, 503, { error: "Forge is unavailable. This server cannot start a new Cube draft until Forge is restored." });
      const input = await body(request); const id = randomBytes(5).toString("hex").toUpperCase();
      const cube = createCube(id, user, { ...input, engine: forgeSessions ? "forge" : "tabletop" }, randomBytes(4).readUInt32LE(), vintageCube.cards);
      markActive(cube);
      data.cubes ||= {}; data.cubes[id] = cube; save(); return send(response, 201, cubeView(cube, user.id));
    }
    if (parts[0] === "api" && parts[1] === "cubes" && parts[2]) {
      const id = parts[2].toUpperCase();
      const input = request.method === "POST" && parts[3] === "actions" ? await body(request) : null;
      expireTables();
      const cube = data.cubes?.[id];
      if (!cube || cube.archived) return closeTable(response);
      if (request.method === "GET") return send(response, 200, cubeView(cube, user.id));
      if (request.method === "POST" && parts[3] === "actions") {
        const next = cubeAction(cube, user, input);
        markActive(next);
        if (input.type === "result") {
          const previous = cube.matches.find((m) => m.id === input.matchId);
          const updated = next.matches.find((m) => m.id === input.matchId);
          const game = data.games[cubeGameId(previous)];
          if (game && (updated.winnerId || cubeGameId(updated) !== cubeGameId(previous))) {
            game.completedAt ||= Date.now(); game.resultVersion = 1;
          }
        }
        data.cubes[id] = next; save(); return send(response, 200, cubeView(next, user.id));
      }
      if (request.method === "POST" && parts[3] === "matches" && parts[4]) {
        const match = cube.matches.find((m) => m.id === parts[4]);
        if (!match || match.winnerId || !match.players.includes(user.id) || cube.phase !== "playing") throw new Error("This match is not available to you.");
        const engine = cube.engine === "forge" ? "forge" : "tabletop";
        let gameId = cubeGameId(match), next = cube, superseded;
        if (engine === "forge") {
          if (!forgeSessions) throw new Error("Forge is offline on this server. This match needs Forge.");
          const status = forgeSessions.read(gameId, user.id).status;
          if (data.games[gameId] && (status === "available" || status === "error") && !forgeSessions.canResume(gameId)) {
            // New game ID keeps stale decisions from an interrupted game out of the retry.
            next = settleForgeCubeMatch(cube, match.id, gameId, "");
            superseded = gameId;
            gameId = cubeGameId(next.matches.find((m) => m.id === match.id));
          }
        }
        const current = next.matches.find((m) => m.id === match.id);
        const gameNumber = cubeGameNumber(current);
        const gameSeed = cubeGameSeed(current);
        if (!data.games[gameId]) {
          const players = match.players.map((playerId, index) => {
            const p = cube.players.find((candidate) => candidate.id === playerId);
            return { id: p.id, userId: p.id, displayName: p.name, username: p.name, avatar: p.avatar, bot: p.bot, host: index === 0,
              deckId: match.id, deckName: "Vintage Cube", commander: "", cards: p.deck.map((name) => ({ name, quantity: 1 })), ready: true };
          });
          const lobby = { id: gameId, cubeId: cube.id, engine, name: `${cube.name} · round ${match.round} · game ${gameNumber}`, hostId: players[0].userId, format: "Vintage Cube", status: "in-game", privacy: "private", maxPlayers: 2, startingLife: 20, gameSeed, players, messages: [], createdAt: Date.now() };
          markActive(lobby);
          if (engine === "forge") forgeSessions.start(lobby);
          data.lobbies.push(lobby);
          data.games[gameId] = { startedAt: Date.now(), sequence: 0, actions: [], activePlayerId: players[0].userId, phaseIndex: 0,
            ...(engine === "forge" ? { forgeMatch: { cubeId: cube.id, matchId: match.id } } : {}) };
          markActive(next);
          data.cubes[id] = next;
          const oldGame = data.games[superseded];
          if (superseded) data.games[superseded] = { ...oldGame, interruptedAt: Date.now() };
          try { save(); } catch (error) {
            data.cubes[id] = cube;
            data.lobbies.pop();
            delete data.games[gameId];
            if (superseded) data.games[superseded] = oldGame;
            if (engine === "forge") forgeSessions.abort(gameId);
            throw error;
          }
          if (superseded) {
            try { journals.discard(superseded); } catch (error) { console.error("Could not remove the archived Forge journal:", error.message); }
          }
        } else { markActive(cube); save(); }
        return send(response, 200, { gameId, engine, gameNumber, gameSeed: data.lobbies.find((lobby) => lobby.id === gameId)?.gameSeed ?? gameSeed });
      }
    }

    if (request.method === "GET" && url.pathname === "/api/me") return send(response, 200, { user: decorateUser(user) });

    if (request.method === "GET" && url.pathname === "/api/friends") return send(response, 200, friendSnapshot(user.id));
    if (request.method === "POST" && url.pathname === "/api/friends") {
      const { toId } = await body(request, 4096);
      const target = typeof toId === "string" && accountFor(toId)?.user;
      if (!target || target.id === user.id || !realUser(user) || !realUser(target)) throw new Error("Choose another NovaTable player.");
      const rows = data.friendships ?? [];
      const existing = rows.find((row) => (row.fromId === user.id && row.toId === toId) || (row.toId === user.id && row.fromId === toId));
      if (!existing) saveFriendships([...rows, { id: randomUUID(), fromId: user.id, toId, status: "pending" }]);
      return send(response, 200, friendSnapshot(user.id));
    }
    if (request.method === "POST" && parts[0] === "api" && parts[1] === "friends" && parts.length === 3) {
      const { accept } = await body(request, 4096);
      if (typeof accept !== "boolean") throw new Error("Choose whether to accept the friend request.");
      const rows = data.friendships ?? [];
      const friendship = rows.find((row) => row.id === parts[2] && row.toId === user.id && row.status === "pending");
      if (!friendship) return send(response, 404, { error: "This friend request is no longer available." });
      saveFriendships(accept ? rows.map((row) => row === friendship ? { ...row, status: "accepted" } : row) : rows.filter((row) => row !== friendship));
      return send(response, 200, friendSnapshot(user.id));
    }

    if (request.method === "GET" && url.pathname === "/api/leaderboard") {
      if (url.searchParams.get("format") === "cube") {
        const rows = cubeLeaderboard(data.accounts, data.cubes, data.games);
        const entry = ({ user: player, ...stats }, index) => ({ player: publicUser(player), ...stats, position: index + 1 });
        const own = rows.findIndex(({ user: player }) => player.id === user.id);
        return send(response, 200, { leaders: rows.slice(0, 20).map(entry), self: own === -1 ? null : entry(rows[own], own) });
      }
      const users = leagueLeaderboard(data.accounts).map((entry, index) => ({ ...publicUser(entry), leaguePosition: index + 1 }));
      return send(response, 200, users);
    }

    if (request.method === "GET" && parts[0] === "api" && parts[1] === "users" && parts.length === 3) {
      const profile = data.accounts.find((account) => account.user.username === decodeURIComponent(parts[2]).toLowerCase())?.user;
      return profile && realUser(profile) ? send(response, 200, publicUser(profile)) : send(response, 404, { error: "User not found." });
    }

    if (request.method === "POST" && url.pathname === "/api/profile") {
      const input = await body(request); const displayName = String(input.displayName || "").trim().slice(0, 40);
      if (!displayName) throw new Error("Display name is required.");
      Object.assign(user, {
        displayName, avatar: displayName.slice(0, 2).toUpperCase(),
        avatarImage: String(input.avatarImage || "").slice(0, 500_000) || undefined,
        accentColor: /^#[0-9a-f]{6}$/i.test(String(input.accentColor || "")) ? input.accentColor : "#62e6bb",
        bio: String(input.bio || "").trim().slice(0, 240), theme: input.theme === "light" ? "light" : "dark"
      });
      save(); return send(response, 200, { user });
    }

    if (request.method === "POST" && url.pathname === "/api/account/email") {
      const input = await body(request); const account = accountFor(user.id); const email = String(input.email || "").trim().toLowerCase();
      if (!account || !passwordMatches(account, input.password)) throw new Error("Current password is incorrect.");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
      if (data.accounts.some((candidate) => candidate !== account && candidate.user.email === email)) throw new Error("An account already uses this email.");
      user.email = email; save(); passwordReset?.clear(user.id); return send(response, 200, { user: decorateUser(user) });
    }

    if (request.method === "POST" && url.pathname === "/api/account/password") {
      const input = await body(request); const account = accountFor(user.id);
      if (!account || !passwordMatches(account, input.currentPassword)) throw new Error("Current password is incorrect.");
      if (String(input.newPassword || "").length < 8) throw new Error("The new password must contain at least 8 characters.");
      const currentToken = request.headers.authorization?.replace(/^Bearer\s+/i, "");
      replaceAccountPassword(account, String(input.newPassword), currentToken);
      return send(response, 200, { ok: true });
    }

    if (request.method === "POST" && url.pathname === "/api/account/2fa/setup") {
      const input = await body(request); const account = accountFor(user.id);
      if (!account || !passwordMatches(account, input.password)) throw new Error("Current password is incorrect.");
      const secret = base32Encode(randomBytes(20));
      const label = encodeURIComponent(`NovaTable:${user.username}`);
      return send(response, 200, { secret, otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=NovaTable` });
    }

    if (request.method === "POST" && url.pathname === "/api/account/2fa/enable") {
      const input = await body(request); const account = accountFor(user.id); const secret = String(input.secret || "");
      if (!account || !passwordMatches(account, input.password)) throw new Error("Current password is incorrect.");
      if (!secret || !validTotp(secret, input.code)) throw new Error("The authenticator code is not valid.");
      account.twoFactorSecret = secret; user.twoFactorEnabled = true; save(); return send(response, 200, { user: decorateUser(user) });
    }

    if (request.method === "POST" && url.pathname === "/api/account/2fa/disable") {
      const input = await body(request); const account = accountFor(user.id);
      if (!account || !passwordMatches(account, input.password)) throw new Error("Current password is incorrect.");
      if (!account.twoFactorSecret || !validTotp(account.twoFactorSecret, input.code)) throw new Error("The authenticator code is not valid.");
      delete account.twoFactorSecret; user.twoFactorEnabled = false; save(); return send(response, 200, { user: decorateUser(user) });
    }

    if (request.method === "GET" && url.pathname === "/api/games/active") {
      const games = data.lobbies.flatMap((lobby) => {
        if (lobby.engine !== "forge" || lobby.format !== "Commander" || !lobby.players.some((seat) => !seat.bot && seat.userId === user.id)) return [];
        const interrupted = forgeInterrupted(lobby);
        if (!interrupted && !(lobby.status === "waiting" && lobby.recovered)
          && !(lobby.status === "in-game" && !data.games[lobby.id]?.interruptedAt
            && (forgeSessions?.isActive(lobby.id) || forgeSessions?.canResume(lobby.id)))) return [];
        return [{ ...safeLobby(lobby), messages: [], ...(interrupted ? { interrupted: true } : {}) }];
      });
      return send(response, 200, games);
    }
    if (request.method === "GET" && url.pathname === "/api/lobbies") return send(response, 200, data.lobbies.filter((lobby) => lobby.privacy === "public" && lobby.status === "waiting").map(safeLobby));
    if (request.method === "GET" && parts[0] === "api" && parts[1] === "lobbies" && parts[2] === "code") {
      const lobby = data.lobbies.find((candidate) => candidate.code === String(parts[3] || "").toUpperCase()
        && !data.games[candidate.id]?.recoveryLobbyId);
      return lobby ? send(response, 200, safeLobby(lobby, user.id)) : send(response, 404, { error: "Lobby code not found." });
    }
    if (request.method === "GET" && parts[0] === "api" && parts[1] === "lobbies" && parts.length === 3) {
      const lobby = data.lobbies.find((candidate) => candidate.id === parts[2]);
      if (lobby?.engine === "forge" && !lobby.players.some((p) => p.userId === user.id)) return send(response, 403, { error: "You are not in this game." });
      return lobby ? send(response, 200, safeLobby(lobby, user.id)) : closeTable(response);
    }
    if (request.method === "POST" && url.pathname === "/api/lobbies") {
      const input = await body(request);
      if (!String(input.name || "").trim()) throw new Error("Lobby name is required.");
      const engine = input.engine === "forge" ? "forge" : "tabletop";
      if (engine === "forge" && (!forgeSessions || input.format !== "Commander" || input.maxPlayers !== 4 || input.startingLife !== 40)) {
        throw new Error("Forge lobbies need an enabled server, Commander, four seats, and 40 starting life.");
      }
      const lobby = { id: `lobby-${randomUUID()}`, code: randomBytes(4).toString("hex").slice(0, 6).toUpperCase(), name: String(input.name).trim().slice(0, 80), hostId: user.id,
        format: String(input.format || "Commander"), privacy: input.privacy === "public" ? "public" : "private", maxPlayers: Math.max(2, Math.min(4, Number(input.maxPlayers) || 4)),
        spectatorsAllowed: Boolean(input.spectatorsAllowed), startingLife: Math.max(1, Number(input.startingLife) || 40), password: String(input.password || "").slice(0, 80),
        description: String(input.description || "").trim().slice(0, 300), bracket: Math.max(1, Math.min(5, Number(input.bracket) || 3)), tags: [input.format === "Commander" ? "Commander" : "Constructed", `Bracket ${Math.max(1, Math.min(5, Number(input.bracket) || 3))}`, input.privacy === "private" ? "Invite only" : "Open"],
        engine, status: "waiting", players: [player(user, true)], messages: [{ id: `message-${randomUUID()}`, author: "NovaTable", text: "Lobby created. Choose a deck and ready up.", createdAt: Date.now() }], createdAt: Date.now() };
      if (engine === "forge") lobby.tags.push("Forge");
      markActive(lobby);
      data.lobbies.push(lobby); save(); return send(response, 201, safeLobby(lobby));
    }
    if (request.method === "POST" && parts[0] === "api" && parts[1] === "lobbies" && parts[3] === "actions") {
      const input = await body(request);
      expireTables();
      const lobby = data.lobbies.find((candidate) => candidate.id === parts[2]);
      if (!lobby) return closeTable(response);
      if (lobby.engine === "forge" && lobby.format === "Vintage Cube") return send(response, 409, { error: "Use the Cube bracket to enter this Forge match." });
      if (input.action === "recover") return send(response, 200, safeLobby(reopenForgeLobby(lobby, user.id), user.id));
      await lobbyAction(lobby, user, input);
      markActive(tableFor(lobby));
      try { save(); } catch (error) {
        if (lobby.engine === "forge" && input.action === "start") {
          forgeSessions.abort(lobby.id);
          lobby.status = "waiting";
          delete lobby.leagueEligible;
          delete lobby.gameSeed;
          delete data.games[lobby.id];
        }
        throw error;
      }
      return send(response, 200, safeLobby(lobby, user.id));
    }
    if (request.method === "POST" && parts[0] === "api" && parts[1] === "games" && parts[3] === "complete") {
      const input = await body(request);
      expireTables();
      const lobby = data.lobbies.find((candidate) => candidate.id === parts[2]);
      if (!lobby) return closeTable(response);
      if (!lobby?.players.some((candidate) => candidate.userId === user.id)) return send(response, 403, { error: "You are not in this game." });
      if (lobby.engine === "forge") return send(response, 409, { error: "Forge records the result automatically." });
      if (lobby.status !== "in-game" || !data.games[parts[2]]) throw new Error("This game has not started.");
      const result = confirmResult(data.games[parts[2]], lobby, data.accounts, user.id, String(input.winnerUserId || ""));
      markActive(tableFor(lobby));
      save(); return send(response, 200, { user: decorateUser(user), ...result });
    }
    if (request.method === "POST" && parts[0] === "api" && parts[1] === "games" && parts[3] === "honor") {
      const input = await body(request);
      expireTables();
      const lobby = data.lobbies.find((candidate) => candidate.id === parts[2]);
      if (!lobby) return closeTable(response);
      if (!lobby?.players.some((candidate) => candidate.userId === user.id)) return send(response, 403, { error: "You are not in this game." });
      const targetUserId = String(input.targetUserId || "");
      if (!targetUserId || targetUserId === user.id || !lobby.players.some((candidate) => candidate.userId === targetUserId)) throw new Error("Choose another player from this game.");
      const target = data.accounts.find((account) => account.user.id === targetUserId); if (!target) throw new Error("Development players cannot receive Honor.");
      const game = data.games[parts[2]];
      if (!game?.completedAt || game.resultVersion !== 1) throw new Error("Honor is available after the table confirms the result.");
      game.honorVotes ||= {};
      if (game.honorVotes[user.id]) throw new Error("You already awarded Honor for this game.");
      game.honorVotes[user.id] = targetUserId; target.user.honor = (target.user.honor || 0) + 1; markActive(tableFor(lobby)); save();
      return send(response, 201, { honor: target.user.honor });
    }
    if (parts[0] === "api" && parts[1] === "games" && parts[3] === "forge" && parts.length === 4) {
      const input = request.method === "POST" ? await body(request) : null;
      expireTables();
      const lobby = data.lobbies.find((candidate) => candidate.id === parts[2]);
      if (!lobby) return closeTable(response);
      if (!forgeSessions && lobby.engine !== "forge") return send(response, 404, { error: "Forge preview is disabled." });
      if (lobby.status !== "in-game" || !lobby.players.some((candidate) => candidate.userId === user.id && !candidate.bot)) return send(response, 403, { error: "You are not in this game." });
      const game = data.games[lobby.id];
      if (game?.interruptedAt) {
        const message = "This interrupted game is no longer open.";
        return request.method === "GET" ? send(response, 200, { status: "error", message }) : send(response, 409, { error: message });
      }
      if (request.method === "POST") {
        if (!forgeSessions) return send(response, 503, { error: "Forge is offline on this server." });
        if (input?.type === "start") {
          if (lobby.engine === "forge") throw new Error(lobby.format === "Vintage Cube" ? "Enter the match from the Cube bracket." : "The host starts Forge from the lobby.");
          forgeSessions.start(lobby);
        }
        else if (input?.type === "decision") forgeSessions.decide(lobby.id, user.id, input);
        else throw new Error("Invalid Forge request.");
        if (input.action !== "pass" || input.automatic !== true) { markActive(tableFor(lobby)); save(); }
      } else if (request.method !== "GET") return send(response, 405, { error: "Method not allowed." });
      const queued = request.method === "GET" && lobby.engine === "forge" ? forgeSessions?.resume(lobby) : undefined;
      const stored = game?.forgeResult;
      const result = queued ?? forgeSessions?.read(lobby.id, user.id) ?? (stored ? { status: "finished", ...stored } : { status: "available" });
      if (result.status !== "finished" || typeof result.league?.points !== "number") return send(response, 200, result);
      const player = accountFor(user.id).user;
      return send(response, 200, { ...result, leagueProgress: { points: player.leaguePoints ?? 0, rank: leagueRank(player) } });
    }
    if (parts[0] === "api" && parts[1] === "games" && parts[3] === "actions") {
      const input = request.method === "POST" ? await body(request) : null;
      expireTables();
      const lobby = data.lobbies.find((candidate) => candidate.id === parts[2]);
      if (!lobby) return closeTable(response);
      if (!lobby?.players.some((candidate) => candidate.userId === user.id)) return send(response, 403, { error: "You are not in this game." });
      if (lobby.status !== "in-game") return send(response, 409, { error: "This game has not started." });
      if (lobby.engine === "forge") return send(response, 409, { error: "This match uses the Forge board, not tabletop actions." });
      const game = data.games[parts[2]] ||= { sequence: 0, actions: [] };
      if (request.method === "GET") return send(response, 200, game.actions.filter((event) => event.sequence > Number(url.searchParams.get("after") || 0)));
      if (request.method === "POST") {
        if (!input?.action?.type) throw new Error("Invalid game action.");
        if (game.completedAt && game.resultVersion === 1) throw new Error("The result is confirmed. This game has ended.");
        if (input.clientActionId) {
          const previous = game.actions.find((event) => event.clientActionId === String(input.clientActionId).slice(0, 100) && event.actorId === user.id);
          if (previous) return send(response, 200, { sequence: previous.sequence });
        }
        if (input.expectedSequence !== undefined && input.expectedSequence !== game.sequence) return send(response, 409, { error: "The table changed before this action arrived. Check the phase and stack, then try again." });
        const selfOnly = new Set(["DRAW_CARD", "MOVE_ZONE_CARDS", "UNTAP_ALL", "CHANGE_LIFE", "CHANGE_POISON", "CHANGE_COMMANDER_TAX", "CHANGE_COMMANDER_DAMAGE", "CHANGE_MANA", "CREATE_TOKEN", "ROLL_DIE", "FLIP_COIN", "CHAT_MESSAGE", "SHUFFLE_LIBRARY", "MILL", "MULLIGAN"]);
        if (selfOnly.has(input.action.type) && input.action.playerId !== user.id) return send(response, 403, { error: "You may only change your own player state." });
        if (["PASS_PRIORITY", "COUNTER_STACK_ITEM"].includes(input.action.type)) {
          if (input.action.playerId !== user.id) return send(response, 403, { error: "You may only pass your own priority." });
          if (!Number.isSafeInteger(input.action.itemId) || input.action.itemId < 1) throw new Error("Invalid stack item.");
        }
        if (input.action.type === "SET_ASSISTANCE" && typeof input.action.enabled !== "boolean") throw new Error("Invalid assistance mode.");
        if (input.action.type === "QUEUE_MANUAL_TRIGGER" && (typeof input.action.cardId !== "string" || typeof input.action.label !== "string" || input.action.label.length > 160)) throw new Error("Invalid triggered ability.");
        game.activePlayerId ||= lobby.players[0].userId; game.phaseIndex ||= 0;
        const phases = ["untap", "upkeep", "draw", "main-1", "begin-combat", "attackers", "blockers", "combat-damage", "end-combat", "main-2", "end"];
        const activeIndex = lobby.players.findIndex((candidate) => candidate.userId === game.activePlayerId);
        const nextPlayerId = lobby.players[(activeIndex + 1) % lobby.players.length].userId;
        const devTurnHandoff = game.activePlayerId.startsWith("bot-") || nextPlayerId.startsWith("bot-");
        if (input.action.type === "SET_PHASE") {
          if (game.activePlayerId !== user.id) return send(response, 403, { error: "Only the active player can choose a phase directly." });
          game.phaseIndex = Math.max(0, phases.indexOf(input.action.phase));
        }
        if (input.action.type === "NEXT_PHASE" && game.phaseIndex === phases.length - 1) {
          if (user.id !== nextPlayerId && !devTurnHandoff) return send(response, 403, { error: "Only the next player can claim the turn from the end step." });
          game.phaseIndex = 0;
          game.activePlayerId = nextPlayerId;
        } else if (input.action.type === "NEXT_PHASE") game.phaseIndex++;
        if (input.action.type === "NEXT_TURN") {
          if (game.phaseIndex !== phases.length - 1 || (user.id !== nextPlayerId && !devTurnHandoff)) return send(response, 403, { error: "Use Next phase from the previous player's end step to claim your turn." });
          game.phaseIndex = 0;
          game.activePlayerId = nextPlayerId;
        }
        const event = { sequence: ++game.sequence, actorId: user.id, action: input.action, ...(input.clientActionId ? { clientActionId: String(input.clientActionId).slice(0, 100) } : {}) }; game.actions.push(event);
        markActive(tableFor(lobby)); save();
        return send(response, 201, { sequence: event.sequence });
      }
    }
    if (!url.pathname.startsWith("/api/") && staticFile(url.pathname, response)) return;
    send(response, 404, { error: "Not found." });
  } catch (error) {
    send(response, 400, { error: error instanceof Error ? error.message : "Request failed." });
  }
}).listen(port, process.env.HOST || "127.0.0.1", function () { console.log(`NovaTable listening on ${this.address().port}`); });
