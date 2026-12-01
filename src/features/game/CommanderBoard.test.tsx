import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GameSetupPlayer } from "../../domain/commander/types";
import { setPreferredCardPrinting } from "../../infrastructure/cardDatabase";
import { CommanderBoard } from "./CommanderBoard";

const players: GameSetupPlayer[] = ["You", "Mira", "Orin", "Nia"].map((name, index) => ({
  id: `p${index}`,
  name,
  avatar: name.slice(0, 2).toUpperCase(),
  commander: index === 0 ? "Atraxa, Praetors' Voice" : `Commander ${index}`,
  cards: [{ name: "Sol Ring", quantity: 1 }, { name: "Forest", quantity: 98 }],
  local: index === 0
}));

const battlefieldBounds = rect(100, 100, 1000, 500);
const handCardBounds = rect(180, 700, 120, 168);

function renderGame() {
  const result = render(<CommanderBoard players={players} startingLife={40} lobbyName="Commander Night" onLeave={() => undefined} />);
  drawCards(7);
  return result;
}

function drawCards(count: number) {
  fireEvent.click(screen.getByRole("button", { name: "Draw X" }));
  const prompt = screen.getByRole("dialog", { name: "Draw cards" });
  fireEvent.change(within(prompt).getByLabelText("Number of cards"), { target: { value: String(count) } });
  fireEvent.click(within(prompt).getByRole("button", { name: "Confirm" }));
}

describe("Commander board interactions", () => {
  it("renders four seats with visible side zones instead of compressed opponent footers", () => {
    render(<CommanderBoard players={players} startingLife={40} lobbyName="Commander Night" onLeave={() => undefined} />);
    expect(document.querySelectorAll(".opponent-board")).toHaveLength(3);
    expect(document.querySelector(".local-board")).toBeInTheDocument();
    document.querySelectorAll<HTMLElement>(".opponent-zones").forEach((zones) => {
      expect(zones).toHaveTextContent("Library");
      expect(zones).toHaveTextContent("Graveyard");
      expect(zones).toHaveTextContent("Exile");
    });
    expect(document.querySelector(".opponent-board > footer")).toBeNull();
    expect(document.querySelector(".hidden-hand")).toBeNull();
    expect(document.querySelectorAll(".opponent-hand-count")).toHaveLength(3);
    document.querySelectorAll<HTMLElement>(".opponent-battlefield").forEach((battlefield) => expect(battlefield.querySelector(".opponent-hand-count")).toBeInTheDocument());
    expect(document.querySelectorAll(".mana-pool")).toHaveLength(4);
    expect(document.querySelectorAll(".player-hud__name > div > .mana-pool")).toHaveLength(4);
    expect(document.querySelector(".player-hud.is-local .mana-g img")).toHaveAttribute("src", "https://svgs.scryfall.io/card-symbols/G.svg");
    fireEvent.click(screen.getByRole("button", { name: "Add G mana" }));
    expect(document.querySelector(".player-hud.is-local .mana-g b")).toHaveTextContent("1");
  });

  it("puts turn and match controls in one bar without a lobby banner", () => {
    const onLeave = vi.fn();
    render(<CommanderBoard players={players} startingLife={40} lobbyName="Commander Night" onLeave={onLeave} />);
    expect(screen.queryByText("Commander Night")).not.toBeInTheDocument();
    const controls = within(screen.getByLabelText("Table controls"));
    expect(controls.getByRole("button", { name: "Next phase" })).toBeEnabled();
    const navigation = within(controls.getByRole("navigation", { name: "Table navigation" }));
    expect(navigation.getByRole("button", { name: "Enter fullscreen" })).toBeEnabled();
    expect(screen.getAllByRole("region", { name: /battlefield$/ })).toHaveLength(4);
    fireEvent.click(navigation.getByRole("button", { name: "Leave game" }));
    expect(onLeave).toHaveBeenCalledOnce();
  });

  it("starts with an empty hand and lets the player draw the opening seven", () => {
    render(<CommanderBoard players={players} startingLife={40} lobbyName="Commander Night" onLeave={() => undefined} />);
    expect(document.querySelector(".local-hand > span")).toHaveTextContent("0");
    fireEvent.click(screen.getByRole("button", { name: "Draw opening hand" }));
    expect(document.querySelector(".local-hand > span")).toHaveTextContent("7");
    expect(screen.queryByRole("button", { name: "Draw opening hand" })).not.toBeInTheDocument();
  });

  it("queues a supported spell from hand and replaces Next phase with Pass priority until it resolves", () => {
    const seats = players.slice(0, 2).map((player, index) => ({ ...player, id: index ? "bot-cube" : player.id, commander: "", cards: [{ name: "Night's Whisper", quantity: 1 }, { name: "Swamp", quantity: 39 }] }));
    render(<CommanderBoard players={seats} startingLife={20} lobbyName="Cube duel" onLeave={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Draw opening hand" }));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Night's Whisper" }));
    expect(screen.getByLabelText("Resolution order")).toHaveTextContent("Automatic after priority");
    expect(screen.queryByRole("button", { name: "Next phase" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pass priority" }));
    expect(screen.queryByLabelText("Resolution order")).not.toBeInTheDocument();
    expect(document.querySelector(".player-hud.is-local .life-stepper strong")).toHaveTextContent("18");
    expect(screen.getByRole("button", { name: "Next phase" })).toBeEnabled();
  });

  it("lets every player advance phases but only the next player claim a turn from end", () => {
    const nextPlayerLocal = players.map((player, index) => ({ ...player, local: index === 1 }));
    render(<CommanderBoard players={nextPlayerLocal} startingLife={40} lobbyName="Commander Night" onLeave={() => undefined} />);
    for (let index = 0; index < 10; index++) fireEvent.click(screen.getByRole("button", { name: "Next phase" }));
    const claim = screen.getByRole("button", { name: "Start your turn" });
    expect(claim).toBeEnabled();
    fireEvent.click(claim);
    expect(document.querySelector(".turn-status strong")).toHaveTextContent("Mira");
    expect(document.querySelector(".turn-status i")).toHaveTextContent("untap");
  });

  it("lets a real player advance into and out of development-player turns", () => {
    const devPlayers = players.map((player, index) => ({ ...player, id: index ? `bot-${index}` : "p0", local: index === 0 }));
    render(<CommanderBoard players={devPlayers} startingLife={40} lobbyName="Dev Commander Night" onLeave={() => undefined} />);
    for (let index = 0; index < 10; index++) fireEvent.click(screen.getByRole("button", { name: "Next phase" }));
    const advance = screen.getByRole("button", { name: "Next phase" });
    expect(advance).toBeEnabled();
    fireEvent.click(advance);
    expect(document.querySelector(".turn-status strong")).toHaveTextContent("Mira");
    for (let index = 0; index < 11; index++) fireEvent.click(screen.getByRole("button", { name: "Next phase" }));
    expect(document.querySelector(".turn-status strong")).toHaveTextContent("Orin");
  });

  it("suppresses empty-table context menus and visually stacks attachments under their target", () => {
    renderGame();
    expect(fireEvent.contextMenu(document.querySelector(".commander-table")!)).toBe(false);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Sol Ring" }));
    fireEvent.doubleClick(screen.getAllByRole("button", { name: "Forest" })[0]);
    let solRing = screen.getByRole("button", { name: "Sol Ring" });
    fireEvent.contextMenu(solRing, { clientX: 500, clientY: 300 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Attach to…" }));
    const prompt = screen.getByRole("dialog", { name: "Attach card" });
    fireEvent.change(within(prompt).getByLabelText("Attach to"), { target: { value: "p0-card-1" } });
    fireEvent.click(within(prompt).getByRole("button", { name: "Confirm" }));
    solRing = screen.getByRole("button", { name: "Sol Ring" });
    const forest = screen.getAllByRole("button", { name: "Forest" }).find((card) => card.closest(".battlefield-drop"))!;
    expect(solRing).toHaveClass("is-attached");
    expect(Number.parseFloat(solRing.style.left)).toBeGreaterThan(Number.parseFloat(forest.style.left));
    expect(Number.parseFloat(solRing.style.top)).toBeGreaterThan(Number.parseFloat(forest.style.top));
    expect(Number(solRing.style.zIndex)).toBeLessThan(Number(forest.style.zIndex));
  });

  it("resizes a permanent from the board it is currently controlled on", () => {
    renderGame();
    fireEvent.doubleClick(screen.getByRole("button", { name: "Sol Ring" }));
    let solRing = document.querySelector<HTMLElement>('.battlefield-drop [aria-label="Sol Ring"]')!;

    fireEvent.contextMenu(solRing, { clientX: 500, clientY: 300 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Give control to…" }));
    let prompt = screen.getByRole("dialog", { name: "Give control" });
    fireEvent.change(within(prompt).getByLabelText("New controller"), { target: { value: "p1" } });
    fireEvent.click(within(prompt).getByRole("button", { name: "Confirm" }));
    solRing = document.querySelector<HTMLElement>('.opponent-battlefield [aria-label="Sol Ring"]')!;
    expect(solRing).not.toHaveClass("is-compact");

    fireEvent.contextMenu(solRing, { clientX: 500, clientY: 300 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Give control to…" }));
    prompt = screen.getByRole("dialog", { name: "Give control" });
    fireEvent.change(within(prompt).getByLabelText("New controller"), { target: { value: "p0" } });
    fireEvent.click(within(prompt).getByRole("button", { name: "Confirm" }));
    expect(document.querySelector('.battlefield-drop [aria-label="Sol Ring"]')).not.toHaveClass("is-compact");
  });

  it("drags from hand, freely repositions, taps, previews and moves through the context menu", () => {
    renderGame();
    const battlefield = document.querySelector<HTMLElement>(".battlefield-drop")!;
    battlefield.getBoundingClientRect = vi.fn(() => battlefieldBounds);
    document.elementFromPoint = vi.fn(() => battlefield);

    let solRing = screen.getByRole("button", { name: "Sol Ring" });
    solRing.getBoundingClientRect = vi.fn(() => handCardBounds);
    solRing.setPointerCapture = vi.fn();
    fireEvent.pointerDown(solRing, { button: 0, pointerId: 1, clientX: 240, clientY: 784 });
    fireEvent.pointerMove(solRing, { pointerId: 1, clientX: 700, clientY: 350 });
    fireEvent.pointerUp(solRing, { pointerId: 1, clientX: 700, clientY: 350 });

    solRing = screen.getByRole("button", { name: "Sol Ring" });
    expect(solRing).toHaveClass("is-free");
    expect(solRing).toHaveStyle({ left: "60%", top: "50%" });

    solRing.getBoundingClientRect = vi.fn(() => rect(640, 266, 120, 168));
    solRing.setPointerCapture = vi.fn();
    fireEvent.pointerDown(solRing, { button: 0, pointerId: 2, clientX: 700, clientY: 350 });
    fireEvent.pointerMove(solRing, { pointerId: 2, clientX: 300, clientY: 220 });
    fireEvent.pointerUp(solRing, { pointerId: 2, clientX: 300, clientY: 220 });
    solRing = screen.getByRole("button", { name: "Sol Ring" });
    expect(solRing).toHaveStyle({ left: "20%", top: "24%" });

    fireEvent.doubleClick(solRing);
    solRing = screen.getByRole("button", { name: "Sol Ring, tapped" });
    expect(solRing.querySelector(".commander-card")).toHaveClass("is-tapped");
    fireEvent.doubleClick(solRing);
    expect(screen.getByRole("button", { name: "Sol Ring" }).querySelector(".commander-card")).not.toHaveClass("is-tapped");

    fireEvent.mouseEnter(solRing);
    const preview = document.querySelector<HTMLElement>(".card-preview-panel")!;
    expect(within(preview).getAllByText("Sol Ring")).toHaveLength(2);

    fireEvent.contextMenu(solRing, { clientX: 500, clientY: 300 });
    const menu = screen.getByRole("menu");
    expect(Number.parseFloat(menu.style.top) + Number.parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(window.innerHeight - 8);
    fireEvent.click(within(menu).getByRole("button", { name: "Graveyard / Sacrifice" }));
    expect(document.querySelector('[data-drop-zone="graveyard"] strong')).toHaveTextContent("1");
    expect(document.querySelector(".battlefield-drop [data-card-id]")).toBeNull();
  });

  it.each([0, 2])("selects multiple permanents with mouse button %s and moves or acts on them together", async (button) => {
    renderGame();
    fireEvent.doubleClick(screen.getByRole("button", { name: "Sol Ring" }));
    fireEvent.doubleClick(screen.getAllByRole("button", { name: "Forest" })[0]);
    const battlefield = document.querySelector<HTMLElement>(".battlefield-drop")!;
    const screenRoot = document.querySelector<HTMLElement>(".commander-screen")!;
    battlefield.getBoundingClientRect = vi.fn(() => battlefieldBounds); screenRoot.setPointerCapture = vi.fn();
    let solRing = battlefield.querySelector<HTMLElement>('[aria-label="Sol Ring"]')!;
    let forest = battlefield.querySelector<HTMLElement>('[aria-label="Forest"]')!;
    solRing.getBoundingClientRect = vi.fn(() => rect(460, 250, 120, 168));
    forest.getBoundingClientRect = vi.fn(() => rect(500, 250, 120, 168));

    fireEvent.pointerDown(battlefield, { button, pointerId: 31, clientX: 430, clientY: 220 });
    fireEvent.pointerMove(battlefield, { button, pointerId: 31, clientX: 650, clientY: 460 });
    fireEvent.pointerUp(battlefield, { button, pointerId: 31, clientX: 650, clientY: 460 });
    expect(solRing).toHaveClass("is-selected"); expect(forest).toHaveClass("is-selected");

    solRing.setPointerCapture = vi.fn(); document.elementFromPoint = vi.fn(() => battlefield);
    fireEvent.pointerDown(solRing, { button: 0, pointerId: 32, clientX: 520, clientY: 334 });
    fireEvent.pointerMove(solRing, { pointerId: 32, clientX: 620, clientY: 334 });
    fireEvent.pointerUp(solRing, { pointerId: 32, clientX: 620, clientY: 334 });
    solRing = battlefield.querySelector<HTMLElement>('[aria-label="Sol Ring"]')!;
    forest = battlefield.querySelector<HTMLElement>('[aria-label="Forest"]')!;
    expect(solRing).toHaveStyle({ left: "52%" }); expect(forest).toHaveStyle({ left: "56%" });

    await new Promise((resolve) => setTimeout(resolve, 190));
    fireEvent.contextMenu(solRing, { clientX: 500, clientY: 300 });
    const menu = screen.getByRole("menu"); expect(menu).toHaveTextContent("2 cards selected");
    fireEvent.click(within(menu).getByRole("button", { name: "Tap selected" }));
    expect(battlefield.querySelector('[aria-label="Sol Ring, tapped"]')).toBeInTheDocument();
    expect(battlefield.querySelector('[aria-label="Forest, tapped"]')).toBeInTheDocument();
  });

  it("shows and flips the official back face of a double-faced card", async () => {
    setPreferredCardPrinting("Sink into Stupor", { name: "Sink into Stupor", nameLower: "sink into stupor", manaCost: "{1}{U}{U}", typeLine: "Instant", oracleText: "", power: null, toughness: null, imageUrl: "front.jpg", otherFaceName: "Soporific Springs", otherFaceImageUrl: "back.jpg", printingId: "mh3-241", setCode: "MH3", setName: "Modern Horizons 3", collectorNumber: "241", releasedAt: "2024-06-14", artist: "Tony Foti" });
    const doubleFacedPlayers = players.map((player, index) => index ? player : { ...player, cards: [{ name: "Sink into Stupor", quantity: 1 }, { name: "Forest", quantity: 98 }] });
    render(<CommanderBoard players={doubleFacedPlayers} startingLife={40} lobbyName="Commander Night" onLeave={() => undefined} />);
    drawCards(1);
    const card = await screen.findByRole("button", { name: "Sink into Stupor" });
    expect(await screen.findByAltText("Sink into Stupor")).toHaveAttribute("src", "front.jpg");
    fireEvent.contextMenu(card, { clientX: 500, clientY: 300 });
    fireEvent.click(await within(screen.getByRole("menu")).findByRole("button", { name: "Show back face · Soporific Springs" }));
    (await screen.findAllByAltText("Soporific Springs")).forEach((image) => expect(image).toHaveAttribute("src", "back.jpg"));
    setPreferredCardPrinting("Sink into Stupor", null);
  });

  it("drags the commander to the battlefield and back to the command zone", () => {
    renderGame();
    const battlefield = document.querySelector<HTMLElement>(".battlefield-drop")!;
    const commandZone = document.querySelector<HTMLElement>(".commander-zone")!;
    battlefield.getBoundingClientRect = vi.fn(() => battlefieldBounds);
    document.elementFromPoint = vi.fn(() => battlefield);

    let commander = screen.getByRole("button", { name: "Atraxa, Praetors' Voice" });
    commander.getBoundingClientRect = vi.fn(() => rect(20, 300, 80, 112));
    commander.setPointerCapture = vi.fn();
    fireEvent.pointerDown(commander, { button: 0, pointerId: 3, clientX: 60, clientY: 356 });
    fireEvent.pointerMove(commander, { pointerId: 3, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(commander, { pointerId: 3, clientX: 500, clientY: 300 });
    expect(battlefield.querySelector('[data-card-id="p0-commander"]')).toBeInTheDocument();

    commander = screen.getByRole("button", { name: "Atraxa, Praetors' Voice" });
    commander.getBoundingClientRect = vi.fn(() => rect(440, 244, 120, 168));
    commander.setPointerCapture = vi.fn();
    document.elementFromPoint = vi.fn(() => commandZone);
    fireEvent.pointerDown(commander, { button: 0, pointerId: 4, clientX: 500, clientY: 328 });
    fireEvent.pointerMove(commander, { pointerId: 4, clientX: 60, clientY: 356 });
    fireEvent.pointerUp(commander, { pointerId: 4, clientX: 60, clientY: 356 });
    expect(commandZone.querySelector('[data-card-id="p0-commander"]')).toBeInTheDocument();
    expect(commandZone).toHaveTextContent("Tax 0");
  });

  it("draws and clears a right-drag arrow from a card to a player", () => {
    renderGame();
    const screenRoot = document.querySelector<HTMLElement>(".commander-screen")!;
    const solRing = screen.getByRole("button", { name: "Sol Ring" });
    const mira = screen.getByText("Mira").closest<HTMLElement>(".player-hud")!;
    screenRoot.setPointerCapture = vi.fn();
    solRing.getBoundingClientRect = vi.fn(() => rect(100, 600, 120, 168));
    mira.getBoundingClientRect = vi.fn(() => rect(700, 80, 360, 45));
    document.elementFromPoint = vi.fn(() => mira);

    fireEvent.pointerDown(solRing, { button: 2, pointerId: 9, clientX: 160, clientY: 684 });
    fireEvent.pointerMove(solRing, { button: 2, pointerId: 9, clientX: 880, clientY: 102 });
    fireEvent.pointerUp(solRing, { button: 2, pointerId: 9, clientX: 880, clientY: 102 });
    expect(document.querySelectorAll(".table-arrow:not(.is-draft)")).toHaveLength(1);

    fireEvent.contextMenu(document.querySelector(".table-arrow-hit")!);
    expect(document.querySelector(".table-arrow")).toBeNull();
  });

  it("allows life changes only from the local player's HUD", () => {
    renderGame();
    const localHud = document.querySelector<HTMLElement>(".player-hud.is-local")!;
    const opponentHud = screen.getByText("Mira").closest<HTMLElement>(".player-hud")!;
    expect(within(localHud).getByRole("button", { name: "Lose one life" })).toBeInTheDocument();
    expect(within(localHud).getByRole("button", { name: "Gain one life" })).toBeInTheDocument();
    expect(within(opponentHud).queryByRole("button", { name: /life/i })).toBeNull();
  });

  it("opens zone actions and drags a graveyard card back to hand", () => {
    renderGame();
    const solRing = screen.getByRole("button", { name: "Sol Ring" });
    fireEvent.contextMenu(solRing, { clientX: 500, clientY: 300 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Graveyard / Sacrifice" }));

    const library = document.querySelector<HTMLElement>('[data-drop-zone="library"]')!;
    fireEvent.contextMenu(library, { clientX: 200, clientY: 300 });
    const libraryMenu = screen.getByRole("menu", { name: "Library actions" });
    expect(within(libraryMenu).getByRole("button", { name: "Draw X" })).toBeInTheDocument();
    expect(within(libraryMenu).getByRole("button", { name: /Shuffle library/ })).toBeInTheDocument();
    fireEvent.pointerDown(document.body);

    fireEvent.click(document.querySelector<HTMLElement>('[data-drop-zone="graveyard"]')!);
    const viewer = screen.getByRole("dialog", { name: "Graveyard cards" });
    const graveyardCard = within(viewer).getByRole("button", { name: "Sol Ring" });
    const hand = document.querySelector<HTMLElement>('[data-drop-zone="hand"]')!;
    graveyardCard.getBoundingClientRect = vi.fn(() => handCardBounds);
    graveyardCard.setPointerCapture = vi.fn();
    document.elementFromPoint = vi.fn(() => hand);
    fireEvent.pointerDown(graveyardCard, { button: 0, pointerId: 12, clientX: 240, clientY: 784 });
    fireEvent.pointerMove(graveyardCard, { pointerId: 12, clientX: 800, clientY: 900 });
    fireEvent.pointerUp(graveyardCard, { pointerId: 12, clientX: 800, clientY: 900 });

    expect(within(viewer).queryByRole("button", { name: "Sol Ring" })).toBeNull();
    expect(within(hand).getByRole("button", { name: "Sol Ring" })).toBeInTheDocument();
  });

  it("reveals and directly drags the top card across library, graveyard and exile", () => {
    render(<CommanderBoard players={players} startingLife={40} lobbyName="Commander Night" onLeave={() => undefined} />);
    const library = document.querySelector<HTMLElement>('[data-drop-zone="library"]')!;
    const battlefield = document.querySelector<HTMLElement>('[data-drop-zone="battlefield"]')!;
    battlefield.getBoundingClientRect = vi.fn(() => battlefieldBounds);

    fireEvent.contextMenu(library, { clientX: 200, clientY: 300 });
    fireEvent.click(within(screen.getByRole("menu", { name: "Library actions" })).getByRole("button", { name: "Reveal top card" }));
    expect(library).toHaveTextContent("Sol Ring");

    library.getBoundingClientRect = vi.fn(() => rect(20, 300, 80, 112));
    library.setPointerCapture = vi.fn();
    document.elementFromPoint = vi.fn(() => battlefield);
    fireEvent.pointerDown(library, { button: 0, pointerId: 20, clientX: 60, clientY: 356 });
    fireEvent.pointerMove(library, { pointerId: 20, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(library, { pointerId: 20, clientX: 500, clientY: 300 });

    const solRing = within(battlefield).getByRole("button", { name: "Sol Ring" });
    fireEvent.contextMenu(solRing, { clientX: 500, clientY: 300 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Graveyard / Sacrifice" }));

    const graveyard = document.querySelector<HTMLElement>('[data-drop-zone="graveyard"]')!;
    const exile = document.querySelector<HTMLElement>('[data-drop-zone="exile"]')!;
    graveyard.getBoundingClientRect = vi.fn(() => rect(20, 420, 80, 112));
    graveyard.setPointerCapture = vi.fn();
    document.elementFromPoint = vi.fn(() => exile);
    fireEvent.pointerDown(graveyard, { button: 0, pointerId: 21, clientX: 60, clientY: 476 });
    fireEvent.pointerMove(graveyard, { pointerId: 21, clientX: 140, clientY: 476 });
    fireEvent.pointerUp(graveyard, { pointerId: 21, clientX: 140, clientY: 476 });
    expect(exile).toHaveTextContent("Sol Ring");

    const hand = document.querySelector<HTMLElement>('[data-drop-zone="hand"]')!;
    exile.getBoundingClientRect = vi.fn(() => rect(120, 420, 80, 112));
    exile.setPointerCapture = vi.fn();
    document.elementFromPoint = vi.fn(() => hand);
    fireEvent.pointerDown(exile, { button: 0, pointerId: 22, clientX: 160, clientY: 476 });
    fireEvent.pointerMove(exile, { pointerId: 22, clientX: 500, clientY: 700 });
    fireEvent.pointerUp(exile, { pointerId: 22, clientX: 500, clientY: 700 });
    expect(within(hand).getByRole("button", { name: "Sol Ring" })).toBeInTheDocument();
  });

  it("keeps scry views fixed when a shown card leaves the library", () => {
    render(<CommanderBoard players={players} startingLife={40} lobbyName="Commander Night" onLeave={() => undefined} />);
    fireEvent.click(screen.getByText("Table tools"));
    fireEvent.click(screen.getByRole("button", { name: "Look / Scry X" }));
    const prompt = screen.getByRole("dialog", { name: "Look at top cards" });
    fireEvent.change(within(prompt).getByLabelText("Number of cards"), { target: { value: "3" } });
    fireEvent.click(within(prompt).getByRole("button", { name: "Confirm" }));

    const viewer = screen.getByRole("dialog", { name: "Library cards" });
    expect(within(viewer).getAllByRole("button", { name: /Sol Ring|Forest/ })).toHaveLength(3);
    fireEvent.contextMenu(within(viewer).getByRole("button", { name: "Sol Ring" }), { clientX: 500, clientY: 300 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Graveyard / Sacrifice" }));
    expect(within(viewer).getAllByRole("button", { name: "Forest" })).toHaveLength(2);
  });

  it("moves cards through the stack and exposes the extended tabletop actions", () => {
    renderGame();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Sol Ring" }), { clientX: 500, clientY: 300 });
    let menu = screen.getByRole("menu");
    expect(within(menu).getByRole("button", { name: "Clone / create copy" })).toBeInTheDocument();
    expect(within(menu).getByRole("button", { name: "Set annotation" })).toBeInTheDocument();
    expect(within(menu).getByRole("button", { name: "Set named counter…" })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("button", { name: "Move to stack" }));

    const stack = document.querySelector<HTMLElement>('[data-drop-zone="stack"]')!;
    const card = within(stack).getByRole("button", { name: "Sol Ring" });
    fireEvent.contextMenu(card, { clientX: 500, clientY: 300 });
    menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("button", { name: "Turn face down" }));
    expect(within(stack).getByAltText("Face-down card")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "attackers" })).toBeDisabled();
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole("button", { name: /^Pass priority/ }));
    fireEvent.click(screen.getByRole("button", { name: "attackers" }));
    expect(document.querySelector(".turn-status i")).toHaveTextContent("attackers");
  });

  it("uses in-game dialogs and allows annotations and named counters to be removed", () => {
    renderGame();
    let card = screen.getByRole("button", { name: "Sol Ring" });
    fireEvent.contextMenu(card, { clientX: 500, clientY: 300 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Set annotation" }));
    let dialog = screen.getByRole("dialog", { name: "Card annotation" });
    fireEvent.change(within(dialog).getByLabelText("Annotation"), { target: { value: "Mana rock for combo turn" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(screen.getAllByText(/Mana rock for combo turn/)).toHaveLength(2);

    card = screen.getByRole("button", { name: "Sol Ring" });
    fireEvent.contextMenu(card, { clientX: 500, clientY: 300 });
    fireEvent.click(within(screen.getByRole("menu")).getByRole("button", { name: "Set named counter…" }));
    dialog = screen.getByRole("dialog", { name: "Set named counter" });
    fireEvent.change(within(dialog).getByLabelText("Counter name"), { target: { value: "charge" } });
    fireEvent.change(within(dialog).getByLabelText("Amount"), { target: { value: "3" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));

    card = screen.getByRole("button", { name: "Sol Ring" });
    fireEvent.contextMenu(card, { clientX: 500, clientY: 300 });
    const menu = screen.getByRole("menu");
    expect(within(menu).getByText("charge")).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("button", { name: "Remove" }));
    expect(within(menu).queryByText("charge")).toBeNull();
  });

  it("sends table chat through the synchronized action log", () => {
    renderGame();
    fireEvent.change(screen.getByLabelText("Game chat message"), { target: { value: "Pass priority" } });
    fireEvent.click(screen.getByRole("button", { name: "Send game message" }));
    expect(document.querySelector(".game-log")).toHaveTextContent("You: Pass priority");
  });
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}
