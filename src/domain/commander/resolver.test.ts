import { describe, expect, it } from "vitest";
import { cardsInZone, commanderGameReducer as reduce, createCommanderGame } from "./game";
import type { CommanderGameState, GameSetupPlayer } from "./types";

const players: GameSetupPlayer[] = [0, 1, 2, 3].map((i) => ({ id: `p${i}`, name: `Player ${i}`, avatar: "P", local: i === 0,
  commander: "Commander", cards: [{ name: "Divination", quantity: 1 }, { name: "Elvish Visionary", quantity: 1 }, { name: "Revitalize", quantity: 1 }, { name: "Forest", quantity: 96 }] }));
function passRound(state: CommanderGameState) {
  const itemId = state.resolutionStack.at(-1)!.id;
  for (let i = 0; i < 4; i++) state = reduce(state, { type: "PASS_PRIORITY", playerId: state.priorityPlayerId!, itemId });
  return state;
}

describe("Assisted shared resolution", () => {
  it("tracks manual triggers without accidentally automating their effects", () => {
    let state = reduce(createCommanderGame(players), { type: "QUEUE_MANUAL_TRIGGER", cardId: "p0-card-0", label: "A custom ability" });
    state = reduce(state, { type: "SET_ASSISTANCE", enabled: true });
    expect(state.resolutionStack[0].automatic).toBe(false);
    state = passRound(state); expect(cardsInZone(state, "p0", "hand")).toHaveLength(0);
  });
  it("plays reviewed Vintage Cube effects on a two-player, 20-life table with the full deck", () => {
    const duel = players.slice(0, 2).map((p) => ({ ...p, commander: "", cards: [{ name: "Night's Whisper", quantity: 1 }, { name: "Dark Ritual", quantity: 1 }, { name: "Treasure Cruise", quantity: 1 }, { name: "Baleful Strix", quantity: 1 }, { name: "Island", quantity: 36 }] }));
    let state = createCommanderGame(duel, 20);
    expect(cardsInZone(state, "p0", "library")).toHaveLength(40);
    expect(cardsInZone(state, "p0", "commander")).toHaveLength(0);
    function resolve(cardId: string) {
      state = reduce(state, { type: "MOVE_CARD", cardId, zone: "stack" });
      const itemId = state.resolutionStack.at(-1)!.id;
      for (const playerId of ["p0", "p1"]) state = reduce(state, { type: "PASS_PRIORITY", playerId, itemId });
    }
    resolve("p0-card-0");
    expect(state.players.p0.life).toBe(18); expect(cardsInZone(state, "p0", "hand")).toHaveLength(2);
    resolve("p0-card-1"); expect(state.players.p0.manaPool.B).toBe(3);
    resolve("p0-card-2"); expect(cardsInZone(state, "p0", "hand")).toHaveLength(3);
    resolve("p0-card-3"); expect(state.cards["p0-card-3"].zone).toBe("battlefield");
    const itemId = state.resolutionStack.at(-1)!.id;
    for (const playerId of ["p0", "p1"]) state = reduce(state, { type: "PASS_PRIORITY", playerId, itemId });
    expect(cardsInZone(state, "p0", "hand")).toHaveLength(3);
  });
  it("waits for all players, resolves last-in first-out and rejects stale passes", () => {
    let state = createCommanderGame(players);
    state = reduce(state, { type: "MOVE_CARD", cardId: "p0-card-0", zone: "stack" });
    const first = state.resolutionStack[0].id;
    expect(reduce(state, { type: "PASS_PRIORITY", playerId: "p1", itemId: first })).toBe(state);
    state = reduce(state, { type: "PASS_PRIORITY", playerId: "p0", itemId: first });
    state = reduce(state, { type: "MOVE_CARD", cardId: "p1-card-2", zone: "stack" });
    expect(state.priorityPasses).toBe(0);
    expect(reduce(state, { type: "PASS_PRIORITY", playerId: "p0", itemId: first })).toBe(state);
    state = passRound(state);
    expect(state.players.p1.life).toBe(43);
    expect(cardsInZone(state, "p1", "hand")).toHaveLength(1);
    expect(state.cards["p1-card-2"].zone).toBe("graveyard");
    expect(state.cards["p0-card-0"].zone).toBe("stack");
    state = passRound(state);
    expect(cardsInZone(state, "p0", "hand")).toHaveLength(2);
    expect(state.resolutionStack).toHaveLength(0);
    expect(state.priorityPlayerId).toBeNull();
  });

  it("separates permanent resolution from its enters trigger and preserves triggers after source removal", () => {
    let state = reduce(createCommanderGame(players), { type: "MOVE_CARD", cardId: "p0-card-1", zone: "stack" });
    state = passRound(state);
    expect(state.cards["p0-card-1"].zone).toBe("battlefield");
    expect(cardsInZone(state, "p0", "hand")).toHaveLength(0);
    expect(state.resolutionStack.at(-1)?.kind).toBe("trigger");
    expect(reduce(state, { type: "NEXT_PHASE" })).toBe(state);
    state = reduce(state, { type: "MOVE_CARD", cardId: "p0-card-1", zone: "graveyard" });
    state = passRound(state);
    expect(cardsInZone(state, "p0", "hand")).toHaveLength(1);
  });

  it("does not retrigger on reposition; permits countering and manual fallback", () => {
    let state = reduce(createCommanderGame(players), { type: "MOVE_CARD", cardId: "p0-card-1", zone: "battlefield" });
    state = reduce(state, { type: "MOVE_CARD", cardId: "p0-card-1", zone: "battlefield", x: 70, y: 20 });
    expect(state.resolutionStack).toHaveLength(1);
    state = reduce(state, { type: "COUNTER_STACK_ITEM", playerId: "p1", itemId: state.resolutionStack[0].id });
    expect(state.cards["p0-card-1"].zone).toBe("battlefield");
    expect(cardsInZone(state, "p0", "hand")).toHaveLength(0);
    state = reduce(state, { type: "SET_ASSISTANCE", enabled: false });
    state = reduce(state, { type: "MOVE_CARD", cardId: "p0-card-0", zone: "stack" });
    state = passRound(state);
    expect(state.cards["p0-card-0"].zone).toBe("stack");
    expect(cardsInZone(state, "p0", "hand")).toHaveLength(0);
  });

  it("skips development seats for priority", () => {
    let state = createCommanderGame(players.map((p, i) => i ? { ...p, id: `bot-${i}` } : p));
    state = reduce(state, { type: "MOVE_CARD", cardId: "p0-card-0", zone: "stack" });
    state = reduce(state, { type: "PASS_PRIORITY", playerId: "p0", itemId: state.resolutionStack[0].id });
    expect(state.resolutionStack).toHaveLength(0);
    expect(cardsInZone(state, "p0", "hand")).toHaveLength(2);
  });
});
