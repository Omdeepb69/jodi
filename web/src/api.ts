import { getToken } from "./session";

export type Point = [x: number, y: number, t: number];

/** One pen stroke: its ink (a colour index), size (0 to 2) and points. */
export type Stroke = { i: number; w: number; p: Point[] };

export type Today = {
  day: string;
  prompt: string;
  closesAt: string;
  drawingNow: number;
  finished: number;
  seconds: number;
};

export type Card = {
  id: string;
  day: string;
  prompt: string;
  player: string;
  handle: string;
  caption: string;
  preview: string;
  durationMs: number;
  strokes: number;
};

export type Drawing = Omit<Card, "preview" | "strokes"> & { strokes: Stroke[]; room: string | null };

export type Twin =
  | { ready: false }
  | {
      ready: true;
      twin: Card | null;
      score: number | null;
      /** How alike, 0 to 100, on the server's calibrated scale. */
      alike: number;
      /** "twin" from 70%, "close" from 47%, "far" below: then no twin is claimed. */
      tier: Tier;
      mutual: boolean;
      source: "today" | "archive" | "room";
    };

export type Tier = "twin" | "close" | "far";

export type Me = { id: string; handle: string; today: string | null; token: string };
export type NewPlayer = { id: string; handle: string; token: string };
export type Started = { id: string; day: string; prompt: string; seconds: number };
export type InkBatch = { batch: number; strokes: { s: number; i: number; w: number; p: Point[] }[] };

export type RoomPlayer = { id: string; handle: string; done: boolean; score: number };
export type Room = {
  code: string;
  phase: "lobby" | "drawing" | "reveal" | "done";
  round: number;
  rounds: number;
  seconds: number;
  closesAt: number | null;
  prompt: string | null;
  host: string;
  version: number;
  players: RoomPlayer[];
  me: string;
  joined: boolean;
  soulmates: { players: [string, string]; rounds: number } | null;
  serverTime: number;
};
export type RoomDrawing = { id: string; round: number; prompt: string; closesAt: number; serverTime: number };
export type Pair = {
  player: string;
  drawing: string;
  preview: string;
  caption: string;
  twinPlayer: string | null;
  twin: string | null;
  score: number;
  alike: number;
  tier: Tier;
  mutual: boolean;
  points: number;
};
export type RoundResults =
  | { ready: false; round: number; shaped: number; drawings: number }
  | { ready: true; round: number; prompt: string; pairs: Pair[] };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

export class Offline extends Error {
  constructor() {
    super("Can't reach the server. It may be restarting: try again in a minute.");
  }
}

let base: Promise<string> | null = null;

/** Sent with every request to the server. On ngrok's free plan, it skips the warning page browsers get. */
export const SERVER_HEADERS: Readonly<Record<string, string>> = { "ngrok-skip-browser-warning": "1" };

/** The server's own address, without /api: share links and images live there. */
let root: Promise<string> | null = null;

export function serverRoot(): Promise<string> {
  root ??= fetch("./config.json", { cache: "no-store" })
    .then((response) => response.json() as Promise<{ api: string }>)
    .then((config) => config.api.replace(/\/$/, ""))
    .catch(() => {
      root = null;
      throw new Offline();
    });
  return root;
}

function apiBase(): Promise<string> {
  base ??= serverRoot()
    .then((server) => `${server}/api`)
    .catch(() => {
      base = null;
      throw new Offline();
    });
  return base;
}

function messageOf(status: number, detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object" && "message" in detail) return String(detail.message);
  if (Array.isArray(detail)) return "That didn't look right. Check it and try again.";
  if (status === 429) return "Lots of people at once. Wait a few seconds and try again.";
  if (status >= 500) return "The server had a problem. Try again in a moment.";
  return `The server answered ${status}.`;
}

async function request<T>(method: string, path: string, options: { body?: unknown; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { ...SERVER_HEADERS };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const token = options.auth ? getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetch(`${await apiBase()}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (error) {
    if (error instanceof Offline) throw error;
    throw new Offline();
  }
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data && typeof data === "object" && "detail" in data ? data.detail : undefined;
    throw new ApiError(response.status, messageOf(response.status, detail), detail);
  }
  return data as T;
}

export const api = {
  today: () => request<Today>("GET", "/today"),
  crowd: (day?: string, limit = 80) =>
    request<{ day: string; drawings: Card[] }>("GET", `/crowd?limit=${limit}${day ? `&day=${day}` : ""}`),
  search: (q: string) => request<{ q: string; drawings: Card[] }>("GET", `/search?q=${encodeURIComponent(q)}`),
  newPlayer: () => request<NewPlayer>("POST", "/players", { body: {} }),
  me: () => request<Me>("GET", "/players/me", { auth: true }),
  rename: (handle: string) =>
    request<{ id: string; handle: string }>("PATCH", "/players/me", { body: { handle }, auth: true }),
  sketchbook: (id: string) =>
    request<{ id: string; handle: string; drawings: Card[] }>("GET", `/players/${id}/sketchbook`),
  start: () => request<Started>("POST", "/drawings", { body: {}, auth: true }),
  ink: (id: string, batch: InkBatch) => request<void>("POST", `/drawings/${id}/ink`, { body: batch, auth: true }),
  finish: (id: string, caption: string, removed: number[]) =>
    request<{ id: string }>("POST", `/drawings/${id}/finish`, { body: { caption, removed }, auth: true }),
  drawing: (id: string) => request<Drawing>("GET", `/drawings/${id}`),
  twin: (id: string) => request<Twin>("GET", `/drawings/${id}/twin`),
  report: (id: string) => request<{ reported: boolean }>("POST", `/drawings/${id}/report`, { body: {}, auth: true }),
  remove: (id: string) => request<void>("DELETE", `/drawings/${id}`, { auth: true }),
  newRoom: (rounds: number, seconds: number) =>
    request<Room>("POST", "/rooms", { body: { rounds, seconds }, auth: true }),
  room: (code: string) => request<Room>("GET", `/rooms/${code}`, { auth: true }),
  joinRoom: (code: string) => request<Room>("POST", `/rooms/${code}/join`, { body: {}, auth: true }),
  leaveRoom: (code: string) => request<void>("POST", `/rooms/${code}/leave`, { body: {}, auth: true }),
  nextRound: (code: string) => request<Room>("POST", `/rooms/${code}/next`, { body: {}, auth: true }),
  roomDraw: (code: string) => request<RoomDrawing>("POST", `/rooms/${code}/draw`, { body: {}, auth: true }),
  results: (code: string, round: number) => request<RoundResults>("GET", `/rooms/${code}/rounds/${round}`, { auth: true }),
};

export async function shareLinks(id: string): Promise<{ page: string; image: string; replay: string }> {
  const server = await serverRoot();
  return { page: `${server}/s/${id}`, image: `${server}/share/${id}.png`, replay: `${server}/share/${id}.gif` };
}
