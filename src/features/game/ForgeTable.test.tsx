import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { cardRecordFromScryfall, setPreferredCardPrinting } from "../../infrastructure/cardDatabase";
import { remoteApi } from "../../infrastructure/remoteApi";
import { TableClosedError } from "../../../shared/table-idle.mjs";
import { ForgeTable } from "./ForgeTable";

it("moves public reminder cards to the new holder and keeps each dungeon on its own board", async () => {
  const players = [{ id: "pilot", name: "Tara", local: true, commander: "", avatar: "T", cards: [] },
    { id: "rival", name: "Robin", local: false, commander: "", avatar: "R", cards: [] }];
  const seats = players.map(({ id }) => ({ id, life: 20, handCount: 0, libraryCount: 30, battlefield: [], graveyard: [], exile: [], command: [] }));
  const base = { status: "playing", type: "priority", prompt: 8, seat: "pilot", activeSeat: "pilot",
    phase: "MAIN1", turn: 3, hand: [], stack: [], choices: ["pass"], pending: false };
  const dungeon = { name: "Undercity", room: "Secret Entrance" };
  const held = { monarch: true, initiative: true };
  vi.mocked(remoteApi).mockResolvedValue({ ...base, players: [{ ...seats[0], ...held, dungeon }, seats[1]] });
  render(<ForgeTable gameId="designations" lobbyName="Duel" players={players} mode="cube" onBack={() => {}} />);
  const ownBoard = within(await screen.findByRole("region", { name: "Tara battlefield" }));
  const rivalBoard = within(screen.getByRole("region", { name: "Robin battlefield" }));
  expect(ownBoard.getByRole("button", { name: "Undercity · Secret Entrance" })).toBeVisible();
  fireEvent.focus(ownBoard.getByRole("button", { name: "The Monarch" }));
  const preview = within(screen.getByRole("region", { name: "Card preview" }));
  expect(preview.getByText(/draw trigger at the start of their end step/)).toBeVisible();
  expect(preview.getByRole("img", { name: "The Monarch" })).toBeInTheDocument();
  vi.mocked(remoteApi).mockResolvedValue({ ...base, prompt: 9, players: [ { ...seats[0], dungeon }, { ...seats[1], ...held } ] });
  fireEvent.click(screen.getByRole("button", { name: "Pass priority" }));
  fireEvent.click(await rivalBoard.findByRole("button", { name: "The Initiative" }));
  expect(ownBoard.queryByRole("button", { name: "The Monarch" })).not.toBeInTheDocument();
  expect(ownBoard.getByRole("button", { name: "Undercity · Secret Entrance" })).toBeVisible();
  expect(rivalBoard.getByRole("button", { name: "The Monarch" })).toBeVisible();
  expect(preview.getByText(/start of your upkeep/)).toBeVisible();
  fireEvent.click(preview.getByRole("button", { name: "View Undercity" }));
  expect(preview.getByRole("img", { name: "Undercity" })).toBeInTheDocument();
});

it("keeps simultaneous trigger choices and their resolution order in a centered dialog", async () => {
  const players = [{ id: "pilot", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const stack = [{ id: 20, description: "Older spell", source: "Opt" }];
  const state = { status: "playing", type: "effect", prompt: 91, seat: "pilot", activeSeat: "pilot",
    phase: "MAIN1", turn: 1, players: [], hand: [], stack, pending: false,
    choices: ["order:0", "order:1", "confirmOrder"], labels: { "order:0": "Draw a card", "order:1": "Create a token" } };
  vi.mocked(remoteApi).mockResolvedValue(state);
  render(<ForgeTable gameId="center-triggers" players={players} mode="cube" lobbyName="Duel" onBack={() => {}} />);
  const dialog = await screen.findByRole("dialog", { name: "Order simultaneous triggers" });
  expect(within(dialog).getByRole("heading", { name: "Pick #1 to resolve" })).toBeVisible();
  expect(within(dialog).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Create a tokenDefault order", "Draw a cardDefault order",
  ]);
  vi.mocked(remoteApi).mockResolvedValue({ ...state, prompt: 92, choices: ["order:1", "confirmOrder", "undoChoice"], selection: ["Draw a card"] });
  fireEvent.click(within(dialog).getByRole("button", { name: "Draw a card" }));
  await within(dialog).findByRole("heading", { name: "Pick #2 to resolve" });
  expect(within(dialog).getAllByRole("listitem")[0]).toHaveTextContent(/^Draw a card$/);
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm trigger order" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/center-triggers/forge", { method: "POST",
    body: JSON.stringify({ type: "decision", prompt: 92, action: "confirmOrder" }) });
});

it("offers an exiled prepared spell and keeps opponent-controlled equipment beneath its host", async () => {
  const players = ["me", "rival"].map((id) => ({ id, name: id, local: id === "me", commander: "", avatar: id, cards: [] }));
  const card = (id: number, name: string) => ({ id, name, tapped: false });
  const zones = { life: 20, handCount: 0, libraryCount: 30, graveyard: [], exile: [], command: [] };
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "priority", prompt: 1, seat: "me", activeSeat: "me",
    phase: "MAIN1", turn: 1, hand: [], stack: [], choices: ["cast:2:1", "pass"], pending: false,
    players: [{ ...zones, id: "me", battlefield: [{ ...card(1, "Goblin Glasswright"), prepared: true }], exile: [card(2, "Craft with Pride")] },
      { ...zones, id: "rival", battlefield: [{ ...card(3, "Bonesplitter"), attachedTo: 1 }] }],
  });
  render(<ForgeTable gameId="prepared" players={players} mode="cube" lobbyName="Duel" onBack={() => {}} />);
  const plays = await screen.findByRole("region", { name: "Playable outside your hand" });
  expect(screen.getByRole("group", { name: "Mana pool" })).toHaveTextContent("Mana 0");
  const attached = within(screen.getByRole("group", { name: "Goblin Glasswright and attachments" }));
  expect(attached.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
    "Inspect Bonesplitter", "Inspect Goblin Glasswright, prepared",
  ]);
  expect(within(screen.getByRole("region", { name: "rival battlefield" })).queryByRole("button", { name: "Inspect Bonesplitter" })).not.toBeInTheDocument();
  fireEvent.click(within(plays).getByRole("button", { name: /Cast Craft with Pride/ }));
  expect(remoteApi).toHaveBeenCalledWith("/games/prepared/forge", { method: "POST",
    body: JSON.stringify({ type: "decision", prompt: 1, action: "cast:2:1" }) });
});

it("names an Emerge sacrifice before committing even when the regular cost is unavailable", async () => {
  const players = [{ id: "me", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const emerge = "cast:1:2:5";
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "priority", prompt: 1, seat: "me", activeSeat: "me", phase: "MAIN1", turn: 1,
    players: [], hand: [{ id: 1, name: "Crabomination", tapped: false }], stack: [], choices: ["pass", emerge],
    labels: { [emerge]: "Cast via emerge · Sacrifice Mind Stone" }, pending: false });
  render(<ForgeTable gameId="emerge" players={players} mode="cube" lobbyName="Duel" onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Choose action for Crabomination" }));
  expect(vi.mocked(remoteApi).mock.calls.some(([path, init]) => path === "/games/emerge/forge" && init?.method === "POST")).toBe(false);
  fireEvent.click(screen.getByRole("menuitem", { name: "Cast via emerge · Sacrifice Mind Stone" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/emerge/forge", { method: "POST",
    body: JSON.stringify({ type: "decision", prompt: 1, action: emerge }) });
});

it("changes a visible card's artwork without making a game move or exposing face-down cards", async () => {
  const players = [{ id: "me", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const regular = { id: "stock", name: "Infernal Grasp", type_line: "Instant", set: "mid", set_name: "Innistrad: Midnight Hunt", image_uris: { large: "https://cards.example/stock.jpg" } };
  const variant = { ...regular, id: "alternate", border_color: "borderless", set: "alt", set_name: "Alternate Printing", image_uris: { large: "https://cards.example/alternate.jpg" } };
  const artSeries = { ...regular, id: "signed", layout: "art_series", set_name: "Art Series" };
  const request = vi.fn(async () => new Response(JSON.stringify({ data: [regular, variant, artSeries], has_more: false })));
  vi.stubGlobal("fetch", request);
  setPreferredCardPrinting(regular.name, { ...cardRecordFromScryfall(regular), printingId: "stock", setCode: "MID", setName: regular.set_name,
    collectorNumber: "107", releasedAt: "2021-09-24", artist: "Test" });
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "priority", prompt: 1, seat: "me", activeSeat: "me", phase: "MAIN1", turn: 1,
    players: [], hand: [{ id: 1, name: regular.name, tapped: false }, { id: 2, name: "Face down", tapped: false }], stack: [], choices: ["cast:1:0", "pass"], pending: false });
  try {
    render(<ForgeTable gameId="artwork" players={players} mode="cube" lobbyName="Duel" onBack={() => {}} />);
    fireEvent.contextMenu(await screen.findByRole("button", { name: "Inspect Face down" }));
    expect(screen.queryByRole("menuitem", { name: "Change artwork…" })).not.toBeInTheDocument();
    const card = screen.getByRole("button", { name: "Cast Infernal Grasp" });
    fireEvent.keyDown(card, { shiftKey: true, key: "F10" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Change artwork…" }));
    const picker = within(screen.getByRole("dialog", { name: "Choose artwork for Infernal Grasp" }));
    fireEvent.click(await picker.findByRole("button", { name: /Alternate Printing/ }));
    await waitFor(() => expect(card.querySelector("img")).toHaveAttribute("src", variant.image_uris.large));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(card).toHaveFocus();
    expect(vi.mocked(remoteApi).mock.calls.some(([path, init]) => path === "/games/artwork/forge" && init?.method === "POST")).toBe(false);
    expect(request).toHaveBeenCalledOnce();
  } finally {
    setPreferredCardPrinting(regular.name, null);
    vi.unstubAllGlobals();
  }
});

it("reports Forge startup milestones and hands control to the game when ready", async () => {
  const players = [{ id: "me", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  let resolveFirst!: (state: unknown) => void;
  const first = new Promise((resolve) => { resolveFirst = resolve; });
  vi.mocked(remoteApi).mockReturnValueOnce(first).mockResolvedValue({ status: "starting" });
  render(<ForgeTable gameId="loading" players={players} mode="cube" lobbyName="Duel" onBack={() => {}} />);
  const progress = screen.getByRole("progressbar", { name: "Match loading" });
  expect(progress).toHaveAttribute("aria-valuenow", "24");
  expect(screen.getByRole("button", { name: "Back to bracket" })).toBeEnabled();
  resolveFirst({ status: "starting" });
  await waitFor(() => expect(progress).toHaveAttribute("aria-valuenow", "64"));
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "priority", prompt: 1, seat: "me", activeSeat: "me",
    phase: "MAIN1", turn: 1, players: [], hand: [], stack: [], choices: ["pass"], pending: false });
  expect(await screen.findByRole("button", { name: /pass priority/i })).toBeEnabled();
  expect(progress).toHaveAttribute("aria-valuenow", "100");
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
});

it("marks one new permanent and stack entry per update, never the existing cards", async () => {
  const players = [{ id: "me", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const forest = { id: 1, name: "Forest", tapped: false };
  const seat = { id: "me", life: 40, handCount: 0, libraryCount: 88, battlefield: [forest], graveyard: [], exile: [], command: [] };
  const snapshot = { status: "playing", type: "priority", prompt: 1, seat: "me", activeSeat: "me", phase: "MAIN1", turn: 1,
    players: [seat], hand: [], stack: [{ id: 50, description: "Existing ability" }], choices: ["pass"], pending: false };
  vi.mocked(remoteApi).mockResolvedValue(snapshot);
  const { container } = render(<ForgeTable gameId="arrivals" players={players} lobbyName="Duel" onBack={() => {}} />);
  await screen.findByRole("button", { name: "Inspect Forest" });
  const marked = () => [...container.querySelectorAll("[data-forge-arrival]")].map((node) => node.getAttribute("data-forge-entry")).sort();
  expect(marked()).toEqual([]);

  const updated = { ...snapshot, prompt: 2, players: [{ ...seat, battlefield: [forest,
    { id: 2, name: "Sol Ring", tapped: false }, { id: 3, name: "Plains", tapped: false }
  ] }], stack: [{ id: 51, description: "New spell" }, { id: 52, description: "New ability" }, ...snapshot.stack] };
  vi.mocked(remoteApi).mockResolvedValue(updated);
  await waitFor(() => expect(marked()).toEqual(["field:2", "stack:51"]));

  // An unrelated tap delivers another snapshot, but should not restart either effect.
  container.querySelectorAll("[data-forge-arrival]").forEach((node) => node.removeAttribute("data-forge-arrival"));
  vi.mocked(remoteApi).mockResolvedValue({ ...updated, prompt: 3, players: [{ ...updated.players[0],
    battlefield: [{ ...forest, tapped: true }, ...updated.players[0].battlefield.slice(1)] }] });
  await screen.findByRole("button", { name: "Inspect Forest, tapped" });
  expect(marked()).toEqual([]);
});

it("shows a terminal notice when the server closes an idle Forge session", async () => {
  const players = [{ id: "me", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const onBack = vi.fn();
  vi.mocked(remoteApi).mockRejectedValue(new TableClosedError());
  render(<ForgeTable gameId="idle" players={players} lobbyName="Commander Night" mode="commander" onBack={onBack} />);
  expect(await screen.findByText(/close after 5 minutes/i)).toHaveAttribute("role", "status");
  expect(screen.queryByRole("button", { name: "Start Forge" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Back to home" }));
  expect(onBack).toHaveBeenCalledOnce();
});

it("shows the public secret-vote reveal only after the acting player locks their ballot", async () => {
  const players = [{ id: "local-seat", name: "Tara", local: true, commander: "", avatar: "T", cards: [] },
    { id: "opponent-seat", name: "Robin", local: false, commander: "", avatar: "R", cards: [] }];
  const voting = { status: "playing", type: "effect", prompt: 81, seat: "local-seat", activeSeat: "opponent-seat",
    phase: "MAIN1", turn: 4, players: [], hand: [], stack: [], pending: false, choices: ["vote:0", "vote:1"],
    labels: { "vote:0": "Truth", "vote:1": "Consequences" }, instruction: "Secret vote · Truth or Consequences", selection: [] };
  vi.mocked(remoteApi).mockImplementation(async (_path, init) => (init?.method === "POST"
    ? { ...voting, type: "priority", prompt: 82, choices: ["pass"], voteReveal: { id: 81, source: "Truth or Consequences",
      ballots: ["local-seat voted for Truth", "opponent-seat voted for Consequences"] } }
    : voting) as never);
  render(<ForgeTable gameId="secret-council" players={players} lobbyName="Duel" onBack={() => {}} />);
  expect(screen.queryByRole("region", { name: "Last secret vote" })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Truth" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/secret-council/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 81, action: "vote:0" }) });
  const reveal = within(await screen.findByRole("region", { name: "Last secret vote" }));
  expect(reveal.getByText("Tara voted for Truth")).toBeVisible();
  expect(reveal.getByText("Robin voted for Consequences")).toBeVisible();
});

it("reads the league receipt and shows only the signed-in player's points", async () => {
  const players = [{ id: "winner", name: "Ruth", local: true, commander: "", avatar: "R", cards: [] }];
  vi.mocked(remoteApi).mockResolvedValue({ status: "finished", winner: "winner", league: { points: 10, winBonus: 20 },
    leagueProgress: { points: 90, rank: { tier: "Bronze", remainingGames: 0, nextTier: "Silver", pointsToNext: 10 } } });
  render(<ForgeTable gameId="ranked-pod" players={players} lobbyName="Pod" mode="commander" leagueEligible onBack={() => {}} />);
  expect(screen.getByText("Forge Commander · League")).toBeVisible();
  expect(await screen.findByText("+30 league points")).toBeVisible();
  const receipt = within(screen.getByRole("status"));
  expect(receipt.getByText("Bronze")).toBeVisible();
  expect(receipt.getByText("90 total league points")).toBeVisible();
  expect(receipt.getByText("10 points to Silver.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Start Forge" })).not.toBeInTheDocument();
});

it("previews the other face without playing it and names the actual land action", async () => {
  const front = "Sink into Stupor", back = "Soporific Springs";
  const fixture = { name: `${front} // ${back}`, card_faces: [
    { name: front, oracle_text: "Return a spell.", image_uris: { large: "https://cards.example/sink.jpg" } },
    { name: back, oracle_text: "You may pay 3 life.", image_uris: { large: "https://cards.example/springs.jpg" } }
  ] };
  for (const name of [front, back]) setPreferredCardPrinting(name, { ...cardRecordFromScryfall(fixture, name),
    printingId: "modal-test", setCode: "MH3", setName: "Modern Horizons 3", collectorNumber: "241", releasedAt: "2024-06-14", artist: "Test" });
  try {
    const players = [{ id: "me", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
    vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "priority", prompt: 71, seat: "me", activeSeat: "me",
      phase: "MAIN1", turn: 1, players: [], hand: [{ id: 3, name: front, tapped: false }], stack: [], pending: false,
      choices: ["land:3", "pass"], labels: { "land:3": `Play land (${back})` } });
    render(<ForgeTable gameId="modal-land" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
    const card = await screen.findByRole("button", { name: `Play land (${back})` });
    await waitFor(() => expect(card.querySelector("img")).toHaveAttribute("data-ready", "false"));
    const image = card.querySelector("img")!;
    fireEvent.error(image);
    expect(within(card).getByText(front)).toBeVisible();
    fireEvent.load(image);
    expect(image).toHaveAttribute("data-ready", "true");
    expect(within(card).queryByText(front)).not.toBeInTheDocument();
    fireEvent.contextMenu(card);
    const preview = within(screen.getByRole("region", { name: "Card preview" }));
    const flip = await preview.findByRole("button", { name: `View ${back}` });
    flip.focus();
    fireEvent.click(flip);
    expect(preview.getByRole("img", { name: back })).toHaveAttribute("src", "https://cards.example/springs.jpg");
    expect(await preview.findByText("You may pay 3 life.")).toBeInTheDocument();
    expect(preview.getByRole("button", { name: `View ${front}` })).toHaveFocus();
    expect(vi.mocked(remoteApi).mock.calls.some(([path, init]) => path === "/games/modal-land/forge" && init?.method === "POST")).toBe(false);
    fireEvent.click(card);
    expect(remoteApi).toHaveBeenCalledWith("/games/modal-land/forge", { method: "POST",
      body: JSON.stringify({ type: "decision", prompt: 71, action: "land:3" }) });
  } finally {
    setPreferredCardPrinting(front, null);
    setPreferredCardPrinting(back, null);
  }
});

it("shows placement progress and no winner bonus to the other seated player", async () => {
  const players = [{ id: "other", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  vi.mocked(remoteApi).mockResolvedValue({ status: "finished", winner: "winner", league: { points: 10, winBonus: 20 },
    leagueProgress: { points: 20, rank: { tier: "Unranked", remainingGames: 1, nextTier: null, pointsToNext: null } } });
  render(<ForgeTable gameId="placement" players={players} lobbyName="Pod" mode="commander" leagueEligible onBack={() => {}} />);
  expect(await screen.findByText("+10 league points")).toBeVisible();
  expect(screen.queryByText("+30 league points")).not.toBeInTheDocument();
  expect(screen.getByText("1 more verified game to qualify.")).toBeVisible();
});

it("shows the game outcome, verified series score and next action together", async () => {
  const players = ["pilot", "rival"].map((id) => ({ id, name: id === "pilot" ? "Tara" : "Robin",
    local: id === "pilot", commander: "", avatar: id, cards: [] }));
  const goBack = vi.fn();
  vi.mocked(remoteApi).mockResolvedValue({ status: "finished", winner: "rival" });
  render(<ForgeTable gameId="cube-result-card" players={players} mode="cube" lobbyName="Cube Night · Game 2 of 3" onBack={goBack}
    cubeSeries={{ game: 2, wins: { pilot: 1, rival: 1 }, canContinue: true }} />);
  const heading = await screen.findByRole("heading", { name: "Robin wins" });
  const result = within(screen.getByRole("region", { name: "Robin wins" }));
  expect(heading).toHaveFocus();
  expect(result.getByText("Defeat")).toBeVisible();
  const scores = within(result.getByRole("list", { name: "Match score" })).getAllByRole("listitem");
  expect(scores[0]).toHaveTextContent("TaraYou1");
  expect(scores[1]).toHaveTextContent("Robin1");
  fireEvent.click(result.getByRole("button", { name: "Continue match" }));
  expect(goBack).toHaveBeenCalledOnce();
});

it("opens public zones beside four battlefields and keeps hand, phase and stack separate", async () => {
  const players = ["me", "north", "east", "west"].map((id) => ({ id, name: id, local: id === "me", commander: "", avatar: "P", cards: [] }));
  const card = (id: number, name: string, tapped = false) => ({ id, name, tapped });
  const seats = players.map(({ id }, index) => ({
    id, life: 40, handCount: 7, libraryCount: 87, battlefield: [card(10 + index, "Island", true),
      ...(id === "west" ? [{ ...card(50, "Painter's Servant"), chosenColors: ["blue"], protection: ["red"] }] : [])],
    graveyard: id === "west" ? [card(22, "Lightning Bolt")] : [], exile: [], command: [card(30 + index, "Atraxa")],
    commanders: [{ id: 30 + index, name: "Atraxa", tax: id === "west" ? 2 : 0 }],
    commanderDamage: id === "me" ? [{ commanderId: 33, owner: "west", name: "Atraxa", damage: 7 }] : []
  }));
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "priority", prompt: 9, seat: "me", activeSeat: "north",
    phase: "COMBAT_DECLARE_BLOCKERS", turn: 3, players: seats, hand: [card(3, "Sol Ring")], stack: [{ id: 10, source: "Lunarch Veteran", description: "You gain 1 life" }], choices: ["pass"] });
  const { container } = render(<ForgeTable gameId="layout" players={players} lobbyName="Pod" mode="commander" onBack={() => {}} />);
  await screen.findByText("Turn 3 · Declare blockers");
  expect(screen.queryByRole("heading", { name: "Pod" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Back to home" })).toBeEnabled();
  expect(screen.getByRole("main")).toHaveAttribute("data-turn-side", "opponent");
  expect(within(screen.getByRole("complementary", { name: "Turn timeline" })).getByRole("status")).toHaveAttribute("data-decision", "yours");
  expect(container.querySelector(".forge-phases [aria-current='step']")).toHaveTextContent("Declare blockers");
  expect(screen.getAllByRole("region", { name: / battlefield$/ })).toHaveLength(4);
  const west = screen.getByRole("region", { name: "west battlefield" });
  expect(within(west).getByText("Library")).toBeInTheDocument();
  expect(within(west).getByRole("button", { name: "Inspect Island, tapped" })).toBeInTheDocument();
  const protectedCard = within(west).getByRole("button", { name: "Inspect Painter's Servant, chosen colors: blue, protection from red" });
  expect(protectedCard).toHaveTextContent("blue");
  expect(within(protectedCard).getByText("red")).toBeVisible();
  const graveyard = within(west).getByRole("button", { name: "Graveyard 1" });
  fireEvent.click(graveyard);
  expect(graveyard).toHaveAttribute("aria-expanded", "true");
  const zone = within(screen.getByRole("complementary", { name: "Game tools" })).getByRole("region", { name: "west Graveyard" });
  expect(within(zone).getByRole("button", { name: "Inspect Lightning Bolt" })).toBeInTheDocument();
  expect(screen.getByText("Resolves next")).toBeVisible();
  expect(screen.getByText("Lunarch Veteran")).toBeVisible();
  expect(within(screen.getByRole("region", { name: "Your hand" })).getByRole("button", { name: "Inspect Sol Ring" })).toBeInTheDocument();
  fireEvent.click(within(zone).getByRole("button", { name: "Close zone" }));
  expect(graveyard).toHaveAttribute("aria-expanded", "false");
  const damage = within(screen.getByRole("region", { name: "Commander damage" }));
  expect(damage.getByText("7 / 21")).toBeVisible();
  expect(damage.getByText("Atraxa · west’s commander")).toBeVisible();
  expect(damage.getByRole("listitem")).toHaveTextContent("to me");
  fireEvent.click(within(west).getByRole("button", { name: "Command 1" }));
  expect(within(screen.getByRole("region", { name: "west Command" })).getByText("+2 mana")).toBeVisible();
});

it("removes the Cube lobby banner once playing and keeps navigation in the timeline", async () => {
  const onBack = vi.fn();
  const players = [{ id: "me", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "priority", prompt: 1, seat: "me", activeSeat: "me",
    phase: "MAIN1", turn: 1, players: [], hand: [], stack: [], choices: ["pass"], pending: false });
  render(<ForgeTable gameId="cube-nav" players={players} lobbyName="Vintage Cube Night" mode="cube" onBack={onBack} />);
  const timeline = within(await screen.findByRole("complementary", { name: "Turn timeline" }));
  expect(screen.queryByRole("heading", { name: "Vintage Cube Night" })).not.toBeInTheDocument();
  expect(screen.queryByText("Vintage Cube · Forge")).not.toBeInTheDocument();
  const navigation = within(timeline.getByRole("navigation", { name: "Table navigation" }));
  expect(navigation.getByRole("button", { name: "Enter fullscreen" })).toBeEnabled();
  fireEvent.click(navigation.getByRole("button", { name: "Back to bracket" }));
  expect(onBack).toHaveBeenCalledOnce();
});

it("submits the acting seat's commander-zone decision to Forge", async () => {
  const players = [{ id: "local-seat", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const state = { status: "playing", type: "effect", prompt: 25, seat: "local-seat", phase: "MAIN1", turn: 3,
    players: [], hand: [], stack: [], pending: false, choices: ["confirmCommandZone", "declineCommandZone"],
    labels: { confirmCommandZone: "Move to command zone", declineCommandZone: "Leave in graveyard" },
    instruction: "Move Isamaru to the command zone?" };
  vi.mocked(remoteApi).mockResolvedValue(state);
  render(<ForgeTable gameId="commander-move" players={players} lobbyName="Pod" mode="commander" onBack={() => {}} />);
  expect(await screen.findByRole("button", { name: "Move to command zone" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Leave in graveyard" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/commander-move/forge", { method: "POST",
    body: JSON.stringify({ type: "decision", prompt: 25, action: "declineCommandZone" }) });
});

it.each([
  { prompt: 33, action: "color:U", source: "Painter's Servant", label: "blue", title: "Choose a color" },
  { prompt: 34, action: "protection:5", source: "Giver of Runes", label: "Protection from colorless", title: "Choose protection" }
])("lets the deciding seat choose for $source without offering a priority pass", async ({ prompt, action, source, label, title }) => {
  const players = [{ id: "me", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "effect", prompt, seat: "me", activeSeat: "opponent",
    phase: "MAIN1", turn: 2, players: [], hand: [], stack: [], pending: false, choices: [action],
    labels: { [action]: label }, instruction: `${title} · ${source}` });
  render(<ForgeTable gameId="color" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  const decision = within(await screen.findByRole("region", { name: "Active decision" }));
  expect(decision.getByRole("heading")).toHaveTextContent(source);
  expect(screen.queryByRole("button", { name: "Pass priority" })).not.toBeInTheDocument();
  fireEvent.click(decision.getByRole("button", { name: label }));
  expect(remoteApi).toHaveBeenCalledWith("/games/color/forge", { method: "POST",
    body: JSON.stringify({ type: "decision", prompt, action }) });
});

it("uses Space only for an available priority pass, never while editing", async () => {
  const players = [{ id: "me", name: "Lele", local: true, commander: "", avatar: "L", cards: [] }];
  const state = { status: "playing", type: "priority", prompt: 12, seat: "me", phase: "MAIN1", turn: 1,
    players: [], hand: [], stack: [], pending: false, choices: ["pass"] };
  vi.mocked(remoteApi).mockResolvedValue(state);
  render(<><input aria-label="Sample text" /><ForgeTable gameId="priority" players={players} lobbyName="Pod" onBack={() => {}} /></>);
  expect(await screen.findByRole("button", { name: "Pass priority" })).toHaveAttribute("aria-keyshortcuts", "Space");
  fireEvent.keyDown(screen.getByRole("textbox"), { code: "Space", key: " " });
  expect(vi.mocked(remoteApi).mock.calls.some(([path, init]) => path === "/games/priority/forge" && init?.method === "POST")).toBe(false);
  fireEvent.keyDown(document.body, { code: "Space", key: " " });
  expect(remoteApi).toHaveBeenCalledWith("/games/priority/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 12, action: "pass" }) });
});

it("shows the revealed hand separately from the discard choices", async () => {
  const players = ["Tara", "Robin"].map((name, index) => ({ id: name, name, local: index === 0, commander: "", avatar: name[0], cards: [] }));
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "effect", prompt: 39, seat: "Tara", activeSeat: "Tara",
    phase: "MAIN1", turn: 1, players: [], hand: [], stack: [], pending: false, choices: ["choose:18"],
    labels: { "choose:18": "Memnite" }, instruction: "Choose cards to discard", handReveal: { id: 9, owner: "Robin", cards: ["Memnite", "Swamp"] } });
  render(<ForgeTable gameId="reveal" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  const reveal = within(await screen.findByRole("region", { name: "Last hand reveal" }));
  expect(reveal.getByText("Robin’s hand · Last reveal")).toBeVisible();
  fireEvent.click(reveal.getByRole("button", { name: "Swamp" }));
  expect(within(screen.getByRole("region", { name: "Card preview" })).getByText("Swamp")).toBeVisible();
  const decision = within(screen.getByRole("region", { name: "Active decision" }));
  expect(decision.queryByRole("button", { name: "Swamp" })).not.toBeInTheDocument();
  fireEvent.click(decision.getByRole("button", { name: "Memnite" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/reveal/forge", { method: "POST",
    body: JSON.stringify({ type: "decision", prompt: 39, action: "choose:18" }) });
});

it("shows the original target of a spell copy and lets the player keep it", async () => {
  const players = ["Tara", "Robin"].map((name, index) => ({ id: index ? "seat-rival" : "seat-local", name,
    local: index === 0, commander: "", avatar: name[0], cards: [] }));
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "target", prompt: 43, seat: "seat-local", activeSeat: "seat-local",
    phase: "MAIN1", turn: 3, players: [], hand: [], pending: false,
    stack: [{ id: 1, source: "Brain Freeze", description: "Brain Freeze targets seat-rival." }],
    choices: ["target:p:1", "keepTargets"], labels: { "target:p:1": "seat-local", keepTargets: "Keep original target" },
    instruction: "Choose a new target for the copy of Brain Freeze", selection: ["Original target: seat-rival"] });
  render(<ForgeTable gameId="copy" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  const decision = within(await screen.findByRole("region", { name: "Active decision" }));
  expect(decision.getByText("Original target: Robin")).toBeVisible();
  expect(decision.getByRole("button", { name: "Tara" })).toBeEnabled();
  fireEvent.click(decision.getByRole("button", { name: "Keep original target" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/copy/forge", { method: "POST",
    body: JSON.stringify({ type: "decision", prompt: 43, action: "keepTargets" }) });
});

it("shows cast buttons in public zones only for the actions Forge offers", async () => {
  const players = ["local-seat", "remote-seat"].map((id, index) => ({
    id, name: index ? "Robin" : "Tara", local: index === 0, commander: "", avatar: "T", cards: []
  }));
  const card = (id: number, name: string) => ({ id, name, tapped: false });
  const seats = players.map(({ id, local }) => ({ id, life: 20, handCount: 3, libraryCount: 29, battlefield: [], command: [],
    graveyard: local ? [card(40, "Faithless Looting"), card(41, "Lightning Bolt")] : [card(42, "Faithless Looting")],
    exile: local ? [card(43, "Bonecrusher Giant"), card(44, "Face down")] : [] }));
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "priority", prompt: 11, seat: "local-seat", activeSeat: "local-seat",
    phase: "MAIN1", turn: 5, players: seats, hand: [], stack: [], pending: false, choices: ["cast:40:2", "cast:43:1", "pass"] });
  render(<ForgeTable gameId="public-cast" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  const opposing = await screen.findByRole("region", { name: "Robin battlefield" });
  fireEvent.click(within(opposing).getByRole("button", { name: "Graveyard 1" }));
  expect(within(screen.getByRole("region", { name: "Robin Graveyard" })).queryByRole("button", { name: "Cast Faithless Looting" })).not.toBeInTheDocument();
  const local = within(screen.getByRole("region", { name: "Tara battlefield" }));
  fireEvent.click(local.getByRole("button", { name: "Graveyard 2" }));
  const graveyard = within(screen.getByRole("region", { name: "Tara Graveyard" }));
  expect(graveyard.getByRole("button", { name: "Cast Faithless Looting" })).toBeEnabled();
  expect(graveyard.queryByRole("button", { name: "Cast Lightning Bolt" })).not.toBeInTheDocument();
  fireEvent.click(local.getByRole("button", { name: "Exile 2" }));
  const exile = within(screen.getByRole("region", { name: "Tara Exile" }));
  expect(exile.queryByRole("button", { name: "Cast Face down" })).not.toBeInTheDocument();
  fireEvent.click(exile.getByRole("button", { name: "Cast Bonecrusher Giant" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/public-cast/forge", { method: "POST",
    body: JSON.stringify({ type: "decision", prompt: 11, action: "cast:43:1" }) });
});

it("offers play or draw before opening hands and submits Forge's exact starting decision", async () => {
  const players = [{ id: "local-seat", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const state = { status: "playing", type: "startChoice", prompt: 1, seat: "local-seat", phase: "OPENING_HAND",
    turn: 0, players: [], hand: [], stack: [], pending: false, choices: ["startPlay", "startDraw"],
    labels: { startPlay: "Play first", startDraw: "Draw first" }, instruction: "You won the coin toss." };
  vi.mocked(remoteApi).mockResolvedValue(state);
  render(<ForgeTable gameId="start-choice" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  expect(await screen.findByText("Choose who starts")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Auto-pass priority" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Draw first" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/start-choice/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 1, action: "startDraw" }) });
});

it.each([
  ["Until end step", { phase: "END_OF_TURN" }, "Pass priority"],
  ["Before my turn", { activeSeat: "local-seat", turn: 3 }, "Pass priority"],
  ["Action / End step", { stack: [{ id: 8, description: "Lightning Bolt" }] }, "Pass priority"],
  ["Until end step", { type: "effect", instruction: "Choose a creature", choices: ["confirmSelection"] }, "confirmSelection"],
])("auto-pass: %s sends one pass and stops at the next boundary", async (mode, boundary, manualAction) => {
  const players = [{ id: "local-seat", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  let state = { status: "playing", type: "priority", prompt: 18, seat: "local-seat", activeSeat: "remote-seat",
    phase: "MAIN1", turn: 2, players: [], hand: [], stack: [] as { id: number; description: string }[],
    pending: false, choices: ["pass"], instruction: "" };
  const posts: object[] = [];
  vi.mocked(remoteApi).mockImplementation(async (_path, request) => {
    if (request?.method === "POST") { posts.push(JSON.parse(String(request.body))); state = { ...state, prompt: 19, ...boundary }; }
    return state as never;
  });
  render(<ForgeTable gameId="auto" players={players} lobbyName="Duel" onBack={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: mode }));
  await waitFor(() => expect(posts).toEqual([{ type: "decision", prompt: 18, action: "pass", automatic: true }]));
  await waitFor(() => expect(screen.getByRole("button", { name: mode })).toHaveAttribute("aria-pressed", "false"));
  expect(screen.getByRole("button", { name: manualAction })).toBeEnabled();
  expect(posts).toHaveLength(1);
});

it("hold priority cancels an armed auto-pass but still allows a manual pass", async () => {
  const players = [{ id: "local-seat", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "priority", prompt: 20, seat: "local-seat",
    activeSeat: "remote-seat", phase: "MAIN1", turn: 2, players: [], hand: [], stack: [], pending: false, choices: ["pass"] });
  render(<ForgeTable gameId="hold" players={players} lobbyName="Duel" onBack={() => {}} />);
  const auto = await screen.findByRole("button", { name: "Before my turn" });
  fireEvent.click(auto);
  fireEvent.click(screen.getByRole("button", { name: "Hold priority" }));
  expect(auto).toBeDisabled();
  expect(screen.getByRole("button", { name: "Hold priority" })).toHaveAttribute("aria-pressed", "true");
  expect(vi.mocked(remoteApi).mock.calls.some(([path, request]) => path === "/games/hold/forge" && request?.method === "POST")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Pass priority" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/hold/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 20, action: "pass" }) });
});

it("uses Forge's exact target IDs on visible cards, life totals, the stack and public zones", async () => {
  const players = [{ id: "local-seat", name: "Tara", local: true, commander: "", avatar: "T", cards: [] },
    { id: "remote-seat", name: "Robin", local: false, commander: "", avatar: "R", cards: [] }];
  const card = (id: number, name: string, tapped = false) => ({ id, name, tapped });
  const seats = players.map(({ id, local }) => ({ id, life: 20, handCount: 4, libraryCount: 29,
    battlefield: local ? [] : [card(17, "Ornithopter", true), card(18, "Island")],
    graveyard: local ? [] : [card(19, "Lightning Bolt")], exile: [], command: [] }));
  const offered = ["target:c:17", "target:p:3", "target:s:12", "target:c:19"];
  const labels = { "target:c:17": "Ornithopter (17)", "target:p:3": "remote-seat", "target:s:12": "Consider", "target:c:19": "Lightning Bolt" };
  const state = { status: "playing", type: "target", prompt: 30, seat: "local-seat", phase: "MAIN1", turn: 3, players: seats,
    hand: [card(30, "Mystic Confluence")], stack: [{ id: 12, source: "Consider", description: "Surveil 1, then draw a card." }],
    pending: false, choices: [...offered, "cancel"], labels, instruction: "Choose targets" };
  let remaining = offered;
  let prompt = state.prompt;
  vi.mocked(remoteApi).mockImplementation(async (_path, request) => {
    if (request?.method === "POST") {
      const decision = JSON.parse(String(request.body));
      expect(decision).toMatchObject({ type: "decision", prompt });
      expect(remaining).toContain(decision.action);
      remaining = remaining.filter((action) => action !== decision.action);
      prompt++;
    }
    return remaining.length
      ? { ...state, prompt, choices: [...remaining, "cancel"] }
      : { ...state, prompt, seat: "remote-seat", choices: [...offered, "cancel"] };
  });
  render(<ForgeTable gameId="board-targets" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  const battlefield = await screen.findByRole("region", { name: "Robin battlefield" });
  const eligible = within(battlefield).getByRole("button", { name: "Target Ornithopter, tapped" });
  expect(screen.getByRole("button", { name: "Target Consider" })).toHaveFocus();
  const choices = screen.getByRole("region", { name: "Active decision" });
  expect(within(choices).getByText("Target list (3)").parentElement).not.toHaveAttribute("open");
  expect(within(choices).getByRole("button", { name: "Lightning Bolt" })).toBeEnabled();
  fireEvent.click(within(battlefield).getByRole("button", { name: "Inspect Island" }));
  expect(vi.mocked(remoteApi).mock.calls.some(([path, request]) => path === "/games/board-targets/forge" && request?.method === "POST")).toBe(false);
  fireEvent.focus(eligible);
  expect(within(screen.getByRole("region", { name: "Card preview" })).getByText("Ornithopter")).toBeVisible();
  fireEvent.click(eligible);
  await within(battlefield).findByRole("button", { name: "Inspect Ornithopter, tapped" });
  fireEvent.click(within(battlefield).getByRole("button", { name: "Target Robin, 20 life" }));
  await waitFor(() => expect(within(battlefield).queryByRole("button", { name: "Target Robin, 20 life" })).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole("button", { name: "Target Consider" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Target Consider" })).not.toBeInTheDocument());
  fireEvent.click(within(battlefield).getByRole("button", { name: "Graveyard 1" }));
  const zone = await screen.findByRole("region", { name: "Robin Graveyard" });
  fireEvent.click(within(zone).getByRole("button", { name: "Target Lightning Bolt" }));
  await screen.findByText("Waiting for Robin");
  expect(screen.queryByRole("button", { name: /^Target / })).not.toBeInTheDocument();
  const decisions = vi.mocked(remoteApi).mock.calls.flatMap(([path, request]) =>
    path === "/games/board-targets/forge" && request?.method === "POST" ? [JSON.parse(String(request.body))] : []);
  expect(decisions).toEqual(offered.map((action, index) => ({ type: "decision", prompt: 30 + index, action })));
});

it("shows shared combat groups to a waiting player and clears them when combat ends", async () => {
  const players = ["Tara", "Robin", "Mina"].map((name, index) => ({
    id: `seat-${index}`, name, local: index === 0, commander: "", avatar: "", cards: [],
  }));
  const card = (id: number, name: string, tapped = false) => ({ id, name, tapped });
  const snapshot = { status: "playing", type: "blockers", prompt: 51, seat: "seat-2", phase: "COMBAT_DECLARE_BLOCKERS",
    players: players.map((player, index) => ({ id: player.id, forgeId: index, life: 40, handCount: 4, libraryCount: 92,
      battlefield: [[card(32, "Teferi")], [card(10, "Memnite", true), card(20, "Goblin Guide")], [card(30, "Ornithopter")]][index],
      graveyard: [], exile: [], command: [] })),
    turn: 4, pending: false, choices: [], hand: [], stack: [],
    combat: [{ attacker: 10, defenderKind: "player", defender: 2, blocked: true, blockers: [30] },
      { attacker: 20, defenderKind: "card", defender: 32, blocked: true, blockers: [] }],
  };
  vi.mocked(remoteApi).mockResolvedValue(snapshot);
  render(<ForgeTable gameId="shared-combat" players={players} lobbyName="Pod" mode="commander" onBack={() => {}} />);
  const combat = await screen.findByRole("region", { name: "Confirmed combat" });
  expect(screen.getByText("Waiting for Mina")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Active decision" })).not.toBeInTheDocument();
  expect(within(combat).getAllByRole("listitem")[0]).toHaveTextContent(/Memnite attacks Mina.*Blocked by Ornithopter/);
  expect(within(combat).getAllByRole("listitem")[1]).toHaveTextContent(/Goblin Guide attacks Teferi.*Blocked · no blockers on the field/);
  const attacker = screen.getByRole("button", { name: "Inspect Memnite, tapped, combat 1: attacking Mina, Blocked by Ornithopter" });
  const blocker = screen.getByRole("button", { name: "Inspect Ornithopter, combat 1: blocking Memnite" });
  expect(attacker.querySelector(".forge-card-combat-mark")).toHaveTextContent("1");
  expect(blocker.querySelector(".forge-card-combat-mark")).toHaveTextContent("1");
  expect(screen.getByRole("button", { name: "Inspect Teferi, combat 2: attacked by Goblin Guide" })
    .querySelector(".forge-card-combat-mark")).toHaveTextContent("2");
  vi.mocked(remoteApi).mockResolvedValue({ ...snapshot, prompt: 52, phase: "MAIN2", type: "priority", combat: [] });
  expect(await screen.findByText("Turn 4 · Main 2")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Confirmed combat" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Inspect Memnite, tapped" }).querySelector(".forge-card-combat-mark")).toBeNull();
});

it("shows the real card name in the preview when inspecting an arrangement choice", async () => {
  const players = [{ id: "me", name: "Lele", local: true, commander: "", avatar: "L", cards: [] }];
  const state = { status: "playing", type: "effect", prompt: 3, seat: "me", phase: "MAIN1", turn: 1,
    players: [], hand: [], stack: [], pending: false, instruction: "Surveil 1",
    choices: ["choose:top:6", "choose:away:6", "confirmArrangement"],
    labels: { "choose:top:6": "Top · Consider", "choose:away:6": "Graveyard · Consider", confirmArrangement: "Keep order" } };
  vi.mocked(remoteApi).mockResolvedValue(state);
  render(<ForgeTable gameId="surveil" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  const option = await screen.findByRole("button", { name: "Graveyard · Consider" });
  fireEvent.focus(option);
  expect(within(screen.getByRole("region", { name: "Card preview" })).getByText("Consider")).toBeVisible();
  fireEvent.click(option);
  expect(remoteApi).toHaveBeenCalledWith("/games/surveil/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 3, action: "choose:away:6" }) });
});

it("confirms prepared modes before offering the next target from Forge", async () => {
  const players = [{ id: "player-local", name: "Lele", local: true, commander: "", avatar: "L", cards: [] }];
  const base = { status: "playing", seat: "player-local", phase: "MAIN1", turn: 1,
    players: [], hand: [{ id: 19, name: "Kolaghan's Command", tapped: false }], stack: [], pending: false };
  const start = { ...base, type: "effect", prompt: 20, instruction: "Choose two modes · Kolaghan's Command",
    choices: ["mode:2", "cancel"], labels: { "mode:2": "Destroy target artifact." }, selection: ["Deal 2 damage."] };
  const chosen = { ...start, prompt: 21, choices: ["confirmModes", "undoMode", "cancel"],
    labels: { confirmModes: "Confirm modes", undoMode: "Undo last mode" }, selection: ["Deal 2 damage.", "Destroy target artifact."] };
  const target = { ...base, prompt: 22, type: "target", instruction: "Choose target · Destroy target artifact",
    choices: ["target:c:8", "cancel"], labels: { "target:c:8": "Ornithopter" } };
  vi.mocked(remoteApi).mockImplementation(async (_path, request) => {
    const decision = request?.body && JSON.parse(String(request.body)).action;
    return (decision === "confirmModes" ? target : decision === "mode:2" ? chosen : start) as never;
  });
  render(<ForgeTable gameId="modes" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  const option = await screen.findByRole("button", { name: "Destroy target artifact." });
  expect(screen.queryByRole("button", { name: "Confirm modes" })).not.toBeInTheDocument();
  fireEvent.click(option);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm modes" }));
  expect(await screen.findByRole("button", { name: "Ornithopter" })).toBeEnabled();
  expect(remoteApi).toHaveBeenCalledWith("/games/modes/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 21, action: "confirmModes" }) });
});

vi.mock("../../infrastructure/remoteApi", () => ({ remoteApi: vi.fn() }));

it("accepts only a whole amount in Forge's range and names the recipient", async () => {
  const players = [{ id: "player-local", name: "Tara", local: true, commander: "", avatar: "T", cards: [] },
    { id: "player-remote", name: "Robin", local: false, commander: "", avatar: "R", cards: [] }];
  const state = { status: "playing", type: "effect", phase: "MAIN1", turn: 5, prompt: 29, seat: "player-local",
    players: [], hand: [], stack: [], pending: false, instruction: "Assign damage to player-remote", amountMax: 120,
    choices: ["backToTargets", "cancel"], labels: { backToTargets: "Back to targets" } };
  vi.mocked(remoteApi).mockResolvedValue(state);
  render(<ForgeTable gameId="divide" players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  const input = await screen.findByRole("spinbutton", { name: "Amount (1–120)" });
  expect(screen.getByRole("heading", { name: "Assign damage to Robin" })).toBeVisible();
  expect(input).toHaveFocus();
  expect(input).toHaveAccessibleDescription("Assign damage to Robin");
  expect(screen.getByRole("button", { name: "Back to targets" })).toBeEnabled();
  const form = input.closest("form")!;
  for (const invalid of ["0", "121", "2.5", ""]) {
    fireEvent.change(input, { target: { value: invalid } });
    fireEvent.submit(form);
  }
  expect(vi.mocked(remoteApi).mock.calls.some(([path, request]) => path === "/games/divide/forge" && request?.method === "POST")).toBe(false);
  expect(screen.getByRole("alert")).toHaveTextContent("Enter a whole number from 1 to 120.");
  fireEvent.change(input, { target: { value: "107" } });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  fireEvent.submit(form);
  expect(remoteApi).toHaveBeenCalledWith("/games/divide/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 29, action: "amount:107" }) });
});

it("shows the authenticated hand and submits the single offered Forge decision", async () => {
  const players = ["me", "them"].map((id) => ({ id, name: id, local: id === "me", commander: "", avatar: "P", cards: [] }));
  const seats = players.map(({ id }) => ({ id, life: 20, handCount: 7, libraryCount: 33, mana: id === "me" ? { G: 2 } : {}, battlefield: [], graveyard: [], exile: [], command: [] }));
  const state = { status: "playing", type: "openingHand", prompt: 1, seat: "me", phase: "OPENING_HAND", turn: 0, players: seats,
    hand: [{ id: 1, name: "Island", tapped: false }], choices: ["keep", "mulligan"], stack: [], pending: false };
  let kept = false;
  vi.mocked(remoteApi).mockImplementation(async (_path, request) => {
    kept ||= Boolean(request);
    return (kept ? { ...state, seat: "them", prompt: 2, choices: [] } : state) as never;
  });
  render(<ForgeTable gameId="game" lobbyName="Duel" players={players} onBack={() => {}} />);
  expect(await screen.findByRole("button", { name: "Keep hand" })).toBeEnabled();
  expect(within(screen.getByRole("region", { name: "me battlefield" })).getByRole("img", { name: "2 green mana" })).toBeVisible();
  expect(within(screen.getByRole("region", { name: "Your hand" })).getByRole("button", { name: "Inspect Island" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Keep hand" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/game/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 1, action: "keep" }) });
  await waitFor(() => expect(screen.getByText("Waiting for them")).toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "Keep hand" })).not.toBeInTheDocument();
});

it("shows Forge's provisional declaration and submits its confirmation rather than passing priority", async () => {
  const players = [{ id: "user-local", name: "Tara", local: true, commander: "", avatar: "T", cards: [] },
    { id: "user-remote", name: "Robin", local: false, commander: "", avatar: "R", cards: [] }];
  const state = { status: "playing", type: "attackers", prompt: 12, seat: "user-local", phase: "COMBAT_DECLARE_ATTACKERS", turn: 3,
    players: [], hand: [], stack: [], pending: false, choices: ["unattack:8", "confirmCombat"],
    instruction: "Declare attackers", labels: { "unattack:8": "Remove Memnite", confirmCombat: "Confirm attackers" },
    selection: ["Attacking: Memnite → user-remote"] };
  vi.mocked(remoteApi).mockResolvedValue(state);
  render(<ForgeTable gameId="combat" lobbyName="Duel" players={players} onBack={() => {}} />);
  const decision = await screen.findByRole("region", { name: "Active decision" });
  expect(within(decision).getByText("Attacking: Memnite → Robin")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Pass priority" })).not.toBeInTheDocument();
  fireEvent.click(within(decision).getByRole("button", { name: "Confirm attackers" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/combat/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 12, action: "confirmCombat" }) });
});

it.each(["attackers", "blockers"] as const)("chooses %s directly on the board, then lets the player undo", async (type) => {
  const attacking = type === "attackers";
  const players = [{ id: "seat-local", name: "Tara", local: true, commander: "", avatar: "T", cards: [] },
    { id: "seat-opponent", name: "Robin", local: false, commander: "", avatar: "R", cards: [] }];
  const card = (id: number, name: string) => ({ id, name, tapped: false });
  const ownName = attacking ? "Memnite" : "Ornithopter";
  const eligible = attacking ? "Attack Robin with Memnite, 20 life" : "Block Memnite with Ornithopter";
  const pick = attacking ? "Choose a defender for Memnite" : "Choose an attacker for Ornithopter";
  const undo = attacking ? "Remove attack with Memnite" : "Remove block with Ornithopter";
  const chosen = attacking ? "attack:27:p:22" : "block:27:36";
  const undone = attacking ? "unattack:27" : "unblock:27:36";
  const other = attacking ? "attack:27:c:36" : "block:27:38";
  const expected = [chosen, undone, "confirmCombat"];
  const base = { status: "playing", type, prompt: 41, seat: "seat-local", activeSeat: attacking ? "seat-local" : "seat-opponent",
    phase: attacking ? "COMBAT_DECLARE_ATTACKERS" : "COMBAT_DECLARE_BLOCKERS", turn: 3, hand: [], stack: [], pending: false,
    players: players.map((seat, index) => ({ id: seat.id, forgeId: 21 + index, life: 20, handCount: 7, libraryCount: 30,
      graveyard: [], exile: [], command: [], battlefield: seat.local ? [card(27, ownName), card(28, "Island")]
        : [card(36, attacking ? "Teferi" : "Memnite"), card(38, "Phyrexian Walker")] })),
    instruction: attacking ? "Declare attackers" : "Declare blockers", labels: { confirmCombat: attacking ? "Confirm attackers" : "Confirm blockers" },
  };
  let submitted = 0;
  vi.mocked(remoteApi).mockImplementation(async (_path, request) => {
    if (request?.method === "POST") submitted++;
    if (submitted === 1) return { ...base, prompt: 42, choices: [undone, "confirmCombat"], selection: ["Assigned by Forge"] };
    if (submitted === 3) return { ...base, prompt: 44, pending: true, choices: [] };
    return { ...base, prompt: 41 + submitted, choices: [chosen, other, "confirmCombat"] };
  });
  render(<ForgeTable gameId={type} players={players} lobbyName="Duel" mode="cube" onBack={() => {}} />);
  const source = await screen.findByRole("button", { name: pick });
  expect(source).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("button", { name: "Inspect Island" })).toBeEnabled();
  fireEvent.click(source);
  expect(source).toHaveAttribute("aria-pressed", "true");
  expect(within(screen.getByRole("region", { name: "Active decision" })).getByText("Combat choices (2)")).toBeVisible();
  expect(submitted).toBe(0);
  fireEvent.click(source);
  expect(source).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(source);
  fireEvent.keyDown(source, { key: "Escape" });
  expect(source).toHaveAttribute("aria-pressed", "false");
  const opposing = screen.getByRole("region", { name: "Robin battlefield" });
  expect(within(opposing).queryByRole("button", { name: eligible })).not.toBeInTheDocument();
  fireEvent.click(source);
  fireEvent.click(within(opposing).getByRole("button", { name: eligible }));
  expect(await screen.findByText("Assigned by Forge")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: undo }));
  expect(await screen.findByRole("button", { name: pick })).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(screen.getByRole("button", { name: attacking ? "Confirm attackers" : "Confirm blockers" }));
  await screen.findByText("Resolving…");
  const decisions = vi.mocked(remoteApi).mock.calls.flatMap(([path, request]) =>
    path === `/games/${type}/forge` && request?.method === "POST" ? [JSON.parse(String(request.body))] : []);
  expect(decisions).toEqual(expected.map((action, index) => ({ type: "decision", prompt: 41 + index, action })));
});

it("shows a private London mulligan selection and only the choices Forge offers", async () => {
  const players = [{ id: "user-local", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const state = { status: "playing", type: "bottom", prompt: 3, seat: "user-local", phase: "OPENING_HAND", turn: 0,
    players: [], hand: [{ id: 8, name: "Plains", tapped: false }], stack: [], pending: false,
    choices: ["bottom:8"], instruction: "Put 1 card(s) on the bottom · 0/1 selected", labels: { "bottom:8": "Bottom Plains" }, selection: [] };
  vi.mocked(remoteApi).mockImplementation(async (_path, request) => (request
    ? { ...state, prompt: 4, choices: ["undoChoice", "confirmBottom"], instruction: "1/1 selected", selection: ["Plains"], labels: { undoChoice: "Undo last card", confirmBottom: "Confirm bottom cards" } }
    : state) as never);
  render(<ForgeTable gameId="draft" lobbyName="Duel" players={players} onBack={() => {}} />);
  const decision = await screen.findByRole("region", { name: "Active decision" });
  expect(within(decision).queryByRole("button", { name: "Confirm bottom cards" })).not.toBeInTheDocument();
  fireEvent.click(within(decision).getByRole("button", { name: "Bottom Plains" }));
  expect(await within(decision).findByRole("button", { name: "Confirm bottom cards" })).toBeEnabled();
  expect(within(decision).getByRole("list", { name: "Current selection" })).toHaveTextContent("Plains");
});

it("filters a long list of private search options without filtering out confirmation", async () => {
  const players = [{ id: "user-local", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const labels = Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`choose:${index}`, index === 10 ? "Swamp" : `Plains ${index}`]));
  const state = { status: "playing", type: "effect", prompt: 19, seat: "user-local", phase: "MAIN1", turn: 2,
    players: [], hand: [], stack: [], pending: false, choices: [...Object.keys(labels), "confirmSelection"],
    instruction: "Search your library", labels: { ...labels, confirmSelection: "Choose none" } };
  vi.mocked(remoteApi).mockResolvedValue(state);
  render(<ForgeTable gameId="tutor" lobbyName="Duel" players={players} onBack={() => {}} />);
  fireEvent.change(await screen.findByRole("searchbox", { name: "Filter cards" }), { target: { value: "swam" } });
  const decision = screen.getByRole("region", { name: "Active decision" });
  expect(within(decision).queryByRole("button", { name: "Plains 0" })).not.toBeInTheDocument();
  expect(within(decision).getByRole("button", { name: "Choose none" })).toBeEnabled();
  fireEvent.click(within(decision).getByRole("button", { name: "Swamp" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/tutor/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 19, action: "choose:10" }) });
});

it("selects the exact permanent during resolution without treating it as a target and displays its counter", async () => {
  const players = [{ id: "local-seat", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const battlefield = [{ id: 17, name: "Rhino Warrior", tapped: false, power: 4, toughness: 4 },
    { id: 18, name: "Titan of Industry", tapped: false, power: 7, toughness: 7 },
    { id: 19, name: "Forest", tapped: false }];
  const seat = { id: "local-seat", life: 20, handCount: 0, libraryCount: 10, battlefield, graveyard: [], exile: [], command: [] };
  const state = { status: "playing", type: "effect", prompt: 52, seat: seat.id, phase: "MAIN1", turn: 7, players: [seat],
    hand: [], stack: [], pending: false, choices: ["choose:17", "choose:18"],
    instruction: "Choose a creature you control (shield)", labels: { "choose:17": "Rhino Warrior", "choose:18": "Titan of Industry" } };
  const applied = { ...state, type: "priority", prompt: 53, choices: ["pass"], players: [{ ...seat,
    battlefield: [{ ...battlefield[0], counters: { shield: 1 } }, ...battlefield.slice(1)] }] };
  let resolved = false;
  vi.mocked(remoteApi).mockImplementation(async (_path, request) => {
    resolved ||= Boolean(request);
    return (resolved ? applied : state) as never;
  });
  render(<ForgeTable gameId="shield" lobbyName="Duel" players={players} onBack={() => {}} />);
  expect(await screen.findByText("Select a marked card or player, or use the list.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Inspect Forest" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Target Rhino/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Select Rhino Warrior, 4/4" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/shield/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 52, action: "choose:17" }) });
  expect(within(await screen.findByRole("button", { name: "Inspect Rhino Warrior, 4/4, counters: 1 shield" }))
    .getByTitle("1 shield")).toBeVisible();
});

it("shows public player counters and lets the player select a seat to proliferate", async () => {
  const players = [{ id: "local-seat", name: "Tara", local: true, commander: "", avatar: "T", cards: [] },
    { id: "opponent-seat", name: "Robin", local: false, commander: "", avatar: "R", cards: [] }];
  const seats = players.map(({ id }, index) => ({ id, forgeId: index + 1, life: 20, handCount: 3, libraryCount: 20,
    battlefield: [], graveyard: [], exile: [], command: [], counters: index ? { poison: 2 } : { energy: 1 } }));
  vi.mocked(remoteApi).mockResolvedValue({ status: "playing", type: "effect", prompt: 53, seat: "local-seat", phase: "MAIN1", turn: 5,
    players: seats, hand: [], stack: [], pending: false, choices: ["choose:p:1", "choose:p:2", "confirmSelection"],
    labels: { "choose:p:1": "local-seat", "choose:p:2": "opponent-seat", confirmSelection: "Choose none" }, instruction: "Proliferate" });
  render(<ForgeTable gameId="proliferate" lobbyName="Duel" players={players} onBack={() => {}} />);
  const opponent = within(await screen.findByRole("region", { name: "Robin battlefield" }));
  expect(within(opponent.getByRole("group", { name: "Robin counters" })).getByText("2 poison")).toBeVisible();
  expect(within(screen.getByRole("region", { name: "Tara battlefield" })).getByText("1 energy")).toBeVisible();
  expect(within(screen.getByRole("region", { name: "Active decision" })).getByRole("button", { name: "Choose none" })).toBeEnabled();
  fireEvent.click(opponent.getByRole("button", { name: "Select Robin, 20 life" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/proliferate/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 53, action: "choose:p:2" }) });
});

it("groups choices on the card and asks for X only after selecting the spell", async () => {
  const players = [{ id: "user-local", name: "Tara", local: true, commander: "", avatar: "T", cards: [] }];
  const state = { status: "playing", type: "priority", prompt: 7, seat: "user-local", phase: "MAIN1", turn: 2,
    players: [], hand: [{ id: 8, name: "Example card", tapped: false }], stack: [], pending: false, choices: ["pass", "land:8", "land:8:3", "cast:8:2"],
    labels: { "land:8:3": "Play the other land face", "cast:8:2": "Cast the X spell" } };
  const x = { ...state, type: "castX", prompt: 8, instruction: "Choose X", choices: ["x:0", "x:1", "cancel"], labels: { "x:0": "X = 0", "x:1": "X = 1" } };
  let choosingX = false;
  vi.mocked(remoteApi).mockImplementation(async (_path, request) => {
    choosingX ||= Boolean(request);
    return (choosingX ? x : state) as never;
  });
  render(<ForgeTable gameId="variable" lobbyName="Duel" players={players} onBack={() => {}} />);
  const card = await screen.findByRole("button", { name: "Choose action for Example card" });
  expect(within(screen.getByRole("region", { name: "Your hand" })).getAllByRole("button")).toEqual([card]);
  fireEvent.click(card);
  const cardActions = screen.getByRole("menu", { name: "Actions for Example card" });
  expect(cardActions.closest(".forge-side")).toBeNull();
  expect(card).toHaveAttribute("aria-expanded", "true");
  expect(within(cardActions).getByRole("menuitem", { name: "Play land" })).toHaveFocus();
  fireEvent.keyDown(within(cardActions).getByRole("menuitem", { name: "Play land" }), { key: "ArrowDown" });
  expect(within(cardActions).getByRole("menuitem", { name: "Play the other land face" })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(card).toHaveFocus();
  fireEvent.click(card);
  fireEvent.pointerDown(document.body);
  expect(card).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(card);
  const reopened = screen.getByRole("menu", { name: "Actions for Example card" });
  fireEvent.click(within(reopened).getByRole("menuitem", { name: "Cast the X spell" }));
  expect(screen.queryByRole("menu", { name: "Actions for Example card" })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "X = 1" }));
  expect(remoteApi).toHaveBeenCalledWith("/games/variable/forge", { method: "POST", body: JSON.stringify({ type: "decision", prompt: 8, action: "x:1" }) });
});

it("mirrors the land rows and activates a permanent by clicking its card, without extra buttons", async () => {
  const players = [{ id: "local", name: "Tara", local: true, commander: "", avatar: "T", cards: [] },
    { id: "remote", name: "Robin", local: false, commander: "", avatar: "R", cards: [] }];
  const land = "Playtest Island";
  setPreferredCardPrinting(land, { ...cardRecordFromScryfall({ name: land, type_line: "Basic Land — Island" }),
    printingId: "land-lanes", setCode: "TST", setName: "Test", collectorNumber: "1", releasedAt: "", artist: "" });
  try {
    const seats = players.map((player, i) => ({ id: player.id, life: 20, handCount: 4, libraryCount: 30,
      battlefield: [{ id: i * 3 + 1, name: land, tapped: false }, { id: i * 3 + 2, name: "Sol Ring", tapped: false },
        ...Array.from({ length: 10 }, (_, j) => ({ id: (i + 1) * 100 + j, name: "Swamp", tapped: false, land: true }))],
      graveyard: [], exile: [], command: [] }));
    const state = { status: "playing", type: "priority", prompt: 92, seat: "local", activeSeat: "local",
      phase: "MAIN1", turn: 2, players: seats, hand: [], stack: [], pending: false, choices: ["activate:2:0", "pass"] };
    vi.mocked(remoteApi).mockResolvedValue(state);
    render(<ForgeTable gameId="lanes" lobbyName="Duel" players={players} onBack={() => {}} />);
    const local = within(await screen.findByLabelText("Tara permanents"));
    const remote = within(screen.getByLabelText("Robin permanents"));
    const ring = local.getByRole("button", { name: "Activate Sol Ring" });
    const localLands = local.getByRole("group", { name: "Tara lands" });
    const opposingLands = remote.getByRole("group", { name: "Robin lands" });
    await waitFor(() => expect(within(localLands).getAllByRole("button")).toHaveLength(11));
    expect(within(opposingLands).getAllByRole("button")).toHaveLength(11);
    expect(local.getAllByRole("button")[0]).toBe(ring);
    expect(remote.getAllByRole("button").at(-1)).toBe(remote.getByRole("button", { name: "Inspect Sol Ring" }));
    fireEvent.keyDown(ring, { key: "F10", shiftKey: true });
    expect(within(screen.getByRole("region", { name: "Card preview" })).getByText("Sol Ring")).toBeVisible();
    expect(vi.mocked(remoteApi).mock.calls.some(([path, request]) => path === "/games/lanes/forge" && request?.method === "POST")).toBe(false);
    fireEvent.click(ring);
    await waitFor(() => expect(remoteApi).toHaveBeenCalledWith("/games/lanes/forge", { method: "POST",
      body: JSON.stringify({ type: "decision", prompt: 92, action: "activate:2:0" }) }));
  } finally {
    setPreferredCardPrinting(land, null);
  }
});
