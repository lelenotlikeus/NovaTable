import { cubeGameId } from "../shared/cube.mjs";

export const RESULT_RULES = { minimumMinutes: 10, minimumActions: 5, confirmations: 3, participationXp: 100, winnerXp: 250, participationPoints: 10, winnerPoints: 20 };
export const LEAGUE_TIERS = [["Bronze", 0], ["Silver", 100], ["Gold", 250], ["Platinum", 500], ["Diamond", 1000]];
export const LEAGUE_PLACEMENTS = 3;

export function realUser(user) {
  return !/^(bot-|demo-|dev-)/.test(user.id) && !String(user.email || "").toLowerCase().endsWith(".invalid");
}

export function leagueRank(user) {
  const remainingGames = Math.max(0, LEAGUE_PLACEMENTS - (user.verifiedGames || 0));
  if (remainingGames || !realUser(user)) return { tier: "Unranked", remainingGames, nextTier: null, pointsToNext: null };
  const points = Math.max(0, user.leaguePoints || 0);
  const index = LEAGUE_TIERS.findLastIndex(([, minimum]) => points >= minimum);
  const next = LEAGUE_TIERS[index + 1];
  return { tier: LEAGUE_TIERS[index][0], remainingGames: 0, nextTier: next?.[0] ?? null, pointsToNext: next ? next[1] - points : null };
}

export function leagueLeaderboard(accounts) {
  return accounts.map(({ user }) => user).filter((user) => leagueRank(user).tier !== "Unranked")
    .sort((a, b) => (b.leaguePoints || 0) - (a.leaguePoints || 0) || (b.verifiedWins || 0) - (a.verifiedWins || 0) || a.username.localeCompare(b.username))
    .slice(0, 20);
}

export function cubeLeaderboard(accounts, cubes, games) {
  const players = new Map(accounts.map(({ user }) => user).filter(realUser).map((user) => [user.id, user]));
  const scores = new Map();
  for (const draft of Object.values(cubes ?? {})) {
    if (draft.engine !== "forge" || draft.phase !== "finished" || !draft.championId ||
        !draft.players.every((seat) => !seat.bot && players.has(seat.id))) continue;
    const seats = new Set(draft.players.map(({ id }) => id));
    const duels = draft.matches.filter((match) => match.players[1]);
    if (!duels.some((match) => match.winnerId === draft.championId) || !duels.every((match) => {
      const game = games[cubeGameId(match)];
      return match.players.every((id) => seats.has(id)) && match.players[0] !== match.players[1] &&
        match.players.includes(match.winnerId) && !game?.interruptedAt &&
        game?.forgeMatch?.cubeId === draft.id && game.forgeMatch.matchId === match.id &&
        game.forgeResult?.winner === match.winnerId;
    })) continue;
    for (const id of seats) {
      if (!scores.has(id)) scores.set(id, { user: players.get(id), titles: 0, wins: 0, losses: 0 });
      if (id === draft.championId) scores.get(id).titles++;
    }
    for (const { players: duelists, winnerId } of duels) {
      for (const id of duelists) scores.get(id)[id === winnerId ? "wins" : "losses"]++;
    }
  }
  // Completed drafts are retained after expiry, so standings do not depend on active lobbies.
  return [...scores.values()].sort((a, b) => b.titles - a.titles || b.wins - a.wins ||
    a.losses - b.losses || a.user.username.localeCompare(b.user.username));
}

export function resultEligibility(game, lobby, accounts, now = Date.now()) {
  if (!game?.startedAt || !realCommanderPod(lobby, accounts)) return "Only new games with four real players award progress.";
  if (now - game.startedAt < RESULT_RULES.minimumMinutes * 60000) return "A game must last at least 10 minutes to award progress.";
  const active = new Map();
  for (const event of game.actions) {
    if (["DRAW_CARD", "MOVE_CARD", "TAP_CARD", "UNTAP_CARD", "CHANGE_LIFE", "CREATE_TOKEN", "MILL", "ADD_COUNTER"].includes(event.action.type)) active.set(event.actorId, (active.get(event.actorId) || 0) + 1);
  }
  return lobby.players.some((seat) => (active.get(seat.userId) || 0) < RESULT_RULES.minimumActions) ? "Every player must perform at least 5 game actions." : null;
}

export function realCommanderPod(lobby, accounts) {
  return lobby?.players.length === 4 && new Set(lobby.players.map((seat) => seat.userId)).size === 4 &&
    lobby.players.every((seat) => !seat.bot && accounts.some(({ user }) => user.id === seat.userId && realUser(user)));
}

function awardResult(game, lobby, accounts, winnerId, now, league) {
  for (const seat of lobby.players) {
    const user = accounts.find(({ user }) => user.id === seat.userId).user;
    const won = seat.userId === winnerId;
    user.gamesPlayed = (user.gamesPlayed || 0) + 1;
    user.gamesWon = (user.gamesWon || 0) + Number(won);
    user.xp = (user.xp || 0) + RESULT_RULES.participationXp + (won ? RESULT_RULES.winnerXp : 0);
    if (league) {
      user.verifiedGames = (user.verifiedGames || 0) + 1;
      user.verifiedWins = (user.verifiedWins || 0) + Number(won);
      user.leaguePoints = (user.leaguePoints || 0) + RESULT_RULES.participationPoints + (won ? RESULT_RULES.winnerPoints : 0);
    }
  }
  game.resultVersion = 1; game.completedAt = now; game.winnerUserId = winnerId;
}

export function settleForgeCommander(game, lobby, accounts, result, { startedAt, plays } = {}) {
  if (game.forgeResult) return game.forgeResult;
  if (game.engine !== "forge" || lobby?.engine !== "forge" || lobby.format !== "Commander" ||
      (result.winner !== "" && !lobby.players.some((seat) => seat.userId === result.winner))) {
    throw new Error("Invalid Commander Forge outcome.");
  }
  let reason;
  if (!lobby.leagueEligible || !realCommanderPod(lobby, accounts)) reason = "Only pods with four real players earn league points.";
  else if (!startedAt || result.finishedAt - startedAt < RESULT_RULES.minimumMinutes * 60_000) reason = "The game ended before ten minutes of play.";
  else if (lobby.players.some(({ userId }) => !Number.isSafeInteger(plays?.[userId]) || plays[userId] < RESULT_RULES.minimumActions)) {
    reason = "Every player must play at least five lands or spells.";
  }
  if (reason) {
    game.completedAt = result.finishedAt; game.winnerUserId = result.winner || "draw";
  } else awardResult(game, lobby, accounts, result.winner || "draw", result.finishedAt, true);
  game.forgeResult = { ...result, league: reason ? { reason } : { points: RESULT_RULES.participationPoints, winBonus: RESULT_RULES.winnerPoints } };
  return game.forgeResult;
}

export function confirmResult(game, lobby, accounts, voterId, winnerId, now = Date.now()) {
  if (lobby.engine === "forge") throw new Error("Forge records the result automatically.");
  if (!lobby.players.some((seat) => seat.userId === voterId)) throw new Error("You are not in this game.");
  if (game.resultVersion === 1 && game.completedAt) return { status: "confirmed", confirmations: 3, winnerUserId: game.winnerUserId };
  const reason = resultEligibility(game, lobby, accounts, now);
  if (reason) throw new Error(reason);
  if (winnerId !== "draw" && !lobby.players.some((seat) => seat.userId === winnerId)) throw new Error("Choose a player or a draw.");
  game.resultVotes ||= {};
  game.resultVotes[voterId] = winnerId;
  const confirmations = Object.values(game.resultVotes).filter((vote) => vote === winnerId).length;
  if (confirmations < RESULT_RULES.confirmations) return { status: "pending", confirmations, winnerUserId: winnerId };
  awardResult(game, lobby, accounts, winnerId, now, false);
  return { status: "confirmed", confirmations, winnerUserId: winnerId };
}
