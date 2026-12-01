import { commanderGameReducer } from "./game";
import type { CommanderGameAction, CommanderGameState } from "./types";

export interface GameEvent { sequence: number; action: CommanderGameAction; clientActionId?: string }
export interface PendingAction { clientActionId: string; action: CommanderGameAction }

// Keep confirmed events in server order, then reapply unconfirmed local input.
export function reconcileGame(confirmed: CommanderGameState, sequence: number, pending: PendingAction[], events: GameEvent[]) {
  for (const event of [...events].sort((a, b) => a.sequence - b.sequence)) {
    if (event.sequence <= sequence) continue;
    if (event.sequence !== sequence + 1) throw new Error("Game history is incomplete. Reconnect before continuing.");
    confirmed = commanderGameReducer(confirmed, event.action);
    sequence = event.sequence;
    pending = pending.filter((item) => item.clientActionId !== event.clientActionId);
  }
  return { confirmed, sequence, pending, state: pending.reduce((value, item) => commanderGameReducer(value, item.action), confirmed) };
}
