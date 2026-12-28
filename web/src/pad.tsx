import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Point, Stroke } from "./api";
import { CANVAS, INKS, SIZES, asDrawn, inkColours, paint, prepare } from "./ink";
import type { Pen } from "./pen";

const MIN_STEP = 3;
/** How big each pen size looks on its button: in step with the strokes, but large enough to see. */
const DOTS = [5, 9, 16];
const TOOL_KEY = "jodi.tools";

function savedTools(): { ink: number; size: number } {
  try {
    const value = JSON.parse(localStorage.getItem(TOOL_KEY) ?? "{}") as { ink?: number; size?: number };
    return { ink: Math.min(INKS.length - 1, Math.max(0, value.ink ?? 0)), size: Math.min(2, Math.max(0, value.size ?? 1)) };
  } catch {
    return { ink: 0, size: 1 };
  }
}

/**
 * The paper, the pen and the tools. The parent owns the Pen and the clock; this draws.
 * `seconds` and `clock` start the border clock: a new `clock` value restarts it.
 */
export function DrawingPad({
  pen,
  active,
  seconds,
  clock,
  started,
  cover,
  label,
}: {
  pen: Pen | null;
  active: boolean;
  seconds: number;
  clock: string;
  started: number;
  cover?: ReactNode;
  label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const current = useRef<Stroke | null>(null);
  const [side, setSide] = useState(0);
  const [tools, setTools] = useState(savedTools);
  const [, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);

  useEffect(() => localStorage.setItem(TOOL_KEY, JSON.stringify(tools)), [tools]);

  const redraw = useCallback(() => {
    const element = canvas.current;
    const context = element && prepare(element);
    if (!context || !element) return;
    context.clearRect(0, 0, element.width, element.height);
    paint(context, pen?.visible() ?? [], Infinity, asDrawn(element.width));
  }, [pen]);

  useEffect(() => {
    const element = canvas.current;
    const paper = sheet.current;
    if (!element || !paper) return;
    const observer = new ResizeObserver(() => {
      redraw();
      setSide(paper.clientWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [redraw]);

  useEffect(redraw, [redraw]);

  const undo = useCallback(() => {
    if (!pen || !active) return;
    current.current = null;
    pen.undo();
    redraw();
    bump();
  }, [pen, active, redraw]);

  const redo = useCallback(() => {
    if (!pen || !active) return;
    pen.redo();
    redraw();
    bump();
  }, [pen, active, redraw]);

  useEffect(() => {
    if (!active) return;
    const keys = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      } else if (!mod && /^[1-6]$/.test(event.key)) {
        setTools((t) => ({ ...t, ink: Number(event.key) - 1 }));
      } else if (!mod && (event.key === "[" || event.key === "]")) {
        setTools((t) => ({ ...t, size: Math.min(2, Math.max(0, t.size + (event.key === "]" ? 1 : -1))) }));
      }
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, [active, undo, redo]);

  function toPoint(event: { clientX: number; clientY: number }, rect: DOMRect): Point {
    const x = Math.round(((event.clientX - rect.left) / rect.width) * CANVAS);
    const y = Math.round(((event.clientY - rect.top) / rect.height) * CANVAS);
    const t = Math.round(performance.now() - started);
    return [Math.min(CANVAS, Math.max(0, x)), Math.min(CANVAS, Math.max(0, y)), Math.max(0, t)];
  }

  function segment(stroke: Stroke, from: Point, to: Point) {
    const element = canvas.current;
    const context = element && prepare(element);
    if (!context || !element) return;
    paint(context, [{ i: stroke.i, w: stroke.w, p: [from, to] }], Infinity, asDrawn(element.width));
  }

  function down(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!active || !pen || pen.full || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = toPoint(event, event.currentTarget.getBoundingClientRect());
    const stroke = pen.begin(point, tools.ink, tools.size);
    current.current = stroke;
    segment(stroke, point, point);
    bump();
  }

  function move(event: ReactPointerEvent<HTMLCanvasElement>) {
    const stroke = current.current;
    if (!pen || !stroke || !active) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const events = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const e of events.length ? events : [event.nativeEvent]) {
      const point = toPoint(e, rect);
      const last = stroke.p[stroke.p.length - 1];
      if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) < MIN_STEP) continue;
      if (pen.full) return;
      pen.add(stroke, point);
      segment(stroke, last, point);
    }
  }

  function up() {
    current.current = null;
  }

  const colours = inkColours();

  return (
    <div className="pad">
      <div ref={sheet} className="paper" data-active={active} style={{ "--seconds": `${seconds}s` } as CSSProperties}>
        <canvas
          ref={canvas}
          className="paper-canvas"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onLostPointerCapture={up}
          role="img"
          aria-label={label}
        />
        {side > 0 && active && (
          <svg key={clock} className="edge-clock" viewBox={`0 0 ${side + 12} ${side + 12}`} aria-hidden="true">
            <rect x="1.5" y="1.5" width={side + 9} height={side + 9} rx="7" pathLength={1} />
          </svg>
        )}
        {cover ? <div className="paper-cover">{cover}</div> : null}
      </div>

      <div className="tools" data-active={active} aria-hidden={!active}>
        <div className="swatches" role="radiogroup" aria-label="Ink">
          {INKS.map((name, i) => (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={tools.ink === i}
              aria-label={`${name} ink (${i + 1})`}
              title={`${name} (${i + 1})`}
              className="swatch"
              style={{ "--swatch": `var(--ink-${i})` } as CSSProperties}
              onClick={() => setTools((t) => ({ ...t, ink: i }))}
              disabled={!active}
            />
          ))}
        </div>
        <div className="sizes" role="radiogroup" aria-label="Pen size">
          {SIZES.map((name, i) => (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={tools.size === i}
              aria-label={`${name} pen`}
              title={`${name} ([ and ] change it)`}
              className="size"
              onClick={() => setTools((t) => ({ ...t, size: i }))}
              disabled={!active}
            >
              <span style={{ width: DOTS[i], height: DOTS[i], background: colours[tools.ink] }} />
            </button>
          ))}
        </div>
        <div className="history">
          <button type="button" className="tool-button" onClick={undo} disabled={!active || !pen?.canUndo()} title="Undo (Ctrl+Z)">
            Undo
          </button>
          <button type="button" className="tool-button" onClick={redo} disabled={!active || !pen?.canRedo()} title="Redo (Ctrl+Shift+Z)">
            Redo
          </button>
        </div>
      </div>
    </div>
  );
}
