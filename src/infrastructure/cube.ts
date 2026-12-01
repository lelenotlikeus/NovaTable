import { createCube, cubeAction, cubeGameId, cubeGameNumber, cubeGameSeed, cubeView, type CubeState, type CubeView } from "../../shared/cube.mjs";
import vintageCube from "../../shared/vintage-cube.json";
import type { UserProfile } from "../domain/platform/types";
import { remoteApi, remoteApiEnabled } from "./remoteApi";
import { TABLE_IDLE_MS, TableClosedError } from "../../shared/table-idle.mjs";

const key = "novatable.cube.sessions.v1";
function localCubes(): Record<string, CubeState> {
  const cubes = JSON.parse(localStorage.getItem(key) || "{}") as Record<string, CubeState>;
  const now = Date.now();
  let changed = false;
  for (const cube of Object.values(cubes)) {
    if (cube.lastActivityAt === undefined) { cube.lastActivityAt = now; changed = true; }
    if (now - cube.lastActivityAt < TABLE_IDLE_MS) continue;
    delete cubes[cube.id];
    for (const { id } of cube.players) {
      localStorage.removeItem(`novatable.cube.active.${id}.deck.${cube.id}`);
      for (const match of cube.matches) {
        for (let gameNumber = 1; gameNumber <= (match.gameNumber ?? 1); gameNumber++)
          localStorage.removeItem(`novatable.cube.game.${cubeGameId({ ...match, gameNumber })}.${id}`);
      }
    }
    changed = true;
  }
  if (changed) localStorage.setItem(key, JSON.stringify(cubes));
  return cubes;
}
const post = <T>(path: string, input: object) => remoteApi<T>(path, { method: "POST", body: JSON.stringify(input) });
export async function listCubes(user: UserProfile): Promise<Array<{ id: string; name: string; phase: string }>> {
  return remoteApiEnabled ? remoteApi("/cubes") : Object.values(localCubes()).filter((cube) => cube.players.some((p) => p.id === user.id)).map(({ id, name, phase }) => ({ id, name, phase }));
}
export async function newCube(user: UserProfile, name: string, size: number): Promise<CubeView> {
  if (remoteApiEnabled) return post("/cubes", { name, size });
  const cubes = localCubes(); const id = crypto.randomUUID().slice(0, 8).toUpperCase();
  cubes[id] = createCube(id, user, { name, size }, crypto.getRandomValues(new Uint32Array(1))[0], vintageCube.cards);
  cubes[id].lastActivityAt = Date.now();
  localStorage.setItem(key, JSON.stringify(cubes)); return cubeView(cubes[id], user.id);
}
export async function readCube(id: string, user: UserProfile): Promise<CubeView> {
  if (remoteApiEnabled) return remoteApi(`/cubes/${encodeURIComponent(id)}`);
  const cube = localCubes()[id]; if (!cube) throw new TableClosedError(); return cubeView(cube, user.id);
}
export async function actCube(id: string, user: UserProfile, action: Record<string, unknown>): Promise<CubeView> {
  if (remoteApiEnabled) return post(`/cubes/${encodeURIComponent(id)}/actions`, action);
  const cubes = localCubes(); if (!cubes[id]) throw new TableClosedError();
  cubes[id] = cubeAction(cubes[id], user, action);
  cubes[id].lastActivityAt = Date.now();
  localStorage.setItem(key, JSON.stringify(cubes)); return cubeView(cubes[id], user.id);
}
export function touchLocalCube(cubeId: string) {
  const cubes = localCubes(), cube = cubes[cubeId];
  if (!cube) throw new TableClosedError();
  cube.lastActivityAt = Date.now();
  localStorage.setItem(key, JSON.stringify(cubes));
}
export async function enterCubeMatch(cubeId: string, matchId: string) {
  if (remoteApiEnabled) return post<{ gameId: string; engine?: "forge" | "tabletop"; gameNumber?: number; gameSeed?: number }>(`/cubes/${encodeURIComponent(cubeId)}/matches/${encodeURIComponent(matchId)}`, {});
  const cube = localCubes()[cubeId];
  if (!cube) throw new TableClosedError();
  const match = cube.matches.find((entry) => entry.id === matchId);
  if (!match || match.winnerId || cube.phase !== "playing") throw new Error("This match is no longer active.");
  touchLocalCube(cubeId);
  return { gameId: cubeGameId(match), engine: "tabletop" as const, gameNumber: cubeGameNumber(match), gameSeed: cubeGameSeed(match) };
}
