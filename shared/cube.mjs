export const basicLands = ["Plains", "Island", "Swamp", "Mountain", "Forest", "Wastes"];

function check(condition, message) { if (!condition) throw new Error(message); }
function shuffle(cards, seed) {
  const result = [...cards]; let value = seed >>> 0;
  for (let i = result.length - 1; i > 0; i--) { value = (value * 1664525 + 1013904223) >>> 0; const j = value % (i + 1); [result[i], result[j]] = [result[j], result[i]]; }
  return result;
}
function seat(user) { return { id: user.id, name: String(user.name || user.displayName || user.username).slice(0, 40), avatar: String(user.avatar || "P").slice(0, 4), bot: false, pool: [], deck: [], ready: false }; }

export function createCube(id, user, input, seed, list) {
  check(Number.isInteger(input.size) && input.size >= 2 && input.size <= 8, "Choose 2–8 players.");
  check(typeof input.name === "string" && input.name.trim().length > 0, "Enter a lobby name.");
  check(list.length >= input.size * 45 && new Set(list).size === list.length, "The cube list is incomplete or contains duplicates.");
  return { id, name: input.name.trim().slice(0, 80), hostId: user.id, size: input.size, engine: input.engine === "forge" ? "forge" : "tabletop", seed: seed >>> 0, phase: "waiting", round: 0, pick: 0,
    players: [seat(user)], stock: shuffle(list, seed), packs: [], pending: {}, matches: [], revision: 0, championId: null };
}
function deal(cube) { cube.packs = cube.players.map(() => cube.stock.splice(0, 15)); cube.pending = {}; cube.pick = 0; }
function advanceDraft(cube) {
  cube.players.forEach((player, i) => { if (player.bot && !cube.pending[player.id]) cube.pending[player.id] = cube.packs[i][0]; });
  if (!cube.players.every((p) => cube.pending[p.id])) return;
  cube.players.forEach((player, i) => { const name = cube.pending[player.id]; player.pool.push(name); cube.packs[i] = cube.packs[i].filter((card) => card !== name); });
  cube.pending = {}; cube.pick++;
  if (cube.pick === 15) {
    cube.round++;
    if (cube.round === 3) {
      cube.phase = "building"; cube.packs = []; cube.stock = [];
      for (const player of cube.players.filter((p) => p.bot)) { player.deck = [...player.pool.slice(0, 23), ...Array.from({ length: 17 }, (_, i) => basicLands[i % 5])]; player.ready = true; }
      return;
    }
    deal(cube);
  } else {
    const packs = cube.packs;
    cube.packs = packs.map((_, i) => packs[(i + (cube.round % 2 ? 1 : packs.length - 1)) % packs.length]);
  }
}
function makeRound(cube, ids, round) {
  if (ids.length === 1) { cube.phase = "finished"; cube.championId = ids[0]; return; }
  const size = 2 ** Math.ceil(Math.log2(ids.length));
  for (let i = 0; i < size / 2; i++) {
    const players = [ids[i], ids[i + size / 2] ?? null];
    cube.matches.push({ id: `${cube.id}-r${round}-m${i}`, round, players, votes: {}, winnerId: players[1] ? null : players[0], seed: (cube.seed + round * 8191 + i * 127) >>> 0 });
  }
}
function advanceBracket(cube) {
  const round = Math.max(...cube.matches.map((m) => m.round)); const matches = cube.matches.filter((m) => m.round === round);
  if (matches.every((m) => m.winnerId)) makeRound(cube, matches.map((m) => m.winnerId), round + 1);
}

export function cubeGameId(match) {
  return match.gameNumber > 1 ? `${match.id}-game-${match.gameNumber}` : match.id;
}

export function cubeGameNumber(match) {
  return Math.min(3, 1 + Object.values(match.gameWins ?? {}).reduce((total, wins) => total + wins, 0));
}

export function cubeGameSeed(match) {
  return (match.seed ^ Math.imul((match.gameNumber ?? 1) - 1, 0x9e3779b9)) >>> 0;
}

function recordGame(cube, match, winnerId) {
  match.gameWins ??= {};
  match.votes = {};
  if (winnerId) {
    match.gameWins[winnerId] = (match.gameWins[winnerId] ?? 0) + 1;
    if (match.gameWins[winnerId] === 2) {
      match.winnerId = winnerId;
      advanceBracket(cube);
      return;
    }
  }
  match.gameNumber = (match.gameNumber ?? 1) + 1;
}

// Server only: the browser can never submit the winner to this path.
export function settleForgeCubeMatch(previous, matchId, gameId, winnerId) {
  const cube = structuredClone(previous);
  const match = cube?.matches.find((m) => m.id === matchId);
  check(cube?.engine === "forge" && cube.phase === "playing" && match?.players[1] && !match.winnerId &&
    cubeGameId(match) === gameId, "This Forge game is no longer the active game for its match.");
  check(winnerId === "" || match.players.includes(winnerId), "The winner must belong to this Forge match.");
  recordGame(cube, match, winnerId);
  cube.revision++;
  return cube;
}

export function cubeAction(previous, user, input) {
  const cube = structuredClone(previous);
  if (input.type === "join") {
    if (cube.players.some((p) => p.id === user.id)) return cube;
    check(cube.phase === "waiting" && cube.players.length < cube.size, "This draft is full or already started.");
    cube.players.push(seat(user));
  } else {
    const player = cube.players.find((p) => p.id === user.id); check(player, "You are not in this draft.");
    switch (input.type) {
      case "add-dev":
        check(user.id === cube.hostId && cube.phase === "waiting" && cube.players.length < cube.size, "Only the host may add development players before drafting.");
        cube.players.push({ ...seat({ id: `bot-${cube.id}-${cube.players.length}`, name: `Dev drafter ${cube.players.length}`, avatar: "DV" }), bot: true }); break;
      case "start":
        check(user.id === cube.hostId && cube.phase === "waiting" && cube.players.length === cube.size, "Fill every seat before starting the draft.");
        cube.phase = "drafting"; deal(cube); break;
      case "pick": {
        const i = cube.players.indexOf(player);
        check(cube.phase === "drafting" && input.round === cube.round && input.pick === cube.pick, "This pack has changed. Refresh before picking.");
        check(!cube.pending[user.id] && cube.packs[i].includes(input.card), "Choose an available card; your pick may already be locked.");
        cube.pending[user.id] = input.card; advanceDraft(cube); break;
      }
      case "edit-deck":
        check(cube.phase === "building", "Deck building is no longer open.");
        break;
      case "deck": {
        check(cube.phase === "building" && Array.isArray(input.cards) && input.cards.length >= 40 && input.cards.length <= 100, "Submit a deck of 40–100 cards.");
        const available = [...player.pool];
        for (const name of input.cards) {
          check(typeof name === "string", "Invalid card name."); if (basicLands.includes(name)) continue;
          const i = available.indexOf(name); check(i >= 0, `You did not draft ${name}.`); available.splice(i, 1);
        }
        player.deck = [...input.cards]; player.ready = true;
        if (cube.players.every((p) => p.ready)) { cube.phase = "playing"; makeRound(cube, shuffle(cube.players.map((p) => p.id), cube.seed ^ 0xabcdef), 1); }
        break;
      }
      case "result": {
        check(cube.engine !== "forge", "Forge records the result automatically. Manual voting is disabled.");
        const match = cube.matches.find((m) => m.id === input.matchId);
        check(cube.phase === "playing" && match && match.players.includes(user.id) && match.players.includes(input.winnerId), "Choose a winner from your own match.");
        check(!match.winnerId, "This result has already been confirmed.");
        check((input.gameId ?? match.id) === cubeGameId(match), "This game is no longer active. Refresh the bracket.");
        match.votes[user.id] = input.winnerId;
        const opponent = cube.players.find((p) => match.players.includes(p.id) && p.bot);
        if (opponent) match.votes[opponent.id] = input.winnerId;
        if (match.players.every((id) => match.votes[id] === input.winnerId)) recordGame(cube, match, input.winnerId);
        break;
      }
      case "result-dev": {
        const match = cube.matches.find((m) => m.id === input.matchId);
        check(cube.phase === "playing" && user.id === cube.hostId && match && !match.winnerId && match.players.includes(input.winnerId)
          && match.players.every((id) => cube.players.find((p) => p.id === id)?.bot), "Only the host may simulate a development-only match.");
        match.gameWins = { [input.winnerId]: 2 };
        match.winnerId = input.winnerId; advanceBracket(cube); break;
      }
      default: throw new Error("Unknown cube action.");
    }
  }
  cube.revision++; return cube;
}

export function cubeView(cube, userId) {
  const me = cube.players.find((p) => p.id === userId); check(me, "Join the lobby to view this draft.");
  const { stock, packs, pending, players, seed, ...visible } = cube;
  return { ...visible, players: players.map(({ pool, deck, ...p }) => ({ ...p, poolCount: pool.length })),
    me: { ...me }, pack: cube.phase === "drafting" && !pending[userId] ? [...packs[players.indexOf(me)]] : [], locked: Boolean(pending[userId]),
    waitingFor: players.filter((p) => !p.bot && !pending[p.id]).map((p) => p.name),
    matches: cube.matches.map((m) => ({ ...m, ...(cube.engine !== "forge" && m.players.includes(userId) ? { decks: Object.fromEntries(m.players.filter(Boolean).map((id) => [id, players.find((p) => p.id === id).deck])) } : {}) })) };
}
