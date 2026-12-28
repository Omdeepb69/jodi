import { type CSSProperties, useEffect, useRef } from "react";
import type { Card } from "./api";
import { prefersReducedMotion } from "./ink";

/** Depth planes, nearest first. Only the focal plane is sharp; the far ones fade into the light. */
const PLANES = [
  { size: 260, opacity: 0.3, drift: 30 },
  { size: 160, opacity: 0.5, drift: 18 },
  { size: 104, opacity: 0.92, drift: 9 },
  { size: 66, opacity: 0.55, drift: 4 },
  { size: 42, opacity: 0.32, drift: 1.5 },
];

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++)
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function plane(h: number): number {
  const r = (h % 1000) / 1000;
  if (r < 0.07) return 0;
  if (r < 0.22) return 1;
  if (r < 0.52) return 2;
  if (r < 0.8) return 3;
  return 4;
}

export function Preview({
  path,
  className,
  style,
}: {
  path: string;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      className={className}
      style={style}
      viewBox="0 0 100 100"
      aria-hidden="true"
      focusable="false"
    >
      <path d={path} />
    </svg>
  );
}

/**
 * A day's drawings as a field seen through a macro lens. `focus` names the sharp plane:
 * 2 is the middle, a large number throws everything out of focus.
 */
export function CrowdField({
  cards,
  focus = 2,
  className = "",
}: {
  cards: Pick<Card, "id" | "preview">[];
  focus?: number;
  className?: string;
}) {
  const field = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = field.current;
    if (
      !element ||
      prefersReducedMotion() ||
      !matchMedia("(hover: hover) and (pointer: fine)").matches
    )
      return;
    let frame = 0;
    const move = (event: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        element.style.setProperty(
          "--px",
          ((event.clientX / innerWidth) * 2 - 1).toFixed(3),
        );
        element.style.setProperty(
          "--py",
          ((event.clientY / innerHeight) * 2 - 1).toFixed(3),
        );
      });
    };
    addEventListener("pointermove", move, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("pointermove", move);
    };
  }, []);

  const byPlane: { card: Pick<Card, "id" | "preview">; h: number }[][] =
    PLANES.map(() => []);
  for (const card of cards) {
    const h = hash(card.id);
    byPlane[plane(h)]?.push({ card, h });
  }

  return (
    <div ref={field} className={`crowd ${className}`} aria-hidden="true">
      {PLANES.map((p, i) => {
        const blur = Math.abs(i - focus) * 3.4 + (i === 0 ? 2.5 : 0);
        const style = {
          "--blur": `${blur.toFixed(1)}px`,
          "--drift": p.drift,
          opacity: p.opacity,
        } as CSSProperties;
        return (
          <div key={i} className="crowd-plane" style={style}>
            {byPlane[i]?.map(({ card, h }) => (
              <Preview
                key={card.id}
                path={card.preview}
                className="crowd-item"
                style={{
                  left: `${((h >>> 10) % 1000) / 10}%`,
                  top: `${((h >>> 20) % 1000) / 10}%`,
                  width: p.size,
                  height: p.size,
                  rotate: `${((h >>> 4) % 25) - 12}deg`,
                }}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}
