import { afterEach, expect, it, vi } from "vitest";
import { TABLE_IDLE_MS, TableClosedError } from "../../shared/table-idle.mjs";
import type { UserProfile } from "../domain/platform/types";
import { actCube, listCubes, newCube, readCube } from "./cube";
import { addDevelopmentPlayer, createLobby, findLobbyById, publicLobbies, touchLocalLobby } from "./localPlatform";

const host: UserProfile = { id: "local-host", username: "local", displayName: "Local", avatar: "LO", presence: "online" };
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

it("drops a local Commander lobby at five minutes unless somebody acts", () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const lobby = createLobby(host, { name: "Commander Night", format: "Commander", privacy: "public",
    maxPlayers: 4, spectatorsAllowed: false, startingLife: 40, password: "", description: "", bracket: 3 });
  clock.mockReturnValue(start + TABLE_IDLE_MS - 1);
  expect(publicLobbies().map(({ id }) => id)).toContain(lobby.id);
  addDevelopmentPlayer(lobby.id); // The host's action, not the presence of a bot, resets the timer.
  clock.mockReturnValue(start + TABLE_IDLE_MS * 2 - 2);
  expect(findLobbyById(lobby.id)?.players).toHaveLength(2);
  clock.mockReturnValue(start + TABLE_IDLE_MS * 2 - 1);
  expect(findLobbyById(lobby.id)).toBeNull();
  expect(() => touchLocalLobby(lobby.id)).toThrow(TableClosedError);
});

it("does not let a local Cube draft survive by polling, even with a bot in the pod", async () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const cube = await newCube(host, "Local draft", 2);
  await actCube(cube.id, host, { type: "add-dev" });
  await actCube(cube.id, host, { type: "start" });
  clock.mockReturnValue(start + TABLE_IDLE_MS - 1);
  expect((await readCube(cube.id, host)).phase).toBe("drafting");
  clock.mockReturnValue(start + TABLE_IDLE_MS);
  expect(await listCubes(host)).toEqual([]);
  await expect(readCube(cube.id, host)).rejects.toBeInstanceOf(TableClosedError);
});
