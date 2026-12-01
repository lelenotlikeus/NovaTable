import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { currentUser, decksFor } from "../infrastructure/localPlatform";
import { remoteApi, REMOTE_SESSION_EXPIRED, storeRemoteToken } from "../infrastructure/remoteApi";
import { App } from "./App";

vi.hoisted(() => { vi.stubEnv("VITE_API_URL", "/api"); });

const user = { id: "pilot", username: "pilot", email: "pilot@example.test", displayName: "Pilot", avatar: "PI", presence: "online" };
const friend = { id: "mira", username: "mira", displayName: "Mira", avatar: "MI", presence: "online" };
const empty = { friends: [], requests: [], sent: [] };
const json = (data: unknown, status = 200) => Response.json(data, { status });
const unauthorised = () => json({ error: "Please log in again." }, 401);

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("resumes a saved two-player Forge Commander game and shows both command zones", async () => {
  localStorage.setItem("novatable.session.v1", user.id);
  localStorage.setItem("novatable.cards.installed.v2", JSON.stringify({ count: 10, version: "qa", artworkRevision: 1 }));
  localStorage.setItem("novatable.platform.v1", JSON.stringify({
    accounts: [{ ...user, passwordHash: "remote", createdAt: 1 }], directory: [], friendships: [], lobbies: [], invites: [], decks: [],
  }));
  storeRemoteToken("valid-token");
  const players = [user, friend].map((player) => ({ id: player.id, name: player.displayName, avatar: player.avatar,
    local: player.id === user.id, commander: "Isamaru", cards: [] }));
  localStorage.setItem(`novatable.active-game.${user.id}`, JSON.stringify({
    gameId: "resume-duel", players, lobbyName: "Commander Night", startingLife: 40, seed: 1, engine: "forge", leagueEligible: false,
  }));
  const state = { status: "playing", type: "priority", prompt: 7, seat: user.id, activeSeat: user.id,
    phase: "MAIN1", turn: 1, stack: [], hand: [], choices: ["pass"], pending: false,
    players: players.map((player, index) => ({ id: player.id, life: 40, handCount: 7, libraryCount: 92,
      battlefield: [], graveyard: [], exile: [], command: [{ id: index + 10, name: "Isamaru", tapped: false }] })),
  };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === "/api/games/resume-duel/forge" ? json(state) : json([])));
  render(<App />);
  const table = within(await screen.findByRole("main", { name: "Forge Commander table" }));
  const pilot = within(await table.findByRole("region", { name: "Pilot battlefield" }));
  expect(pilot.getByRole("button", { name: "Command 1" })).toBeInTheDocument();
  const rival = within(table.getByRole("region", { name: "Mira battlefield" }));
  expect(rival.getByRole("button", { name: "Command 1" })).toBeInTheDocument();
  expect(table.getByRole("button", { name: "Pass priority" })).toBeEnabled();
});

it("returns to login after the current token is rejected while sending a friend request and preserves decks", async () => {
  localStorage.setItem("novatable.session.v1", user.id);
  localStorage.setItem("novatable.cards.installed.v2", JSON.stringify({ count: 10, version: "qa", artworkRevision: 1 }));
  localStorage.setItem("novatable.platform.v1", JSON.stringify({
    accounts: [{ ...user, passwordHash: "remote", createdAt: 1 }], directory: [], friendships: [], lobbies: [], invites: [],
    decks: [{ id: "deck", ownerId: user.id, name: "Saved deck", commander: "Atraxa", cards: [] }],
  }));
  storeRemoteToken("expired-token");
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/login") return json({ user, token: "renewed-token" });
    if (path === "/api/me") return json({ user });
    if (path === "/api/users/mira") return json(friend);
    if (path === "/api/friends") return init?.method === "POST" ? unauthorised() : json(empty);
    return json([]);
  }));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /^Friends$/ }));
  await screen.findByRole("region", { name: "Your friends" });
  const search = within(screen.getByRole("region", { name: "Add a friend" }));
  fireEvent.change(search.getByRole("textbox", { name: "NovaTable username" }), { target: { value: "@mira" } });
  fireEvent.click(search.getByRole("button", { name: "Find player" }));
  fireEvent.click(await search.findByRole("button", { name: "Send friend request" }));
  expect(await screen.findByRole("heading", { name: "Sign in to play" })).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Your online session ended");
  expect(currentUser()).toBeNull();
  expect(localStorage.getItem("novatable.remote-token.v1")).toBeNull();
  expect(decksFor(user.id).map((deck) => deck.name)).toEqual(["Saved deck"]);
  fireEvent.change(screen.getByLabelText("Email or username"), { target: { value: user.username } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password123" } });
  fireEvent.click(within(screen.getByLabelText("Password").closest("form")!).getByRole("button", { name: "Login" }));
  expect(await screen.findByRole("button", { name: /^Friends$/ })).toBeVisible();
  expect(localStorage.getItem("novatable.remote-token.v1")).toBe("renewed-token");
});

it("keeps a new login when an older request reports the previous token expired", async () => {
  const invalidated = vi.fn();
  window.addEventListener(REMOTE_SESSION_EXPIRED, invalidated);
  let respond!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { respond = resolve; })));
  storeRemoteToken("old-token");
  try {
    const request = remoteApi("/friends");
    storeRemoteToken("new-token");
    respond(unauthorised());
    await expect(request).rejects.toThrow("Please log in again.");
    expect(invalidated).not.toHaveBeenCalled();
    expect(localStorage.getItem("novatable.remote-token.v1")).toBe("new-token");
  } finally {
    window.removeEventListener(REMOTE_SESSION_EXPIRED, invalidated);
  }
});
