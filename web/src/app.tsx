import { useEffect, useRef } from "react";
import { BookPage, SearchPage } from "./book";
import { DrawPage } from "./draw";
import { RevealPage } from "./reveal";
import { PlayPage, RoomPage } from "./rooms";
import { href, useRoute } from "./router";
import { refreshSession, usePlayer } from "./session";
import { TodayPage } from "./today";

function Page() {
  const { route } = useRoute();
  switch (route.name) {
    case "today":
      return <TodayPage />;
    case "draw":
      return <DrawPage />;
    case "drawing":
      return <RevealPage key={route.id} id={route.id} fresh={route.fresh} />;
    case "book":
      return <BookPage key={route.id} id={route.id} />;
    case "search":
      return <SearchPage q={route.q} />;
    case "play":
      return <PlayPage code={route.code} />;
    case "room":
      return <RoomPage key={route.code} code={route.code} />;
    case "missing":
      return (
        <section className="page empty-page">
          <h1 className="page-title">Nothing at this address</h1>
          <a className="button primary" href={href("/")}>
            See today's prompt
          </a>
        </section>
      );
  }
}

export function App() {
  const { hash, route } = useRoute();
  const { player } = usePlayer();

  useEffect(() => {
    void refreshSession();
  }, []);

  const path = hash.split("?")[0];
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    window.scrollTo(0, 0);
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [path]);

  return (
    <>
      <button type="button" className="skip" onClick={() => document.getElementById("main")?.focus()}>
        Skip to content
      </button>
      <header className="top" data-route={route.name}>
        <a className="mark" href={href("/")} aria-label="Jodi, today's prompt">
          jodi
        </a>
        <nav aria-label="Main">
          <a href={href("/play")} aria-current={route.name === "play" || route.name === "room" ? "page" : undefined}>
            <span className="long">With friends</span>
            <span className="short" aria-hidden="true">
              Friends
            </span>
          </a>
          <a href={href("/search")} aria-current={route.name === "search" ? "page" : undefined}>
            Search
          </a>
          {player && (
            <a href={href(`/p/${player.id}`)} aria-current={route.name === "book" && route.id === player.id ? "page" : undefined}>
              <span className="long">{player.handle}</span>
              <span className="short" aria-hidden="true">
                Me
              </span>
            </a>
          )}
        </nav>
      </header>
      <main id="main" tabIndex={-1}>
        <Page />
      </main>
      {route.name !== "draw" && route.name !== "room" && (
        <footer className="foot">
          <p>
            Every drawing here is public, with the name you choose. No email, no password: your sketchbook lives in this
            browser. Three reports take a drawing down.
          </p>
        </footer>
      )}
    </>
  );
}
