import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, type Pair, type Room, type RoundResults } from "./api";
import { Preview } from "./crowd";
import { useClock, useInkFlush, useLeaveWarning } from "./draw";
import { DrawingPad } from "./pad";
import { Pen } from "./pen";
import { go, href } from "./router";
import { ensurePlayer, setHandle, usePlayer } from "./session";
import { PromptStack } from "./today";
import { Later, Problem, errorText } from "./ui";

const POLL_MS = 1500;
const HANDLE = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const tidy = (value: string) => value.trim().toLowerCase().replace(/\s+/g, "-");

const inviteLink = (code: string) => `${location.origin}${location.pathname}#/r/${code}`;

function useRoom(code: string) {
  const [room, setRoom] = useState<Room | null>(null);
  const [error, setError] = useState<unknown>(null);
  const offset = useRef(0);

  const take = useCallback((next: Room) => {
    offset.current = next.serverTime * 1000 - Date.now();
    setRoom(next);
    setError(null);
  }, []);

  const refresh = useCallback(async () => {
    try {
      take(await api.room(code));
    } catch (e) {
      setError(e);
    }
  }, [code, take]);

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const loop = async () => {
      await ensurePlayer().catch(() => undefined);
      if (document.visibilityState === "visible") await refresh();
      if (!stopped) timer = window.setTimeout(loop, POLL_MS);
    };
    void loop();
    const wake = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [refresh]);

  /** Milliseconds until the server's time `epochSeconds`, corrected for this device's clock. */
  const until = useCallback((epochSeconds: number) => epochSeconds * 1000 - (Date.now() + offset.current), []);
  return { room, error, refresh, take, until };
}

// ---------------------------------------------------------------- start or join

export function PlayPage({ code: given }: { code: string }) {
  const [rounds, setRounds] = useState(5);
  const [seconds, setSeconds] = useState(45);
  const [code, setCode] = useState(given);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await ensurePlayer();
      const room = await api.newRoom(rounds, seconds);
      go(`/r/${room.code}`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  function join(event: FormEvent) {
    event.preventDefault();
    const clean = code.replace(/[^a-z]/gi, "").toUpperCase();
    if (clean.length !== 5) {
      setError(new Error("A room code is five letters."));
      return;
    }
    go(`/r/${clean}`);
  }

  return (
    <section className="page play">
      <p className="kicker">Play with friends</p>
      <h1 className="page-title">Same prompt, your people, as many rounds as you like</h1>
      <p className="lede wide">
        Everyone in the room draws the same prompt at once. After each round you see who drew like whom, and the
        closest pairs score. Two to twelve players, on phones or laptops.
      </p>

      <div className="play-grid">
        <div className="play-card">
          <h2>Start a room</h2>
          <fieldset className="choice">
            <legend>Rounds</legend>
            {[3, 5, 8].map((n) => (
              <label key={n} className="chip">
                <input type="radio" name="rounds" checked={rounds === n} onChange={() => setRounds(n)} />
                <span>{n}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="choice">
            <legend>Seconds a round</legend>
            {[30, 45, 60].map((n) => (
              <label key={n} className="chip">
                <input type="radio" name="seconds" checked={seconds === n} onChange={() => setSeconds(n)} />
                <span>{n}</span>
              </label>
            ))}
          </fieldset>
          <button type="button" className="button primary big" onClick={create} disabled={busy}>
            {busy ? "Making the room…" : "Start a room"}
          </button>
        </div>

        <form className="play-card" onSubmit={join}>
          <h2>Join one</h2>
          <label htmlFor="code">Room code</label>
          <input
            id="code"
            className="code-input"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="KTRPM"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            enterKeyHint="go"
            maxLength={7}
          />
          <button type="submit" className="button quiet big">
            Join
          </button>
        </form>
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {errorText(error)}
        </p>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------- the room

export function RoomPage({ code }: { code: string }) {
  const { room, error, refresh, take, until } = useRoom(code);

  if (error && !room) {
    const gone = error instanceof ApiError && error.status === 404;
    return (
      <section className="page empty-page">
        {gone ? (
          <>
            <h1 className="page-title">No room called {code}</h1>
            <p>Rooms close six hours after their last round. Check the code, or start a new one.</p>
            <a className="button primary" href={href("/play")}>
              Start a room
            </a>
          </>
        ) : (
          <Problem error={error} onRetry={refresh} />
        )}
      </section>
    );
  }
  if (!room) {
    return (
      <section className="page">
        <Later>
          <p className="empty">Opening room {code}…</p>
        </Later>
      </section>
    );
  }
  if (!room.joined) return <JoinRoom room={room} onJoined={take} />;

  return (
    <section className="room" data-phase={room.phase}>
      <p className="reconnecting" role="status">
        {error ? "Lost the server for a moment. Reconnecting…" : ""}
      </p>
      {room.phase === "lobby" && <Lobby room={room} take={take} />}
      {room.phase === "drawing" && <RoomDraw key={room.round} room={room} until={until} refresh={refresh} />}
      {room.phase === "reveal" && <RoundReveal key={room.round} room={room} take={take} />}
      {room.phase === "done" && <Final room={room} />}
    </section>
  );
}

function JoinRoom({ room, onJoined }: { room: Room; onJoined: (room: Room) => void }) {
  const { player } = usePlayer();
  const [name, setName] = useState(player?.handle ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (player && !name) setName(player.handle);
  }, [player, name]);

  async function join(event: FormEvent) {
    event.preventDefault();
    const handle = tidy(name);
    if (!HANDLE.test(handle)) {
      setError("3 to 24 letters, digits, - or _, starting with a letter or digit.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const me = await ensurePlayer();
      if (handle !== me.handle) {
        const saved = await api.rename(handle);
        setHandle(saved.handle);
      }
      onJoined(await api.joinRoom(room.code));
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 && e.message.includes("name") ? "Someone has that name. Try another." : errorText(e));
      setBusy(false);
    }
  }

  const host = room.players.find((p) => p.id === room.host)?.handle ?? "a friend";
  return (
    <section className="page join">
      <p className="kicker">Room {room.code}</p>
      <h1 className="page-title">{host} asked you to draw</h1>
      <p className="lede wide">
        {room.players.length} in the room so far. {room.rounds} rounds, {room.seconds} seconds each.
        {room.phase !== "lobby" ? " They've started: you'll join from the next round." : ""}
      </p>
      <form className="rename" onSubmit={join} noValidate>
        <label htmlFor="join-name">Your name in the room</label>
        <div className="name-row">
          <input
            id="join-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="nickname"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="go"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "join-error" : undefined}
            autoFocus
          />
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? "Joining…" : "Join the room"}
          </button>
        </div>
        {error ? (
          <p id="join-error" className="field-error">
            {error}
          </p>
        ) : null}
      </form>
    </section>
  );
}

function Players({ room, showDone = false, showScore = false }: { room: Room; showDone?: boolean; showScore?: boolean }) {
  const list = showScore ? [...room.players].sort((a, b) => b.score - a.score) : room.players;
  return (
    <ul className="players" aria-label="Players">
      {list.map((p) => (
        <li key={p.id} data-me={p.id === room.me} data-done={showDone ? p.done : undefined}>
          <span className="player-name">
            {p.handle}
            {p.id === room.me ? " (you)" : ""}
            {p.id === room.host ? <span className="badge">host</span> : null}
          </span>
          {showDone ? <span className="player-state">{p.done ? "done" : "drawing…"}</span> : null}
          {showScore ? <span className="player-score num">{p.score}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function Invite({ code }: { code: string }) {
  const [status, setStatus] = useState("");
  const link = inviteLink(code);
  async function send() {
    try {
      if (navigator.share && matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ title: "Draw with me on Jodi", text: `Room ${code}`, url: link });
        return;
      }
      await navigator.clipboard.writeText(link);
      setStatus("Invite link copied.");
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setStatus(link);
    }
  }
  return (
    <div className="invite">
      <p className="room-code" aria-label={`Room code ${code.split("").join(" ")}`}>
        {code}
      </p>
      <button type="button" className="button quiet" onClick={send}>
        Send the invite link
      </button>
      <p className="notice" role="status">
        {status}
      </p>
    </div>
  );
}

function Lobby({ room, take }: { room: Room; take: (room: Room) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const hosting = room.host === room.me;
  const enough = room.players.length >= 2;

  async function start() {
    setBusy(true);
    setError(null);
    try {
      take(await api.nextRound(room.code));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="lobby">
      <div>
        <p className="kicker">Room</p>
        <Invite code={room.code} />
        <p className="fine">
          {room.rounds} rounds, {room.seconds} seconds each. Anyone with the code can join, up to 12.
        </p>
      </div>
      <div>
        <h2 className="section-title">In the room</h2>
        <Players room={room} />
        {hosting ? (
          <button type="button" className="button primary big" onClick={start} disabled={busy || !enough}>
            {busy ? "Starting…" : enough ? "Start round 1" : "Waiting for a friend to join"}
          </button>
        ) : (
          <p className="waiting">Waiting for {room.players.find((p) => p.id === room.host)?.handle} to start.</p>
        )}
        {error ? <p className="field-error">{errorText(error)}</p> : null}
        <p className="fine">
          <button
            type="button"
            className="text-button"
            onClick={async () => {
              await api.leaveRoom(room.code).catch(() => undefined);
              go("/play");
            }}
          >
            Leave the room
          </button>
        </p>
      </div>
    </div>
  );
}

type DrawState = "opening" | "drawing" | "sending" | "done" | "missed";

function RoomDraw({ room, until, refresh }: { room: Room; until: (s: number) => number; refresh: () => Promise<void> }) {
  const mine = room.players.find((p) => p.id === room.me);
  const [state, setState] = useState<DrawState>(mine?.done ? "done" : "opening");
  const [pen, setPen] = useState<Pen | null>(null);
  const [started, setStarted] = useState(0);
  const [endsAt, setEndsAt] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const opened = useRef(false);

  useEffect(() => {
    if (opened.current || mine?.done) return;
    opened.current = true;
    api.roomDraw(room.code).then(
      (d) => {
        const now = performance.now();
        const left = Math.min(room.seconds * 1000, d.closesAt * 1000 - d.serverTime * 1000);
        setPen(new Pen(d.id));
        setStarted(now);
        setEndsAt(now + left);
        setState("drawing");
      },
      (e: unknown) => {
        if (e instanceof ApiError && e.status === 409) setState("done");
        else if (e instanceof ApiError && e.status === 410) setState("missed");
        else setError(e);
      },
    );
  }, [room.code, room.seconds, mine?.done]);

  const finish = useCallback(async () => {
    if (!pen) return;
    if (pen.visiblePoints() < 2) {
      setState("missed");
      return;
    }
    setState("sending");
    try {
      pen.retry();
      await pen.flush();
      await api.finish(pen.drawing, "", pen.removed());
      setState("done");
      await refresh();
    } catch (e) {
      setError(e);
      setState("missed");
    }
  }, [pen, refresh]);

  const drawing = state === "drawing";
  const left = useClock(drawing, endsAt, () => void finish());
  useInkFlush(pen, drawing);
  useLeaveWarning(drawing);
  const secondsLeft = Math.ceil(left / 1000);
  const roundLeft = room.closesAt ? Math.max(0, Math.ceil(until(room.closesAt) / 1000)) : 0;

  return (
    <div className="room-draw">
      <div className="draw-head">
        <div>
          <p className="kicker">
            Round {room.round} of {room.rounds}
          </p>
          <PromptStack prompt={room.prompt ?? ""} size="small" />
        </div>
        <p className={`timer num${drawing && secondsLeft <= 10 ? " low" : ""}`}>
          <span className="sr-only">Seconds left: </span>
          {drawing ? secondsLeft : roundLeft}
        </p>
      </div>
      <div className="room-draw-body">
        <DrawingPad
          pen={pen}
          active={drawing}
          seconds={Math.max(1, Math.round((endsAt - started) / 1000))}
          clock={pen?.drawing ?? "none"}
          started={started}
          label={drawing ? `Drawing area. ${secondsLeft} seconds left.` : "Drawing area"}
          cover={
            state === "opening" ? (
              <p>Getting paper…</p>
            ) : state === "done" || state === "sending" ? (
              <p>{state === "sending" ? "Sending…" : "Done. Waiting for the others."}</p>
            ) : state === "missed" ? (
              <p>{error ? errorText(error) : "Nothing from you this round. You're in the next one."}</p>
            ) : undefined
          }
        />
        <aside className="room-side">
          {drawing && (
            <button type="button" className="button primary" onClick={() => void finish()}>
              I'm done
            </button>
          )}
          <Players room={room} showDone />
        </aside>
      </div>
    </div>
  );
}

function PairRow({ pair, byPlayer, room }: { pair: Pair; byPlayer: Map<string, Pair>; room: Room }) {
  const name = (id: string | null) => {
    const handle = room.players.find((p) => p.id === id)?.handle ?? "someone who left";
    return id === room.me ? `you` : handle;
  };
  const twin = pair.twinPlayer ? byPlayer.get(pair.twinPlayer) : undefined;
  return (
    <li className="pair" data-me={pair.player === room.me}>
      <a className="pair-art" href={href(`/d/${pair.drawing}`)} aria-label={`Replay ${name(pair.player)}'s drawing next to its twin`}>
        <Preview path={pair.preview} className="pair-mine" />
        {twin ? <Preview path={twin.preview} className="pair-theirs" /> : <span className="pair-theirs empty-paper" />}
      </a>
      <div className="pair-text">
        <p className="pair-names">
          <strong>{name(pair.player)}</strong>
          {twin && pair.tier === "far" ? (
            " drew it their own way"
          ) : twin ? (
            <>
              {" "}
              drew like <strong>{name(pair.twinPlayer)}</strong>
            </>
          ) : (
            " had nobody to match"
          )}
        </p>
        <p className="pair-score">
          {pair.tier === "far" && twin ? <>closest was {name(pair.twinPlayer)}, </> : null}
          <span className="num">{pair.alike}%</span> alike
          {pair.mutual ? <span className="badge mutual">both ways, +25</span> : null}
        </p>
      </div>
      <p className="pair-points num" aria-label={`${pair.points} points`}>
        +{pair.points}
      </p>
    </li>
  );
}

function RoundReveal({ room, take }: { room: Room; take: (room: Room) => void }) {
  const [results, setResults] = useState<RoundResults | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const hosting = room.host === room.me;
  const last = room.round >= room.rounds;

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await api.results(room.code, room.round);
        if (stopped) return;
        setResults(next);
        if (next.ready) return;
      } catch (e) {
        setError(e);
      }
      if (!stopped) timer = window.setTimeout(poll, 700);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [room.code, room.round]);

  const byPlayer = useMemo(() => {
    const map = new Map<string, Pair>();
    if (results?.ready) for (const pair of results.pairs) map.set(pair.player, pair);
    return map;
  }, [results]);

  async function next() {
    setBusy(true);
    try {
      take(await api.nextRound(room.code));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="round-reveal">
      <div className="round-head">
        <p className="kicker">
          Round {room.round} of {room.rounds}: {room.prompt}
        </p>
        <h1 className="verdict">Who drew like whom</h1>
      </div>
      <div className="round-body">
        <div>
          {!results?.ready ? (
            <p className="empty" aria-live="polite">
              Finding the pairs{results && !results.ready ? `: ${results.shaped} of ${results.drawings} drawings read` : ""}…
            </p>
          ) : results.pairs.length === 0 ? (
            <p className="empty">Nobody finished a drawing this round.</p>
          ) : (
            <ol className="pairs">
              {results.pairs.map((pair) => (
                <PairRow key={pair.player} pair={pair} byPlayer={byPlayer} room={room} />
              ))}
            </ol>
          )}
          {error ? <Problem error={error} /> : null}
        </div>
        <aside className="room-side">
          <h2 className="section-title">Scores</h2>
          <Players room={room} showScore />
          {hosting ? (
            <button type="button" className="button primary big" onClick={next} disabled={busy || !results?.ready}>
              {busy ? "Starting…" : last ? "See the final scores" : `Start round ${room.round + 1}`}
            </button>
          ) : (
            <p className="waiting">Waiting for {room.players.find((p) => p.id === room.host)?.handle} to go on.</p>
          )}
        </aside>
      </div>
    </div>
  );
}

function Final({ room }: { room: Room }) {
  const ranked = [...room.players].sort((a, b) => b.score - a.score);
  const [busy, setBusy] = useState(false);
  const handle = (id: string) => (id === room.me ? "you" : (room.players.find((p) => p.id === id)?.handle ?? "someone"));
  const winner = ranked[0];
  const tied = ranked.filter((p) => winner && p.score === winner.score);
  const headline = !winner
    ? "Game over"
    : tied.length === ranked.length && ranked.length > 1
      ? "Dead heat: you all drew alike"
      : tied.length > 1
        ? `A tie at the top: ${tied.map((p) => (p.id === room.me ? "you" : p.handle)).join(" and ")}`
        : `${winner.id === room.me ? "You draw" : `${winner.handle} draws`} most like the others`;

  async function again() {
    setBusy(true);
    try {
      const next = await api.newRoom(room.rounds, room.seconds);
      go(`/r/${next.code}`);
    } catch {
      setBusy(false);
    }
  }

  return (
    <div className="final">
      <p className="kicker">Room {room.code}, all {room.rounds} rounds</p>
      <h1 className="page-title">{headline}</h1>
      {room.soulmates ? (
        <p className="lede wide">
          Drawing soulmates: {handle(room.soulmates.players[0])} and {handle(room.soulmates.players[1])}, each other's closest
          {room.soulmates.rounds > 1 ? ` in ${room.soulmates.rounds} rounds` : " in a round"}.
        </p>
      ) : null}
      <ol className="podium">
        {ranked.map((p) => (
          <li key={p.id} data-me={p.id === room.me} data-first={p.score === winner?.score}>
            <span className="podium-place num">{1 + ranked.filter((q) => q.score > p.score).length}</span>
            <span className="podium-name">{p.id === room.me ? `${p.handle} (you)` : p.handle}</span>
            <span className="podium-score num">{p.score}</span>
          </li>
        ))}
      </ol>
      <div className="reveal-actions">
        <button type="button" className="button primary big" onClick={again} disabled={busy}>
          {busy ? "Making a room…" : "Play again in a new room"}
        </button>
        <a className="button quiet" href={href("/")}>
          Today's prompt
        </a>
      </div>
      <p className="fine">A new room gets a new code: send the link again.</p>
    </div>
  );
}
