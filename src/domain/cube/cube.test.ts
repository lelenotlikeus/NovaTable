import { describe, expect, it } from "vitest";
import { createCube, cubeAction, cubeGameId, cubeGameNumber, cubeView, settleForgeCubeMatch, type CubeState } from "../../../shared/cube.mjs";
import cubeList from "../../../shared/vintage-cube.json";

const host = { id: "h", name: "Host" }; const friend = { id: "f", name: "Friend" };
function begin(size = 2) {
  let cube = createCube("TEST", host, { name: "Cube Night", size }, 123, cubeList.cards);
  for (let i = 1; i < size; i++) cube = cubeAction(cube, host, { type: "add-dev" });
  return cubeAction(cube, host, { type: "start" });
}
function draft(cube: CubeState) {
  for (let i = 0; i < 45; i++) cube = cubeAction(cube, host, { type: "pick", round: cube.round, pick: cube.pick, card: cube.packs[0][0] });
  return cube;
}

describe("Vintage Cube draft and tournament", () => {
  it("pins 540 unique cards to the current official snapshot", () => {
    expect(cubeList.cards).toHaveLength(540); expect(new Set(cubeList.cards).size).toBe(540);
    expect(cubeList.effectiveDate).toBe("2026-10-07"); expect(cubeList.source).toBe("https://www.mtgo.com/vintage-cube-cardlist");
  });
  it.each([2, 3, 4, 5, 6, 7, 8])("drafts all 45 unique picks per seat and completes a %s-seat bracket including byes", (size) => {
    let cube = draft(begin(size));
    expect(cube.phase).toBe("building"); expect(cube.players.every((p) => p.pool.length === 45)).toBe(true);
    expect(new Set(cube.players.flatMap((p) => p.pool)).size).toBe(size * 45);
    expect(cube.players[0].ready).toBe(false);
    cube = cubeAction(cube, host, { type: "deck", cards: [...cube.players[0].pool.slice(0, 23), ...Array(17).fill("Island")] });
    expect(cube.phase).toBe("playing");
    while (cube.phase !== "finished") {
      const match = cube.matches.find((m) => !m.winnerId)!;
      const winner = match.players[0];
      for (const id of match.players) {
        if (cube.matches.find((m) => m.id === match.id)?.winnerId) break;
        if (cubeGameId(cube.matches.find((m) => m.id === match.id)!) !== cubeGameId(match)) break;
        cube = cubeAction(cube, { id: id! }, { type: "result", matchId: match.id, gameId: cubeGameId(match), winnerId: winner });
      }
    }
    expect(cube.championId).toBeTruthy();
    expect(cube.matches.every((m) => m.winnerId)).toBe(true);
    expect(cube.matches.filter((m) => m.players[1]).length).toBe(size - 1);
  });
  it("passes packs left, right, left without losing or duplicating cards", () => {
    let cube = begin(3);
    const fromRight = cube.packs[2].slice(1);
    cube = cubeAction(cube, host, { type: "pick", round: 0, pick: 0, card: cube.packs[0][0] });
    expect(cube.packs[0]).toEqual(fromRight);
    for (let i = 1; i < 15; i++) cube = cubeAction(cube, host, { type: "pick", round: cube.round, pick: cube.pick, card: cube.packs[0][0] });
    const fromLeft = cube.packs[1].slice(1);
    cube = cubeAction(cube, host, { type: "pick", round: 1, pick: 0, card: cube.packs[0][0] });
    expect(cube.packs[0]).toEqual(fromLeft);
  });
  it("hides stock, seed, other pools and other packs; locks picks and validates membership", () => {
    let cube = createCube("TEST", host, { name: "Cube", size: 2 }, 44, cubeList.cards);
    expect(() => cubeAction(cube, friend, { type: "start" })).toThrow();
    cube = cubeAction(cube, friend, { type: "join" }); cube = cubeAction(cube, host, { type: "start" });
    const view = cubeView(cube, host.id);
    for (const field of ["stock", "seed", "packs", "pending"]) expect(view).not.toHaveProperty(field);
    expect(view.players[1]).not.toHaveProperty("pool"); expect(view.players[1]).not.toHaveProperty("deck");
    const firstPick = { type: "pick", round: 0, pick: 0, card: view.pack[0] };
    cube = cubeAction(cube, host, firstPick);
    expect(cubeView(cube, host.id).pack).toHaveLength(0);
    expect(() => cubeAction(cube, host, firstPick)).toThrow(/locked/);
    expect(() => cubeView(cube, "outsider")).toThrow();
    cube = cubeAction(cube, friend, { type: "pick", round: 0, pick: 0, card: cube.packs[1][0] });
    expect(() => cubeAction(cube, host, firstPick)).toThrow(/changed/);
  });
  it("rejects undrafted cards, duplicate picks, undersized decks and outsiders' results", () => {
    let cube = draft(begin());
    expect(() => cubeAction(cube, host, { type: "deck", cards: Array(39).fill("Island") })).toThrow();
    expect(() => cubeAction(cube, host, { type: "deck", cards: [...Array(39).fill("Island"), "Not drafted"] })).toThrow(/did not draft/);
    expect(() => cubeAction(cube, host, { type: "deck", cards: [...Array(38).fill("Island"), cube.players[0].pool[0], cube.players[0].pool[0]] })).toThrow();
    cube = cubeAction(cube, host, { type: "deck", cards: Array(40).fill("Island") });
    expect(() => cubeAction(cube, friend, { type: "result", matchId: cube.matches[0].id, winnerId: host.id })).toThrow();
  });
  it("lets only the host advance development-only matches, never real opponents' games", () => {
    let cube = draft(begin(4));
    cube = cubeAction(cube, host, { type: "deck", cards: Array(40).fill("Island") });
    const devMatch = cube.matches.find((m) => !m.players.includes(host.id))!;
    const realMatch = cube.matches.find((m) => m.players.includes(host.id))!;
    expect(() => cubeAction(cube, { id: devMatch.players[0]! }, { type: "result-dev", matchId: devMatch.id, winnerId: devMatch.players[0] })).toThrow();
    expect(() => cubeAction(cube, host, { type: "result-dev", matchId: realMatch.id, winnerId: host.id })).toThrow();
    cube = cubeAction(cube, host, { type: "result-dev", matchId: devMatch.id, winnerId: devMatch.players[0] });
    expect(cube.matches.find((m) => m.id === devMatch.id)?.winnerId).toBe(devMatch.players[0]);
  });
  it("advances a Forge bracket once per current engine result and gives a draw a fresh game ID", () => {
    let cube = draft(begin(4));
    cube.engine = "forge";
    cube = cubeAction(cube, host, { type: "deck", cards: Array(40).fill("Island") });
    const [first, second] = cube.matches;
    expect(cubeView(cube, host.id).matches.every((m) => !m.decks)).toBe(true);
    expect(() => cubeAction(cube, host, { type: "result", matchId: first.id, winnerId: host.id })).toThrow(/Manual voting/);
    expect(() => settleForgeCubeMatch(cube, first.id, first.id, "outsider")).toThrow(/belong/);
    cube = settleForgeCubeMatch(cube, first.id, first.id, "");
    expect(cube.matches[0].winnerId).toBeNull();
    expect(cubeGameNumber(cube.matches[0])).toBe(1);
    expect(cubeGameId(cube.matches[0])).toBe(`${first.id}-game-2`);
    expect(() => settleForgeCubeMatch(cube, first.id, first.id, first.players[0]!)).toThrow(/no longer/);
    const game2Id = cubeGameId(cube.matches[0]);
    cube = settleForgeCubeMatch(cube, first.id, game2Id, first.players[0]!);
    expect(cube.matches).toHaveLength(2);
    expect(cube.matches[0].gameWins).toEqual({ [first.players[0]!]: 1 });
    expect(cubeGameNumber(cube.matches[0])).toBe(2);
    expect(() => settleForgeCubeMatch(cube, first.id, game2Id, first.players[0]!)).toThrow(/no longer/);
    cube = settleForgeCubeMatch(cube, first.id, cubeGameId(cube.matches[0]), first.players[0]!);
    expect(cube.matches[0].gameWins).toEqual({ [first.players[0]!]: 2 });
    cube = settleForgeCubeMatch(cube, second.id, second.id, second.players[0]!);
    cube = settleForgeCubeMatch(cube, second.id, cubeGameId(cube.matches[1]), second.players[0]!);
    const final = cube.matches[2];
    expect(final.players).toEqual([first.players[0], second.players[0]]);
    cube = settleForgeCubeMatch(cube, final.id, final.id, first.players[0]!);
    cube = settleForgeCubeMatch(cube, final.id, cubeGameId(cube.matches[2]), second.players[0]!);
    expect(cubeGameNumber(cube.matches[2])).toBe(3);
    expect(cube.matches[2].players).toEqual(final.players);
    expect(cube.phase).toBe("playing");
    cube = settleForgeCubeMatch(cube, final.id, cubeGameId(cube.matches[2]), second.players[0]!);
    expect(cube.phase).toBe("finished");
    expect(cube.championId).toBe(second.players[0]);
  });
});
