import { expect, it } from "vitest";
import { createCommanderGame, commanderGameReducer } from "./game";
import { reconcileGame, type GameEvent } from "./sync";

it("converges concurrent token creation and local input to server order without duplicates", () => {
  const initial = createCommanderGame([0, 1, 2, 3].map((index) => ({ id: `p${index}`, name: `Player ${index}`, avatar: "P", commander: "Commander", cards: [], local: index === 0 })));
  const own = { type: "CREATE_TOKEN", playerId: "p0", name: "Treasure" } as const;
  const other = { type: "CREATE_TOKEN", playerId: "p1", name: "Clue" } as const;
  const pending = [{ clientActionId: "local", action: own }];
  const events: GameEvent[] = [{ sequence: 1, clientActionId: "remote", action: other }, { sequence: 2, clientActionId: "local", action: own }];
  const first = reconcileGame(initial, 0, pending, events.slice(0, 1));
  const final = reconcileGame(first.confirmed, first.sequence, first.pending, events);
  expect(final.state).toEqual(commanderGameReducer(commanderGameReducer(initial, other), own));
  expect(final.pending).toHaveLength(0);
  expect(reconcileGame(final.confirmed, 2, [], events).state).toEqual(final.state);
  expect(reconcileGame(initial, 0, [], events).state).toEqual(final.state);
  expect(() => reconcileGame(initial, 0, [], events.slice(1))).toThrow("history is incomplete");
});
