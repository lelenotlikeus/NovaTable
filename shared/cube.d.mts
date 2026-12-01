export interface CubeSeat { id: string; name: string; avatar: string; bot: boolean; ready: boolean; pool: string[]; deck: string[] }
export interface CubeMatch { id: string; round: number; players: (string | null)[]; winnerId: string | null; seed: number; votes: Record<string, string>; decks?: Record<string, string[]>; gameNumber?: number; gameWins?: Record<string, number> }
export interface CubeState { id: string; name: string; hostId: string; size: number; engine?: "tabletop" | "forge"; seed: number; phase: "waiting" | "drafting" | "building" | "playing" | "finished"; round: number; pick: number; players: CubeSeat[]; stock: string[]; packs: string[][]; pending: Record<string, string>; matches: CubeMatch[]; revision: number; championId: string | null; lastActivityAt?: number }
export interface CubeView extends Omit<CubeState, "stock" | "packs" | "pending" | "players" | "seed"> { players: (Omit<CubeSeat, "pool" | "deck"> & { poolCount: number })[]; me: CubeSeat; pack: string[]; locked: boolean; waitingFor: string[] }
export const basicLands: string[];
export function createCube(id: string, user: { id: string; displayName?: string; name?: string; username?: string; avatar?: string }, input: { name: string; size: number; engine?: CubeState["engine"] }, seed: number, list: string[]): CubeState;
export function cubeGameId(match: CubeMatch): string;
export function cubeGameNumber(match: CubeMatch): number;
export function cubeGameSeed(match: CubeMatch): number;
export function settleForgeCubeMatch(previous: CubeState, matchId: string, gameId: string, winnerId: string): CubeState;
export function cubeAction(previous: CubeState, user: { id: string; displayName?: string; name?: string; username?: string; avatar?: string }, input: Record<string, unknown>): CubeState;
export function cubeView(cube: CubeState, userId: string): CubeView;
