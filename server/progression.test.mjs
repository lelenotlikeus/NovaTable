import assert from "node:assert/strict";
import { confirmResult, cubeLeaderboard, leagueLeaderboard, leagueRank, settleForgeCommander } from "./progression.mjs";

const accounts = [0, 1, 2, 3].map((id) => ({ user: { id: `p${id}`, email: `p${id}@example.com` } }));
const lobby = { players: accounts.map(({ user }) => ({ userId: user.id })) };
const makeGame = () => ({ startedAt: 1000, actions: accounts.flatMap(({ user }) => Array.from({ length: 5 }, () => ({ actorId: user.id, action: { type: "DRAW_CARD" } }))) });
const game = makeGame();
assert.throws(() => confirmResult(game, lobby, accounts, "outsider", "p0", 900000), /not in this game/);
assert.throws(() => confirmResult(game, lobby, accounts, "p0", "p0", 5000), /10 minutes/);
assert.throws(() => confirmResult({ ...makeGame(), actions: [] }, lobby, accounts, "p0", "p0", 900000), /5 game actions/);
assert.throws(() => confirmResult(game, { players: lobby.players.map((seat, index) => ({ ...seat, bot: index === 3 })) }, accounts, "p0", "p0", 900000), /four real/);
assert.equal(confirmResult(game, lobby, accounts, "p0", "p0", 900000).status, "pending");
assert.equal(confirmResult(game, lobby, accounts, "p0", "p0", 900000).confirmations, 1);
assert.equal(confirmResult(game, lobby, accounts, "p1", "p1", 900000).status, "pending");
assert.equal(accounts[0].user.xp, undefined);
assert.equal(confirmResult(game, lobby, accounts, "p1", "p0", 900000).confirmations, 2);
assert.equal(confirmResult(game, lobby, accounts, "p2", "p0", 900000).status, "confirmed");
assert.equal(accounts[0].user.xp, 350); assert.equal(accounts[0].user.leaguePoints, undefined);
assert.equal(accounts[1].user.xp, 100); assert.equal(accounts[1].user.leaguePoints, undefined);
confirmResult(game, lobby, accounts, "p3", "p3", 900000);
assert.equal(accounts[0].user.xp, 350); assert.equal(accounts[3].user.gamesWon, 0);
const draw = makeGame();
for (const id of ["p0", "p1", "p2"]) confirmResult(draw, lobby, accounts, id, "draw", 900000);
assert.equal(accounts[0].user.gamesWon, 1); assert.equal(accounts[0].user.gamesPlayed, 2);
assert.equal(leagueRank(accounts[0].user).remainingGames, 3);

const forgeLobby = { ...lobby, engine: "forge", format: "Commander", leagueEligible: true };
const forgeGame = () => ({ ...makeGame(), engine: "forge" });
const result = { winner: "p0", finishedAt: 900000 };
const activity = { startedAt: 1000, plays: { p0: 9, p1: 5, p2: 7, p3: 5 } };
assert.throws(() => confirmResult(forgeGame(), forgeLobby, accounts, "p0", "p0", 900000), /Forge records/);
assert.throws(() => settleForgeCommander(forgeGame(), forgeLobby, accounts, { ...result, winner: "outsider" }, activity), /Invalid/);
assert.match(settleForgeCommander(forgeGame(), { ...forgeLobby, leagueEligible: false }, accounts, result, activity).league.reason, /four real/);
assert.match(settleForgeCommander(forgeGame(), forgeLobby, accounts, result, { ...activity, startedAt: 899000 }).league.reason, /ten minutes/);
assert.match(settleForgeCommander(forgeGame(), forgeLobby, accounts, result, { ...activity, plays: { ...activity.plays, p3: 4 } }).league.reason, /five lands/);
assert.equal(accounts[0].user.leaguePoints, undefined);

const placed = forgeGame();
assert.deepEqual(settleForgeCommander(placed, forgeLobby, accounts, result, activity).league, { points: 10, winBonus: 20 });
assert.equal(accounts[0].user.leaguePoints, 30);
assert.equal(accounts[1].user.leaguePoints, 10);
assert.equal(accounts[0].user.xp, 800); // tabletop win + tabletop draw + Forge win
assert.equal(settleForgeCommander(placed, forgeLobby, accounts, { ...result, winner: "p1" }, activity).winner, "p0");
assert.equal(accounts[0].user.leaguePoints, 30);
settleForgeCommander(forgeGame(), forgeLobby, accounts, { ...result, winner: "" }, activity);
assert.equal(leagueRank(accounts[0].user).remainingGames, 1);
settleForgeCommander(forgeGame(), forgeLobby, accounts, result, activity);
assert.equal(leagueRank(accounts[0].user).tier, "Bronze");
assert.equal(leagueRank(accounts[0].user).pointsToNext, 30);
for (const [points, tier, remaining] of [[99, "Bronze", 1], [100, "Silver", 150], [250, "Gold", 250], [500, "Platinum", 500], [1000, "Diamond", null]]) {
  const rank = leagueRank({ id: "legit", verifiedGames: 3, leaguePoints: points });
  assert.equal(rank.tier, tier); assert.equal(rank.pointsToNext, remaining);
}
const finalist = (id, username, points, wins, verifiedGames = 3, email = "p@example.com") => ({ user: { id, username, leaguePoints: points, verifiedWins: wins, verifiedGames, email } });
const board = leagueLeaderboard([finalist("bot-1", "bot", 1000, 10), finalist("user-fake", "fake", 500, 9, 3, "demo@test.INVALID"),
  finalist("user-a", "amy", 100, 4), finalist("user-b", "bob", 100, 5), finalist("user-c", "chris", 100, 5), finalist("user-d", "dan", 120, 6, 2)]);
assert.deepEqual(board.map((user) => user.username), ["bob", "chris", "amy"]);

const draft = { id: "cube", engine: "forge", phase: "finished", archived: true, championId: "p0",
  players: ["p0", "p1", "p2"].map((id) => ({ id })), matches: [
    { id: "bye", players: ["p0", null], winnerId: "p0" },
    { id: "semi", players: ["p1", "p2"], winnerId: "p1", gameNumber: 2 },
    { id: "final", players: ["p0", "p1"], winnerId: "p0" },
  ] };
const duel = (matchId, winner) => ({ forgeMatch: { cubeId: draft.id, matchId }, forgeResult: { winner } });
const matches = { semi: duel("semi", ""), "semi-game-2": duel("semi", "p1"), final: duel("final", "p0") };
const cubeRows = cubeLeaderboard(accounts, { cube: draft }, matches);
assert.deepEqual(cubeRows.map(({ user, titles, wins, losses }) => [user.id, titles, wins, losses]), [
  ["p0", 1, 1, 0], ["p1", 0, 1, 1], ["p2", 0, 0, 1],
]);
assert.deepEqual(cubeLeaderboard(accounts, { cube: { ...draft, engine: "tabletop" } }, matches), []);
assert.deepEqual(cubeLeaderboard(accounts, { cube: { ...draft, phase: "playing" } }, matches), []);
assert.deepEqual(cubeLeaderboard(accounts, { cube: { ...draft, players: [...draft.players, { id: "p3", bot: true }] } }, matches), []);
assert.deepEqual(cubeLeaderboard(accounts.slice(0, 2), { cube: draft }, matches), []);
assert.deepEqual(cubeLeaderboard(accounts, { cube: draft }, { ...matches, final: duel("final", "p1") }), []);
assert.deepEqual(cubeLeaderboard(accounts, { cube: draft }, { ...matches, final: { ...matches.final, interruptedAt: 12345 } }), []);
assert.equal(accounts[0].user.leaguePoints, 70);
console.log("Progression: tabletop XP, Forge-only points, eligibility, duplicate rewards, standings and rank tiers passed");
