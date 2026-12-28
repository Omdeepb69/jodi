import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { api, type Card, type Today } from "./api";
import { Preview } from "./crowd";
import { prefersReducedMotion } from "./ink";
import { clock, people, stack } from "./format";

import { href } from "./router";
import { usePlayer } from "./session";
import { CardGrid, GridSkeleton, Problem, useNow } from "./ui";

/** Two rows on a wide screen: enough to see the day, not a wall to scroll. */
const SHELF = 12;

const weekday = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

function left(ms: number): string {
  const minutes = Math.ceil(ms / 60000);
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} left`;
}

export function PromptStack({
  prompt,
  size = "hero",
}: {
  prompt: string;
  size?: "hero" | "small";
}) {
  const lines = stack(prompt);
  if (size === "small") {
    return <h1 className="prompt-stack small">{prompt}</h1>;
  }
  return (
    <h1
      className={`prompt-stack ${size}`}
      style={{ "--lines": lines.length } as CSSProperties}
      aria-label={prompt}
    >
      {lines.map((line, i) => (
        <span key={i} aria-hidden="true">
          {line}
        </span>
      ))}
    </h1>
  );
}

/** A stranger's drawing from today, drawn in stroke by stroke, then the next one. */
function Stranger({ cards }: { cards: Card[] }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (cards.length < 2 || prefersReducedMotion()) return;
    const timer = setInterval(() => setIndex((i) => i + 1), 5200);
    return () => clearInterval(timer);
  }, [cards.length]);
  const card = cards.length ? cards[index % cards.length] : undefined;

  return (
    <figure className="sheet theirs">
      <div className="sheet-paper">
        {card ? (
          <Preview
            key={`${card.id}-${index}`}
            path={card.preview}
            className="sheet-art"
          />
        ) : (
          <p className="sheet-empty">Nobody has drawn it yet.</p>
        )}
      </div>
      <figcaption>
        <span className="sheet-who">a stranger</span>
        {card ? (
          <a className="sheet-whose" href={href(`/d/${card.id}`)}>
            {card.caption || "untitled"}, by {card.handle}
          </a>
        ) : (
          <span className="sheet-whose">somewhere</span>
        )}
      </figcaption>
    </figure>
  );
}

function Yours({
  drawn,
  card,
}: {
  drawn: string | null;
  card: Card | undefined;
}) {
  return (
    <figure className="sheet yours">
      <div className="sheet-paper">
        {drawn && card ? (
          <Preview path={card.preview} className="sheet-art still" />
        ) : null}
        <a
          className="button primary big sheet-go"
          href={href(drawn ? `/d/${drawn}` : "/draw")}
        >
          {drawn ? "See your twin" : "Draw it"}
        </a>
      </div>
      <figcaption>
        <span className="sheet-who">you</span>
        <span className="sheet-whose">
          {drawn ? "drawn today" : "sixty seconds"}
        </span>
      </figcaption>
    </figure>
  );
}

export function TodayPage() {
  const { today: drawnToday } = usePlayer();
  const [today, setToday] = useState<Today | null>(null);
  const [crowd, setCrowd] = useState<Card[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const now = useNow();

  const load = useCallback(() => {
    setError(null);
    api.today().then(setToday, setError);
    api.crowd(undefined, 120).then((c) => setCrowd(c.drawings), setError);
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      api.today().then(setToday, () => undefined);
      api.crowd(undefined, 120).then(
        (c) => setCrowd(c.drawings),
        () => undefined,
      );
    }, 15000);
    return () => clearInterval(timer);
  }, [load]);

  if (error && !today) {
    return (
      <section className="today">
        <Problem error={error} onRetry={load} />
      </section>
    );
  }

  const closesIn = today ? Date.parse(today.closesAt) - now : 0;
  if (today && closesIn < -2000) load();
  const mine = crowd?.find((c) => c.id === drawnToday);
  const others = (crowd ?? []).filter((c) => c.id !== drawnToday);

  return (
    <>
      <section className="today" aria-busy={!today}>
        <p className="day-line">
          <span>{weekday.format(now)}</span>
          {today && closesIn > 0 ? <span>{left(closesIn)}</span> : null}
        </p>
        {today ? (
          <h1 className="today-prompt">{today.prompt}</h1>
        ) : (
          <div className="today-prompt skeleton-text" aria-hidden="true">
            <span>&nbsp;</span>
          </div>
        )}

        <div className="pair-stage">
          <Yours drawn={drawnToday ?? null} card={mine} />
          <span className="pair-sign" aria-hidden="true">
            ≈
          </span>
          <Stranger cards={others} />
        </div>

        <p className="today-lede">
          Everyone gets the same prompt and sixty seconds. Then Jodi finds the
          stranger whose drawing came out most like yours, and you watch both
          being drawn at once.
        </p>
        {today && (
          <p className="pulse" aria-live="polite">
            <span>
              {today.drawingNow > 0
                ? `${people(today.drawingNow, "person is", "people are")} drawing it right now.`
                : "Nobody is drawing it this second."}
            </span>{" "}
            <span>{people(today.finished, "drawing", "drawings")} so far.</span>{" "}
            <span>
              A new prompt in <span className="num">{clock(closesIn)}</span>.
            </span>
          </p>
        )}
      </section>

      <div className="below">
        <section className="how" aria-labelledby="how">
          <h2 id="how" className="section-title">
            How the matching works
          </h2>
          <p className="how-text">
            Jodi doesn't look at what you drew, only at how you laid it out on
            the paper: where the lines go, which way they run, how much of the
            sheet they fill. Two people who drew a plate and an egg can be
            strangers; a plate and a clock can be{" "}
            <strong className="them">twins</strong>.
          </p>
        </section>

        <section className="friends" aria-labelledby="friends">
          <h2 id="friends" className="section-title">
            Play it with friends
          </h2>
          <p className="how-text">
            A room with your people: everyone draws the same quick prompt, then
            you see who drew like whom. Closest pairs score. As many rounds as
            you like.
          </p>
          <a className="button primary" href={href("/play")}>
            Start a room
          </a>
        </section>
      </div>

      <section className="shelf" aria-labelledby="latest">
        <div className="shelf-head">
          <h2 id="latest">Drawn today</h2>
          <a className="link" href={href("/search")}>
            Search every drawing
          </a>
        </div>
        {crowd === null ? (
          <GridSkeleton />
        ) : crowd.length === 0 ? (
          <p className="empty">
            Nobody has drawn this yet. Go first: your twin will be whoever draws
            it next.
          </p>
        ) : (
          <>
            <CardGrid cards={crowd.slice(0, SHELF)} showPrompt={false} />
            {today && today.finished > SHELF ? (
              <p className="shelf-more">
                {people(today.finished - SHELF, "more drawing", "more drawings")} today.{" "}
                <a href={href("/search")}>Search them</a>
              </p>
            ) : null}
          </>
        )}
      </section>
    </>
  );
}
