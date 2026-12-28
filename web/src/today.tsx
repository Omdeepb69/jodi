import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { api, type Card, type Today } from "./api";
import { CrowdField } from "./crowd";
import { DOODLES } from "./doodles";
import { clock, people, stack } from "./format";
import { href } from "./router";
import { usePlayer } from "./session";
import { CardGrid, GridSkeleton, Later, Problem, useNow } from "./ui";

/** Two rows on a wide screen: enough to see the day, not a wall to scroll. */
const SHELF = 12;

export function PromptStack({
  prompt,
  size = "hero",
}: {
  prompt: string;
  size?: "hero" | "small";
}) {
  const lines = stack(prompt);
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

export function TodayPage() {
  const { today: drawnToday } = usePlayer();
  const [today, setToday] = useState<Today | null>(null);
  const [crowd, setCrowd] = useState<Card[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const now = useNow();

  const load = useCallback(() => {
    setError(null);
    api.today().then(setToday, setError);
    api.crowd(undefined, SHELF).then((c) => setCrowd(c.drawings), setError);
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      api.today().then(setToday, () => undefined);
      api.crowd(undefined, SHELF).then(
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

  return (
    <>
      <section className="today" aria-busy={!today}>
        <CrowdField cards={DOODLES} className="today-field" />
        <div className="today-words">
          <p className="kicker">Today's prompt</p>
          {today ? (
            <PromptStack prompt={today.prompt} />
          ) : (
            <Later>
              <div
                className="prompt-stack hero skeleton-text"
                aria-hidden="true"
              >
                <span>&nbsp;</span>
                <span>&nbsp;</span>
              </div>
            </Later>
          )}
          <div className="today-act">
            {drawnToday ? (
              <a className="button primary big" href={href(`/d/${drawnToday}`)}>
                See your twin
              </a>
            ) : (
              <a className="button primary big" href={href("/draw")}>
                Draw it in 60 seconds
              </a>
            )}
            <p className="lede">
              {drawnToday
                ? "You've drawn today's. Your twin can change until the prompt closes, as more people draw."
                : "Sixty seconds, six inks, one go. Then you meet the stranger whose drawing came out most like yours."}
            </p>
          </div>
          {today && (
            <p className="pulse" aria-live="polite">
              <span>
                {today.drawingNow > 0
                  ? `${people(today.drawingNow, "person is", "people are")} drawing it right now.`
                  : "Nobody is drawing it this second."}
              </span>{" "}
              <span>
                {people(today.finished, "drawing", "drawings")} so far.
              </span>{" "}
              <span>
                A new prompt in <span className="num">{clock(closesIn)}</span>.
              </span>
            </p>
          )}
        </div>
      </section>

      <section className="how" aria-labelledby="how">
        <h2 id="how" className="sr-only">
          How it works
        </h2>
        <ol className="steps">
          <li>
            <span className="step-num num">1</span>
            <p>
              <strong>Everyone gets the same prompt.</strong> A new one at
              midnight UTC. You have sixty seconds and one go.
            </p>
          </li>
          <li>
            <span className="step-num num">2</span>
            <p>
              <strong>Jodi reads the shape of your drawing,</strong> not what it
              is, and finds the stranger who laid theirs out the same way.
            </p>
          </li>
          <li>
            <span className="step-num num">3</span>
            <p>
              <strong>Watch both being drawn at once,</strong> then lay one on
              the other. Share the pair, and follow their twin to the next
              stranger.
            </p>
          </li>
        </ol>
      </section>

      <section className="friends" aria-labelledby="friends">
        <div>
          <h2 id="friends">Play it with friends</h2>
          <p>
            A room with your people: everyone draws the same quick prompt, then
            you see who drew like whom. Closest pairs score. Play as many rounds
            as you like.
          </p>
        </div>
        <a className="button primary big" href={href("/play")}>
          Start a room
        </a>
      </section>

      <section className="shelf" aria-labelledby="latest">
        <div className="shelf-head">
          <h2 id="latest">Drawn today</h2>
          <a className="link" href={href("/search")}>
            Search every drawing
          </a>
        </div>
        {crowd === null ? (
          <GridSkeleton count={SHELF} />
        ) : crowd.length === 0 ? (
          <p className="empty">
            Nobody has drawn this yet. Go first: your twin will be whoever draws
            it next.
          </p>
        ) : (
          <>
            <CardGrid cards={crowd} showPrompt={false} />
            {today && today.finished > crowd.length ? (
              <p className="shelf-more">
                {people(
                  today.finished - crowd.length,
                  "more drawing",
                  "more drawings",
                )}{" "}
                today. <a href={href("/search")}>Search them</a>
              </p>
            ) : null}
          </>
        )}
      </section>
    </>
  );
}
