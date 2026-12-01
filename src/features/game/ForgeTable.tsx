import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Archive, ArrowLeft, ArrowRight, Check, CircleSlash, Compass, Crosshair, Crown, Layers, Map as MapIcon, Shield, Sword, Trophy, X, Zap } from "lucide-react";
import type { GameSetupPlayer } from "../../domain/commander/types";
import type { LeagueRank } from "../../domain/platform/types";
import { TABLE_CLOSED_MESSAGE, TableClosedError } from "../../../shared/table-idle.mjs";
import { getCardByName } from "../../infrastructure/cardDatabase";
import { remoteApi } from "../../infrastructure/remoteApi";
import { useCardArtworkMenu, useCardRecord } from "../cards/CardArtwork";
import { leagueRankDetail, RankBadge } from "../platform/RankBadge";
import { FullscreenButton } from "../shell/FullscreenButton";
import "./forge-table.css";

interface Card { id: number; name: string; tapped: boolean; power?: number; toughness?: number; counters?: Record<string, number>; chosenColors?: string[]; protection?: string[]; attachedTo?: number; prepared?: boolean; land?: boolean }
type CommanderInfo = { id: number; name: string; tax: number };
type CommanderHit = { commanderId: number; owner: string; name: string; damage: number };
const manaNames = { W: "white", U: "blue", B: "black", R: "red", G: "green", C: "colorless" };
interface Seat { id: string; forgeId?: number; life: number; handCount: number; libraryCount: number; mana?: Partial<Record<keyof typeof manaNames, number>>; counters?: Record<string, number>; battlefield: Card[]; graveyard: Card[]; exile: Card[]; command: Card[]; commanders?: CommanderInfo[]; commanderDamage?: CommanderHit[]; monarch?: boolean; initiative?: boolean; dungeon?: { name: string; room?: string } }
const reminders: Record<string, { image: string; text?: string; otherFace?: string }> = {
  "The Monarch": {
    image: "https://cards.scryfall.io/large/front/1/1/11608fa5-2c53-4008-ad82-555380f5e6f1.jpg",
    text: "The monarch gets a draw trigger at the start of their end step. A creature that deals combat damage to the monarch passes the crown to its controller."
  },
  "The Initiative": {
    image: "https://cards.scryfall.io/large/back/2/c/2c65185b-6cf0-451d-985e-56aa45d9a57d.jpg",
    text: "Venture into Undercity when you take the initiative and at the start of your upkeep while you hold it. A creature that deals combat damage to you passes the initiative to its controller.",
    otherFace: "Undercity"
  },
  Undercity: { image: "https://cards.scryfall.io/large/front/2/c/2c65185b-6cf0-451d-985e-56aa45d9a57d.jpg" }
};
type BoardAction = { label: string; run: () => void; Icon: typeof Crosshair; selected?: boolean };
type CombatChoice = { key: string; source: number; destination?: string; remove: boolean };
type PublicAttack = { attacker: number; defenderKind: "card" | "player"; defender: number; blocked: boolean; blockers: number[] };
type HandReveal = { id: number; owner: string; cards: string[] };
type VoteReveal = { id: number; source: string; ballots: string[] };
type CombatMark = { group: number; role: "attacking" | "blocking" | "defending"; detail: string };
type HoverCard = { name: string; left: number; top: number; width: number };
type CombatTrail = { key: string; kind: "attack" | "block"; path: string; x: number; y: number };

function readCombatChoice(key: string): CombatChoice | undefined {
  const [kind, id, targetType, targetId] = key.split(":");
  const source = Number(id);
  if (kind === "attack") return { key, source, destination: `${targetType}:${targetId}`, remove: false };
  if (kind === "unattack") return { key, source, remove: true };
  if (kind === "block" || kind === "unblock") return { key, source, destination: `c:${targetType}`, remove: kind === "unblock" };
}
const zoneNames = { command: "Command", graveyard: "Graveyard", exile: "Exile" } as const;
type PublicZone = keyof typeof zoneNames;
const phases = [
  ["Untap", "UNTAP"], ["Upkeep", "UPKEEP"], ["Draw", "DRAW"], ["Main 1", "MAIN1"],
  ["Begin combat", "COMBAT_BEGIN"], ["Declare attackers", "COMBAT_DECLARE_ATTACKERS"], ["Declare blockers", "COMBAT_DECLARE_BLOCKERS"],
  ["First-strike damage", "COMBAT_FIRST_STRIKE_DAMAGE"], ["Combat damage", "COMBAT_DAMAGE"], ["End combat", "COMBAT_END"],
  ["Main 2", "MAIN2"], ["End", "END_OF_TURN"], ["Cleanup", "CLEANUP"]
] as const;
const autoPassModes = {
  end: { label: "Until end step", detail: "Pass priority, even with spells on the stack, until this turn’s end step." },
  mine: { label: "Before my turn", detail: "Pass priority, even with spells on the stack, until your next turn." },
  action: { label: "Action / End step", detail: "Pass while the stack is empty. Stop on a spell, an ability or the end step." }
};
type AutoPassMode = keyof typeof autoPassModes;
type CubeSeries = { game: number; wins?: Record<string, number>; winner?: string | null; canContinue: boolean };

type PreviewState =
  | { status: "connecting" | "available" | "starting" | "closed" }
  | { status: "error"; message?: string }
  | { status: "finished"; winner?: string; message?: string; league?: { reason: string } | { points: number; winBonus: number }; leagueProgress?: { points: number; rank: LeagueRank } }
  | { status: "playing"; type: "startChoice" | "openingHand" | "bottom" | "priority" | "target" | "attackers" | "blockers" | "effect" | "castX"; prompt: number; seat: string; activeSeat?: string; phase: string; turn: number; players: Seat[]; hand: Card[]; stack: { id: number; description: string; source?: string }[]; combat?: PublicAttack[]; choices: string[]; labels?: Record<string, string>; instruction?: string; selection?: string[]; amountMax?: number; handReveal?: HandReveal; voteReveal?: VoteReveal; pending: boolean };

const requestPath = (id: string) => `/games/${encodeURIComponent(id)}/forge`;
export const readForge = (id: string) => remoteApi<PreviewState>(requestPath(id));
const sendForge = (id: string, input: object) => remoteApi<PreviewState>(requestPath(id), { method: "POST", body: JSON.stringify(input) });

export function ForgeTable({ gameId, players, lobbyName, onBack, mode = "preview", leagueEligible, cubeSeries }: { gameId: string; players: GameSetupPlayer[]; lobbyName: string; onBack: () => void; mode?: "preview" | "cube" | "commander"; leagueEligible?: boolean; cubeSeries?: CubeSeries }) {
  const { openArtworkMenu, artworkOverlay } = useCardArtworkMenu();
  const preview = mode === "preview";
  const [state, setState] = useState<PreviewState>({ status: preview ? "available" : "connecting" });
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmConcede, setConfirmConcede] = useState(false);
  const [autoPass, setAutoPass] = useState<{ table: string; mode: AutoPassMode; turn: number } | null>(null);
  const [heldTable, setHeldTable] = useState<string | null>(null);
  const [actionCard, setActionCard] = useState<{ id: number; name: string; prompt: number; table: string; source: HTMLButtonElement } | null>(null);
  const [combatPick, setCombatPick] = useState<{ window: string; cardId: number } | null>(null);
  const [focus, setFocus] = useState<string>("");
  const [hoverCard, setHoverCard] = useState<HoverCard | null>(null);
  const [flippedFor, setFlippedFor] = useState<string | null>(null);
  const [zone, setZone] = useState<{ seat: string; key: PublicZone } | null>(null);
  const [trails, setTrails] = useState<CombatTrail[]>([]);
  const [stackEcho, setStackEcho] = useState<{ id: number; source?: string } | null>(null);
  const table = useRef<HTMLElement>(null);
  const lastEntries = useRef<{ table: string; field: Set<number>; stack: Set<number>; combat: Set<string> } | null>(null);
  const inspector = useRef<HTMLElement>(null);
  const stackPanel = useRef<HTMLElement>(null);
  const decisionPanel = useRef<HTMLElement>(null);
  const submitLock = useRef(false);
  const generation = useRef(0);
  const lastAutoPass = useRef<{ table: string; prompt: number } | null>(null);
  const localId = players.find((p) => p.local)?.id;
  const tableId = `${gameId}:${localId ?? ""}`;
  const name = (id: string | undefined) => players.find((p) => p.id === id)?.name ?? "Player";
  const reminder = Object.hasOwn(reminders, focus) ? reminders[focus] : undefined;
  const record = useCardRecord(focus === "Face down" || reminder?.text ? "" : focus);
  const otherFace = reminder?.otherFace ?? (record?.otherFaceImageUrl ? record.otherFaceName : undefined);
  const previewFlipped = flippedFor === focus && Boolean(otherFace);
  const reverse = useCardRecord(previewFlipped ? otherFace ?? "" : "");
  const previewName = previewFlipped ? otherFace ?? focus : focus;
  const previewImage = focus === "Face down" ? "/magic-card-back.png"
    : previewFlipped ? (reminder?.otherFace ? reminders[reminder.otherFace].image : record?.otherFaceImageUrl ?? reverse?.imageUrl)
      : reminder?.image ?? record?.imageUrl;
  const previewText = previewFlipped ? reverse?.oracleText : reminder?.text ?? record?.oracleText;
  function showInspector() {
    if (window.matchMedia?.("(max-width: 767px)").matches) inspector.current?.scrollIntoView?.({ block: "start" });
  }
  function previewReminder(cardName: string, open = false) {
    setFocus(cardName);
    setFlippedFor(null);
    if (open) showInspector();
  }
  function hoverPreview(name: string, source?: HTMLElement) {
    if (name) setFocus(name);
    if (!source || name === "Face down" || !window.matchMedia?.("(min-width: 980px) and (hover: hover)").matches) {
      setHoverCard(null);
      return;
    }
    const rect = source.getBoundingClientRect();
    const width = Math.min(310, window.innerWidth * .22, window.innerHeight * .45);
    const height = width * 1.394;
    setHoverCard({ name, width,
      left: rect.right + width + 22 < window.innerWidth ? rect.right + 12 : Math.max(10, rect.left - width - 12),
      top: source.closest(".forge-hand") && rect.top > height + 22 ? rect.top - height - 12
        : Math.max(10, Math.min(rect.top + (rect.height - height) / 2, window.innerHeight - height - 10)) });
  }
  useEffect(() => {
    let live = true;
    let timer: number;
    let terminal = false;
    const refresh = async () => {
      const stamp = generation.current;
      try {
        const next = await readForge(gameId);
        if (live && stamp === generation.current && !submitLock.current) {
          setState(next);
          terminal = next.status === "finished" || next.status === "error" || next.status === "closed";
        }
      } catch (cause) {
        if (live && cause instanceof TableClosedError) {
          setState({ status: "closed" });
          terminal = true;
        }
      }
      if (live && !terminal) timer = window.setTimeout(refresh, 400);
    };
    void refresh();
    return () => { live = false; window.clearTimeout(timer); };
  }, [gameId]);

  async function submit(input: object) {
    if (submitLock.current) return;
    generation.current++;
    submitLock.current = true; setSubmitting(true); setError("");
    try { setState(await sendForge(gameId, input)); }
    catch (cause) {
      setAutoPass(null);
      if (cause instanceof TableClosedError) setState({ status: "closed" });
      else setError(cause instanceof Error ? cause.message : "Forge could not receive the action.");
    }
    finally { submitLock.current = false; setSubmitting(false); }
  }

  const game = state.status === "playing" ? state : null;
  useLayoutEffect(() => {
    if (!game) { lastEntries.current = null; return; }
    const previous = lastEntries.current;
    const field = new Set(game.players.flatMap((seat) => seat.battlefield.map((card) => card.id)));
    const stack = new Set(game.stack.map((item) => item.id));
    const combat = (game.combat ?? []).flatMap((attack) => [
      { kind: "attack" as const, from: attack.attacker, to: attack.defender, toSeat: attack.defenderKind === "player" },
      ...attack.blockers.map((id) => ({ kind: "block" as const, from: id, to: attack.attacker, toSeat: false })),
    ]).map((move) => ({ ...move, key: `${game.turn}:${move.kind}:${move.from}:${move.toSeat}:${move.to}` }));
    lastEntries.current = { table: tableId, field, stack, combat: new Set(combat.map((move) => move.key)) };
    // The first snapshot is a baseline, not a series of fresh plays.
    if (previous?.table !== tableId) return;
    for (const zone of ["field", "stack"] as const) {
      const current = zone === "field" ? field : stack;
      const id = [...current].find((id) => !previous[zone].has(id));
      if (id === undefined) continue;
      const element = table.current?.querySelector<HTMLElement>(`[data-forge-entry="${zone}:${id}"]`);
      if (element) element.dataset.forgeArrival = zone;
    }
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const newStackItem = game.stack.find((item) => !previous.stack.has(item.id));
    if (newStackItem) setStackEcho(newStackItem);
    const point = (selector: string) => {
      const rect = table.current?.querySelector(selector)?.getBoundingClientRect();
      return rect?.width && rect.height ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
    };
    const next: CombatTrail[] = [];
    for (const move of combat) {
      if (previous.combat.has(move.key) || next.some((trail) => trail.kind === move.kind)) continue;
      const from = point(`[data-forge-entry="field:${move.from}"] .forge-card-graphic`);
      const to = point(move.toSeat ? `[data-forge-seat="${move.to}"]` : `[data-forge-entry="field:${move.to}"] .forge-card-graphic`);
      if (!from || !to) continue;
      const dx = to.x - from.x, dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      if (length < 20) continue;
      const bend = Math.min(42, length / 5);
      const x = to.x - dx / length * 12, y = to.y - dy / length * 12;
      next.push({ key: move.key, kind: move.kind, x, y,
        path: `M${from.x} ${from.y} Q${(from.x + x) / 2 - dy / length * bend} ${(from.y + y) / 2 + dx / length * bend} ${x} ${y}` });
    }
    if (next.length) setTrails(next);
  }, [game, tableId]);
  const priority = game?.type === "priority" && game.seat === localId && !game.pending;
  const cardMenu = priority && actionCard?.table === tableId && actionCard.prompt === game.prompt ? actionCard : null;
  const dismissCardMenu = useCallback(() => setActionCard(null), []);
  function closeCardMenu() {
    setActionCard(null);
    cardMenu?.source.focus({ preventScroll: true });
  }
  const choose = (action: string) => {
    if (!game) return;
    if (action !== "pass") setAutoPass(null);
    void submit({ type: "decision", prompt: game.prompt, action });
  };
  const passPrompt = priority && game.choices.includes("pass") &&
    !submitting && !confirmConcede && !cardMenu ? game.prompt : null;
  const holdPriority = heldTable === tableId;
  const autoMode = autoPass?.table === tableId ? autoPass.mode : null;
  const atEndStep = game?.phase === "END_OF_TURN" || game?.phase === "CLEANUP";
  const mustChoose = game && game.seat === localId && !game.pending && game.type !== "priority";
  const actionPrompt = mustChoose && !submitting && game.type !== "openingHand" ? game.prompt : null;
  useLayoutEffect(() => {
    if (actionPrompt == null) return;
    const focus = stackPanel.current?.querySelector<HTMLButtonElement>(".forge-stack-target") ?? decisionPanel.current;
    if (!focus) return;
    const { top, bottom } = focus.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight || document.activeElement === document.body) {
      focus.focus({ preventScroll: true });
      focus.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [actionPrompt, tableId]);
  const autoStops = Boolean(autoMode && (!game || mustChoose
    || (autoMode === "mine" ? game.activeSeat === localId
      : game.turn !== autoPass?.turn || atEndStep || autoMode === "action" && game.stack.length > 0)));
  useEffect(() => {
    if (!autoMode) return;
    if (autoStops) { setAutoPass(null); return; }
    if (holdPriority || passPrompt == null || lastAutoPass.current?.table === tableId && lastAutoPass.current.prompt === passPrompt) return;
    const timer = window.setTimeout(() => {
      lastAutoPass.current = { table: tableId, prompt: passPrompt };
      void submit({ type: "decision", prompt: passPrompt, action: "pass", automatic: true });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [autoMode, autoStops, holdPriority, passPrompt, tableId]);

  function toggleAutoPass(option: AutoPassMode) {
    if (!game || !game.activeSeat || holdPriority) return;
    setAutoPass(autoMode === option ? null : { table: tableId, mode: option, turn: game.turn });
  }
  useLayoutEffect(() => {
    if (passPrompt == null) return;
    function pass(event: KeyboardEvent) {
      if (event.code !== "Space" || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          (event.target instanceof Element && event.target.closest("input, textarea, select, button, a, summary, [contenteditable]"))) return;
      event.preventDefault();
      void submit({ type: "decision", prompt: passPrompt, action: "pass" });
    }
    window.addEventListener("keydown", pass);
    return () => window.removeEventListener("keydown", pass);
  }, [passPrompt, gameId]);
  const label = (value: string) => players.reduce((text, player) => text.replaceAll(player.id, () => player.name), value);
  const playable = (cardId: number) => game?.choices.filter((choice) => choice === `land:${cardId}` ||
    choice.startsWith(`land:${cardId}:`) || choice.startsWith(`cast:${cardId}:`) || choice.startsWith(`activate:${cardId}:`)) ?? [];
  const actionable = game && game.seat === localId && !game.pending;
  const targets = new Set(actionable && game.type === "target" ? game.choices : []);
  const effectChoices = new Set(actionable && game.type === "effect" ? game.choices : []);
  const pickCard = (id: number) => effectChoices.has(`choose:${id}`) ? `choose:${id}` : undefined;
  const pickSeat = (id?: number) => effectChoices.has(`choose:p:${id}`) ? `choose:p:${id}` : undefined;
  const targetForCard = (id: number) => targets.has(`target:c:${id}`) ? `target:c:${id}` : undefined;
  const targetForStack = (id: number) => targets.has(`target:s:${id}`) ? `target:s:${id}` : undefined;
  const targetForSeat = (id: string) => game?.choices.find((choice) =>
    choice.startsWith("target:p:") && targets.has(choice) && game.labels?.[choice] === id);
  const interaction = game && game.type !== "openingHand" && game.type !== "priority";
  const ordered = game ? [...game.players].sort((a, b) => Number(a.id === localId) - Number(b.id === localId)) : [];
  const fieldNames = JSON.stringify([...new Set(ordered.flatMap((seat) => seat.battlefield.map((card) => card.name)))].sort());
  const [lands, setLands] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    const names = (JSON.parse(fieldNames) as string[]).filter((name) => name !== "Face down");
    if (names.length) void Promise.all(names.map(getCardByName)).then((records) => {
      if (live) setLands(new Set(names.filter((_, i) => /(?:^|\s)Land(?:\s|$)/.test(records[i]?.typeLine.split(" — ")[0] ?? ""))));
    });
    return () => { live = false; };
  }, [fieldNames]);
  const openedSeat = zone && game?.players.find((seat) => seat.id === zone.seat);
  const openedCards = zone && openedSeat ? openedSeat[zone.key] : undefined;
  const commanderHits = ordered.flatMap((seat) => (seat.commanderDamage ?? []).map((hit) => ({ ...hit, defender: seat.id })));
  const attacking = game?.type === "attackers";
  const choosingCombat = actionable && (attacking || game.type === "blockers");
  const announced = game?.combat ?? [];
  const battlefield = choosingCombat || announced.length ? ordered.flatMap((seat) => seat.battlefield) : [];
  const cardNames = new Map(battlefield.map((card) => [card.id, card.name]));
  const combatMarks = new Map<number, CombatMark[]>();
  function mark(cardId: number, group: number, role: CombatMark["role"], detail: string) {
    const marks = combatMarks.get(cardId);
    const next = { group, role, detail };
    if (marks) marks.push(next); else combatMarks.set(cardId, [next]);
  }
  const combatSummary = announced.map((attack, index) => {
    const group = index + 1;
    const attackerName = cardNames.get(attack.attacker) ?? "A creature";
    const defenderId = ordered.find((seat) => seat.forgeId === attack.defender)?.id;
    const defenderName = attack.defenderKind === "player" ? name(defenderId) : cardNames.get(attack.defender) ?? "a permanent";
    const blocking = attack.blockers.map((id) => cardNames.get(id)).filter(Boolean);
    const result = blocking.length ? `Blocked by ${blocking.join(", ")}` : attack.blocked ? "Blocked · no blockers on the field" : "";
    mark(attack.attacker, group, "attacking", `attacking ${defenderName}${result ? `, ${result}` : ""}`);
    if (attack.defenderKind === "card") mark(attack.defender, group, "defending", `attacked by ${attackerName}`);
    for (const blocker of attack.blockers) mark(blocker, group, "blocking", `blocking ${attackerName}`);
    return { id: attack.attacker, attackerName, defenderName, result };
  });
  const visibleCombatIds = new Set([...battlefield.map((card) => `c:${card.id}`), ...ordered.map((seat) => `p:${seat.forgeId}`)]);
  const combat = choosingCombat ? game.choices.map(readCombatChoice).filter((choice): choice is CombatChoice => Boolean(choice)) : [];
  const inlineCombat = combat.filter((choice) => visibleCombatIds.has(`c:${choice.source}`) && (!choice.destination || visibleCombatIds.has(choice.destination)));
  const combatCounts = new Map<number, number>();
  const movesBySource = new Map<number, CombatChoice[]>();
  for (const choice of combat) combatCounts.set(choice.source, (combatCounts.get(choice.source) ?? 0) + 1);
  for (const choice of inlineCombat) {
    const moves = movesBySource.get(choice.source);
    if (moves) moves.push(choice); else movesBySource.set(choice.source, [choice]);
  }
  const combatWindow = `${gameId}:${game?.prompt}`;
  const pickedSource = combatPick?.window === combatWindow && movesBySource.has(combatPick.cardId)
    ? battlefield.find((card) => card.id === combatPick.cardId) : undefined;
  const CombatIcon = attacking ? Sword : Shield;

  function combatDestination(destination: string, name: string): BoardAction | undefined {
    if (!pickedSource) return;
    const move = movesBySource.get(pickedSource.id)?.find((option) => option.destination === destination);
    if (!move) return;
    return { label: attacking ? `Attack ${name} with ${pickedSource.name}`
      : `${move.remove ? "Remove block on" : "Block"} ${name} with ${pickedSource.name}`,
    run: () => choose(move.key), Icon: move.remove ? Check : CombatIcon };
  }

  function combatCardAction(card: Card): BoardAction | undefined {
    const destination = combatDestination(`c:${card.id}`, card.name);
    if (destination) return destination;
    if (pickedSource && pickedSource.id !== card.id) return;
    const move = movesBySource.get(card.id)?.[0];
    if (!move) return;
    if (combatCounts.get(card.id) === 1) {
      return { label: move.remove ? `Remove ${attacking ? "attack" : "block"} with ${card.name}` : `${attacking ? "Attack" : "Block"} with ${card.name}`,
        run: () => choose(move.key), Icon: move.remove ? Check : CombatIcon };
    }
    const selected = pickedSource?.id === card.id;
    return { label: `Choose ${attacking ? "a defender" : "an attacker"} for ${card.name}`, selected,
      run: () => setCombatPick(selected ? null : { window: combatWindow, cardId: card.id }), Icon: selected ? Check : CombatIcon };
  }

  const targetAction = (key: string | undefined, name: string): BoardAction | undefined =>
    key ? { label: `Target ${name}`, run: () => choose(key), Icon: Crosshair } : undefined;
  const selectAction = (key: string | undefined, name: string): BoardAction | undefined =>
    key ? { label: `Select ${name}`, run: () => choose(key), Icon: Check } : undefined;
  const renderCard = (card: Card, zone: "field" | "public" | "hand" = "field", offset?: number) => <ForgeCard key={card.id} card={card} battlefield={zone === "field"} offset={offset}
    choices={priority ? playable(card.id) : []} labels={game?.labels} expanded={cardMenu?.id === card.id} combatMarks={zone === "field" ? combatMarks.get(card.id) : undefined}
    action={(zone === "field" ? combatCardAction(card) : undefined) ?? selectAction(pickCard(card.id), card.name)
      ?? (zone === "hand" ? undefined : targetAction(targetForCard(card.id), card.name))}
    onHover={hoverPreview}
    onArtwork={openArtworkMenu}
    onInspect={(value, open) => { setFocus(value); if (open) { setHoverCard(null); showInspector(); } }} onPlay={choose} disabled={submitting}
    onOptions={(source) => {
      if (cardMenu?.source === source) closeCardMenu();
      else if (game) { setAutoPass(null); setActionCard({ id: card.id, name: card.name, prompt: game.prompt, table: tableId, source }); }
    }} />;
  const field = ordered.flatMap((seat) => seat.battlefield);
  const fieldIds = new Set(field.map((card) => card.id));
  const attachments = new Map<number, Card[]>();
  for (const card of field) {
    if (card.attachedTo == null || !fieldIds.has(card.attachedTo)) continue;
    const stack = attachments.get(card.attachedTo) ?? [];
    stack.push(card);
    attachments.set(card.attachedTo, stack);
  }
  const publicPlays = priority ? ordered.flatMap((seat) => (["exile", "graveyard", "command"] as const)
    .flatMap((key) => seat[key].flatMap((card) => playable(card.id).map((choice) => ({ card, key, choice }))))) : [];
  function renderField(seat: Seat) {
    const roots = seat.battlefield.filter((card) => card.attachedTo == null || !fieldIds.has(card.attachedTo));
    const ground = roots.filter((card) => card.land ?? (card.power == null && lands.has(card.name)));
    const other = roots.filter((card) => !ground.includes(card));
    const renderPermanent = (card: Card) => {
      const attached = attachments.get(card.id);
      if (!attached?.length) return renderCard(card);
      return <div key={card.id} className="forge-attachment-stack" role="group" aria-label={`${card.name} and attachments`}>
        {[...attached, card].map((item, index) => renderCard(item, "field", index * 24))}
      </div>;
    };
    const landRow = ground.length > 0 && <div className="forge-land-row" role="group" aria-label={`${name(seat.id)} lands`}
      style={{ "--land-count": ground.length } as CSSProperties}>{ground.map(renderPermanent)}</div>;
    const divider = ground.length > 0 && other.length > 0 && <span className="forge-field-divider" aria-hidden="true" />;
    return seat.id === localId ? <>{other.map(renderPermanent)}{divider}{landRow}</> : <>{landRow}{divider}{other.map(renderPermanent)}</>;
  }
  const inlineTargets = new Set([
    ...ordered.flatMap((seat) => [targetForSeat(seat.id) ?? pickSeat(seat.forgeId), ...seat.battlefield.map((card) => targetForCard(card.id) ?? pickCard(card.id))]),
    ...(openedCards ?? []).map((card) => targetForCard(card.id) ?? pickCard(card.id)),
    ...(game?.hand ?? []).map((card) => pickCard(card.id)),
    ...(game?.stack ?? []).map((item) => targetForStack(item.id)),
    ...inlineCombat.map((choice) => choice.key),
  ].filter((target): target is string => target !== undefined));
  const ordering = Boolean(game?.choices.includes("confirmOrder"));
  const centerDecision = Boolean(actionable && (ordering || !inlineTargets.size && ["effect", "castX", "startChoice"].includes(game.type)));
  const phase = game ? phases.find(([, key]) => key === game.phase)?.[0] ?? game.phase.toLowerCase().replaceAll("_", " ") : "";
  const opening = game?.type === "startChoice" || game?.type === "openingHand" || game?.type === "bottom";
  const duel = ordered.length === 2;
  const loading = state.status === "connecting" || state.status === "starting" || (state.status === "available" && submitting);
  const backLabel = preview ? "Back to tabletop" : mode === "cube" ? state.status === "finished" && cubeSeries?.canContinue ? "Continue match" : "Back to bracket" : "Back to home";
  const formatTitle = preview ? "Forge preview · Unranked" : mode === "cube" ? "Vintage Cube · Forge" : leagueEligible ? "Forge Commander · League" : "Forge Commander · Unranked";
  const navigation = <header className="forge-top"><div><span className="kicker">{formatTitle}</span><h1>{lobbyName}</h1></div><div className="forge-nav"><FullscreenButton />
      <button className="secondary-button" onClick={onBack}>{backLabel}</button></div></header>;
  const notice = error && <p role="alert" className="forge-error">{error}</p>;
  const renderZones = (seat: Seat) => <div className="forge-zones" role="group" aria-label={`${name(seat.id)} zones`}>
      <ForgePile label="Library" count={seat.libraryCount} library />
      {(["graveyard", "exile", "command"] as const).filter((key) => key !== "command" || (!duel && mode !== "cube")).map((key) => {
        const open = zone?.seat === seat.id && zone.key === key;
        const card = seat[key].at(-1);
        return <ForgePile key={key} label={zoneNames[key]} count={seat[key].length} card={card} open={open} onArtwork={openArtworkMenu} onOpen={() => {
          setZone(open ? null : { seat: seat.id, key });
          if (!open) { if (card) setFocus(card.name); showInspector(); }
        }} />;
      })}
    </div>;
  const renderRailSeat = (seat: Seat) => <section className={`forge-rail-seat${seat.id === localId ? " forge-rail-local" : ""}`} aria-label={`${name(seat.id)} status`}>
    {renderSeatHeader(seat)}
    {renderZones(seat)}
  </section>;
  function renderSeatHeader(seat: Seat) {
    const playerName = name(seat.id);
    return <ForgeSeatHeader seat={seat} name={playerName} local={seat.id === localId} active={seat.id === game?.activeSeat}
      action={combatDestination(`p:${seat.forgeId}`, playerName) ?? targetAction(targetForSeat(seat.id), playerName)
        ?? selectAction(pickSeat(seat.forgeId), playerName)} disabled={submitting} />;
  }
  return <main ref={table} className={`forge-table${game ? " forge-in-game" : ""}`} data-turn-side={game?.activeSeat ? game.activeSeat === localId ? "local" : "opponent" : undefined}
    aria-label={preview ? "Forge preview table" : mode === "cube" ? "Forge tournament table" : "Forge Commander table"}
    onScrollCapture={() => { if (hoverCard) setHoverCard(null); }}
    onKeyDown={(event) => {
      if (event.key === "Escape" && cardMenu) {
        event.preventDefault();
        closeCardMenu();
        return;
      }
      if (event.key === "Escape" && (pickedSource || autoMode)) {
        event.preventDefault();
        setCombatPick(null);
        setAutoPass(null);
      }
    }}>
    {loading && navigation}
    {(loading || game) && <ForgeEntrance progress={game ? 100 : state.status === "starting" ? 64 : 24} />}
    {state.status === "finished" ? <ForgeMatchResult state={state} players={players} mode={mode} lobbyName={lobbyName}
      formatTitle={formatTitle} cubeSeries={cubeSeries} backLabel={backLabel} onBack={onBack} />
      : !game ? !loading && <>{navigation}{notice}<section className="forge-wait card-panel">
      {state.status === "available" && (!preview
        ? <><h2>Game interrupted</h2><p>{mode === "cube" ? "Return to the bracket to start a new game for this match." : "Return Home to reopen or rejoin the lobby. This game does not award points."}</p></>
        : <><h2>Start a Forge preview</h2><p>This is a separate, unranked game using your table’s decks. Only supported player decisions are offered; other choices can be handled by Forge AI.</p><button className="primary-button" disabled={submitting} onClick={() => void submit({ type: "start" })}>Start Forge</button></>)}
      {state.status === "closed" && <p role="status">{TABLE_CLOSED_MESSAGE}</p>}
      {state.status === "error" && <p role="alert">{state.message ?? "Forge could not start."}{mode === "cube" ? " Return to the bracket to try again." : mode === "commander" ? " Return Home to reopen or rejoin the lobby." : ""}</p>}
    </section></> : <>
      <div className={`forge-layout${duel ? " forge-duel" : ""}`}>
        <aside className="forge-side" aria-label="Game tools">
          {duel && renderRailSeat(ordered[0])}
          {!centerDecision && notice}
          {publicPlays.length > 0 && <section className="forge-public-plays" aria-label="Playable outside your hand">
            <h2>Playable outside your hand</h2>
            {publicPlays.map(({ card, key, choice }) => <button key={choice} type="button" className="secondary-button"
              onFocus={() => setFocus(card.name)} onMouseEnter={() => setFocus(card.name)}
              disabled={submitting} onClick={() => choose(choice)}>
              {playable(card.id).length > 1 ? game.labels?.[choice] || `${playLabel(choice)} ${card.name}` : `${playLabel(choice)} ${card.name}`}
              <small>{zoneNames[key]}</small>
            </button>)}
          </section>}
          <section ref={stackPanel} className="forge-stack" aria-label="Stack"><h2>Stack <span>{game.stack.length}</span></h2>{game.stack.length ? <ol aria-label="Resolution order">{game.stack.map((item, index) => {
            const target = targetForStack(item.id);
            const targetName = target && (item.source || label(game.labels?.[target] ?? item.description));
            return <li key={item.id} data-forge-entry={`stack:${item.id}`} onMouseEnter={() => { if (item.source) setFocus(item.source); }}
              onContextMenu={(event) => { if (item.source) openArtworkMenu(item.source, event); }}>
              {item.source && <ForgeStackArt name={item.source} />}
              <small className="forge-stack-position">{index === 0 ? "Resolves next" : `#${index + 1} in order`}</small>
              {target ? <button type="button" className="forge-target forge-stack-target" disabled={submitting}
                aria-label={`Target ${targetName}`} onFocus={() => { if (item.source) setFocus(item.source); }}
                onClick={() => choose(target)}><Crosshair size={15} aria-hidden="true" /> {targetName}</button>
                : item.source && <button className="forge-stack-source" type="button" onClick={() => { setFocus(item.source!); showInspector(); }}>{item.source}</button>}
              {label(item.description)}</li>;
          })}</ol> : <p>Empty</p>}</section>
          {game.handReveal && <section className="forge-combat-summary forge-hand-reveal" aria-label="Last hand reveal">
            <details key={game.handReveal.id} open>
              <summary>{name(game.handReveal.owner)}’s hand · Last reveal</summary>
              <ul>{game.handReveal.cards.map((card, index) => <li key={`${card}:${index}`}>
                <button type="button" className="secondary-button" onFocus={() => setFocus(card)} onMouseEnter={() => setFocus(card)}
                  onClick={() => { setFocus(card); showInspector(); }}>{card}</button>
              </li>)}</ul>
            </details>
          </section>}
          {game.voteReveal && <section className="forge-combat-summary forge-hand-reveal" aria-label="Last secret vote">
            <details key={game.voteReveal.id} open>
              <summary>{game.voteReveal.source} · Votes revealed</summary>
              <ul>{game.voteReveal.ballots.map((ballot, index) => <li key={`${index}:${ballot}`}>{label(ballot)}</li>)}</ul>
            </details>
          </section>}
          {combatSummary.length > 0 && <section className="forge-combat-summary" aria-label="Confirmed combat">
            <h2>Combat</h2>
            <ol>{combatSummary.map(({ id, attackerName, defenderName, result }) => <li key={id}>
              <strong>{attackerName}</strong> attacks {defenderName}
              {result && <small>{result}</small>}
            </li>)}</ol>
          </section>}
          {commanderHits.length > 0 && <section className="forge-combat-summary forge-commander-damage" aria-label="Commander damage">
            <h2>Commander damage</h2>
            <ul>{commanderHits.map(({ commanderId, owner, name: commander, defender, damage }) =>
              <li key={`${defender}:${commanderId}`}>
                <strong>{damage} / 21</strong> to {name(defender)}
                <small>{commander} · {name(owner)}’s commander</small>
              </li>)}</ul>
          </section>}
      {confirmConcede && game.choices.includes("concede") && <section className="forge-decision card-panel" aria-label="Confirm concession">
        <h2>{preview ? "Concede this preview?" : mode === "cube" ? "Concede this game?" : "Concede this match?"}</h2><p>{mode === "cube" ? "Your opponent gets one game win. The first player to two wins takes the match." : mode === "commander" ? "You will leave the game. Forge records the outcome when the game ends." : "Forge will register your loss. The normal table and league points are unaffected."}</p>
        <div><button className="secondary-button" onClick={() => setConfirmConcede(false)}>Keep playing</button>
          <button className="primary-button" disabled={submitting} onClick={() => { setConfirmConcede(false); choose("concede"); }}>Confirm concession</button></div>
      </section>}
      {interaction && game.seat === localId && !game.pending && !centerDecision && <section ref={decisionPanel} tabIndex={-1} className="forge-decision card-panel" aria-label="Active decision">
        <h2 id="forge-decision-instruction">{label(game.instruction ?? "")}</h2>
        {Boolean(game.selection?.length) && <ul aria-label="Current selection">{game.selection?.map((selection, i) => <li key={i}>{label(selection)}</li>)}</ul>}
        {inlineTargets.size > 0 && <p className="forge-target-hint">{choosingCombat
          ? <><CombatIcon size={16} aria-hidden="true" />{pickedSource
            ? `Choose a marked ${attacking ? "defender" : "attacker"} for ${pickedSource.name}. Press Esc or select it again to go back.`
            : `Select a marked ${attacking ? "attacker" : "blocker"}. If there is more than one option, choose who it ${attacking ? "attacks" : "blocks"} next.`}</>
          : game.type === "effect" ? <><Check size={16} aria-hidden="true" /> Select a marked card or player, or use the list.</>
          : <><Crosshair size={16} aria-hidden="true" /> Choose a marked target or use the list.</>}</p>}
        <ForgeChoices game={game} disabled={submitting} onChoose={choose} onInspect={setFocus} label={label} inlineTargets={inlineTargets} />
      </section>}
          <section className="forge-inspector" ref={inspector} aria-label="Card preview">
            {zone && openedCards && <div className="forge-zone-panel" id="forge-public-zone" role="region" aria-label={`${name(zone.seat)} ${zoneNames[zone.key]}`}>
              <header><h2>{name(zone.seat)} · {zoneNames[zone.key]} · {openedCards.length}</h2>
                <button type="button" className="secondary-button forge-zone-close" onClick={() => setZone(null)} aria-label="Close zone"><X size={17} aria-hidden="true" /></button></header>
              {zone.key === "command" && openedSeat?.commanders?.map((commander) => <p className="forge-command-tax" key={commander.id}>
                {commander.name} · Commander tax: <strong>+{commander.tax} mana</strong>
              </p>)}
              {openedCards.length ? <div className="forge-public-cards">{openedCards.map((card) => renderCard(card, "public"))}</div> : <p>No cards in this zone.</p>}
            </div>}
            <div className="forge-inspection">
              <h2>Card preview</h2>
              {focus ? <><strong>{previewName}</strong>
                {otherFace && <button type="button" className="secondary-button forge-face-preview"
                  onClick={() => setFlippedFor(previewFlipped ? null : focus)}>View {previewFlipped ? focus : otherFace}</button>}
                {previewImage && <img src={previewImage} alt={previewName} />}
                {previewText && (reminder?.text && !previewFlipped ? <p>{previewText}</p> : <details><summary>Rules text</summary><p>{previewText}</p></details>)}</>
                : <p>Hover, focus or select a card to inspect it.</p>}
            </div>
          </section>
          {(game.choices.includes("pass") || game.choices.includes("keep") || game.choices.includes("mulligan")) && <section className="forge-priority-box" aria-label="Priority controls">
            <h2>Decision</h2>
            <div className="forge-turn-actions">
              {game.choices.includes("keep") && <button className="primary-button" disabled={submitting} onClick={() => choose("keep")}>Keep hand</button>}
              {game.choices.includes("mulligan") && <button className="secondary-button" disabled={submitting} onClick={() => choose("mulligan")}>Mulligan</button>}
              {game.choices.includes("pass") && <button className="primary-button" aria-keyshortcuts="Space" disabled={submitting} onClick={() => choose("pass")}>Pass priority <kbd aria-hidden="true">Space</kbd></button>}
              {game.choices.includes("concede") && <button className="secondary-button" disabled={submitting} aria-expanded={confirmConcede} onClick={() => { setAutoPass(null); setConfirmConcede(!confirmConcede); }}>Concede…</button>}
            </div>
          </section>}
          {!opening && game.activeSeat && localId && <section className="forge-auto-pass" aria-label="Auto-pass priority">
            <h2>Auto-pass</h2>
            <div className="forge-auto-controls">{(Object.keys(autoPassModes) as AutoPassMode[]).map((option) =>
              <button key={option} type="button" className="secondary-button" aria-pressed={autoMode === option}
                disabled={autoMode !== option && (holdPriority || confirmConcede || mustChoose || (option === "mine" ? game.activeSeat === localId
                  : atEndStep || option === "action" && game.stack.length > 0))}
                title={autoPassModes[option].detail} aria-description={autoPassModes[option].detail}
                onClick={() => toggleAutoPass(option)}>{autoPassModes[option].label}</button>)}</div>
            {autoMode && <><p className="forge-auto-note" role="status">{autoPassModes[autoMode].detail}</p>
              <button type="button" className="secondary-button forge-stop-pass" onClick={() => setAutoPass(null)}>
                Stop auto-pass <kbd aria-hidden="true">Esc</kbd>
              </button></>}
          </section>}
          {duel && renderRailSeat(ordered[1])}
        </aside>
        <aside className="forge-phase-rail" aria-label="Turn timeline">
          <nav className="forge-match-tools" aria-label="Table navigation">
            <button type="button" className="secondary-button" aria-label={backLabel} title={backLabel} onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /></button>
            <a className="forge-jump-hand secondary-button" href="#forge-hand">Your hand</a>
            <FullscreenButton />
          </nav>
          <div className="forge-turn" data-decision={actionable ? "yours" : undefined} role="status" aria-atomic="true">
            <strong>{game.type === "startChoice" ? "Choose who starts" : opening ? "Opening hand" : `Turn ${game.turn} · ${phase}`}</strong>
            <span>{game.activeSeat ? game.activeSeat === localId ? "Your turn" : `${name(game.activeSeat)}’s turn` : "Before the first turn"}</span>
            <small>{game.pending ? "Resolving…" : game.seat === localId ? game.type === "openingHand" && game.instruction ? game.instruction : "Your decision" : `Waiting for ${name(game.seat)}`}</small>
            {cubeSeries && <small>Game {cubeSeries.game} of 3 · {players.map((p) => `${p.name} ${cubeSeries.wins?.[p.id] ?? 0}`).join(" – ")}</small>}
          </div>
          <ol className="forge-phases" aria-label="Turn phases">{phases.map(([step, key]) => <li key={key} className={key.startsWith("COMBAT") ? "forge-combat-step" : ""} aria-current={!opening && game.phase === key ? "step" : undefined}>{step}</li>)}</ol>
          {!opening && game.activeSeat && localId && <button type="button" className="secondary-button forge-hold-priority"
            aria-pressed={holdPriority} title="Stop auto-pass and decide each priority window manually"
            onClick={() => { setAutoPass(null); setHeldTable(holdPriority ? null : tableId); }}>
            <span>Hold priority</span><small aria-hidden="true">{holdPriority ? "On" : "Off"}</small>
          </button>}
        </aside>
        <div className={`forge-seats ${ordered.length > 2 ? "forge-pod" : ""}`} aria-label="Battlefields">{ordered.map((seat) => <section key={seat.id} data-forge-seat={seat.forgeId} className={`forge-seat ${seat.id === game.activeSeat ? "forge-active" : ""} ${seat.id === localId ? "forge-local" : ""}`} aria-label={`${name(seat.id)} battlefield`}>
          {renderSeatHeader(seat)}
          <div className="forge-seat-body">
            {renderZones(seat)}
            <div className="forge-field" tabIndex={0} aria-label={`${name(seat.id)} permanents`}>{renderField(seat)}{seat.battlefield.length === 0 && <small>No permanents</small>}</div>
            {(seat.monarch || seat.initiative || seat.dungeon) && <div className="forge-reminders" role="group" aria-label={`${name(seat.id)} reminders`}>
              {seat.monarch && <ForgeReminderCard name="The Monarch" icon={Crown} onPreview={previewReminder} />}
              {seat.initiative && <ForgeReminderCard name="The Initiative" icon={Compass} onPreview={previewReminder} />}
              {seat.dungeon && <ForgeReminderCard name={seat.dungeon.name} detail={seat.dungeon.room} icon={MapIcon} onPreview={previewReminder} />}
            </div>}
          </div>
        </section>)}</div>
        <section className="forge-hand" id="forge-hand" tabIndex={-1} aria-label="Your hand">
          <header><h2>Your hand <span>{game.hand.length}</span></h2>
            {priority && <small><Zap size={12} aria-hidden="true" /> Click a marked card to act · Hover or right-click to inspect</small>}
          </header>
          <div tabIndex={0} aria-label="Hand cards">{game.hand.map((card) => renderCard(card, "hand"))}</div>
        </section>
      </div>
      {trails.length > 0 && <svg className="forge-combat-trails" aria-hidden="true">{trails.map((trail) => <g key={trail.key} data-combat-trail={trail.kind}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) setTrails((current) => current.filter((entry) => entry.key !== trail.key));
        }}>
        <path d={trail.path} pathLength={1} />
        <circle cx={trail.x} cy={trail.y} r={13} />
      </g>)}</svg>}
      {stackEcho && <div key={stackEcho.id} className="forge-stack-echo" aria-hidden="true"
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) setStackEcho((current) => current?.id === stackEcho.id ? null : current);
        }}>
        <div>{stackEcho.source ? <ForgeStackArt name={stackEcho.source} /> : <Layers />}</div>
      </div>}
      {game.seat === localId && !game.pending && centerDecision && <ForgeDecisionDialog>
        {error && <p className="forge-decision-error" role="alert">{error}</p>}
        <section className="forge-decision" aria-label="Active decision">
          {ordering ? <ForgeTriggerOrder game={game} disabled={submitting} onChoose={choose} label={label} />
            : <><h2 id="forge-decision-instruction" tabIndex={-1}>{label(game.instruction ?? "Make a choice")}</h2>
                {Boolean(game.selection?.length) && <ul aria-label="Current selection">{game.selection?.map((entry, i) => <li key={i}>{label(entry)}</li>)}</ul>}
                <ForgeChoices game={game} disabled={submitting} onChoose={choose} onInspect={setFocus} label={label} inlineTargets={inlineTargets} /></>}
        </section>
      </ForgeDecisionDialog>}
      {actionable && !centerDecision && inlineTargets.size > 0 && (game.type === "target" || game.type === "effect") &&
        <div className="forge-board-decision-notice" role="status"><Crosshair size={16} aria-hidden="true" />
          {game.type === "target" ? "Choose a highlighted target" : "Choose a highlighted card or player"}
        </div>}
      {cardMenu && <ForgeCardActions key={cardMenu.id} anchor={cardMenu.source} name={cardMenu.name}
        options={playable(cardMenu.id).map((key) => ({ key, label: (game.labels?.[key] || playLabel(key)).replaceAll("CARDNAME", () => cardMenu.name) }))}
        onDismiss={dismissCardMenu} onClose={closeCardMenu} onChoose={(key) => { closeCardMenu(); choose(key); }} />}
      {hoverCard && !cardMenu && !centerDecision && <ForgeHoverPreview key={hoverCard.name} card={hoverCard} />}
      {artworkOverlay}
    </>}
  </main>;
}

function ForgeEntrance({ progress }: { progress: 24 | 64 | 100 }) {
  const ready = progress === 100;
  const stage = ready ? "Table ready" : progress === 64 ? "Preparing decks and opening hands" : "Connecting to the match";
  return <section className="forge-entrance" data-ready={ready} aria-hidden={ready || undefined}>
    <div className="forge-entrance-copy">
      <div className="forge-entrance-brand"><img src="/novatable-logo.svg" alt="" /> The Astral Table</div>
      <p className="forge-entrance-title">Take your<br /> seat<span>.</span></p>
      <div className="forge-entrance-status"><span aria-live={ready ? "off" : "polite"}>{stage}</span><strong aria-hidden="true">{progress}%</strong></div>
      <div className="forge-entrance-track" role="progressbar" aria-label="Match loading" aria-valuenow={progress} aria-valuetext={stage}>
        <span style={{ scale: `${progress / 100} 1` }} />
      </div>
    </div>
  </section>;
}

function ForgeSeatHeader({ seat, name, local, active, action, disabled }: { seat: Seat; name: string; local: boolean; active: boolean; action?: BoardAction; disabled?: boolean }) {
  const life = <>{seat.life} <small>life</small></>;
  const counters = Object.entries(seat.counters ?? {}).filter(([, count]) => count > 0);
  const manaTotal = Object.values(seat.mana ?? {}).reduce((total, amount) => total + amount, 0);
  return <header><div className="forge-seat-identity"><div className="forge-seat-title"><strong title={name}>{name}</strong>
    {(local || active) && <span className="forge-seat-tag">{local ? active ? "Your turn" : "You" : "Active"}</span>}
    {(local || manaTotal > 0) && <div className="mana-pool" role="group" aria-label="Mana pool">
      <small className="forge-mana-total">Mana <strong>{manaTotal}</strong></small>
      {(Object.keys(manaNames) as (keyof typeof manaNames)[]).map((color) => seat.mana?.[color] ? <span key={color} role="img" aria-label={`${seat.mana[color]} ${manaNames[color]} mana`} title={`${seat.mana[color]} ${manaNames[color]} mana`}><img src={`https://svgs.scryfall.io/card-symbols/${color}.svg`} alt="" /><b>{seat.mana[color]}</b></span> : null)}
    </div>}</div>
    <div className="forge-seat-meta"><small>{seat.handCount} in hand</small>
      {counters.length > 0 && <span role="group" aria-label={`${name} counters`} className="forge-seat-counters">
        {counters.map(([kind, count]) => <span key={kind}>{count} {kind}</span>)}
      </span>}
    </div></div>{action ? <button type="button" className="forge-target forge-life" disabled={disabled}
      aria-label={`${action.label}, ${seat.life} life`} onClick={action.run}><action.Icon size={15} aria-hidden="true" /> {life}</button>
      : <strong className="forge-life">{life}</strong>}</header>;
}

type ArtworkHandler = ReturnType<typeof useCardArtworkMenu>["openArtworkMenu"];

function ForgeCardActions({ anchor, name, options, onChoose, onClose, onDismiss }: {
  anchor: HTMLButtonElement; name: string; options: { key: string; label: string }[];
  onChoose: (key: string) => void; onClose: () => void; onDismiss: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    function place() {
      if (!menu) return;
      const gap = 10;
      const card = (anchor.querySelector(".forge-card-graphic") ?? anchor).getBoundingClientRect();
      const scroller = anchor.closest(".forge-field, .forge-hand > div, .forge-public-cards")?.getBoundingClientRect();
      if (!anchor.isConnected || (card.width > 0 && (card.bottom <= Math.max(0, scroller?.top ?? 0)
        || card.top >= Math.min(window.innerHeight, scroller?.bottom ?? window.innerHeight)
        || card.right <= Math.max(0, scroller?.left ?? 0) || card.left >= Math.min(window.innerWidth, scroller?.right ?? window.innerWidth)))) {
        onDismiss();
        return;
      }
      const { offsetWidth: width, offsetHeight: height } = menu;
      const showRight = card.right + width + gap * 2 <= window.innerWidth;
      const showLeft = card.left - width - gap * 2 >= 0;
      const x = showRight ? card.right + gap : showLeft ? card.left - width - gap : card.left;
      const y = showRight || showLeft ? card.top : card.bottom + gap + height <= window.innerHeight ? card.bottom + gap : card.top - height - gap;
      menu.style.left = `${Math.max(gap, Math.min(x, window.innerWidth - width - gap))}px`;
      menu.style.top = `${Math.max(gap, Math.min(y, window.innerHeight - height - gap))}px`;
    }
    function clickOutside(event: PointerEvent) {
      if (event.target instanceof Node && !anchor.contains(event.target) && !menu?.contains(event.target)) onDismiss();
    }
    place();
    menu.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", clickOutside);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", clickOutside);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, onDismiss]);
  return <div ref={ref} id="forge-card-actions" className="forge-card-actions" role="menu" aria-label={`Actions for ${name}`}
    onKeyDown={(event) => {
      if (event.key === "Tab") { event.preventDefault(); onClose(); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }}>
    <header><span className="kicker">Choose action</span><strong>{name}</strong></header>
    <div>{options.map(({ key, label }) => <button key={key} type="button" className="secondary-button" role="menuitem" tabIndex={-1}
      onClick={() => onChoose(key)}><Zap size={15} aria-hidden="true" />{label}</button>)}</div>
  </div>;
}

function ForgeMatchResult({ state, players, mode, lobbyName, formatTitle, cubeSeries, backLabel, onBack }: {
  state: Extract<PreviewState, { status: "finished" }>; players: GameSetupPlayer[]; mode: "preview" | "cube" | "commander";
  lobbyName: string; formatTitle: string; cubeSeries?: CubeSeries; backLabel: string; onBack: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  const localId = players.find((player) => player.local)?.id;
  const winner = players.find((player) => player.id === state.winner);
  const matchWinner = players.find((player) => player.id === cubeSeries?.winner);
  const won = state.winner && state.winner === localId;
  const outcome = !state.winner ? "draw" : won ? "win" : "loss";
  const seriesSettled = Boolean(cubeSeries?.winner || cubeSeries?.canContinue);
  const league = state.league;
  const summary = state.message ?? (league
    ? "reason" in league ? `No league points. ${league.reason}` : `+${league.points + (won ? league.winBonus : 0)} league points`
    : mode === "cube" ? matchWinner ? `${matchWinner.name} won the match.`
      : state.winner ? "Forge recorded this game. The match ends at two wins."
        : "No game win awarded. Return to the bracket to replay this game."
    : mode === "preview" ? "Forge confirmed the result. This preview does not award league points." : "Forge confirmed the result.");
  return <section className="forge-result-stage" data-outcome={outcome} aria-labelledby="forge-result-title">
    <div className="forge-result-tools"><FullscreenButton /></div>
    <div className="forge-result-card">
      <header className="forge-result-header">
        <p className="kicker">{formatTitle}</p>
        <p className="forge-result-event">{lobbyName}</p>
        <span className="forge-result-crest">{outcome === "win" ? <Trophy aria-hidden="true" /> : outcome === "loss" ? <Shield aria-hidden="true" /> : <Layers aria-hidden="true" />}</span>
        <span className="forge-result-outcome">{outcome === "win" ? "Victory" : outcome === "loss" ? "Defeat" : "Game complete"}</span>
        <h1 id="forge-result-title" ref={title} tabIndex={-1}>{state.winner ? `${winner?.name ?? "Player"} wins` : "Draw"}</h1>
      </header>
      <div className="forge-result-summary" role="status" aria-atomic="true">
        <p>{summary}</p>
        {cubeSeries && <>
          <div className="forge-result-score-label">{seriesSettled ? "Match score · Best of 3" : "Updating match score…"}</div>
          <ul className="forge-result-score" aria-label="Match score">{players.map((player) => <li key={player.id} data-winner={player.id === (cubeSeries.winner ?? state.winner) || undefined}>
            <span>{player.name}{player.local && <small>You</small>}</span>
            <strong>{seriesSettled ? cubeSeries.wins?.[player.id] ?? 0 : "—"}</strong>
          </li>)}</ul>
        </>}
        {state.leagueProgress && <div className="forge-result-league">
          <div className="forge-result-rank"><RankBadge rank={state.leagueProgress.rank} />
            <strong>{state.leagueProgress.points} total league points</strong></div>
          <p>{leagueRankDetail(state.leagueProgress.rank)}</p>
        </div>}
      </div>
      <footer><button type="button" className="primary-button" onClick={onBack}>{backLabel}<ArrowRight size={17} aria-hidden="true" /></button></footer>
    </div>
  </section>;
}

function ForgeReminderCard({ name, detail, icon: Icon, onPreview }: {
  name: string; detail?: string; icon: typeof Crown; onPreview: (name: string, open?: boolean) => void;
}) {
  const image = Object.hasOwn(reminders, name) ? reminders[name].image : undefined;
  const record = useCardRecord(image ? "" : name);
  return <button type="button" className="forge-reminder-card" aria-label={detail ? `${name} · ${detail}` : name}
    onMouseEnter={() => onPreview(name)} onFocus={() => onPreview(name)} onClick={() => onPreview(name, true)}>
    <span className="forge-reminder-art"><ForgeArt src={image?.replace("/large/", "/small/") ?? record?.imageUrl}><Icon size={23} aria-hidden="true" /></ForgeArt></span>
    <strong>{name}</strong>{detail && <small>{detail}</small>}
  </button>;
}

function ForgePile({ label, count, card, library, open, onOpen, onArtwork }: { label: string; count: number; card?: Card; library?: boolean; open?: boolean; onOpen?: () => void; onArtwork?: ArtworkHandler }) {
  const record = useCardRecord(card?.name && card.name !== "Face down" ? card.name : "");
  const src = library || card?.name === "Face down" ? "/magic-card-back.png" : record?.imageUrl;
  const content = <><span className="forge-pile-art"><ForgeArt src={src}>{card ? <span>{card.name}</span> : label === "Graveyard" ? <Archive size={17} /> : label === "Exile" ? <CircleSlash size={17} /> : <Shield size={17} />}</ForgeArt></span>
    <span className="forge-pile-label">{label} <strong>{count}</strong></span></>;
  return onOpen
    ? <button className="forge-pile" type="button" aria-label={`${label} ${count}`} aria-expanded={open} aria-controls={open ? "forge-public-zone" : undefined}
      onContextMenu={(event) => { if (card) onArtwork?.(card.name, event); }}
      onKeyDown={(event) => { if (card) onArtwork?.(card.name, event); }} onClick={onOpen} title={card?.name}>{content}</button>
    : <div className="forge-pile">{content}</div>;
}

function ForgeArt({ src, children }: { src?: string | null; children: ReactNode }) {
  const [loaded, setLoaded] = useState<string>();
  return <>{!src || loaded !== src ? children : null}
    {src && <img key={src} src={src} alt="" loading="lazy" data-ready={loaded === src} onLoad={() => setLoaded(src)} />}</>;
}

function ForgeHoverPreview({ card }: { card: HoverCard }) {
  const record = useCardRecord(card.name);
  return record?.imageUrl ? <img className="forge-hover-preview" aria-hidden="true" alt="" src={record.imageUrl}
    style={{ left: card.left, top: card.top, width: card.width }} /> : null;
}

function ForgeStackArt({ name }: { name: string }) {
  const record = useCardRecord(name === "Face down" ? "" : name);
  return <span className="forge-stack-art" aria-hidden="true"><ForgeArt src={record?.imageUrl}><Layers size={16} /></ForgeArt></span>;
}

function ForgeDecisionDialog({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    (dialog.querySelector<HTMLElement>("input[name=amount]") ?? dialog.querySelector<HTMLElement>("h2"))?.focus({ preventScroll: true });
  }, []);
  return <dialog ref={ref} className="forge-decision-dialog" aria-labelledby="forge-decision-instruction" onCancel={(event) => event.preventDefault()}>{children}</dialog>;
}

function ForgeTriggerOrder({ game, disabled, onChoose, label }: { game: Extract<PreviewState, { status: "playing" }>; disabled: boolean; onChoose: (choice: string) => void; label: (name: string) => string }) {
  const chosen = game.selection ?? [];
  const remaining = game.choices.filter((choice) => choice.startsWith("order:"));
  const text = (choice: string) => label(game.labels?.[choice] ?? choice);
  return <>
    <header><span className="kicker">Your decision</span><h2 id="forge-decision-instruction" tabIndex={-1}>Order simultaneous triggers</h2>
      <p>Pick what resolves first, then what resolves next. Unpicked triggers keep their default order.</p></header>
    <div className="forge-trigger-columns">
      <section><h3 aria-live="polite">{remaining.length ? `Pick #${chosen.length + 1} to resolve` : "All triggers ordered"}</h3>
        {remaining.map((choice) => <button key={choice} type="button" className="secondary-button" disabled={disabled} onClick={() => onChoose(choice)}>{text(choice)}</button>)}
      </section>
      <section><h3>Resolution order</h3><ol>
        {[...chosen.map(label), ...[...remaining].reverse().map(text)].map((item, i) =>
          <li key={i}>{item}{i >= chosen.length && <small>Default order</small>}</li>)}
      </ol></section>
    </div>
    <footer>
      {game.choices.includes("undoChoice") && <button type="button" className="secondary-button" disabled={disabled} onClick={() => onChoose("undoChoice")}>Undo last choice</button>}
      <button type="button" className="primary-button" disabled={disabled} onClick={() => onChoose("confirmOrder")}>{chosen.length ? "Confirm trigger order" : "Keep default order"}</button>
    </footer>
  </>;
}

function ForgeChoices({ game, disabled, onChoose, onInspect, label, inlineTargets }: { game: Extract<PreviewState, { status: "playing" }>; disabled: boolean; onChoose: (choice: string) => void; onInspect: (name: string) => void; label: (name: string) => string; inlineTargets: Set<string> }) {
  const [query, setQuery] = useState("");
  const isCardChoice = (choice: string) => game.type === "effect" && choice.startsWith("choose:") && !choice.startsWith("choose:p:");
  const candidates = game.choices.filter((choice) => isCardChoice(choice) && !inlineTargets.has(choice));
  const cardName = (choice: string) => game.labels?.[choice] ?? choice;
  const inspectName = (choice: string) => /^(choose:top:|choose:away:)/.test(choice) ? cardName(choice).replace(/^[^·]+ · /, "") : cardName(choice);
  const filtered = candidates.filter((choice) => inspectName(choice).toLowerCase().includes(query.trim().toLowerCase()));
  const renderChoice = (choice: string) => <button key={choice} type="button" className={choice.startsWith("confirm") || game.type === "startChoice" && cardName(choice) === "Play first" ? "primary-button" : "secondary-button"}
    disabled={disabled} onClick={() => onChoose(choice)}>{choice === "cancel" ? "Cancel cast" : label(cardName(choice))}</button>;
  return <>
    {game.amountMax !== undefined && <ForgeAmount key={game.prompt} max={game.amountMax} disabled={disabled} onChoose={onChoose} />}
    {candidates.length > 10 && <input className="forge-filter" type="search" aria-label="Filter cards" placeholder="Filter cards by name…" value={query} onChange={(event) => setQuery(event.target.value)} />}
    {candidates.length > 0 && <div aria-label="Eligible cards">
      {filtered.length === 0 && <p>No cards match.</p>}
      {filtered.map((choice) => <button key={choice} className="secondary-button" disabled={disabled}
        onFocus={() => onInspect(inspectName(choice))} onMouseEnter={() => onInspect(inspectName(choice))} onClick={() => onChoose(choice)}>{cardName(choice)}</button>)}
    </div>}
    {inlineTargets.size > 0 && <details className="forge-target-list"><summary>{game.type === "target" ? "Target list" : game.type === "effect" ? "Selection list" : "Combat choices"} ({inlineTargets.size})</summary>
      <div>{game.choices.filter((choice) => inlineTargets.has(choice)).map(renderChoice)}</div></details>}
    <div>{game.choices.filter((choice) => !inlineTargets.has(choice) && !isCardChoice(choice)).map(renderChoice)}</div>
  </>;
}

function ForgeAmount({ max, disabled, onChoose }: { max: number; disabled: boolean; onChoose: (choice: string) => void }) {
  const [invalid, setInvalid] = useState(false);
  return <form className="forge-amount" noValidate onSubmit={(event) => {
    event.preventDefault();
    if (disabled) return;
    const input = event.currentTarget.querySelector("input")!;
    const amount = input.valueAsNumber;
    if (!Number.isInteger(amount) || amount < 1 || amount > max) {
      setInvalid(true);
      input.focus();
      return;
    }
    setInvalid(false);
    onChoose(`amount:${amount}`);
  }}>
    <label>Amount (1–{max})<input name="amount" className="forge-filter" type="number" inputMode="numeric"
      aria-describedby={invalid ? "forge-decision-instruction forge-amount-error" : "forge-decision-instruction"}
      aria-invalid={invalid} min={1} max={max} step={1} defaultValue={1} autoFocus required disabled={disabled}
      onChange={() => { if (invalid) setInvalid(false); }} /></label>
    {invalid && <small id="forge-amount-error" role="alert">Enter a whole number from 1 to {max}.</small>}
    <button type="submit" className="primary-button" disabled={disabled}>Assign</button>
  </form>;
}

const playLabel = (choice: string) => choice.startsWith("land:") ? "Play land" : choice.startsWith("activate:") ? "Activate" : "Cast";

function ForgeCard({ card, battlefield, offset, choices, labels, expanded, disabled, onPlay, onOptions, onHover, onInspect, onArtwork, action, combatMarks = [] }: { card: Card; battlefield: boolean; offset?: number; choices: string[]; labels?: Record<string, string>; expanded: boolean; disabled: boolean; onPlay: (choice: string) => void; onOptions: (source: HTMLButtonElement) => void; onHover: (name: string, source?: HTMLElement) => void; onInspect: (name: string, open?: boolean) => void; onArtwork: ArtworkHandler; action?: BoardAction; combatMarks?: CombatMark[] }) {
  const record = useCardRecord(card.name === "Face down" ? "" : card.name);
  const src = card.name === "Face down" ? "/magic-card-back.png" : record?.imageUrl;
  const combatMark = combatMarks[0];
  const CombatMarkIcon = combatMark?.role === "blocking" ? Shield : combatMark?.role === "defending" ? Crosshair : Sword;
  const combatText = combatMarks.map(({ group, detail }) => `combat ${group}: ${detail}`).join("; ");
  const counters = Object.entries(card.counters ?? {});
  const counterText = counters.map(([type, count]) => `${count} ${type}`).join(", ");
  const chosenColors = card.chosenColors?.join(", ");
  const protection = card.protection?.join(", ");
  const onlyChoice = choices.length === 1 && !/^cast:\d+:\d+:\d+$/.test(choices[0]) ? choices[0] : undefined;
  const landLabel = onlyChoice?.startsWith("land:") ? labels?.[onlyChoice] : undefined;
  const primary = action?.label ?? (onlyChoice ? landLabel && landLabel !== "Play land" ? landLabel : `${playLabel(onlyChoice)} ${card.name}`
    : choices.length ? `Choose action for ${card.name}` : `Inspect ${card.name}`);
  const opensMenu = !action && !onlyChoice && choices.length > 0;
  return <article className={`forge-card ${card.tapped ? "forge-tapped" : ""}`} data-forge-entry={battlefield ? `field:${card.id}` : undefined}
    style={offset === undefined ? undefined : { marginInlineStart: offset }}>
    <button type="button" className={`forge-card-face${action ? " forge-target" : ""}${choices.length ? " forge-playable" : ""}`}
      disabled={disabled && (Boolean(action) || choices.length > 0)} title={onlyChoice ? labels?.[onlyChoice] : undefined}
      aria-haspopup={opensMenu ? "menu" : undefined} aria-expanded={opensMenu ? expanded : undefined}
      aria-controls={opensMenu && expanded ? "forge-card-actions" : undefined}
      aria-pressed={action?.selected} aria-label={`${primary}${card.tapped ? ", tapped" : ""}${card.prepared ? ", prepared" : ""}${card.power != null && card.toughness != null ? `, ${card.power}/${card.toughness}` : ""}${combatText ? `, ${combatText}` : ""}${counterText ? `, counters: ${counterText}` : ""}${chosenColors ? `, chosen colors: ${chosenColors}` : ""}${protection ? `, protection from ${protection}` : ""}`}
      onFocus={() => onInspect(card.name)} onMouseEnter={(event) => onHover(card.name, event.currentTarget)} onMouseLeave={() => onHover("")}
      onContextMenu={(event) => { onInspect(card.name, true); onArtwork(card.name, event); }}
      onKeyDown={(event) => {
        onArtwork(card.name, event);
        if (event.defaultPrevented) onInspect(card.name, true);
      }}
      onClick={(event) => {
        onHover("");
        if (action) action.run();
        else if (onlyChoice) onPlay(onlyChoice);
        else if (choices.length) { onInspect(card.name); onOptions(event.currentTarget); }
        else onInspect(card.name, true);
      }}>
      <span className="forge-card-graphic"><ForgeArt src={src}><span>{card.name}</span></ForgeArt></span>
      {action && <span className="forge-card-target-mark"><action.Icon size={16} aria-hidden="true" /></span>}
      {!action && choices.length > 0 && <span className="forge-card-ready-mark"><Zap size={11} aria-hidden="true" /></span>}
      {combatMark && <span className="forge-card-combat-mark" aria-hidden="true">
        <CombatMarkIcon size={13} />{combatMark.group}{combatMarks.length > 1 && `+${combatMarks.length - 1}`}
      </span>}
      {(card.prepared || chosenColors || protection || counters.length > 0 || card.power != null && card.toughness != null) && <span className="forge-card-stats" aria-hidden="true">
        {card.prepared && <span className="forge-card-prepared">Prepared</span>}
        {protection && <span className="forge-card-protection" title={`Protection from ${protection}`}><Shield size={11} /><span>{protection}</span></span>}
        {chosenColors && <span className="forge-card-colors" title={`Chosen colors: ${chosenColors}`}>{chosenColors}</span>}
        {counters.length > 0 && <span className="forge-card-counters" title={counterText}>
          <Layers size={11} />{counters.reduce((sum, [, count]) => sum + count, 0)}
        </span>}
        {card.power != null && card.toughness != null && <span className="forge-card-pt">{card.power}/{card.toughness}</span>}
      </span>}
    </button>
  </article>;
}
