import {
  type CSSProperties,
  type ComponentProps,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState
} from "react";
import { TABLE_CLOSED_MESSAGE, TableClosedError } from "../../../shared/table-idle.mjs";
import { touchLocalCube } from "../../infrastructure/cube";
import { findLobbyById, touchLocalLobby } from "../../infrastructure/localPlatform";
import {
  Archive, ArrowLeft, ChevronRight, CircleDot, CopyPlus, Eye, Hand, Layers3,
  Minus, Plus, RotateCcw, Shuffle, Skull, Sparkles, X, Dices, Coins, Send
} from "lucide-react";
import {
  cardTextShortcuts,
  cardsInZone,
  commanderGameReducer,
  createCommanderGame
} from "../../domain/commander/game";
import {
  commanderPhases,
  type CommanderCardState,
  type CommanderArrow,
  type CommanderGameAction,
  type CommanderGameState,
  type CommanderTarget,
  type CommanderZone,
  type GameSetupPlayer,
  type ManaColor
} from "../../domain/commander/types";
import { CardArtworkPicker, useCardRecord } from "../cards/CardArtwork";
import { FullscreenButton } from "../shell/FullscreenButton";
import type { UserProfile } from "../../domain/platform/types";
import { completeGame, gameActions, remoteApiEnabled, sendGameAction, submitHonor } from "../../infrastructure/remoteLobby";
import { reconcileGame, type PendingAction } from "../../domain/commander/sync";
import { assistedCard } from "../../domain/commander/resolver";
import { ForgeTable, readForge } from "./ForgeTable";

interface CardDrag {
  cardId: string;
  cardIds: string[];
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  centerOffsetX: number;
  centerOffsetY: number;
  started: boolean;
}

interface CardMenuState { cardId: string; x: number; y: number }
interface ZoneMenuState { zone: "library" | "hand" | "graveyard" | "exile"; x: number; y: number }
interface ViewedZoneState { playerId: string; zone: ZoneMenuState["zone"]; cardIds?: string[] }
interface ArrowDraft { from: CommanderTarget; pointerId: number; startX: number; startY: number; clientX: number; clientY: number; started: boolean }
interface SelectionDraft { pointerId: number; startX: number; startY: number; clientX: number; clientY: number }
interface GamePromptField { key: string; label: string; value?: string; type?: "text" | "number"; min?: number; max?: number; multiline?: boolean; required?: boolean; options?: Array<{ value: string; label: string }> }
interface GamePromptConfig { title: string; description?: string; fields: GamePromptField[]; onSubmit: (values: Record<string, string>) => void }

function contextMenuStyle(position: { x: number; y: number }, preferredHeight: number): CSSProperties {
  const top = Math.max(8, Math.min(position.y, window.innerHeight - preferredHeight));
  return {
    left: Math.max(8, Math.min(position.x, window.innerWidth - 250)),
    top,
    maxHeight: Math.max(160, window.innerHeight - top - 8)
  };
}

function battlefieldPlacement(card: CommanderCardState, battlefield: CommanderCardState[], fallback: readonly [number, number] = [50, 50]): readonly [number, number, number] {
  const target = card.attachedTo ? battlefield.find((candidate) => candidate.id === card.attachedTo) : null;
  if (!target) return [card.battlefieldX ?? fallback[0], card.battlefieldY ?? fallback[1], card.zIndex * 10 + 10];
  const index = battlefield.filter((candidate) => candidate.attachedTo === target.id).sort((a, b) => a.order - b.order).findIndex((candidate) => candidate.id === card.id);
  return [clamp((target.battlefieldX ?? 50) + 5 + Math.max(0, index) * 3, 8, 92), clamp((target.battlefieldY ?? 50) + 7 + Math.max(0, index) * 3, 8, 92), target.zIndex * 10 + 9 - Math.max(0, index)];
}

export function CommanderBoard(props: Omit<ComponentProps<typeof TabletopBoard>, "onForge">) {
  const { gameId, players, lobbyName } = props;
  const [forgeAvailable, setForgeAvailable] = useState(false);
  const [forgeOpen, setForgeOpen] = useState(false);
  useEffect(() => {
    if (!gameId || !remoteApiEnabled) return;
    let active = true;
    void readForge(gameId).then(() => { if (active) setForgeAvailable(true); }).catch(() => {});
    return () => { active = false; };
  }, [gameId]);
  return forgeOpen && gameId
    ? <ForgeTable gameId={gameId} players={players} lobbyName={lobbyName} onBack={() => setForgeOpen(false)} />
    : <TabletopBoard {...props} onForge={forgeAvailable ? () => setForgeOpen(true) : undefined} />;
}

function TabletopBoard({
  players,
  startingLife,
  gameId,
  cubeId,
  seed,
  onLeave,
  onForge
}: {
  players: GameSetupPlayer[];
  startingLife: number;
  lobbyName: string;
  gameId?: string;
  cubeId?: string;
  seed?: number;
  onLeave: (updatedUser?: UserProfile) => void;
  onForge?: () => void;
}) {
  const localSaveKey = !remoteApiEnabled && players.length === 2 && gameId ? `novatable.cube.game.${gameId}.${players.find((p) => p.local)?.id}` : null;
  const [state, setState] = useState(() => {
    const fresh = createCommanderGame(players, startingLife, seed);
    if (localSaveKey) try {
      const saved = JSON.parse(localStorage.getItem(localSaveKey) || "null") as CommanderGameState | null;
      if (saved?.playerOrder.join() === fresh.playerOrder.join() && saved.localPlayerId === fresh.localPlayerId && saved.cards && saved.resolutionStack) return saved;
    } catch { /* Ignore an incomplete local save, never replace online history. */ }
    return fresh;
  });
  useEffect(() => {
    if (localSaveKey) try { localStorage.setItem(localSaveKey, JSON.stringify(state)); }
    catch { setSyncError("Local game could not be saved. Keep this table open until the match ends."); }
  }, [state, localSaveKey]);
  const confirmedState = useRef(state);
  const pendingActions = useRef<PendingAction[]>([]);
  const sendQueue = useRef(Promise.resolve());
  const mounted = useRef(true);
  const [connection, setConnection] = useState(gameId && remoteApiEnabled ? "syncing" : "local");
  const [syncError, setSyncError] = useState("");
  const [closed, setClosed] = useState(false);
  function dispatch(value: CommanderGameAction) { setState((current) => commanderGameReducer(current, value)); }
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);
  const [pinnedCardId, setPinnedCardId] = useState<string | null>(null);
  const [cardMenu, setCardMenu] = useState<CardMenuState | null>(null);
  const [zoneMenu, setZoneMenu] = useState<ZoneMenuState | null>(null);
  const [viewedZone, setViewedZone] = useState<ViewedZoneState | null>(null);
  const [gamePrompt, setGamePrompt] = useState<GamePromptConfig | null>(null);
  const [artworkCardId, setArtworkCardId] = useState<string | null>(null);
  const [dragVisual, setDragVisual] = useState<CardDrag | null>(null);
  const [arrowDraft, setArrowDraft] = useState<ArrowDraft | null>(null);
  const [dropZone, setDropZone] = useState<CommanderZone | null>(null);
  const [chatMessage, setChatMessage] = useState("");
  const [honorOpen, setHonorOpen] = useState(false);
  const [winnerId, setWinnerId] = useState<string | null>(null);
  const [resultStatus, setResultStatus] = useState("");
  const [resultConfirmed, setResultConfirmed] = useState(false);
  const [resultBusy, setResultBusy] = useState(false);
  const [selectedCardIds, setSelectedCardIds] = useState<Set<string>>(() => new Set());
  const [selectionDraft, setSelectionDraft] = useState<SelectionDraft | null>(null);
  const battlefieldRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<CardDrag | null>(null);
  const arrowRef = useRef<ArrowDraft | null>(null);
  const selectionRef = useRef<SelectionDraft | null>(null);
  const suppressClickUntil = useRef(0);
  const suppressContextUntil = useRef(0);
  const gameSequence = useRef(0);
  const localId = state.localPlayerId;
  const opponents = state.playerOrder.filter((id) => id !== localId);
  const nextPlayerId = state.playerOrder[(state.playerOrder.indexOf(state.activePlayerId) + 1) % state.playerOrder.length];
  const devTurnHandoff = state.activePlayerId.startsWith("bot-") || nextPlayerId.startsWith("bot-");
  const canAdvancePhase = !state.resolutionStack.length && (state.phase !== "end" || nextPlayerId === localId || devTurnHandoff);
  const localLibrary = cardsInZone(state, localId, "library");
  const localHand = cardsInZone(state, localId, "hand");
  const localBattlefield = cardsInZone(state, localId, "battlefield");
  const battlefieldCards = Object.values(state.cards).filter((card) => card.zone === "battlefield");
  const localGraveyard = cardsInZone(state, localId, "graveyard");
  const localExile = cardsInZone(state, localId, "exile");
  const stackCards = Object.values(state.cards).filter((card) => card.zone === "stack").sort((a, b) => a.order - b.order);
  const localCommander = state.cards[state.players[localId].commanderCardId];
  const nextStackItem = state.resolutionStack.at(-1);
  const canPassPriority = Boolean(nextStackItem && state.priorityPlayerId && (!gameId || !remoteApiEnabled || state.priorityPlayerId === localId));
  const canDrawOpeningHand = state.turn === 1 && localHand.length === 0 && localLibrary.length === Object.values(state.cards).filter((card) => card.ownerId === localId && card.id !== localCommander?.id).length && localLibrary.length >= 7;
  const previewCardId = hoveredCardId ?? pinnedCardId;
  const previewCard = previewCardId ? state.cards[previewCardId] ?? null : null;

  async function finishGame(honorTarget?: string) {
    if (resultBusy) return;
    setResultBusy(true);
    try {
      if (honorTarget) { await submitHonor(gameId!, honorTarget); setResultStatus("Honor awarded. Thank you for recognizing a good tablemate."); }
      else {
        const result = await completeGame(gameId!, winnerId ?? undefined);
        setResultConfirmed(result?.status === "confirmed");
        setResultStatus(result?.status === "confirmed" ? "Result confirmed. XP and league points have been awarded." : `${result?.confirmations ?? 0}/3 matching confirmations. Ask the other players to confirm the same result.`);
      }
    } catch (error) { setResultStatus(error instanceof Error ? error.message : "Could not save the result. Try again."); }
    finally { setResultBusy(false); }
  }

  useEffect(() => {
    function dismiss(event: globalThis.PointerEvent) {
      if (!(event.target as HTMLElement | null)?.closest(".card-context-menu, .zone-context-menu")) {
        setCardMenu(null);
        setZoneMenu(null);
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") { setCardMenu(null); setZoneMenu(null); setViewedZone(null); setGamePrompt(null); }
    }
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", escape);
    };
  }, []);

  useEffect(() => {
    if (!gameId || closed) return;
    if (!remoteApiEnabled) {
      if (cubeId) return; // CubeView watches the parent draft for all of its matches.
      const check = () => { if (!findLobbyById(gameId)) setClosed(true); };
      const timer = window.setInterval(check, 1000);
      return () => window.clearInterval(timer);
    }
    mounted.current = true;
    let busy = false;
    const receive = async () => {
      if (busy) return; busy = true;
      try {
        const events = await gameActions(gameId, gameSequence.current);
        if (!mounted.current) return;
        const next = reconcileGame(confirmedState.current, gameSequence.current, pendingActions.current, events);
        confirmedState.current = next.confirmed;
        gameSequence.current = next.sequence;
        pendingActions.current = next.pending;
        if (events.length) setState(next.state);
        setConnection("connected");
      } catch (error) {
        if (mounted.current) {
          if (error instanceof TableClosedError) setClosed(true);
          else { setConnection("offline"); setSyncError(error instanceof Error ? error.message : "Connection interrupted"); }
        }
      }
      finally { busy = false; }
    };
    void receive();
    const timer = window.setInterval(() => void receive(), 140);
    return () => { mounted.current = false; window.clearInterval(timer); };
  }, [gameId, cubeId, closed]);

  function action(value: CommanderGameAction) {
    if (closed) return;
    if (!gameId || !remoteApiEnabled) {
      try {
        if (cubeId) touchLocalCube(cubeId);
        else if (gameId) touchLocalLobby(gameId);
      } catch (error) {
        if (error instanceof TableClosedError) { setClosed(true); return; }
        throw error;
      }
      return dispatch(value);
    }
    if (connection !== "connected") return;
    const clientActionId = globalThis.crypto?.randomUUID?.() ?? `action-${Date.now()}-${Math.random()}`;
    const changesPhase = value.type === "NEXT_PHASE" || value.type === "NEXT_TURN" || value.type === "SET_PHASE";
    const expectedSequence = changesPhase ? gameSequence.current + pendingActions.current.length : undefined;
    if (value.type === "CREATE_TOKEN") value = { ...value, idPrefix: `token-${clientActionId}` };
    if (value.type === "CLONE_CARD") value = { ...value, copyId: `copy-${clientActionId}` };
    pendingActions.current.push({ clientActionId, action: value });
    dispatch(value);
    sendQueue.current = sendQueue.current.then(async () => {
      if (!mounted.current) return;
      try { await sendGameAction(gameId, value, clientActionId, expectedSequence); }
      catch (error) {
        if (!mounted.current) return;
        if (error instanceof TableClosedError) { setClosed(true); return; }
        pendingActions.current = pendingActions.current.filter((item) => item.clientActionId !== clientActionId);
        setState(reconcileGame(confirmedState.current, gameSequence.current, pendingActions.current, []).state);
        setSyncError(error instanceof Error ? error.message : "Action could not be confirmed");
      }
    });
  }

  function startDrag(card: CommanderCardState, event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || card.controllerId !== localId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const cardIds = card.zone === "battlefield" && selectedCardIds.has(card.id)
      ? localBattlefield.filter((candidate) => selectedCardIds.has(candidate.id) && candidate.controllerId === localId).map((candidate) => candidate.id)
      : [card.id];
    if (card.zone === "battlefield" && !selectedCardIds.has(card.id)) setSelectedCardIds(new Set([card.id]));
    const drag: CardDrag = {
      cardId: card.id,
      cardIds,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      centerOffsetX: event.clientX - (bounds.left + bounds.width / 2),
      centerOffsetY: event.clientY - (bounds.top + bounds.height / 2),
      started: false
    };
    dragRef.current = drag;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLElement>) {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const started = current.started || Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > 4;
    const next = { ...current, clientX: event.clientX, clientY: event.clientY, started };
    dragRef.current = next;
    if (started) {
      event.preventDefault();
      setCardMenu(null);
      setDragVisual(next);
      setDropZone(dropZoneAt(event.clientX, event.clientY));
    }
  }

  function finishDrag(event: PointerEvent<HTMLElement>) {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragVisual(null);
    setDropZone(null);
    if (!current.started) return;
    event.preventDefault();
    suppressClickUntil.current = Date.now() + 120;
    const zone = dropZoneAt(event.clientX, event.clientY);
    const card = state.cards[current.cardId];
    if (!zone || !card || (zone === "commander" && (current.cardIds.length > 1 || card.id !== state.players[card.ownerId].commanderCardId))) return;
    if (zone === "battlefield" && shouldQueuePlay(card)) {
      action({ type: "MOVE_CARD", cardId: card.id, zone: "stack" });
      return;
    }
    if (zone === "battlefield" && battlefieldRef.current) {
      const bounds = battlefieldRef.current.getBoundingClientRect();
      const cardBounds = event.currentTarget.getBoundingClientRect();
      const centerX = event.clientX - current.centerOffsetX;
      const centerY = event.clientY - current.centerOffsetY;
      const marginX = Math.min(45, (cardBounds.width / 2 / bounds.width) * 100);
      const marginY = Math.min(45, (cardBounds.height / 2 / bounds.height) * 100);
      const x = clamp(((centerX - bounds.left) / bounds.width) * 100, marginX, 100 - marginX);
      const y = clamp(((centerY - bounds.top) / bounds.height) * 100, marginY, 100 - marginY);
      const zIndex = Math.max(0, ...localBattlefield.map((permanent) => permanent.zIndex)) + 1;
      const deltaX = x - (card.battlefieldX ?? x); const deltaY = y - (card.battlefieldY ?? y);
      current.cardIds.forEach((cardId, index) => {
        const moving = state.cards[cardId]; if (!moving) return;
        action({ type: "MOVE_CARD", cardId, zone, x: roundCoordinate(clamp((moving.battlefieldX ?? x) + deltaX, marginX, 100 - marginX)), y: roundCoordinate(clamp((moving.battlefieldY ?? y) + deltaY, marginY, 100 - marginY)), zIndex: zIndex + index, manaCost: moving.manaCost });
      });
    } else {
      current.cardIds.forEach((cardId) => { const moving = state.cards[cardId]; if (moving) action({ type: "MOVE_CARD", cardId, zone, manaCost: moving.manaCost }); });
      setSelectedCardIds(new Set());
    }
  }

  function cancelDrag() {
    dragRef.current = null;
    setDragVisual(null);
    setDropZone(null);
  }

  function dropZoneAt(x: number, y: number): CommanderZone | null {
    const target = document.elementFromPoint(x, y) as HTMLElement | null;
    return (target?.closest<HTMLElement>("[data-drop-zone]")?.dataset.dropZone as CommanderZone | undefined) ?? null;
  }

  function showContext(card: CommanderCardState, event: MouseEvent<HTMLElement>) {
    event.preventDefault();
    if (Date.now() < suppressContextUntil.current) return;
    setPinnedCardId(card.id);
    setCardMenu({ cardId: card.id, x: event.clientX, y: event.clientY });
  }

  function activateCard(card: CommanderCardState) {
    if (Date.now() < suppressClickUntil.current) return;
    setPinnedCardId((current) => current === card.id ? null : card.id);
  }

  function shouldQueuePlay(card: CommanderCardState) {
    return state.assistanceEnabled && !card.faceDown && (card.zone === "hand" || card.zone === "commander") && Boolean(assistedCard(card.name));
  }

  function playAtCenter(card: CommanderCardState) {
    if (shouldQueuePlay(card)) return action({ type: "MOVE_CARD", cardId: card.id, zone: "stack" });
    const offset = (localBattlefield.length % 5) * 4;
    const zIndex = Math.max(0, ...localBattlefield.map((permanent) => permanent.zIndex)) + 1;
    action({ type: "MOVE_CARD", cardId: card.id, zone: "battlefield", x: 42 + offset, y: 52, zIndex, manaCost: card.manaCost });
  }

  function lookAtTop() {
    if (!localLibrary.length) return;
    setGamePrompt({ title: "Look at top cards", description: "Use this for scry, surveil and manual library effects.", fields: [{ key: "count", label: "Number of cards", value: "1", type: "number", min: 1, max: localLibrary.length }], onSubmit: ({ count }) => setViewedZone({ playerId: localId, zone: "library", cardIds: localLibrary.slice(0, Number(count)).map((card) => card.id) }) });
  }

  function millCards() {
    setGamePrompt({ title: "Mill cards", fields: [{ key: "count", label: "Number of cards", value: "1", type: "number", min: 1, max: localLibrary.length }], onSubmit: ({ count }) => action({ type: "MILL", playerId: localId, count: Number(count) }) });
  }

  function drawCards() {
    setGamePrompt({ title: "Draw cards", fields: [{ key: "count", label: "Number of cards", value: "1", type: "number", min: 1, max: localLibrary.length }], onSubmit: ({ count }) => action({ type: "DRAW_CARD", playerId: localId, count: Number(count) }) });
  }

  function mulligan() {
    setGamePrompt({ title: "Take a mulligan", description: "Return your hand, shuffle, then draw the chosen amount.", fields: [{ key: "count", label: "New hand size", value: String(localHand.length), type: "number", min: 1, max: localLibrary.length + localHand.length }], onSubmit: ({ count }) => action({ type: "MULLIGAN", playerId: localId, seed: Date.now(), count: Number(count) }) });
  }

  function createCustomToken() {
    setGamePrompt({ title: "Create token", description: "Leave power/toughness empty for Treasure, Clue, Food and other noncreature tokens.", fields: [{ key: "name", label: "Token name", value: "Treasure" }, { key: "count", label: "Amount", value: "1", type: "number", min: 1, max: 20 }, { key: "stats", label: "Power / toughness", value: "", required: false }], onSubmit: ({ name, count, stats }) => { const match = stats.trim().match(/^(-?\d+)\s*\/\s*(-?\d+)$/); action({ type: "CREATE_TOKEN", playerId: localId, name: name.trim(), count: Number(count), power: match ? Number(match[1]) : null, toughness: match ? Number(match[2]) : null }); } });
  }

  function rollDie() {
    setGamePrompt({ title: "Roll a die", fields: [{ key: "sides", label: "Number of sides", value: "20", type: "number", min: 2, max: 1000 }], onSubmit: ({ sides: value }) => { const sides = Number(value); action({ type: "ROLL_DIE", playerId: localId, sides, result: Math.floor(Math.random() * sides) + 1 }); } });
  }

  function startArrow(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 && event.button !== 2) return;
    const target = event.target as HTMLElement;
    const from = arrowTarget(target);
    if (!from && battlefieldRef.current?.contains(target)) {
      const draft = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, clientX: event.clientX, clientY: event.clientY };
      selectionRef.current = draft; setSelectionDraft(draft); setSelectedCardIds(new Set());
      event.preventDefault(); event.currentTarget.setPointerCapture?.(event.pointerId); return;
    }
    if (!from || event.button !== 2) return;
    event.preventDefault();
    const draft = { from, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, clientX: event.clientX, clientY: event.clientY, started: false };
    arrowRef.current = draft;
    setArrowDraft(draft);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function moveArrow(event: PointerEvent<HTMLElement>) {
    const selection = selectionRef.current;
    if (selection?.pointerId === event.pointerId) {
      const next = { ...selection, clientX: event.clientX, clientY: event.clientY };
      selectionRef.current = next; setSelectionDraft(next); event.preventDefault(); return;
    }
    const current = arrowRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const next = { ...current, clientX: event.clientX, clientY: event.clientY, started: current.started || Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > 5 };
    arrowRef.current = next;
    setArrowDraft(next);
    if (next.started) event.preventDefault();
  }

  function finishArrow(event: PointerEvent<HTMLElement>) {
    const selection = selectionRef.current;
    if (selection?.pointerId === event.pointerId) {
      selectionRef.current = null; setSelectionDraft(null); event.preventDefault(); suppressContextUntil.current = Date.now() + 180;
      const left = Math.min(selection.startX, event.clientX); const right = Math.max(selection.startX, event.clientX);
      const top = Math.min(selection.startY, event.clientY); const bottom = Math.max(selection.startY, event.clientY);
      const selected = new Set<string>();
      battlefieldRef.current?.querySelectorAll<HTMLElement>("[data-card-id]").forEach((element) => {
        const bounds = element.getBoundingClientRect(); const card = state.cards[element.dataset.cardId ?? ""];
        if (card?.controllerId === localId && bounds.right >= left && bounds.left <= right && bounds.bottom >= top && bounds.top <= bottom) selected.add(card.id);
      });
      setSelectedCardIds(selected); return;
    }
    const current = arrowRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    arrowRef.current = null;
    setArrowDraft(null);
    if (!current.started) return;
    event.preventDefault();
    suppressContextUntil.current = Date.now() + 180;
    const to = arrowTarget(document.elementFromPoint(event.clientX, event.clientY));
    if (!to || targetKey(current.from) === targetKey(to)) return;
    action({ type: "ADD_ARROW", arrow: { id: globalThis.crypto?.randomUUID?.() ?? `arrow-${Date.now()}-${Math.random()}`, from: current.from, to } });
  }

  function cancelArrow() { arrowRef.current = null; selectionRef.current = null; setArrowDraft(null); setSelectionDraft(null); }

  const dragInteractions = (card: CommanderCardState) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>) => startDrag(card, event),
    onPointerMove: moveDrag,
    onPointerUp: finishDrag,
    onPointerCancel: cancelDrag
  });

  const cardInteractions = (card: CommanderCardState) => ({
    onHover: (hovered: boolean) => setHoveredCardId(hovered ? card.id : (current) => current === card.id ? null : current),
    onClick: () => activateCard(card),
    onContext: (event: MouseEvent<HTMLElement>) => showContext(card, event),
    ...dragInteractions(card)
  });

  const viewedCards = viewedZone ? (() => {
    const cards = cardsInZone(state, viewedZone.playerId, viewedZone.zone);
    const ordered = viewedZone.zone === "graveyard" || viewedZone.zone === "exile" ? [...cards].reverse() : cards;
    return viewedZone.cardIds ? viewedZone.cardIds.map((id) => state.cards[id]).filter((card): card is CommanderCardState => Boolean(card && card.zone === viewedZone.zone)) : ordered;
  })() : [];

  if (closed) return <main className="forge-table" aria-label="Closed tabletop">
    <section className="forge-wait card-panel"><p role="status">{TABLE_CLOSED_MESSAGE}</p>
      <button type="button" className="secondary-button" onClick={() => onLeave()}>{players.length === 2 ? "Back to bracket" : "Back to home"}</button>
    </section>
  </main>;
  const backLabel = players.length === 2 ? "Back to bracket" : "Leave game";
  return <main aria-label={players.length === 2 ? "Cube tabletop" : "Commander tabletop"} className={`commander-screen ${players.length === 2 ? "duel-screen" : ""} ${dragVisual?.started ? "is-dragging-card" : ""} ${arrowDraft?.started ? "is-drawing-arrow" : ""} ${selectionDraft ? "is-selecting-cards" : ""}`} style={{ "--nt-green": state.players[localId].accentColor ?? "#62e6bb" } as CSSProperties} onPointerDown={startArrow} onPointerMove={moveArrow} onPointerUp={finishArrow} onPointerCancel={cancelArrow} onContextMenu={(event) => event.preventDefault()}>
    {(connection === "offline" || connection === "syncing" || syncError) && <div className="game-sync-notice" role="status"><strong>{connection === "syncing" ? "Restoring the table…" : connection === "offline" ? "Reconnecting — actions paused" : "Table synchronized"}</strong><span>{syncError || "Please wait for the shared game history."}</span>{connection === "connected" && <button onClick={() => setSyncError("")}>Dismiss</button>}</div>}
      <header className={`shared-center ${stackCards.length ? "has-stack" : ""}`} aria-label="Table controls">
        <div className="turn-status"><span>Turn {state.turn}</span><strong>{state.players[state.activePlayerId].name}</strong><i>{state.phase.replace("-", " ")}</i></div>
        <div className={`stack-tray ${dropZone === "stack" ? "is-drop-target" : ""}`} data-drop-zone="stack"><span>Stack {stackCards.length || ""}</span>{stackCards.map((card) => <CommanderCard key={card.id} card={card} selected={pinnedCardId === card.id} compact dragging={Boolean(dragVisual?.started && dragVisual.cardIds.includes(card.id))} {...(card.ownerId === localId ? cardInteractions(card) : { onHover: (hovered: boolean) => setHoveredCardId(hovered ? card.id : null) })} />)}</div>
        <div className="phase-track" aria-label="Turn phases">{commanderPhases.map((phase) => <button className={state.phase === phase ? "is-current" : ""} aria-current={state.phase === phase ? "step" : undefined} disabled={state.activePlayerId !== localId || Boolean(nextStackItem)} key={phase} onClick={() => action({ type: "SET_PHASE", phase })}>{phase.replaceAll("-", " ")}</button>)}</div>
        <div className="table-primary-action">
          {nextStackItem ? <button className="primary-button" disabled={!canPassPriority} onClick={() => action({ type: "PASS_PRIORITY", playerId: state.priorityPlayerId!, itemId: nextStackItem.id })}>{canPassPriority ? "Pass priority" : `Waiting for ${state.players[state.priorityPlayerId ?? ""]?.name ?? "priority"}`}<ChevronRight size={16} /></button>
            : <button className="primary-button" disabled={!canAdvancePhase} title={!canAdvancePhase ? `Waiting for ${state.players[nextPlayerId].name} to claim the next turn` : "Advance to the next phase"} onClick={() => action({ type: "NEXT_PHASE" })}>{state.phase === "end" && nextPlayerId === localId ? "Start your turn" : "Next phase"}<ChevronRight size={16} /></button>}
        </div>
        <nav className="game-window-actions" aria-label="Table navigation">
          {onForge && <button type="button" className="secondary-button" onClick={onForge}>Forge preview</button>}
          <FullscreenButton />
          <button type="button" className="secondary-button game-back" title={backLabel} aria-label={backLabel} onClick={() => players.length === 4 && gameId && remoteApiEnabled ? setHonorOpen(true) : onLeave()}><ArrowLeft size={16} aria-hidden="true" /></button>
        </nav>
      </header>
    <section className="commander-table">
      <div className="opponents-grid">
        {opponents.map((playerId) => <OpponentBoard key={playerId} state={state} playerId={playerId} dispatch={action} onHover={setHoveredCardId} onContext={showContext} onViewZone={(zone) => setViewedZone({ playerId, zone })} />)}
      </div>
      <section className="local-board" aria-label="Your battlefield">
        <PlayerHud state={state} playerId={localId} dispatch={action} local />
        <div className="local-playmat">
          <div className="local-zones">
            <ZoneButton icon={<Layers3 />} label="Library" count={localLibrary.length} zone="library" active={dropZone === "library"} topCard={localLibrary[0]} onHover={setHoveredCardId} {...(localLibrary[0] ? dragInteractions(localLibrary[0]) : {})} onClick={() => { if (Date.now() >= suppressClickUntil.current) action({ type: "DRAW_CARD", playerId: localId }); }} onContext={(event) => { event.preventDefault(); setCardMenu(null); setZoneMenu({ zone: "library", x: event.clientX, y: event.clientY }); }} />
            <ZoneButton icon={<Archive />} label="Graveyard" count={localGraveyard.length} zone="graveyard" active={dropZone === "graveyard"} topCard={localGraveyard.at(-1)} onHover={setHoveredCardId} {...(localGraveyard.length ? dragInteractions(localGraveyard.at(-1)!) : {})} onClick={() => { if (Date.now() >= suppressClickUntil.current) setViewedZone({ playerId: localId, zone: "graveyard" }); }} onContext={(event) => { event.preventDefault(); setCardMenu(null); setZoneMenu({ zone: "graveyard", x: event.clientX, y: event.clientY }); }} />
            <ZoneButton icon={<Eye />} label="Exile" count={localExile.length} zone="exile" active={dropZone === "exile"} topCard={localExile.at(-1)} onHover={setHoveredCardId} {...(localExile.length ? dragInteractions(localExile.at(-1)!) : {})} onClick={() => { if (Date.now() >= suppressClickUntil.current) setViewedZone({ playerId: localId, zone: "exile" }); }} onContext={(event) => { event.preventDefault(); setCardMenu(null); setZoneMenu({ zone: "exile", x: event.clientX, y: event.clientY }); }} />
            {localCommander && <div className={`commander-zone ${dropZone === "commander" ? "is-drop-target" : ""}`} data-drop-zone="commander">
              <small>Commander <span className="tax-control"><button onClick={() => action({ type: "CHANGE_COMMANDER_TAX", playerId: localId, delta: -1 })}>−</button><b>Tax {state.players[localId].commanderTax}</b><button onClick={() => action({ type: "CHANGE_COMMANDER_TAX", playerId: localId, delta: 1 })}>+</button></span></small>
              {localCommander.zone === "commander" && <CommanderCard card={localCommander} selected={pinnedCardId === localCommander.id} dragging={Boolean(dragVisual?.started && dragVisual.cardIds.includes(localCommander.id))} {...cardInteractions(localCommander)} onDouble={() => playAtCenter(localCommander)} />}
              {localCommander.zone !== "commander" && <span className="empty-command-zone">Command zone</span>}
            </div>}
          </div>
          <div ref={battlefieldRef} className={`battlefield-drop ${dropZone === "battlefield" ? "is-drop-target" : ""}`} data-drop-zone="battlefield">
            {!localBattlefield.length && <span>Drag a card here or double-click it in your hand</span>}
            {localBattlefield.map((card) => <CommanderCard key={card.id} card={card} selected={selectedCardIds.has(card.id) || pinnedCardId === card.id} dragging={Boolean(dragVisual?.started && dragVisual.cardIds.includes(card.id))} freePosition={battlefieldPlacement(card, localBattlefield)} {...cardInteractions(card)} onDouble={() => action({ type: card.tapped ? "UNTAP_CARD" : "TAP_CARD", cardId: card.id })} />)}
            {selectedCardIds.size > 1 && <small className="selection-count">{selectedCardIds.size} cards selected</small>}
          </div>
        </div>
        <div className={`local-hand ${dropZone === "hand" ? "is-drop-target" : ""}`} data-drop-zone="hand" onContextMenu={(event) => { if ((event.target as HTMLElement).closest("[data-card-id]")) return; event.preventDefault(); setCardMenu(null); setZoneMenu({ zone: "hand", x: event.clientX, y: event.clientY }); }}>
          <span>Your hand <b>{localHand.length}</b>{canDrawOpeningHand && <button className="secondary-button opening-draw" onClick={() => action({ type: "DRAW_CARD", playerId: localId, count: 7 })}>Draw opening hand</button>}</span>
          <div>{localHand.map((card) => <CommanderCard key={card.id} card={card} selected={pinnedCardId === card.id} dragging={Boolean(dragVisual?.started && dragVisual.cardIds.includes(card.id))} hand {...cardInteractions(card)} onDouble={() => playAtCenter(card)} />)}</div>
        </div>
      </section>
    </section>

    <aside className={`game-actions ${state.resolutionStack.length ? "has-resolution" : ""}`}>
      <CardPreview card={previewCard} canPeek={previewCard?.ownerId === localId} pinned={Boolean(pinnedCardId && previewCardId === pinnedCardId)} onUnpin={() => setPinnedCardId(null)} />
      {state.resolutionStack.length > 0 && <section className="resolution-panel" aria-label="Resolution order">
        <header><strong>Resolution order</strong><small>Last in → first out</small></header>
        <ol>{[...state.resolutionStack].reverse().map((item, index) => <li key={item.id} onMouseEnter={() => setHoveredCardId(item.sourceId)} onMouseLeave={() => setHoveredCardId(null)}><b>{index + 1}</b><span>{item.label}<small>{state.players[item.controllerId].name} · {item.automatic ? "Automatic after priority" : "Resolve effects manually"}</small></span></li>)}</ol>
        <p role="status">{state.players[state.priorityPlayerId ?? ""]?.name} has priority</p>
      </section>}
      <section className="table-tools">
        <div><button onClick={drawCards}><Hand size={15} />Draw X</button><button onClick={mulligan}><RotateCcw size={15} />Mulligan</button></div>
        <details className="table-manual"><summary>Table tools</summary><div>
          <button onClick={createCustomToken}><CopyPlus size={15} />Create token</button><button onClick={millCards}><Skull size={15} />Mill X</button><button onClick={lookAtTop}><Eye size={15} />Look / Scry X</button><button onClick={() => action({ type: "SHUFFLE_LIBRARY", playerId: localId, seed: Date.now() })}><Shuffle size={15} />Shuffle</button><button onClick={() => action({ type: "UNTAP_ALL", playerId: localId })}><Sparkles size={15} />Untap all</button><button onClick={rollDie}><Dices size={15} />Roll die</button><button onClick={() => action({ type: "FLIP_COIN", playerId: localId, result: Math.random() < .5 ? "heads" : "tails" })}><Coins size={15} />Flip coin</button><button onClick={() => action({ type: "CLEAR_ARROWS" })}><X size={15} />Clear arrows</button>
          <button title="Only reviewed effects are assisted. Targets, costs and replacement effects are manual." onClick={() => action({ type: "SET_ASSISTANCE", enabled: !state.assistanceEnabled })}>Assisted effects: {state.assistanceEnabled ? "on" : "off"}</button>
          {[...state.resolutionStack].reverse().map((item) => <button key={item.id} onClick={() => action({ type: "COUNTER_STACK_ITEM", playerId: localId, itemId: item.id })}>Manually counter {item.label}</button>)}
        </div></details>
      </section>
      <section className="game-log"><header><CircleDot size={14} /><strong>Game log & chat</strong></header><div>{[...state.log].reverse().slice(0, 30).map((entry) => <p key={entry.id}>{entry.message}</p>)}</div><form onSubmit={(event) => { event.preventDefault(); action({ type: "CHAT_MESSAGE", playerId: localId, text: chatMessage }); setChatMessage(""); }}><input aria-label="Game chat message" value={chatMessage} onChange={(event) => setChatMessage(event.target.value)} placeholder="Message the table" maxLength={500} /><button aria-label="Send game message"><Send size={13} /></button></form></section>
    </aside>

    {cardMenu && state.cards[cardMenu.cardId] && <CardContextMenu card={state.cards[cardMenu.cardId]} selectedCards={selectedCardIds.has(cardMenu.cardId) ? localBattlefield.filter((card) => selectedCardIds.has(card.id)) : []} battlefield={battlefieldCards} players={state.players} isCommander={state.players[state.cards[cardMenu.cardId].ownerId].commanderCardId === cardMenu.cardId} dispatch={action} position={cardMenu} onPrompt={setGamePrompt} onChooseArtwork={() => { setArtworkCardId(cardMenu.cardId); setCardMenu(null); }} onClose={() => setCardMenu(null)} />}
    {zoneMenu && <ZoneContextMenu zone={zoneMenu.zone} count={cardsInZone(state, localId, zoneMenu.zone).length} topCard={zoneMenu.zone === "library" ? localLibrary[0] : cardsInZone(state, localId, zoneMenu.zone).at(-1)} playerId={localId} dispatch={action} position={zoneMenu} onPrompt={setGamePrompt} onView={() => { setViewedZone({ playerId: localId, zone: zoneMenu.zone }); setZoneMenu(null); }} onClose={() => setZoneMenu(null)} />}
    {viewedZone && <aside className="zone-browser" role="dialog" aria-label={`${zoneLabel(viewedZone.zone)} cards`}>
      <header><div><span className="kicker">{viewedZone.playerId === localId ? "Your cards" : state.players[viewedZone.playerId].name}</span><strong>{viewedZone.cardIds ? `Top ${viewedZone.cardIds.length} · ` : ""}{zoneLabel(viewedZone.zone)}</strong><small>{viewedCards.length} card{viewedCards.length === 1 ? "" : "s"} · {viewedZone.playerId === localId ? "drag or right-click any card" : "public zone"}</small></div><button onClick={() => setViewedZone(null)} aria-label="Close zone viewer"><X size={17} /></button></header>
      <div>{viewedCards.map((card) => <CommanderCard key={card.id} card={card} selected={pinnedCardId === card.id} dragging={Boolean(dragVisual?.started && dragVisual.cardIds.includes(card.id))} {...(viewedZone.playerId === localId ? cardInteractions(card) : { onHover: (hovered: boolean) => setHoveredCardId(hovered ? card.id : null) })} />)}{!viewedCards.length && <p>This zone is empty.</p>}</div>
    </aside>}
    {dragVisual?.started && state.cards[dragVisual.cardId] && <div className="drag-card-preview" style={{ left: dragVisual.clientX - dragVisual.centerOffsetX, top: dragVisual.clientY - dragVisual.centerOffsetY }}><CommanderCard card={state.cards[dragVisual.cardId].zone === "library" && !state.cards[dragVisual.cardId].revealed ? { ...state.cards[dragVisual.cardId], faceDown: true } : state.cards[dragVisual.cardId]} selected={false} previewOnly /></div>}
    {artworkCardId && state.cards[artworkCardId] && <CardArtworkPicker cardName={state.cards[artworkCardId].name} onSelect={(printing) => action({ type: "SET_CARD_ARTWORK", cardId: artworkCardId, artworkUrl: printing?.imageUrl ?? null, backArtworkUrl: printing?.otherFaceImageUrl })} onClose={() => setArtworkCardId(null)} />}
    {gamePrompt && <GamePromptModal config={gamePrompt} onClose={() => setGamePrompt(null)} />}
    {honorOpen && <div className="game-prompt-backdrop" role="presentation"><section className="game-prompt honor-prompt" role="dialog" aria-modal="true" aria-label="End game">
      <header><div><span className="kicker">Table agreement</span><strong>Confirm the result</strong><p>3 of 4 players must agree. Real-player games lasting 10+ minutes, with 5+ game actions per player, qualify.</p></div><button aria-label="Back to game" onClick={() => setHonorOpen(false)}><X size={18} /></button></header>
      <p className="result-rewards">Participation: 100 XP + 10 points. Winner: +250 XP + 20 points. Honor is separate.</p>
      <section>{state.playerOrder.filter((id) => !id.startsWith("bot-")).map((id) => <button disabled={resultBusy || resultConfirmed} className={winnerId === id ? "is-selected" : ""} key={id} onClick={() => setWinnerId(id)}><span className="avatar">{state.players[id].avatar}</span><strong>{state.players[id].name}</strong><small>{winnerId === id ? "Winner selected" : "Select winner"}</small></button>)}<button disabled={resultBusy || resultConfirmed} className={winnerId === "draw" ? "is-selected" : ""} onClick={() => setWinnerId("draw")}>Draw — no winner</button></section>
      {resultStatus && <p role="status">{resultStatus}</p>}
      {resultConfirmed && <><small className="honor-label">Sportsmanship — one Honor per game</small><section>{opponents.filter((id) => !id.startsWith("bot-")).map((id) => <button disabled={resultBusy} key={id} onClick={() => void finishGame(id)}>Honor {state.players[id].name}</button>)}</section></>}
      <footer><button className="secondary-button" onClick={() => setHonorOpen(false)}>Back to table</button><button disabled={!winnerId || resultBusy} onClick={() => void finishGame()}>{resultBusy ? "Saving…" : resultConfirmed ? "Check result" : "Confirm / check result"}</button><button className="secondary-button" onClick={() => onLeave()}>Leave table</button></footer>
    </section></div>}
    {selectionDraft && <div className="selection-marquee" style={{ left: Math.min(selectionDraft.startX, selectionDraft.clientX), top: Math.min(selectionDraft.startY, selectionDraft.clientY), width: Math.abs(selectionDraft.clientX - selectionDraft.startX), height: Math.abs(selectionDraft.clientY - selectionDraft.startY) }} />}
    <ArrowLayer arrows={state.arrows} attachments={Object.values(state.cards).filter((card) => card.attachedTo).map((card) => ({ id: `attachment-${card.id}`, from: { kind: "card", id: card.id }, to: { kind: "card", id: card.attachedTo! } }))} draft={arrowDraft} onRemove={(arrowId) => action({ type: "REMOVE_ARROW", arrowId })} />
  </main>;
}

function OpponentBoard({ state, playerId, dispatch, onHover, onContext, onViewZone }: { state: CommanderGameState; playerId: string; dispatch: (action: CommanderGameAction) => void; onHover: (cardId: string | null) => void; onContext: (card: CommanderCardState, event: MouseEvent<HTMLElement>) => void; onViewZone: (zone: "graveyard" | "exile") => void }) {
  const player = state.players[playerId];
  const battlefield = cardsInZone(state, playerId, "battlefield");
  const commander = state.cards[player.commanderCardId];
  const hand = cardsInZone(state, playerId, "hand");
  const library = cardsInZone(state, playerId, "library");
  const graveyard = cardsInZone(state, playerId, "graveyard");
  const exile = cardsInZone(state, playerId, "exile");
  const revealedLibraryTop = library[0]?.revealed ? library[0] : null;
  const revealedHand = hand.filter((card) => card.revealed);
  return <section className={`opponent-board ${state.activePlayerId === playerId ? "is-active" : ""}`} aria-label={`${player.name} battlefield`}>
    <PlayerHud state={state} playerId={playerId} dispatch={dispatch} />
    <aside className="opponent-zones">
      {commander && <div className="opponent-commander">{commander.zone === "commander" && <CommanderCard card={commander} selected={false} compact onHover={(hovered) => onHover(hovered ? commander.id : null)} onContext={(event) => onContext(commander, event)} />}<span>Tax {player.commanderTax}</span></div>}
      <ZoneButton icon={<Layers3 />} label="Library" count={library.length} zone="library" active={false} topCard={revealedLibraryTop ?? undefined} onHover={onHover} readOnly />
      <ZoneButton icon={<Archive />} label="Graveyard" count={graveyard.length} zone="graveyard" active={false} topCard={graveyard.at(-1)} onHover={onHover} onClick={() => onViewZone("graveyard")} readOnly />
      <ZoneButton icon={<Eye />} label="Exile" count={exile.length} zone="exile" active={false} topCard={exile.at(-1)} onHover={onHover} onClick={() => onViewZone("exile")} readOnly />
    </aside>
    <div className="opponent-public">
      <div className="opponent-battlefield">{!battlefield.length && <span className="opponent-battlefield-empty">Battlefield</span>}{battlefield.map((card, index) => <CommanderCard key={card.id} card={card} selected={false} freePosition={battlefieldPlacement(card, battlefield, [18 + index * 18, 50])} onHover={(hovered) => onHover(hovered ? card.id : null)} onContext={(event) => onContext(card, event)} onDouble={() => dispatch({ type: card.tapped ? "UNTAP_CARD" : "TAP_CARD", cardId: card.id })} />)}<div className="opponent-hand-count" title={revealedHand.length ? `${hand.length} cards · revealed: ${revealedHand.map((card) => card.name).join(", ")}` : `${hand.length} cards in hand`} onMouseEnter={() => revealedHand.length && onHover(revealedHand.at(-1)!.id)} onMouseLeave={() => revealedHand.length && onHover(null)}><Hand size={14} /><span>Hand</span><strong>{hand.length}</strong>{revealedHand.length > 0 && <b>{revealedHand.length} shown</b>}</div></div>
    </div>
  </section>;
}

function PlayerHud({ state, playerId, dispatch, local = false }: { state: CommanderGameState; playerId: string; dispatch: (action: CommanderGameAction) => void; local?: boolean }) {
  const player = state.players[playerId];
  return <header className={`player-hud ${local ? "is-local" : ""}`} data-player-target={playerId}><span className={`avatar ${player.avatarImage ? "has-image" : ""}`} style={{ borderColor: player.accentColor }}>{player.avatarImage ? <img src={player.avatarImage} alt="" /> : player.avatar}</span><div className="player-hud__name"><div><strong>{player.name}</strong><ManaPool playerId={playerId} colors={player.manaColors} pool={player.manaPool} editable={local} dispatch={dispatch} /></div><span>{state.activePlayerId === playerId ? "Active player" : local ? "You" : "Connected"}</span></div><div className={`life-stepper ${local ? "" : "is-readonly"}`}>{local && <button aria-label="Lose one life" onClick={() => dispatch({ type: "CHANGE_LIFE", playerId, delta: -1 })}><Minus size={13} /></button>}<strong>{player.life}</strong>{local && <button aria-label="Gain one life" onClick={() => dispatch({ type: "CHANGE_LIFE", playerId, delta: 1 })}><Plus size={13} /></button>}<span>Life</span></div><div className="poison-stepper"><Skull size={13} /><button onClick={() => dispatch({ type: "CHANGE_POISON", playerId, delta: -1 })}>−</button><strong>{player.poison}</strong><button onClick={() => dispatch({ type: "CHANGE_POISON", playerId, delta: 1 })}>+</button></div><div className="damage-strip">{Object.entries(player.commanderDamage).map(([sourceId, value]) => <span key={sourceId} title={`Commander damage from ${state.players[sourceId].name}`}><button aria-label={`Remove commander damage from ${state.players[sourceId].name}`} onClick={() => dispatch({ type: "CHANGE_COMMANDER_DAMAGE", playerId, sourcePlayerId: sourceId, delta: -1 })}>−</button><b><i className="damage-source" style={{ borderColor: state.players[sourceId].accentColor }}>{state.players[sourceId].avatar}</i>{value}</b><button aria-label={`Add commander damage from ${state.players[sourceId].name}`} onClick={() => dispatch({ type: "CHANGE_COMMANDER_DAMAGE", playerId, sourcePlayerId: sourceId, delta: 1 })}>+</button></span>)}</div></header>;
}

function ManaPool({ playerId, colors, pool, editable, dispatch }: { playerId: string; colors: ManaColor[]; pool: Record<ManaColor, number>; editable: boolean; dispatch: (action: CommanderGameAction) => void }) {
  return <div className="mana-pool" aria-label="Mana pool">{colors.map((color) => <span className={`mana-${color.toLowerCase()}`} key={color}>{editable && <button className="mana-remove" aria-label={`Remove ${color} mana`} onClick={() => dispatch({ type: "CHANGE_MANA", playerId, color, delta: -1 })}>−</button>}<img src={`https://svgs.scryfall.io/card-symbols/${color}.svg`} alt={`${color} mana`} /><b>{pool[color]}</b>{editable && <button className="mana-add" aria-label={`Add ${color} mana`} onClick={() => dispatch({ type: "CHANGE_MANA", playerId, color, delta: 1 })}>+</button>}</span>)}</div>;
}

function ZoneButton({ icon, label, count, zone, active, topCard, onHover, onClick, onContext, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, readOnly = false }: { icon: React.ReactNode; label: string; count: number; zone: CommanderZone; active: boolean; topCard?: CommanderCardState; onHover?: (cardId: string | null) => void; onClick?: () => void; onContext?: (event: MouseEvent<HTMLButtonElement>) => void; readOnly?: boolean } & Pick<CommanderCardProps, "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel">) {
  const record = useCardRecord(topCard?.name ?? "");
  const visibleTop = zone !== "library" || topCard?.revealed;
  return <button type="button" className={`commander-zone-button zone-${zone} ${active ? "is-drop-target" : ""}`} data-drop-zone={readOnly ? undefined : zone} onClick={onClick} onContextMenu={onContext} onMouseEnter={() => visibleTop && topCard && onHover?.(topCard.id)} onMouseLeave={() => visibleTop && topCard && onHover?.(null)} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} title={readOnly ? `${label} · ${count} cards` : zone === "library" ? "Library — drag the top card, click to draw, right-click for actions" : `${label} — drag the top card, click to view, right-click for actions`}>
    <span className="zone-pile">{visibleTop && topCard ? record?.imageUrl ? <img src={record.imageUrl} alt={topCard.name} /> : <em>{topCard.name}</em> : zone === "library" ? <img src="/magic-card-back.png" alt="Magic card back" /> : icon}<strong>{count}</strong></span>
    <span className="zone-label">{label}</span>
  </button>;
}

function ZoneContextMenu({ zone, count, topCard, playerId, dispatch, position, onPrompt, onView, onClose }: { zone: ZoneMenuState["zone"]; count: number; topCard?: CommanderCardState; playerId: string; dispatch: (action: CommanderGameAction) => void; position: ZoneMenuState; onPrompt: (prompt: GamePromptConfig) => void; onView: () => void; onClose: () => void }) {
  const style = contextMenuStyle(position, 360);
  function run(action: CommanderGameAction) { dispatch(action); onClose(); }
  function ask(title: string, submit: (amount: number) => void) {
    onPrompt({ title, fields: [{ key: "count", label: "Number of cards", value: "1", type: "number", min: 1, max: 100 }], onSubmit: ({ count: value }) => submit(Number(value)) });
    onClose();
  }
  function moveTop(target: CommanderZone, placement?: "top" | "bottom") {
    if (topCard) run({ type: "MOVE_CARD", cardId: topCard.id, zone: target, placement });
  }
  return <aside className="card-context-menu zone-context-menu" style={style} role="menu" aria-label={`${zoneLabel(zone)} actions`}>
    <header><span>{zoneLabel(zone)}</span><small>{count} card{count === 1 ? "" : "s"}</small></header>
    <button onClick={onView}>View {zoneLabel(zone).toLocaleLowerCase()}<Eye size={13} /></button>
    {zone === "library" && <>
      <button onClick={() => run({ type: "DRAW_CARD", playerId })}>Draw 1</button>
      <button onClick={() => ask("Draw cards", (amount) => dispatch({ type: "DRAW_CARD", playerId, count: amount }))}>Draw X</button>
      <button onClick={() => run({ type: "SHUFFLE_LIBRARY", playerId, seed: Date.now() })}>Shuffle library<Shuffle size={13} /></button>
      <button onClick={() => run({ type: "MILL", playerId, count: 1 })}>Mill 1</button>
      <button onClick={() => ask("Mill cards", (amount) => dispatch({ type: "MILL", playerId, count: amount }))}>Mill X</button>
      {topCard && <><button onClick={() => run({ type: topCard.revealed ? "HIDE_CARD" : "REVEAL_CARD", cardId: topCard.id })}>{topCard.revealed ? "Hide top card" : "Reveal top card"}</button><button onClick={() => moveTop("battlefield")}>Play top card</button><button onClick={() => moveTop("graveyard")}>Top card to graveyard</button><button onClick={() => moveTop("exile")}>Top card to exile</button><button onClick={() => moveTop("library", "bottom")}>Top card to bottom</button></>}
    </>}
    {zone !== "library" && topCard && <>
      <button onClick={() => moveTop("hand")}>Top card to hand</button>
      <button onClick={() => moveTop("battlefield")}>Top card to battlefield</button>
      <button onClick={() => moveTop("library", "top")}>Top card on library</button>
      <button onClick={() => moveTop("library", "bottom")}>Top card under library</button>
      <button onClick={() => moveTop(zone === "graveyard" ? "exile" : "graveyard")}>Top card to {zone === "graveyard" ? "exile" : "graveyard"}</button>
    </>}
    {zone !== "library" && count > 0 && <section className="zone-bulk-actions"><span>Whole zone</span><button onClick={() => run({ type: "MOVE_ZONE_CARDS", playerId, from: zone, zone: "library", placement: "top" })}>All on top of library</button><button onClick={() => run({ type: "MOVE_ZONE_CARDS", playerId, from: zone, zone: "library", placement: "bottom" })}>All under library</button>{zone !== "hand" && <button onClick={() => run({ type: "MOVE_ZONE_CARDS", playerId, from: zone, zone: "hand" })}>All to hand</button>}{zone !== "graveyard" && <button onClick={() => run({ type: "MOVE_ZONE_CARDS", playerId, from: zone, zone: "graveyard" })}>All to graveyard</button>}{zone !== "exile" && <button onClick={() => run({ type: "MOVE_ZONE_CARDS", playerId, from: zone, zone: "exile" })}>All to exile</button>}</section>}
  </aside>;
}

function zoneLabel(zone: ZoneMenuState["zone"]) {
  return zone === "library" ? "Library" : zone === "hand" ? "Hand" : zone === "graveyard" ? "Graveyard" : "Exile";
}

interface CommanderCardProps {
  card: CommanderCardState;
  selected: boolean;
  dragging?: boolean;
  compact?: boolean;
  hand?: boolean;
  previewOnly?: boolean;
  freePosition?: readonly [number, number, number?];
  onHover?: (hovered: boolean) => void;
  onClick?: () => void;
  onDouble?: () => void;
  onContext?: (event: MouseEvent<HTMLElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove?: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp?: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel?: () => void;
}

function CommanderCard({ card, selected, dragging = false, compact = false, hand = false, previewOnly = false, freePosition, onHover, onClick, onDouble, onContext, onPointerDown, onPointerMove, onPointerUp, onPointerCancel }: CommanderCardProps) {
  const record = useCardRecord(card.name);
  const imageUrl = card.transformed ? card.backArtworkUrl ?? record?.otherFaceImageUrl : card.artworkUrl ?? record?.imageUrl;
  const basePower = card.power ?? numericStat(record?.power);
  const baseToughness = card.toughness ?? numericStat(record?.toughness);
  const style = {
    "--card-a": card.palette[0],
    "--card-b": card.palette[1],
    "--card-rotation": `${card.rotation}deg`,
    ...(freePosition ? { left: `${freePosition[0]}%`, top: `${freePosition[1]}%`, zIndex: freePosition[2] ?? card.zIndex + 2 } : {})
  } as CSSProperties;
  return <article
    className={`commander-card-shell ${compact ? "is-compact" : ""} ${hand ? "is-hand-card" : ""} ${card.attachedTo ? "is-attached" : ""} ${selected ? "is-selected" : ""} ${dragging ? "is-dragging" : ""} ${freePosition ? "is-free" : ""} ${previewOnly ? "is-preview-only" : ""}`}
    style={style}
    data-card-id={card.id}
    onMouseEnter={() => onHover?.(true)}
    onMouseLeave={() => onHover?.(false)}
    onClick={onClick}
    onDoubleClick={onDouble}
    onContextMenu={onContext}
    onPointerDown={onPointerDown}
    onPointerMove={onPointerMove}
    onPointerUp={onPointerUp}
    onPointerCancel={onPointerCancel}
    onKeyDown={(event) => { if (event.key === "Enter") onClick?.(); }}
    tabIndex={previewOnly ? -1 : 0}
    role="button"
    aria-label={`${card.name}${card.tapped ? ", tapped" : ""}`}
  >
    <div className={`commander-card ${card.tapped ? "is-tapped" : ""}`}>
      {card.faceDown ? <img className="commander-card__image" src="/magic-card-back.png" alt="Face-down card" draggable={false} /> : imageUrl ? <img className="commander-card__image" src={imageUrl} alt={card.transformed ? record?.otherFaceName ?? card.name : card.name} draggable={false} /> : <><div className="commander-card__name">{card.name}</div><div className="commander-card__art"><i /><span>{card.token ? "TOKEN" : card.zone === "commander" ? "COMMANDER" : "MAGIC"}</span></div><div className="commander-card__type">{record?.typeLine || fallbackType(card)}</div></>}
      {card.counters > 0 && <b className="card-counters">+1/+1 ×{card.counters}</b>}
      {Object.keys(card.namedCounters).length > 0 && <span className="card-markers">{Object.entries(card.namedCounters).map(([name, value]) => `${name} ${value}`).join(" · ")}</span>}
      {card.annotation && <span className="card-note" title={card.annotation}>✎ {card.annotation}</span>}
      {card.attachedTo && <span className="card-attachment" title="Attached">↳</span>}
      {basePower !== null && baseToughness !== null && (card.token || card.counters > 0 || card.powerModifier !== 0 || card.toughnessModifier !== 0) && <b className="card-stats">{basePower + card.powerModifier + card.counters}/{baseToughness + card.toughnessModifier + card.counters}</b>}
    </div>
  </article>;
}

function CardPreview({ card, canPeek, pinned, onUnpin }: { card: CommanderCardState | null; canPeek: boolean; pinned: boolean; onUnpin: () => void }) {
  const record = useCardRecord(card?.name ?? "");
  const imageUrl = card?.transformed ? card.backArtworkUrl ?? record?.otherFaceImageUrl : card?.artworkUrl ?? record?.imageUrl;
  return <section className="card-preview-panel">
    <header><div><span>Card preview</span>{card && <strong>{card.name}</strong>}</div>{pinned && <button onClick={onUnpin} title="Unpin preview"><X size={15} /></button>}</header>
    <div className="card-preview-stage">
      {card ? card.faceDown && !canPeek ? <img src="/magic-card-back.png" alt="Face-down card" /> : imageUrl ? <img src={imageUrl} alt={card.transformed ? record?.otherFaceName ?? card.name : card.name} /> : <div className="card-preview-fallback" style={{ "--card-a": card.palette[0], "--card-b": card.palette[1] } as CSSProperties}><strong>{card.name}</strong><span>{record?.manaCost}</span><i /> <b>{record?.typeLine || fallbackType(card)}</b><p>{record?.oracleText || "Card artwork becomes available after installing the card library."}</p></div> : <div className="card-preview-empty"><img src="/magic-card-back.png" alt="Magic card back" /><p>Hover a visible card to preview it</p><small>Click a card to pin it here</small></div>}
    </div>
    {card && <footer><span>{record?.typeLine || fallbackType(card)}</span>{record?.manaCost && <b>{record.manaCost}</b>}{card.annotation && <em>✎ {card.annotation}</em>}</footer>}
  </section>;
}

function CardContextMenu({ card, selectedCards, battlefield, players, isCommander, dispatch, position, onPrompt, onChooseArtwork, onClose }: { card: CommanderCardState; selectedCards: CommanderCardState[]; battlefield: CommanderCardState[]; players: CommanderGameState["players"]; isCommander: boolean; dispatch: (action: CommanderGameAction) => void; position: CardMenuState; onPrompt: (prompt: GamePromptConfig) => void; onChooseArtwork: () => void; onClose: () => void }) {
  const record = useCardRecord(card.name);
  const basePower = card.power ?? numericStat(record?.power);
  const baseToughness = card.toughness ?? numericStat(record?.toughness);
  const shortcuts = cardTextShortcuts(record?.oracleText ?? "");
  const style = contextMenuStyle(position, 440);
  function run(action: CommanderGameAction) {
    dispatch(action.type === "MOVE_CARD" && (action.zone === "battlefield" || action.zone === "stack") ? { ...action, manaCost: card.manaCost } : action);
    onClose();
  }
  function runSelected(makeAction: (selected: CommanderCardState) => CommanderGameAction) {
    selectedCards.forEach((selected) => dispatch(makeAction(selected))); onClose();
  }
  function runShortcut(shortcut: ReturnType<typeof cardTextShortcuts>[number]) {
    if (shortcut.kind === "token") run({ type: "CREATE_TOKEN", playerId: card.ownerId, name: shortcut.name, count: shortcut.count, power: shortcut.power, toughness: shortcut.toughness });
    else if (shortcut.kind === "draw") run({ type: "DRAW_CARD", playerId: card.ownerId, count: shortcut.count });
    else if (shortcut.kind === "mill") run({ type: "MILL", playerId: card.ownerId, count: shortcut.count });
    else if (shortcut.kind === "life") run({ type: "CHANGE_LIFE", playerId: card.ownerId, delta: shortcut.amount });
    else run({ type: "ADD_COUNTER", cardId: card.id, delta: 1 });
  }
  function setPowerToughness() {
    if (basePower === null || baseToughness === null) return;
    onPrompt({ title: "Set power / toughness", description: card.name, fields: [{ key: "power", label: "Displayed power", value: String(basePower + card.powerModifier + card.counters), type: "number" }, { key: "toughness", label: "Displayed toughness", value: String(baseToughness + card.toughnessModifier + card.counters), type: "number" }], onSubmit: ({ power: powerValue, toughness: toughnessValue }) => { const power = Number(powerValue); const toughness = Number(toughnessValue); dispatch({ type: "SET_POWER_TOUGHNESS", cardId: card.id, powerModifier: power - basePower - card.counters, toughnessModifier: toughness - baseToughness - card.counters }); } });
    onClose();
  }
  function setNamedCounter() {
    onPrompt({ title: "Set named counter", description: "Use 0 to remove the counter.", fields: [{ key: "name", label: "Counter name", value: "charge" }, { key: "value", label: "Amount", value: "1", type: "number", min: 0 }], onSubmit: ({ name, value }) => dispatch({ type: "SET_NAMED_COUNTER", cardId: card.id, name, value: Number(value) }) });
    onClose();
  }
  function setCounters() {
    onPrompt({ title: "Set +1/+1 counters", description: card.name, fields: [{ key: "value", label: "Amount", value: String(card.counters), type: "number", min: 0 }], onSubmit: ({ value }) => dispatch({ type: "ADD_COUNTER", cardId: card.id, delta: Number(value) - card.counters }) });
    onClose();
  }
  function giveControl() {
    onPrompt({ title: "Give control", description: card.name, fields: [{ key: "playerId", label: "New controller", options: Object.values(players).filter((player) => player.id !== card.controllerId).map((player) => ({ value: player.id, label: player.name })) }], onSubmit: ({ playerId }) => dispatch({ type: "CHANGE_CONTROLLER", cardId: card.id, playerId }) });
    onClose();
  }
  function attach() {
    const targets = battlefield.filter((candidate) => candidate.id !== card.id);
    if (!targets.length) return;
    onPrompt({ title: "Attach card", description: card.name, fields: [{ key: "target", label: "Attach to", options: targets.map((target) => ({ value: target.id, label: target.name })) }], onSubmit: ({ target }) => dispatch({ type: "ATTACH_CARD", cardId: card.id, targetCardId: target }) });
    onClose();
  }
  return <aside className="card-context-menu" style={style} role="menu">
    <header><span>{card.name}</span><small>{card.zone}{card.annotation ? ` · ${card.annotation}` : ""}</small></header>
    {selectedCards.length > 1 && <section className="multi-card-actions"><span>{selectedCards.length} cards selected</span><button onClick={() => runSelected((selected) => ({ type: "TAP_CARD", cardId: selected.id }))}>Tap selected</button><button onClick={() => runSelected((selected) => ({ type: "UNTAP_CARD", cardId: selected.id }))}>Untap selected</button><button onClick={() => runSelected((selected) => ({ type: "MOVE_CARD", cardId: selected.id, zone: "hand" }))}>Selected to hand</button><button onClick={() => runSelected((selected) => ({ type: "MOVE_CARD", cardId: selected.id, zone: "graveyard" }))}>Selected to graveyard</button><button onClick={() => runSelected((selected) => ({ type: "MOVE_CARD", cardId: selected.id, zone: "exile" }))}>Exile selected</button><button onClick={() => runSelected((selected) => ({ type: "ADD_COUNTER", cardId: selected.id, delta: 1 }))}>+1/+1 on selected</button></section>}
    {shortcuts.length > 0 && <section className="card-text-actions"><span>From card text · manual{assistedCard(card.name) ? " (check pending triggers first)" : ""}</span>{shortcuts.map((shortcut, index) => <button key={`${shortcut.kind}-${shortcut.label}-${index}`} onClick={() => runShortcut(shortcut)}>{shortcut.label}<CopyPlus size={12} /></button>)}</section>}
    {card.zone === "battlefield" && <button onClick={() => run({ type: card.tapped ? "UNTAP_CARD" : "TAP_CARD", cardId: card.id })}>{card.tapped ? "Untap" : "Tap"}<kbd>2× click</kbd></button>}
    {card.zone !== "battlefield" && <button onClick={() => run({ type: "MOVE_CARD", cardId: card.id, zone: "battlefield", x: 50, y: 50 })}>Move to battlefield</button>}
    {card.zone !== "stack" && <button onClick={() => run({ type: "MOVE_CARD", cardId: card.id, zone: "stack" })}>Move to stack</button>}
    <button onClick={() => { onPrompt({ title: "Track a triggered ability", description: "Manual effect: the stack tracks priority and order, but you apply this ability yourself.", fields: [{ key: "label", label: "Ability description", value: "Triggered ability" }], onSubmit: ({ label }) => dispatch({ type: "QUEUE_MANUAL_TRIGGER", cardId: card.id, label }) }); onClose(); }}>Add triggered ability to stack…</button>
    <button onClick={() => run({ type: "MOVE_CARD", cardId: card.id, zone: "hand" })}>Move to hand</button>
    <button onClick={() => run({ type: "MOVE_CARD", cardId: card.id, zone: "graveyard" })}>Graveyard / Sacrifice</button>
    <button onClick={() => run({ type: "MOVE_CARD", cardId: card.id, zone: "exile" })}>Exile</button>
    <button onClick={() => run({ type: "MOVE_CARD", cardId: card.id, zone: "library", placement: "top" })}>Top of library</button>
    <button onClick={() => run({ type: "MOVE_CARD", cardId: card.id, zone: "library", placement: "bottom" })}>Bottom of library</button>
    {isCommander && card.zone !== "commander" && <button onClick={() => run({ type: "MOVE_CARD", cardId: card.id, zone: "commander" })}>Return to command zone</button>}
    <button onClick={() => run({ type: "TOGGLE_FACE_DOWN", cardId: card.id })}>{card.faceDown ? "Turn face up" : "Turn face down"}</button>
    {(card.backArtworkUrl || record?.otherFaceImageUrl) && <button onClick={() => run({ type: "TOGGLE_TRANSFORM", cardId: card.id })}>{card.transformed ? `Show front face · ${card.name}` : `Show back face · ${record?.otherFaceName ?? "other face"}`}</button>}
    <button onClick={() => run({ type: "CLONE_CARD", cardId: card.id })}>Clone / create copy</button>
    {card.zone === "battlefield" && <button onClick={card.attachedTo ? () => run({ type: "ATTACH_CARD", cardId: card.id, targetCardId: null }) : attach}>{card.attachedTo ? "Unattach" : "Attach to…"}</button>}
    {card.zone === "battlefield" && <button onClick={giveControl}>Give control to…</button>}
    <button onClick={() => { onPrompt({ title: "Card annotation", description: card.name, fields: [{ key: "annotation", label: "Annotation", value: card.annotation, multiline: true, required: false }], onSubmit: ({ annotation }) => dispatch({ type: "SET_ANNOTATION", cardId: card.id, annotation }) }); onClose(); }}>Set annotation</button>
    <button onClick={() => run({ type: card.revealed ? "HIDE_CARD" : "REVEAL_CARD", cardId: card.id })}>{card.revealed ? "Hide" : "Reveal"}</button>
    <button onClick={onChooseArtwork}>Choose artwork / edition</button>
    <div className="context-counter"><span>Counters</span><button onClick={() => dispatch({ type: "ADD_COUNTER", cardId: card.id, delta: -1 })}><Minus size={13} /></button><b>{card.counters}</b><button onClick={() => dispatch({ type: "ADD_COUNTER", cardId: card.id, delta: 1 })}><Plus size={13} /></button></div>
    <button onClick={setCounters}>Set +1/+1 counters…</button>
    <button onClick={setNamedCounter}>Set named counter…</button>
    {Object.entries(card.namedCounters).map(([name, value]) => <div className="named-counter-control" key={name}><span>{name}</span><button onClick={() => dispatch({ type: "SET_NAMED_COUNTER", cardId: card.id, name, value: value - 1 })}>−</button><b>{value}</b><button onClick={() => dispatch({ type: "SET_NAMED_COUNTER", cardId: card.id, name, value: value + 1 })}>+</button><button className="remove" onClick={() => dispatch({ type: "SET_NAMED_COUNTER", cardId: card.id, name, value: 0 })}>Remove</button></div>)}
    {basePower !== null && baseToughness !== null && <><div className="context-counter"><span>Temp P/T</span><button onClick={() => dispatch({ type: "MODIFY_POWER_TOUGHNESS", cardId: card.id, power: -1, toughness: 0 })}>P−</button><button onClick={() => dispatch({ type: "MODIFY_POWER_TOUGHNESS", cardId: card.id, power: 1, toughness: 0 })}>P+</button><button onClick={() => dispatch({ type: "MODIFY_POWER_TOUGHNESS", cardId: card.id, power: 0, toughness: -1 })}>T−</button><button onClick={() => dispatch({ type: "MODIFY_POWER_TOUGHNESS", cardId: card.id, power: 0, toughness: 1 })}>T+</button></div><button onClick={setPowerToughness}>Set power / toughness…</button><button onClick={() => run({ type: "RESET_POWER_TOUGHNESS", cardId: card.id })}>Reset power / toughness</button></>}
  </aside>;
}

function GamePromptModal({ config, onClose }: { config: GamePromptConfig; onClose: () => void }) {
  const [values, setValues] = useState(() => Object.fromEntries(config.fields.map((field) => [field.key, field.value ?? field.options?.[0]?.value ?? ""])));
  const [error, setError] = useState("");
  function submit(event: React.FormEvent) {
    event.preventDefault();
    for (const field of config.fields) {
      const value = values[field.key]?.trim() ?? "";
      if (field.required !== false && !value) { setError(`${field.label} is required.`); return; }
      if (field.type === "number" && value) {
        const number = Number(value);
        if (!Number.isFinite(number) || (field.min !== undefined && number < field.min) || (field.max !== undefined && number > field.max)) {
          setError(`${field.label} must be between ${field.min ?? "−∞"} and ${field.max ?? "+∞"}.`); return;
        }
      }
    }
    config.onSubmit(values);
    onClose();
  }
  return <div className="game-prompt-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form className="game-prompt" role="dialog" aria-modal="true" aria-label={config.title} onSubmit={submit} noValidate>
      <header><div><span className="kicker">Game action</span><strong>{config.title}</strong>{config.description && <p>{config.description}</p>}</div><button type="button" onClick={onClose} aria-label="Close dialog"><X size={17} /></button></header>
      <section>{config.fields.map((field) => <label key={field.key}>{field.label}{field.options ? <select value={values[field.key]} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}>{field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : field.multiline ? <textarea autoFocus value={values[field.key]} rows={4} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} /> : <input autoFocus={config.fields[0] === field} type={field.type ?? "text"} value={values[field.key]} min={field.min} max={field.max} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} />}</label>)}</section>
      {error && <div className="inline-error">{error}</div>}
      <footer><button type="button" className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button">Confirm</button></footer>
    </form>
  </div>;
}

function ArrowLayer({ arrows, attachments, draft, onRemove }: { arrows: CommanderArrow[]; attachments: CommanderArrow[]; draft: ArrowDraft | null; onRemove: (arrowId: string) => void }) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = () => refresh((value) => value + 1);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => { window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true); };
  }, []);
  return <svg className="table-arrows" aria-label="Game arrows">
    <defs><marker id="novatable-arrowhead" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M 0 0 L 10 5 L 0 10 z" /></marker></defs>
    {arrows.map((arrow) => {
      const from = targetCenter(arrow.from); const to = targetCenter(arrow.to);
      if (!from || !to) return null;
      const path = arrowPath(from, to);
      return <g key={arrow.id}><path className="table-arrow-hit" data-arrow-id={arrow.id} d={path} onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); onRemove(arrow.id); }} /><path className="table-arrow" d={path} markerEnd="url(#novatable-arrowhead)" /></g>;
    })}
    {attachments.map((arrow) => { const from = targetCenter(arrow.from); const to = targetCenter(arrow.to); return from && to ? <path className="table-attachment" key={arrow.id} d={arrowPath(from, to)} /> : null; })}
    {draft?.started && (() => { const from = targetCenter(draft.from); return from ? <path className="table-arrow is-draft" d={arrowPath(from, { x: draft.clientX, y: draft.clientY })} markerEnd="url(#novatable-arrowhead)" /> : null; })()}
  </svg>;
}

function arrowTarget(element: Element | null): CommanderTarget | null {
  const cardId = element?.closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
  if (cardId) return { kind: "card", id: cardId };
  const playerId = element?.closest<HTMLElement>("[data-player-target]")?.dataset.playerTarget;
  return playerId ? { kind: "player", id: playerId } : null;
}

function targetKey(target: CommanderTarget) { return `${target.kind}:${target.id}`; }

function targetCenter(target: CommanderTarget) {
  const attribute = target.kind === "card" ? "cardId" : "playerTarget";
  const element = [...document.querySelectorAll<HTMLElement>(target.kind === "card" ? "[data-card-id]" : "[data-player-target]")].find((candidate) => candidate.dataset[attribute] === target.id);
  if (!element) return null;
  const bounds = element.getBoundingClientRect();
  return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
}

function arrowPath(from: { x: number; y: number }, to: { x: number; y: number }) {
  const dx = to.x - from.x; const dy = to.y - from.y; const distance = Math.max(1, Math.hypot(dx, dy));
  const start = { x: from.x + dx / distance * 18, y: from.y + dy / distance * 18 };
  const end = { x: to.x - dx / distance * 26, y: to.y - dy / distance * 26 };
  const bend = Math.min(55, distance * .1);
  const control = { x: (start.x + end.x) / 2 - dy / distance * bend, y: (start.y + end.y) / 2 + dx / distance * bend };
  return `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`;
}

function fallbackType(card: CommanderCardState) {
  if (card.token) return card.power !== null ? `Token Creature — ${card.name}` : `Token — ${card.name}`;
  if (card.power !== null) return "Creature";
  return ["Forest", "Island", "Plains", "Mountain", "Swamp", "Wastes", "Command Tower"].includes(card.name) ? "Land" : "Spell";
}

function clamp(value: number, minimum: number, maximum: number) { return Math.max(minimum, Math.min(maximum, value)); }
function numericStat(value: string | null | undefined) { const number = Number(value); return value !== null && value !== undefined && value.trim() !== "" && Number.isFinite(number) ? number : null; }
function roundCoordinate(value: number) { return Math.round(value * 100) / 100; }
