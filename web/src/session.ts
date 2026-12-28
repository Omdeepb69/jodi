import { useSyncExternalStore } from "react";
import { ApiError, api } from "./api";

export type Player = { id: string; handle: string; token: string };
type State = { player: Player | null; today: string | null | undefined };

const KEY = "jodi.player";
const listeners = new Set<() => void>();

function read(): Player | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (value && typeof value === "object" && "id" in value && "handle" in value && "token" in value) {
      return value as Player;
    }
  } catch {
    localStorage.removeItem(KEY);
  }
  return null;
}

let state: State = { player: read(), today: undefined };

function set(next: Partial<State>) {
  state = { ...state, ...next };
  if (state.player) localStorage.setItem(KEY, JSON.stringify(state.player));
  else localStorage.removeItem(KEY);
  for (const listener of listeners) listener();
}

export function getToken(): string | null {
  return state.player?.token ?? null;
}

export function usePlayer(): State {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

let refreshing: Promise<void> | null = null;

export function refreshSession(): Promise<void> {
  if (!state.player) {
    set({ today: null });
    return Promise.resolve();
  }
  refreshing ??= api
    .me()
    .then((me) => set({ player: { id: me.id, handle: me.handle, token: me.token }, today: me.today }))
    .catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) set({ player: null, today: null });
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function ensurePlayer(): Promise<Player> {
  if (state.player) return state.player;
  const player = await api.newPlayer();
  set({ player, today: null });
  return player;
}

export function setHandle(handle: string) {
  if (state.player) set({ player: { ...state.player, handle } });
}

export function setToday(id: string | null) {
  set({ today: id });
}
