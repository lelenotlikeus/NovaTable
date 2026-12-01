import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { UserProfile } from "../../domain/platform/types";
import { decksFor, saveDeck } from "../../infrastructure/localPlatform";
import { remoteApi } from "../../infrastructure/remoteApi";
import { PlatformApp } from "./PlatformApp";

vi.mock("../../infrastructure/remoteApi", () => ({ remoteApi: vi.fn(), remoteApiEnabled: true }));

it("renders the ordered server standings and own badge, points and next tier", async () => {
  const user: UserProfile = { id: "user-1", username: "ruth", displayName: "Ruth", avatar: "R", presence: "online", verifiedGames: 4,
    verifiedWins: 3, leaguePoints: 100, leagueRank: { tier: "Silver", remainingGames: 0, nextTier: "Gold", pointsToNext: 150 } };
  const leader: UserProfile = { ...user, id: "user-2", username: "vivian", displayName: "Vivian", leaguePosition: 1, leaguePoints: 280,
    leagueRank: { tier: "Gold", remainingGames: 0, nextTier: "Platinum", pointsToNext: 220 } };
  vi.mocked(remoteApi).mockImplementation(async (path) => (path === "/leaderboard" ? [leader, { ...user, leaguePosition: 2 }] : []) as never);
  render(<PlatformApp user={user} onLogout={() => {}} onUserUpdated={() => {}} onStartGame={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "League" }));
  expect(screen.getByRole("button", { name: "League" })).toHaveAttribute("aria-current", "page");
  const self = screen.getByRole("region", { name: "Your league rank" });
  expect(within(self).getByText("Silver")).toBeInTheDocument();
  expect(within(self).getByText("150 points to Gold.")).toBeInTheDocument();
  const standings = await screen.findByRole("list", { name: "Commander league standings" });
  const rows = within(standings).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("#1");
  expect(rows[0]).toHaveTextContent("Vivian");
  expect(rows[0]).toHaveTextContent("Gold");
  expect(rows[1]).toHaveTextContent("100 pts");
  expect(rows[1]).toHaveClass("league-row--you");
});

it("opens Vintage Cube standings from the draft page and keeps Commander separate", async () => {
  const user: UserProfile = { id: "ruth", username: "ruth", displayName: "Ruth", avatar: "R", presence: "online" };
  const first = { player: { ...user, id: "vivian", username: "vivian", displayName: "Vivian" }, titles: 2, wins: 5, losses: 1, position: 1 };
  const own = { player: user, titles: 0, wins: 2, losses: 3, position: 23 };
  vi.mocked(remoteApi).mockImplementation(async (path) => (path === "/leaderboard?format=cube" ? { leaders: [first], self: own } : []) as never);
  render(<PlatformApp user={user} onLogout={() => {}} onUserUpdated={() => {}} onStartGame={() => {}} />);
  fireEvent.click(within(screen.getByRole("navigation", { name: "NovaTable navigation" })).getByRole("button", { name: "Vintage Cube" }));
  fireEvent.click(screen.getByRole("button", { name: "View Cube standings" }));
  const formats = within(screen.getByRole("group", { name: "Standings format" }));
  expect(formats.getByRole("button", { name: "Vintage Cube standings" })).toHaveAttribute("aria-pressed", "true");
  const board = await screen.findByRole("list", { name: "Vintage Cube leaderboard" });
  expect(within(board).getByRole("listitem")).toHaveTextContent("Vivian");
  expect(within(board).getByText("2 titles")).toBeInTheDocument();
  const record = within(screen.getByRole("region", { name: "Your Vintage Cube record" }));
  expect(record.getByText("#23")).toBeInTheDocument();
  expect(record.getByText("2 W · 3 L")).toBeInTheDocument();
  fireEvent.click(formats.getByRole("button", { name: "Commander" }));
  expect(screen.getByRole("heading", { name: "Commander standings" })).toBeVisible();
  expect(screen.queryByRole("list", { name: "Vintage Cube leaderboard" })).not.toBeInTheDocument();
});

it("offers Forge for Commander when the server supports it, and keeps manual play available", async () => {
  const user: UserProfile = { id: "host-1", username: "sam", displayName: "Sam", avatar: "S", presence: "online" };
  vi.mocked(remoteApi).mockImplementation(async (path) => (path === "/health" ? { status: "ok", forge: true } : []) as never);
  render(<PlatformApp user={user} onLogout={() => {}} onUserUpdated={() => {}} onStartGame={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Create Lobby" }));
  const mode = await screen.findByRole("combobox", { name: "Rules engine" });
  expect(mode).toHaveValue("forge");
  expect(screen.getByRole("spinbutton", { name: "Starting life" })).toBeDisabled();
  fireEvent.change(mode, { target: { value: "tabletop" } });
  expect(screen.getByRole("spinbutton", { name: "Starting life" })).toBeEnabled();
});

it("starts the regular Forge lobby with two ready players and keeps the remaining slots open until start", async () => {
  const user: UserProfile = { id: "duel-host", username: "sam", displayName: "Sam", avatar: "S", presence: "online" };
  const room = { id: "duel-room", code: "DUEL", name: "Commander Night", engine: "forge", format: "Commander", status: "waiting",
    hostId: user.id, privacy: "private", maxPlayers: 4, startingLife: 40, messages: [],
    players: [user.id, "duel-rival"].map((id, i) => ({ id, userId: id, username: id, displayName: id, commander: "Isamaru",
      avatar: id[0], ready: true, host: i === 0 })),
  };
  vi.mocked(remoteApi).mockImplementation(async (path, request) => {
    if (path === "/health") return { status: "ok", forge: true } as never;
    if (path === "/lobbies" && request?.method === "POST") return room as never;
    if (path === "/lobbies/duel-room") return room as never;
    if (path === "/lobbies/duel-room/actions") return { ...room, status: "in-game", leagueEligible: false } as never;
    return [] as never;
  });
  const enter = vi.fn();
  render(<PlatformApp user={user} onLogout={() => {}} onUserUpdated={() => {}} onStartGame={enter} />);
  fireEvent.click(screen.getByRole("button", { name: "Create Lobby" }));
  await screen.findByRole("combobox", { name: "Rules engine" });
  fireEvent.click(screen.getByRole("button", { name: "Create Lobby" }));
  const start = await screen.findByRole("button", { name: "Start Game" });
  expect(start).toBeEnabled();
  expect(screen.getAllByText("Open player slot")).toHaveLength(2);
  expect(screen.getByText("Start now for an unranked 1v1, or wait for two more players.")).toBeVisible();
  fireEvent.click(start);
  await waitFor(() => expect(enter).toHaveBeenCalledWith(
    [expect.objectContaining({ id: user.id, local: true }), expect.objectContaining({ id: "duel-rival", local: false })],
    40, room.name, room.id, expect.anything(), "forge", false));
});

it("resumes the same Forge table from Home without joining the room again", async () => {
  vi.mocked(remoteApi).mockClear();
  const user: UserProfile = { id: "host", username: "sam", displayName: "Sam", avatar: "S", presence: "online" };
  const activeTable = { id: "active-pod", name: "Thursday pod", format: "Commander", engine: "forge", status: "in-game", leagueEligible: true,
    players: ["host", "north", "west", "east"].map((id) => ({ userId: id, displayName: id, commander: "Isamaru", avatar: id[0] })) };
  const enter = vi.fn();
  vi.mocked(remoteApi).mockImplementation(async (path) => (path === "/games/active" ? [activeTable] : []) as never);
  render(<PlatformApp user={user} onLogout={() => {}} onUserUpdated={() => {}} onStartGame={enter} />);
  const button = await screen.findByRole("button", { name: "Resume game: Thursday pod" });
  expect(button).toBeVisible();
  fireEvent.click(button);
  expect(enter).toHaveBeenCalledWith([
    expect.objectContaining({ id: "host", local: true, cards: [] }),
    expect.objectContaining({ id: "north", local: false, cards: [] }),
    expect.objectContaining({ id: "west", local: false, cards: [] }),
    expect.objectContaining({ id: "east", local: false, cards: [] })
  ], 40, "Thursday pod", "active-pod", 1, "forge", true);
  expect(vi.mocked(remoteApi).mock.calls.some(([, request]) => request?.method === "POST")).toBe(false);
});

it("lets the host reopen an interrupted game as a waiting lobby from Home", async () => {
  const user: UserProfile = { id: "host", username: "sam", displayName: "Sam", avatar: "S", presence: "online" };
  const lobby = { id: "lost-table", name: "Friday Pod", code: "FRIDAY", format: "Commander", engine: "forge", status: "in-game",
    interrupted: true, maxPlayers: 4, messages: [], hostId: user.id,
    players: [user.id, "north", "west", "east"].map((id) => ({ id, userId: id, username: id, displayName: id, commander: "Atraxa", avatar: id[0], ready: false, host: id === user.id })) };
  const reopened = { ...lobby, id: "fresh-room", interrupted: undefined, status: "waiting" };
  const recovery = vi.fn().mockRejectedValueOnce(new Error("Try again in a moment")).mockResolvedValue(reopened);
  vi.mocked(remoteApi).mockImplementation(async (path, request) => {
    if (path === "/lobbies/lost-table/actions") return recovery(JSON.parse(String(request?.body)));
    if (path === "/games/active") return [lobby] as never;
    if (path === "/lobbies/fresh-room") return reopened as never;
    return [] as never;
  });
  const enter = vi.fn();
  render(<PlatformApp user={user} onLogout={() => {}} onUserUpdated={() => {}} onStartGame={enter} />);
  fireEvent.click(await screen.findByRole("button", { name: "Reopen lobby: Friday Pod" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Try again in a moment");
  fireEvent.click(screen.getByRole("button", { name: "Reopen lobby: Friday Pod" }));
  expect(await screen.findByRole("heading", { name: "Friday Pod" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Set Ready" })).toBeVisible();
  expect(recovery).toHaveBeenLastCalledWith({ action: "recover" });
  expect(enter).not.toHaveBeenCalled();
});

it("lets a guest rejoin once the host reopens the room, without entering the code again", async () => {
  const user: UserProfile = { id: "guest", username: "sam", displayName: "Sam", avatar: "S", presence: "online" };
  const lobby = { id: "lost-table", name: "Friday Pod", code: "FRIDAY", format: "Commander", engine: "forge", status: "in-game",
    interrupted: true, maxPlayers: 4, messages: [], hostId: "host",
    players: ["host", user.id, "west", "east"].map((id) => ({ id, userId: id, username: id, displayName: id, commander: "Atraxa", avatar: id[0], ready: false, host: id === "host" })) };
  const reopened = { ...lobby, id: "fresh-room", interrupted: undefined, status: "waiting" };
  let alreadyRead = false;
  vi.mocked(remoteApi).mockImplementation(async (path) => {
    if (path === "/games/active") {
      const view = alreadyRead ? reopened : lobby;
      alreadyRead = true;
      return [view] as never;
    }
    if (path === "/lobbies/fresh-room") return reopened as never;
    return [] as never;
  });
  render(<PlatformApp user={user} onLogout={() => {}} onUserUpdated={() => {}} onStartGame={() => {}} />);
  expect(await screen.findByText("Waiting for host")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reopen lobby: Friday Pod" })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Rejoin lobby: Friday Pod" }, { timeout: 6500 }));
  expect(await screen.findByRole("heading", { name: "Friday Pod" })).toBeVisible();
}, 10_000);

it("lets the affected player correct a rejected Forge deck without leaving the room", async () => {
  const user: UserProfile = { id: "host", username: "sam", displayName: "Sam", avatar: "S", presence: "online" };
  const deck = saveDeck({ ownerId: user.id, name: "Test deck", commander: "Isamaru, Hound of Konda", list: "98 Wastes\n1 Example Spell" });
  const room = { id: "validation-room", code: "CHECK", name: "Test pod", engine: "forge", format: "Commander", status: "waiting", hostId: user.id,
    privacy: "private", maxPlayers: 4, messages: [], players: [user.id, "north", "west", "east"].map((id, n) => ({
      id, userId: id, username: id, displayName: id, commander: "Isamaru", avatar: id[0], ready: true, host: n === 0, deckId: deck.id
    })) };
  let rejectStart!: (error: Error) => void;
  const start = new Promise<never>((_, reject) => { rejectStart = reject; });
  const resetRoom = { ...room, players: room.players.map((seat) => seat.host ? { ...seat, ready: false } : seat) };
  let reply = room;
  const submitDeck = vi.fn();
  vi.mocked(remoteApi).mockImplementation(async (path, request) => {
    if (path === "/lobbies/validation-room/actions") {
      const payload = JSON.parse(String(request?.body));
      if (payload.action === "start") return start;
      if (payload.action === "deck") {
        submitDeck(payload.deck);
        if (submitDeck.mock.calls.length === 1) throw new Error("Network unavailable");
        reply = resetRoom;
        return reply as never;
      }
    }
    if (path === "/health") return { status: "ok", forge: true } as never;
    if (path === "/lobbies" && request?.method === "POST") return room as never;
    if (path === "/lobbies/validation-room") return reply as never;
    return [] as never;
  });
  const enter = vi.fn();
  render(<PlatformApp user={user} onLogout={() => {}} onUserUpdated={() => {}} onStartGame={enter} />);
  fireEvent.click(screen.getByRole("button", { name: "Create Lobby" }));
  await screen.findByRole("combobox", { name: "Rules engine" });
  fireEvent.change(screen.getByRole("textbox", { name: "Lobby name" }), { target: { value: room.name } });
  fireEvent.click(screen.getByRole("button", { name: "Create Lobby" }));
  fireEvent.click(await screen.findByRole("button", { name: "Start Game" }));
  expect(screen.getByRole("button", { name: "Checking decks…" })).toBeDisabled();
  reply = { ...resetRoom, players: resetRoom.players.map((seat) => seat.host
    ? { ...seat, deckIssue: "Forge does not recognize Example Spell." } : seat) };
  rejectStart(new Error("Forge rejected your deck."));
  expect(await screen.findByRole("alert", {}, { timeout: 2000 })).toHaveTextContent("Forge does not recognize Example Spell.");
  expect(screen.getByRole("heading", { name: room.name })).toBeVisible();
  expect(screen.getByRole("button", { name: "Start Game" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Edit rejected deck" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove Example Spell" }));
  fireEvent.click(screen.getByRole("button", { name: "Add one Wastes" }));
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText(/Saved locally, but could not update the lobby/)).toBeVisible();
  const corrected = [{ name: "Wastes", quantity: 99 }];
  expect(decksFor(user.id).find(({ id }) => id === deck.id)?.cards).toEqual(corrected);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("heading", { name: room.name })).toBeVisible();
  expect(screen.getByRole("button", { name: "Set Ready" })).toBeEnabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(submitDeck).toHaveBeenCalledWith(expect.objectContaining({ id: deck.id, cards: corrected }));
  expect(enter).not.toHaveBeenCalled();
});
