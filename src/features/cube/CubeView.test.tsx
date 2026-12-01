import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CubeView } from "./CubeView";
import type { UserProfile } from "../../domain/platform/types";
import * as cubeApi from "../../infrastructure/cube";
import * as remote from "../../infrastructure/remoteApi";
import type { CubeView as CubeSession } from "../../../shared/cube.mjs";

vi.mock("../cards/CardArtwork", async (original) => ({ ...await original<typeof import("../cards/CardArtwork")>(), useCardRecord: () => null }));
vi.mock("../../infrastructure/cardDatabase", () => ({ getCardByName: async () => null }));
const user: UserProfile = { id: "cube-ui-user", username: "tester", displayName: "Tester", avatar: "TE", presence: "online" };
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it("goes from a local cube lobby through 45 picks and deck building to a resumable 1v1 board and winner", async () => {
  render(<CubeView user={user} />);
  fireEvent.change(screen.getByLabelText("Players"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Create Vintage Cube lobby" }));
  fireEvent.click(await screen.findByRole("button", { name: "Add dev player" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Start draft" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Start draft" }));
  const firstPack = await screen.findAllByRole("button", { name: /^Draft (?!menu$)/ });
  fireEvent.contextMenu(firstPack[0]);
  const artwork = screen.getByRole("menuitem", { name: "Change artwork…" });
  expect(artwork).toHaveFocus();
  fireEvent.keyDown(artwork, { key: "Escape" });
  expect(firstPack[0]).toHaveFocus();
  expect(screen.getByRole("heading", { name: /^Pack / })).toHaveTextContent("Pick 1 / 15");
  for (let i = 0; i < 45; i++) {
    await waitFor(() => expect(screen.getByRole("heading", { name: /^Pack / })).toHaveTextContent(`Pick ${i % 15 + 1} / 15`));
    const picks = await screen.findAllByRole("button", { name: /^Draft (?!menu$)/ });
    await waitFor(() => expect(picks[0]).toBeEnabled()); fireEvent.click(picks[0]);
  }
  await screen.findByText("Basic lands");
  expect(screen.getAllByRole("button", { name: /^Add / })).toHaveLength(45);
  const selected = screen.getAllByRole("button", { name: /^Add / }).slice(0, 23);
  selected.forEach((button) => fireEvent.click(button));
  fireEvent.change(screen.getByLabelText("Island"), { target: { value: "17" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit 40-card deck" }));
  fireEvent.click(await screen.findByRole("button", { name: "Enter / resume duel" }));
  await waitFor(() => expect(document.querySelector(".duel-screen")).toBeInTheDocument());
  expect(document.querySelectorAll(".opponent-board")).toHaveLength(1);
  expect(document.querySelector(".commander-zone")).toBeNull();
  expect(document.querySelectorAll(".life-stepper strong")[0]).toHaveTextContent("20");
  fireEvent.click(screen.getByRole("button", { name: "Draw X" }));
  const dialog = screen.getByRole("dialog", { name: "Draw cards" });
  fireEvent.change(within(dialog).getByLabelText("Number of cards"), { target: { value: "7" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  expect(document.querySelector(".local-hand > span")).toHaveTextContent("7");
  fireEvent.click(screen.getByRole("button", { name: "Back to bracket" }));
  fireEvent.click(await screen.findByRole("button", { name: "Enter / resume duel" }));
  await waitFor(() => expect(document.querySelector(".local-hand > span")).toHaveTextContent("7"));
  fireEvent.click(screen.getByRole("button", { name: "Back to bracket" }));
  fireEvent.click(await screen.findByRole("button", { name: "Winner: Tester" }));
  expect(await screen.findByRole("heading", { name: "Champion · Tester" })).toBeInTheDocument();
}, 20000);

it("opens the Forge tournament board directly, without showing decks or manual voting", async () => {
  const rival = { id: "cube-ui-rival", name: "Rival", avatar: "R", bot: false, ready: true, poolCount: 45 };
  const mine = { id: user.id, name: user.displayName, avatar: user.avatar, bot: false, ready: true, poolCount: 45 };
  const match = { id: "pod-r1-m0", round: 1, players: [user.id, rival.id], winnerId: null, seed: 12, votes: {} };
  const cube: CubeSession = { id: "POD", name: "Forge Night", hostId: user.id, size: 2, engine: "forge", phase: "playing", round: 3, pick: 0, revision: 50,
    players: [mine, rival], matches: [match], championId: null, me: { ...mine, pool: [], deck: Array(40).fill("Island") }, pack: [], locked: false, waitingFor: [] };
  const read = vi.spyOn(cubeApi, "readCube").mockResolvedValue(cube);
  const enter = vi.spyOn(cubeApi, "enterCubeMatch").mockResolvedValue({ gameId: match.id, engine: "forge" });
  const engine = vi.spyOn(remote, "remoteApi").mockResolvedValue({ status: "finished", winner: user.id });
  localStorage.setItem(`novatable.cube.active.${user.id}`, cube.id);
  render(<CubeView user={user} />);
  fireEvent.click(await screen.findByRole("button", { name: "Enter Forge duel" }));
  expect(enter).toHaveBeenCalledWith(cube.id, match.id);
  expect(await screen.findByRole("heading", { name: "Tester wins" })).toBeInTheDocument();
  expect(screen.getByText("Forge recorded the result in the bracket.")).toBeInTheDocument();
  expect(engine).toHaveBeenCalledExactlyOnceWith(`/games/${match.id}/forge`);
  expect(screen.queryByRole("button", { name: "Start Forge" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Winner:/ })).not.toBeInTheDocument();
  read.mockResolvedValue({ ...cube, phase: "finished", revision: 51, championId: user.id, matches: [{ ...match, winnerId: user.id }] });
  fireEvent.click(screen.getByRole("button", { name: "Back to bracket" }));
  expect(await screen.findByRole("heading", { name: "Champion · Tester" }, { timeout: 2500 })).toBeInTheDocument();
});
