import type { FriendSnapshot } from "../domain/platform/types";
import * as local from "./localPlatform";
import { remoteApi, remoteApiEnabled } from "./remoteApi";
import { publicProfile } from "./remoteLobby";

export async function readFriends(userId: string) {
  if (!remoteApiEnabled) return local.friendSnapshot(userId);
  const result = await remoteApi<FriendSnapshot>("/friends");
  if (!Array.isArray(result?.friends) || !Array.isArray(result?.requests) || !Array.isArray(result?.sent)) {
    throw new Error("Online friends are not available on this server yet.");
  }
  return result;
}

export async function findFriend(username: string, userId: string) {
  if (remoteApiEnabled) return publicProfile(username);
  return local.searchUsers(username, userId).find((user) => user.username.toLowerCase() === username) ?? null;
}

export async function requestFriend(userId: string, toId: string) {
  if (remoteApiEnabled) return remoteApi<FriendSnapshot>("/friends", { method: "POST", body: JSON.stringify({ toId }) });
  local.sendFriendRequest(userId, toId);
  return local.friendSnapshot(userId);
}

export async function respondToFriend(userId: string, requestId: string, accept: boolean) {
  if (remoteApiEnabled) return remoteApi<FriendSnapshot>(`/friends/${encodeURIComponent(requestId)}`, { method: "POST", body: JSON.stringify({ accept }) });
  local.answerFriendRequest(requestId, accept);
  return local.friendSnapshot(userId);
}
