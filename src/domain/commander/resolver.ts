import type { CommanderGameAction, CommanderGameState, ResolutionItem, ManaColor } from "./types";

type AssistedEffect = { kind: "draw" | "life"; amount: number } | { kind: "mana"; amount: number; color: ManaColor };
interface AssistedCard { permanent: boolean; effects: AssistedEffect[] }

// shortcut: only reviewed, untargeted effects; expand with card-specific tests, not oracle-text guesses.
const cards: Record<string, AssistedCard> = {
  "baleful strix": { permanent: true, effects: [{ kind: "draw", amount: 1 }] },
  "night's whisper": { permanent: false, effects: [{ kind: "draw", amount: 2 }, { kind: "life", amount: -2 }] },
  "treasure cruise": { permanent: false, effects: [{ kind: "draw", amount: 3 }] },
  "dark ritual": { permanent: false, effects: [{ kind: "mana", color: "B", amount: 3 }] },
  "divination": { permanent: false, effects: [{ kind: "draw", amount: 2 }] },
  "counsel of the soratami": { permanent: false, effects: [{ kind: "draw", amount: 2 }] },
  "harmonize": { permanent: false, effects: [{ kind: "draw", amount: 3 }] },
  "concentrate": { permanent: false, effects: [{ kind: "draw", amount: 3 }] },
  "revitalize": { permanent: false, effects: [{ kind: "life", amount: 3 }, { kind: "draw", amount: 1 }] },
  "elvish visionary": { permanent: true, effects: [{ kind: "draw", amount: 1 }] },
  "wall of omens": { permanent: true, effects: [{ kind: "draw", amount: 1 }] },
  "wall of blossoms": { permanent: true, effects: [{ kind: "draw", amount: 1 }] },
  "spirited companion": { permanent: true, effects: [{ kind: "draw", amount: 1 }] },
  "inspiring overseer": { permanent: true, effects: [{ kind: "life", amount: 1 }, { kind: "draw", amount: 1 }] }
};

export const assistedCardNames = Object.keys(cards);
export function assistedCard(name: string): AssistedCard | undefined { return cards[name.toLowerCase()]; }

export function resolveEffects(state: CommanderGameState, item: ResolutionItem, spec: AssistedCard,
  reduce: (state: CommanderGameState, action: CommanderGameAction) => CommanderGameState) {
  // Permanent spells enter first; their enters ability is a separate, respondable stack item.
  if (item.kind === "spell" && spec.permanent) return state;
  for (const effect of spec.effects) {
    if (effect.kind === "mana") {
      const player = state.players[item.controllerId];
      if (!player.manaColors.includes(effect.color)) state = { ...state, players: { ...state.players, [player.id]: { ...player, manaColors: [...player.manaColors, effect.color] } } };
      state = reduce(state, { type: "CHANGE_MANA", playerId: item.controllerId, color: effect.color, delta: effect.amount });
    } else state = reduce(state, effect.kind === "draw"
      ? { type: "DRAW_CARD", playerId: item.controllerId, count: effect.amount }
      : { type: "CHANGE_LIFE", playerId: item.controllerId, delta: effect.amount });
  }
  return state;
}
