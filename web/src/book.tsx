import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ApiError, api, type Card } from "./api";
import { go, href } from "./router";
import { setHandle, usePlayer } from "./session";
import { Preview } from "./crowd";
import { CardGrid, GridSkeleton, Problem, errorText } from "./ui";

const HANDLE = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const tidy = (value: string) => value.trim().toLowerCase().replace(/\s+/g, "-");

function Rename({ handle }: { handle: string }) {
  const [value, setValue] = useState(handle);
  const [error, setError] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");

  async function save(event: FormEvent) {
    event.preventDefault();
    const next = tidy(value);
    if (!HANDLE.test(next)) {
      setError("3 to 24 letters, digits, - or _, starting with a letter or digit.");
      return;
    }
    setError("");
    setState("saving");
    try {
      const saved = await api.rename(next);
      setHandle(saved.handle);
      setValue(saved.handle);
      setState("saved");
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? "Someone has that name. Try another." : errorText(e));
      setState("idle");
    }
  }

  return (
    <form className="rename" onSubmit={save} noValidate>
      <label htmlFor="handle">Your name here</label>
      <div className="name-row">
        <input
          id="handle"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setState("idle");
          }}
          onBlur={() => value && !HANDLE.test(tidy(value)) && setError("3 to 24 letters, digits, - or _.")}
          autoComplete="nickname"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="done"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "handle-error" : undefined}
        />
        <button type="submit" className="button quiet" disabled={state === "saving" || tidy(value) === handle}>
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "Save name"}
        </button>
      </div>
      {error ? (
        <p id="handle-error" className="field-error">
          {error}
        </p>
      ) : null}
    </form>
  );
}

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Days in a row with a drawing, ending today, or yesterday if today isn't drawn yet. */
function streakOf(days: Set<string>): number {
  let cursor = Date.now();
  if (!days.has(isoDay(cursor))) cursor -= DAY_MS;
  let count = 0;
  while (days.has(isoDay(cursor))) {
    count++;
    cursor -= DAY_MS;
  }
  return count;
}

function Calendar({ drawings }: { drawings: Card[] }) {
  const byDay = new Map(drawings.map((d) => [d.day, d]));
  const days = Array.from({ length: 28 }, (_, i) => isoDay(Date.now() - (27 - i) * DAY_MS));
  const streak = streakOf(new Set(byDay.keys()));
  return (
    <div className="calendar-block">
      <p className="streak">
        {streak > 1 ? (
          <>
            <span className="num">{streak}</span> days in a row
          </>
        ) : streak === 1 ? (
          "Day one. Draw tomorrow to start a streak."
        ) : (
          "No streak yet. Today's prompt is open."
        )}
      </p>
      <ol className="calendar" aria-label="The last 28 days">
        {days.map((day) => {
          const card = byDay.get(day);
          return (
            <li key={day} data-today={day === isoDay(Date.now())}>
              {card ? (
                <a href={href(`/d/${card.id}`)} aria-label={`${day}: ${card.caption || card.prompt}`}>
                  <Preview path={card.preview} className="calendar-art" />
                </a>
              ) : (
                <span aria-label={`${day}: nothing`} />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function BookPage({ id }: { id: string }) {
  const { player } = usePlayer();
  const [book, setBook] = useState<{ handle: string; drawings: Card[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const mine = player?.id === id;

  const load = useCallback(() => {
    setError(null);
    api.sketchbook(id).then(setBook, setError);
  }, [id]);
  useEffect(load, [load]);

  if (error) return <section className="page">{<Problem error={error} onRetry={load} />}</section>;

  return (
    <section className="page" aria-busy={!book}>
      <p className="kicker">{mine ? "Your sketchbook" : "Sketchbook"}</p>
      <h1 className="page-title">{mine ? player.handle : (book?.handle ?? "\u00a0")}</h1>
      {mine && player && <Rename handle={player.handle} />}
      {book && book.drawings.length > 0 ? <Calendar drawings={book.drawings} /> : null}
      {!book ? (
        <GridSkeleton />
      ) : book.drawings.length === 0 ? (
        <p className="empty">
          {mine ? (
            <>
              Nothing here yet. <a href={href("/draw")}>Draw today's prompt</a> and it starts here.
            </>
          ) : (
            "Nothing here yet."
          )}
        </p>
      ) : (
        <CardGrid cards={book.drawings} />
      )}
    </section>
  );
}

export function SearchPage({ q }: { q: string }) {
  const [value, setValue] = useState(q);
  const [result, setResult] = useState<{ q: string; drawings: Card[] } | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => setValue(q), [q]);

  useEffect(() => {
    const query = value.trim();
    if (query.length < 2) {
      setResult(null);
      return;
    }
    const timer = setTimeout(() => {
      if (query !== q) go(`/search?q=${encodeURIComponent(query)}`, true);
      setError(null);
      api.search(query).then(setResult, setError);
    }, 280);
    return () => clearTimeout(timer);
  }, [value, q]);

  const query = value.trim();
  return (
    <section className="page">
      <h1 className="page-title">Search</h1>
      <form role="search" className="search" onSubmit={(e) => e.preventDefault()}>
        <label htmlFor="q" className="sr-only">
          Search drawings
        </label>
        <input
          id="q"
          type="search"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="pancake, dragon, a name…"
          enterKeyHint="search"
          autoComplete="off"
          autoFocus
        />
      </form>
      <div aria-live="polite">
        {error ? (
          <Problem error={error} />
        ) : query.length < 2 ? (
          <p className="empty">Search titles, prompts and names. Typos are fine.</p>
        ) : !result || result.q !== query ? (
          <GridSkeleton count={4} />
        ) : result.drawings.length === 0 ? (
          <p className="empty">Nothing called that yet.</p>
        ) : (
          <CardGrid cards={result.drawings} />
        )}
      </div>
    </section>
  );
}
