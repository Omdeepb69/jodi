import { type ReactNode, useEffect, useState } from "react";
import { ApiError, type Card, Offline } from "./api";
import { Preview } from "./crowd";
import { dayLabel } from "./format";
import { href } from "./router";

export function useNow(every = 1000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError || error instanceof Offline) return error.message;
  return "Something went wrong. Try again.";
}

/** Shows children only after a short wait, so quick loads never flash a placeholder. */
export function Later({ children, after = 160 }: { children: ReactNode; after?: number }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), after);
    return () => clearTimeout(timer);
  }, [after]);
  return shown ? children : null;
}

export function Problem({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="problem" role="alert">
      <p>{errorText(error)}</p>
      {onRetry && (
        <button type="button" className="button quiet" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function CardGrid({ cards, showPrompt = true }: { cards: Card[]; showPrompt?: boolean }) {
  return (
    <ul className="cards">
      {cards.map((card) => (
        <li key={card.id}>
          <a className="card" href={href(`/d/${card.id}`)}>
            <Preview path={card.preview} className="card-art" />
            <span className="card-title">{card.caption || (showPrompt ? card.prompt : "untitled")}</span>
            <span className="card-meta">
              {showPrompt && card.caption ? `${card.prompt}, ` : ""}
              {card.handle}, {dayLabel(card.day)}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

export function GridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <Later>
      <ul className="cards" aria-hidden="true">
        {Array.from({ length: count }, (_, i) => (
          <li key={i}>
            <div className="card skeleton">
              <span className="card-art" />
              <span className="card-title">&nbsp;</span>
              <span className="card-meta">&nbsp;</span>
            </div>
          </li>
        ))}
      </ul>
    </Later>
  );
}
