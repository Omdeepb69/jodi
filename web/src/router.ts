import { useSyncExternalStore } from "react";

export type Route =
  | { name: "today" }
  | { name: "draw" }
  | { name: "drawing"; id: string; fresh: boolean }
  | { name: "book"; id: string }
  | { name: "search"; q: string }
  | { name: "play"; code: string }
  | { name: "room"; code: string }
  | { name: "missing" };

function parse(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const params = new URLSearchParams(query);
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return { name: "today" };
  if (parts[0] === "draw" && parts.length === 1) return { name: "draw" };
  if (parts[0] === "d" && parts[1] && /^[A-Za-z0-9_-]{10}$/.test(parts[1])) {
    return { name: "drawing", id: parts[1], fresh: params.has("new") };
  }
  if (parts[0] === "p" && parts[1] && /^[A-Za-z0-9_-]{12}$/.test(parts[1])) return { name: "book", id: parts[1] };
  if (parts[0] === "search") return { name: "search", q: params.get("q") ?? "" };
  if (parts[0] === "play" && parts.length === 1) return { name: "play", code: (params.get("code") ?? "").toUpperCase() };
  if (parts[0] === "r" && parts[1] && /^[A-Za-z]{5}$/.test(parts[1])) return { name: "room", code: parts[1].toUpperCase() };
  return { name: "missing" };
}

let current = { hash: location.hash, route: parse(location.hash) };

export function useRoute(): { hash: string; route: Route } {
  return useSyncExternalStore(
    (listener) => {
      const on = () => {
        current = { hash: location.hash, route: parse(location.hash) };
        listener();
      };
      addEventListener("hashchange", on);
      return () => removeEventListener("hashchange", on);
    },
    () => current,
  );
}

export function go(path: string, replace = false) {
  const hash = `#${path}`;
  if (replace) {
    history.replaceState(null, "", hash);
    dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    location.hash = path;
  }
}

export const href = (path: string) => `#${path}`;
