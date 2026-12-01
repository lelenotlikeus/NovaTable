import { TABLE_CLOSED_CODE, TableClosedError } from "../../shared/table-idle.mjs";

const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "");
const TOKEN_KEY = "novatable.remote-token.v1";

export const remoteApiEnabled = Boolean(API_URL);
export const REMOTE_SESSION_EXPIRED = "novatable:remote-session-expired";

export function storeRemoteToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearRemoteToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export async function remoteApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!API_URL) throw new Error("NovaTable online services are not configured.");
  const token = localStorage.getItem(TOKEN_KEY);
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(15000),
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers
    }
  });
  const result = await response.json().catch(() => ({})) as { error?: string; code?: string };
  // An old response must not clear a newer sign-in.
  if (response.status === 401 && result?.error === "Please log in again." && localStorage.getItem(TOKEN_KEY) === token) {
    clearRemoteToken();
    window.dispatchEvent(new Event(REMOTE_SESSION_EXPIRED));
  }
  if (response.status === 410 && result.code === TABLE_CLOSED_CODE) throw new TableClosedError(result.error);
  if (!response.ok) throw new Error(result.error || `NovaTable service error (${response.status}).`);
  return result as T;
}
