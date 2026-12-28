import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, type Today } from "./api";
import { DrawingPad } from "./pad";
import { Pen } from "./pen";
import { go } from "./router";
import { ensurePlayer, setToday, usePlayer } from "./session";
import { PromptStack } from "./today";
import { Problem, errorText } from "./ui";

const FLUSH_MS = 2000;

type Phase = "loading" | "ready" | "starting" | "drawing" | "naming" | "sending" | "empty";

/** Runs a drawing's clock: ticks the time left and calls onEnd once it runs out. */
export function useClock(running: boolean, endsAt: number, onEnd: () => void): number {
  const [left, setLeft] = useState(0);
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    if (!running) return;
    const tick = () => {
      const remaining = endsAt - performance.now();
      setLeft(remaining);
      if (remaining <= 0) end.current();
    };
    tick();
    const timer = setInterval(tick, 200);
    return () => clearInterval(timer);
  }, [running, endsAt]);
  return Math.max(0, left);
}

/** Sends ink every two seconds while drawing. A failed batch is held, not lost: finishing sends it again. */
export function useInkFlush(pen: Pen | null, running: boolean) {
  useEffect(() => {
    if (!running || !pen) return;
    const timer = setInterval(() => pen.flush().catch(() => undefined), FLUSH_MS);
    return () => clearInterval(timer);
  }, [pen, running]);
}

export function useLeaveWarning(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [on]);
}

export function DrawPage() {
  const { today: drawnToday } = usePlayer();
  const [today, setTodayInfo] = useState<Today | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<unknown>(null);
  const [caption, setCaption] = useState("");
  const [pen, setPen] = useState<Pen | null>(null);
  const [started, setStarted] = useState(0);
  const [seconds, setSeconds] = useState(60);

  useEffect(() => {
    if (drawnToday) go(`/d/${drawnToday}`, true);
  }, [drawnToday]);

  const load = useCallback(() => {
    setError(null);
    api.today().then((t) => {
      setTodayInfo(t);
      setSeconds(t.seconds);
      setPhase("ready");
    }, setError);
  }, []);
  useEffect(load, [load]);

  const stop = useCallback(() => {
    pen?.flush().catch(() => undefined);
    setPhase("naming");
  }, [pen]);

  const drawing = phase === "drawing";
  const left = useClock(drawing, started + seconds * 1000, stop);
  useInkFlush(pen, drawing);
  useLeaveWarning(drawing || phase === "naming");

  async function begin() {
    setError(null);
    setPhase("starting");
    try {
      await ensurePlayer();
      const opened = await api.start();
      setPen(new Pen(opened.id));
      setSeconds(opened.seconds);
      setStarted(performance.now());
      setCaption("");
      setPhase("drawing");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const detail = e.detail as { drawing?: string } | undefined;
        if (detail?.drawing) {
          setToday(detail.drawing);
          return;
        }
      }
      setError(e);
      setPhase("ready");
    }
  }

  async function finish(event: FormEvent) {
    event.preventDefault();
    if (!pen) return;
    if (pen.visiblePoints() < 2) {
      setPhase("empty");
      return;
    }
    setError(null);
    setPhase("sending");
    try {
      pen.retry();
      await pen.flush();
      await api.finish(pen.drawing, caption.trim(), pen.removed());
      setToday(pen.drawing);
      go(`/d/${pen.drawing}?new`, true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        setPhase("empty");
        return;
      }
      setError(e);
      setPhase("naming");
    }
  }

  if (!today) {
    return <section className="draw">{error ? <Problem error={error} onRetry={load} /> : null}</section>;
  }

  const secondsLeft = Math.ceil(left / 1000);
  const shown = drawing || phase === "naming" || phase === "sending" ? secondsLeft : today.seconds;

  return (
    <section className="draw" data-phase={phase}>
      <div className="draw-head">
        <PromptStack prompt={today.prompt} size="small" />
        <p className={`timer num${drawing && secondsLeft <= 10 ? " low" : ""}`}>
          <span className="sr-only">Seconds left: </span>
          {shown}
        </p>
      </div>

      <DrawingPad
        pen={pen}
        active={drawing}
        seconds={seconds}
        clock={pen?.drawing ?? "none"}
        started={started}
        label={drawing ? `Drawing area. ${secondsLeft} seconds left.` : "Drawing area"}
        cover={
          phase === "ready" || phase === "starting" ? (
            <>
              <p>One go, sixty seconds. The clock runs round the edge of the paper.</p>
              <button type="button" className="button primary big" onClick={begin} disabled={phase === "starting"}>
                {phase === "starting" ? "Getting paper…" : "Start the 60 seconds"}
              </button>
              <p className="hint">Six inks, three pens and undo. On a keyboard: 1 to 6, [ and ], Ctrl+Z.</p>
              {error ? <p className="field-error">{errorText(error)}</p> : null}
            </>
          ) : phase === "empty" ? (
            <>
              <p>The paper is empty, so there's nothing to match.</p>
              <button type="button" className="button primary big" onClick={begin}>
                Start again
              </button>
            </>
          ) : undefined
        }
      />

      <div className="draw-foot">
        {drawing && (
          <button type="button" className="button quiet" onClick={stop}>
            I'm done
          </button>
        )}
        {(phase === "naming" || phase === "sending") && (
          <form className="name-it" onSubmit={finish}>
            <label htmlFor="caption">Name it, if you like</label>
            <div className="name-row">
              <input
                id="caption"
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                maxLength={80}
                autoComplete="off"
                enterKeyHint="go"
                placeholder="porridge with a view"
                readOnly={phase === "sending"}
                autoFocus
              />
              <button type="submit" className="button primary" disabled={phase === "sending"}>
                {phase === "sending" ? "Finding…" : "Find my twin"}
              </button>
            </div>
            {error ? (
              <p className="field-error" role="alert">
                {errorText(error)}
              </p>
            ) : null}
          </form>
        )}
      </div>
    </section>
  );
}
