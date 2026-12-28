import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  api,
  type Card,
  type Drawing,
  type Stroke,
  type Twin,
} from "./api";
import { CrowdField } from "./crowd";
import { DOODLES } from "./doodles";
import { dayLabel } from "./format";
import {
  cssColor,
  fitTo,
  inkColours,
  lastTime,
  paint,
  prefersReducedMotion,
  prepare,
} from "./ink";
import { go, href } from "./router";
import { ShareSheet } from "./share";
import { ensurePlayer, setToday, usePlayer } from "./session";
import { Problem, errorText } from "./ui";

const SPEED = 2.5;

export type Layer = { strokes: Stroke[]; side: "mine" | "theirs" };

/**
 * Plays drawings stroke by stroke on one clock, so you also see who was quicker. Side by side each
 * keeps its own inks; laid on top, yours is blue and theirs red, so you can tell them apart.
 */
export function Replay({
  layers,
  overlay,
  run,
  label,
}: {
  layers: Layer[];
  overlay: boolean;
  run: number;
  label: string;
}) {
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);

  useEffect(() => {
    const targets = overlay
      ? [canvases.current[0]]
      : layers.map((_, i) => canvases.current[i]);
    const end = Math.max(0, ...layers.map((l) => lastTime(l.strokes)));
    const still = run === 0 && prefersReducedMotion();
    const start = performance.now();
    let frame = 0;
    let shown = still ? Infinity : 0;

    const draw = (upTo: number) => {
      const colours = inkColours();
      const light = matchMedia("(prefers-color-scheme: light)").matches;
      targets.forEach((canvas, i) => {
        const context = canvas && prepare(canvas);
        if (!context || !canvas) return;
        context.clearRect(0, 0, canvas.width, canvas.height);
        // Where the lines agree the inks mix: darker on light paper, lighter on dark paper.
        context.globalCompositeOperation = overlay
          ? light
            ? "multiply"
            : "lighter"
          : "source-over";
        const drawn = overlay ? layers : [layers[i]];
        for (const layer of drawn) {
          if (!layer) continue;
          const forced = overlay
            ? cssColor(layer.side === "mine" ? "--ink-you" : "--ink-twin")
            : undefined;
          paint(
            context,
            layer.strokes,
            upTo,
            fitTo(layer.strokes, canvas.width),
            forced,
            colours,
          );
        }
      });
    };
    const loop = (now: number) => {
      shown = (now - start) * SPEED;
      draw(shown);
      if (shown < end) frame = requestAnimationFrame(loop);
    };
    if (still) draw(Infinity);
    else frame = requestAnimationFrame(loop);

    const observer = new ResizeObserver(() => draw(shown));
    for (const canvas of targets) if (canvas) observer.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [layers, overlay, run]);

  // The same canvases stay mounted in both views, so switching never starts from a blank, wrongly sized canvas.
  return (
    <div
      className={`plates${overlay ? " one" : layers.length === 1 ? " single" : ""}`}
    >
      {layers.map((layer, i) => (
        <canvas
          key={layer.side}
          ref={(c) => void (canvases.current[i] = c)}
          className={`plate-canvas ${layer.side}`}
          hidden={overlay && i > 0}
          role="img"
          aria-label={
            overlay
              ? label
              : layer.side === "mine"
                ? "This drawing"
                : "Its twin"
          }
        />
      ))}
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  action,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: string;
  action: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      setError(null);
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="dialog"
      onClose={onClose}
      aria-labelledby="confirm-title"
    >
      <h2 id="confirm-title">{title}</h2>
      <p>{body}</p>
      {error ? (
        <p className="field-error" role="alert">
          {errorText(error)}
        </p>
      ) : null}
      <div className="dialog-actions">
        <button
          type="button"
          className="button quiet"
          onClick={onClose}
          autoFocus
        >
          Keep it
        </button>
        <button
          type="button"
          className="button danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
              onClose();
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          {action}
        </button>
      </div>
    </dialog>
  );
}

function verdictNote(
  twin: Twin | null,
  twinCard: Card | null,
  sharp: boolean,
): string {
  if (!twin?.ready) return "\u00a0";
  if (twinCard && !sharp) return "\u00a0";
  if (!twinCard)
    return "This is the first drawing today. Whoever draws next will be its twin, and this page will show them.";
  const later =
    twin.source === "archive"
      ? ""
      : " As more people draw today, a real twin can still turn up here.";
  if (twin.tier === "far") {
    return `The closest so far is only ${twin.alike}% alike: you drew it your own way.${later}`;
  }
  if (twin.source === "archive") {
    return "Nobody else has drawn today's yet, so this match is from an earlier day. Today's twin shows up here when the next person draws.";
  }
  if (twin.tier === "close") {
    return twin.mutual
      ? "Close, not quite twins, and it goes both ways: of everyone here, you are each other's closest."
      : `Close, not quite twins.${later}`;
  }
  if (twin.mutual)
    return "And it goes both ways: of everyone here, you are each other's closest.";
  return "Theirs is closest to someone else's, so this one isn't mutual. Yet.";
}

export function RevealPage({ id, fresh }: { id: string; fresh: boolean }) {
  const { player, today: drawnToday } = usePlayer();
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [twin, setTwin] = useState<Twin | null>(null);
  const [theirs, setTheirs] = useState<Drawing | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [overlay, setOverlay] = useState(false);
  const [run, setRun] = useState(0);
  const [sharp, setSharp] = useState(!fresh);
  const [asking, setAsking] = useState<"report" | "remove" | "share" | null>(
    null,
  );
  const [reported, setReported] = useState(false);

  const load = useCallback(() => {
    setError(null);
    api.drawing(id).then((d) => {
      setDrawing(d);
    }, setError);
  }, [id]);
  useEffect(load, [load]);

  // Ask until the twin is in, then now and then: a closer twin can arrive while people draw.
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let tries = 0;
    const poll = async () => {
      let next: Twin | null = null;
      try {
        next = await api.twin(id);
        if (stopped) return;
        if (next.ready) setTwin(next);
      } catch {
        /* the next poll tries again */
      }
      tries++;
      const settled = next?.ready && next.twin && next.source !== "archive";
      timer = window.setTimeout(
        poll,
        !next?.ready ? (tries < 20 ? 700 : 4000) : settled ? 30000 : 15000,
      );
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id]);

  const twinCard = twin?.ready ? twin.twin : null;
  useEffect(() => {
    if (!twinCard) {
      setTheirs(null);
      return;
    }
    api.drawing(twinCard.id).then(setTheirs, () => setTheirs(null));
  }, [twinCard?.id]);

  // The pair stays out of focus for a moment even when the twin is found at once, so the focus pull is seen.
  const mounted = useRef(performance.now());
  useEffect(() => {
    if (!fresh || !theirs) return;
    const wait = prefersReducedMotion()
      ? 0
      : Math.max(350, 900 - (performance.now() - mounted.current));
    const timer = setTimeout(() => setSharp(true), wait);
    return () => clearTimeout(timer);
  }, [fresh, theirs]);

  useEffect(() => {
    if (fresh && twin?.ready && !twinCard) setSharp(true);
  }, [fresh, twin, twinCard]);

  const layers = useMemo<Layer[]>(() => {
    if (!drawing) return [];
    const mine: Layer = { strokes: drawing.strokes, side: "mine" };
    return theirs
      ? [mine, { strokes: theirs.strokes, side: "theirs" }]
      : [mine];
  }, [drawing, theirs]);

  if (error) {
    const gone = error instanceof ApiError && error.status === 404;
    return (
      <section className="reveal">
        {gone ? (
          <div className="empty-page">
            <h1 className="page-title">This drawing isn't here</h1>
            <p>It may have been taken down, or the link is cut short.</p>
            <a className="button primary" href={href("/")}>
              See today's prompt
            </a>
          </div>
        ) : (
          <Problem error={error} onRetry={load} />
        )}
      </section>
    );
  }

  const mine = Boolean(drawing && player?.id === drawing.player);
  const alike = twin?.ready && twin.twin ? twin.alike : null;
  const far = twin?.ready && twin.tier === "far";
  const firstToday = twin?.ready && !twin.twin;
  const today = new Date().toISOString().slice(0, 10);
  const invite =
    drawing && !mine && !drawnToday && !drawing.room && drawing.day === today;
  const pair = layers.length === 2;
  const found = alike !== null && sharp;

  return (
    <section className="reveal" data-sharp={sharp} aria-busy={!drawing}>
      <CrowdField
        cards={DOODLES}
        focus={sharp ? 9 : 2}
        className="reveal-field"
      />

      <header className="reveal-head">
        {drawing ? (
          <>
            <p className="kicker">
              {drawing.room ? (
                <>
                  In room{" "}
                  <a href={href(`/r/${drawing.room}`)}>{drawing.room}</a>:{" "}
                  {drawing.prompt}
                </>
              ) : (
                <>
                  {dayLabel(drawing.day)}: {drawing.prompt}
                </>
              )}
            </p>
            <h1 className="verdict">
              {found && far ? (
                "Nobody drew it like you. Yet."
              ) : found ? (
                <>
                  <span className="num">{alike}%</span> alike
                </>
              ) : firstToday ? (
                "Nobody to match yet"
              ) : (
                "Looking through the drawings…"
              )}
            </h1>
            <p className="verdict-note" aria-live="polite">
              {verdictNote(twin, twinCard, sharp)}
            </p>
          </>
        ) : null}
      </header>

      {drawing && (
        <>
          <Replay
            layers={layers}
            overlay={overlay && pair}
            run={run}
            label={`${drawing.caption || "This drawing"} in blue, laid over its twin in red`}
          />
          <div className={`plate-labels${overlay && pair ? " one" : ""}`}>
            <p className="plate-label mine">
              <strong>{drawing.caption || "untitled"}</strong>
              <span>
                by{" "}
                <a href={href(`/p/${drawing.player}`)}>
                  {mine ? `you (${drawing.handle})` : drawing.handle}
                </a>
              </span>
            </p>
            {twinCard ? (
              <p className="plate-label theirs">
                {far ? (
                  <span className="plate-kicker">Closest so far</span>
                ) : null}
                <strong>{twinCard.caption || "untitled"}</strong>
                <span>
                  by{" "}
                  <a href={href(`/p/${twinCard.player}`)}>
                    {twinCard.player === player?.id
                      ? `you (${twinCard.handle})`
                      : twinCard.handle}
                  </a>
                  {twin?.ready && twin.source === "archive"
                    ? `, ${dayLabel(twinCard.day)}`
                    : ""}
                  {reported ? (
                    <span className="small"> Reported.</span>
                  ) : (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="text-button small"
                        onClick={() => setAsking("report")}
                      >
                        Report
                      </button>
                    </>
                  )}
                </span>
              </p>
            ) : null}
          </div>

          <div className="reveal-actions">
            {invite ? (
              <a className="button primary big" href={href("/draw")}>
                Draw it yourself
              </a>
            ) : (
              <button
                type="button"
                className="button primary big"
                onClick={() => setAsking("share")}
              >
                {pair && !far ? "Share these two" : "Share it"}
              </button>
            )}
            <button
              type="button"
              className="button quiet"
              onClick={() => setRun((n) => n + 1)}
            >
              Replay
            </button>
            {pair && (
              <button
                type="button"
                className="button quiet"
                aria-pressed={overlay}
                onClick={() => setOverlay((o) => !o)}
              >
                {overlay ? "Side by side" : "Lay them on top"}
              </button>
            )}
            {twinCard && (
              <a className="button quiet" href={href(`/d/${twinCard.id}`)}>
                Whose twin are they?
              </a>
            )}
          </div>
          {overlay && pair ? (
            <p className="fine">
              Laid on top and scaled to the same size: yours in blue, theirs in
              red. Where they agree, the inks mix.
            </p>
          ) : null}
          <p className="fine">
            Twins are matched on shape, not meaning: two drawings laid out the
            same way on the paper.
            {drawing.room
              ? ""
              : " They can change until the prompt closes, as more people draw."}
          </p>
          {mine && (
            <p className="fine">
              <button
                type="button"
                className="text-button"
                onClick={() => setAsking("remove")}
              >
                Take this drawing down
              </button>
            </p>
          )}
        </>
      )}

      <ShareSheet
        drawing={id}
        title={
          alike !== null && drawing && !far
            ? `${alike}% alike: ${drawing.prompt}`
            : (drawing?.prompt ?? "")
        }
        open={asking === "share"}
        onClose={() => setAsking(null)}
      />
      <ConfirmDialog
        open={asking === "report"}
        title="Report this drawing?"
        body="Reports are for drawings that are cruel, explicit or not a drawing at all. Three reports from different people take a drawing down."
        action="Report it"
        onClose={() => setAsking(null)}
        onConfirm={async () => {
          if (!twinCard) return;
          await ensurePlayer();
          await api.report(twinCard.id);
          setReported(true);
        }}
      />
      <ConfirmDialog
        open={asking === "remove"}
        title="Take your drawing down?"
        body={
          drawing?.room
            ? "It leaves the room's results and every twin."
            : "It leaves the crowd, search and everyone's twins. It still counts as today's drawing, so you can't draw again until tomorrow."
        }
        action="Take it down"
        onClose={() => setAsking(null)}
        onConfirm={async () => {
          await api.remove(id);
          if (!drawing?.room) setToday(id);
          go("/", true);
        }}
      />
    </section>
  );
}
