"""Rooms: friends play rounds together, and every round finds pairs inside the room.

A room lives in Redis for six hours after its last change, which is all it needs: the
drawings themselves are ordinary drawings (Postgres, Cassandra, and shaper's three stores),
tagged with the room and round, so they outlive the room.

There are no timers. A room's phase moves on when something happens (the host starts a
round, the last player finishes) or when someone looks after its clock ran out. Every move is
a compare-and-set in one Lua script, so two players arriving at once cannot move it twice.

    lobby -> drawing (round 1) -> reveal (round 1) -> drawing (round 2) -> ... -> done
"""

import json
import secrets
import time
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Path, Response, status
from pydantic import BaseModel, Field

from app.common import RoomCode, cards, likeness, point_id, private
from app.models import Player
from app.prompts import party_prompt
from app.twins import nearest, vector_of
from gen.deps import CacheRedis, CurrentUser, DbSession, ShapesQdrant

router = APIRouter()

TTL = 6 * 3600
MAX_PLAYERS = 12
START_GRACE_S = 6  # a round's clock starts when the host presses start; give players a moment to see it
LATE_S = 8  # how long a round waits past its clock for the last drawings to arrive
MUTUAL_BONUS = 25
LETTERS = "BCDFGHJKLMNPQRSTVWXZ"  # no vowels, so no code spells a word

# KEYS[1] room hash. ARGV: expected phase, expected round, then field/value pairs to set.
MOVE = """
if redis.call('HGET', KEYS[1], 'phase') ~= ARGV[1] or redis.call('HGET', KEYS[1], 'round') ~= ARGV[2] then
  return 0
end
for i = 3, #ARGV, 2 do redis.call('HSET', KEYS[1], ARGV[i], ARGV[i + 1]) end
redis.call('HINCRBY', KEYS[1], 'version', 1)
return 1
"""


def prompt_of_round(room: str, round_: int) -> str:
    return party_prompt(room, round_)


def _key(code: str, part: str = "") -> str:
    return f"room:{code}{':' + part if part else ''}"


def _text(value: Any) -> str:
    return value.decode() if isinstance(value, bytes) else str(value)


async def _room(cache: CacheRedis, code: str) -> dict[str, str]:
    raw = await cache.hgetall(_key(code))
    if not raw:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such room: it may have closed")
    return {_text(k): _text(v) for k, v in raw.items()}


async def _touch(cache: CacheRedis, code: str, rounds: int) -> None:
    keys = [_key(code), _key(code, "players"), _key(code, "handles")]
    keys += [_key(code, f"r{n}") for n in range(1, rounds + 1)]
    keys += [_key(code, f"results{n}") for n in range(1, rounds + 1)]
    keys += [_key(code, f"open{n}") for n in range(1, rounds + 1)]
    pipe = cache.pipeline()
    for key in keys:
        pipe.expire(key, TTL)
    await pipe.execute()


async def _move(cache: CacheRedis, code: str, expect_phase: str, expect_round: str, /, **changes: Any) -> bool:
    args: list[str] = [expect_phase, expect_round]
    for field, value in changes.items():
        args += [field, str(value)]
    return bool(await cache.eval(MOVE, 1, _key(code), *args))


async def _settle(cache: CacheRedis, code: str, room: dict[str, str]) -> dict[str, str]:
    """Moves a drawing round to its reveal once everyone has finished or its clock has run out."""
    if room["phase"] != "drawing":
        return room
    n = int(room["round"])
    players = await cache.zcard(_key(code, "players"))
    done = await cache.hlen(_key(code, f"r{n}"))
    if done >= players or time.time() > float(room["closes"]) + LATE_S:
        if await _move(cache, code, "drawing", room["round"], phase="reveal"):
            return await _room(cache, code)
    return room


async def submitted(cache: CacheRedis, code: str, round_: int, player: str, drawing: str) -> None:
    """Called when a room drawing is finished. Too late for its round's reveal, it is kept but not scored."""
    try:
        room_ = await _room(cache, code)
    except HTTPException:
        return  # the room closed while they drew; the drawing is kept anyway
    if room_["phase"] != "drawing" or int(room_["round"]) != round_:
        return
    await cache.hset(_key(code, f"r{round_}"), player, drawing)
    await cache.hincrby(_key(code), "version", 1)
    await _settle(cache, code, await _room(cache, code))


async def _results(cache: CacheRedis, shapes: ShapesQdrant, code: str, round_: int) -> dict[str, Any]:
    """Who matched whom in one round. Ready once shaper has placed every drawing of the round."""
    hit = await cache.get(_key(code, f"results{round_}"))
    if hit is not None:
        return json.loads(hit)
    entries = {_text(p): _text(d) for p, d in (await cache.hgetall(_key(code, f"r{round_}"))).items()}
    pool = f"room:{code}:{round_}"
    vectors: dict[str, list[float]] = {}
    for player, drawing in entries.items():
        found = await vector_of(shapes, point_id(drawing))
        if found is None:
            return {"ready": False, "round": round_, "shaped": len(vectors), "drawings": len(entries)}
        vectors[player] = found[0]
    best: dict[str, tuple[str, float]] = {}
    for player, vector in vectors.items():
        hits = await nearest(shapes, vector, pool=pool, player=player)
        if hits and hits[0].payload:
            best[player] = (hits[0].payload["player"], float(hits[0].score))
    by_drawing = {d["_id"]: d async for d in cards().find({"_id": {"$in": list(entries.values())}})}
    pairs = []
    for player, drawing in entries.items():
        match = best.get(player)
        twin_player = match[0] if match else None
        mutual = bool(twin_player and best.get(twin_player, ("",))[0] == player)
        score = match[1] if match else 0.0
        alike, tier = likeness(score if match else None)
        mutual = mutual and tier != "far"
        card = by_drawing.get(drawing, {})
        pairs.append(
            {
                "player": player,
                "drawing": drawing,
                "preview": card.get("preview", ""),
                "caption": card.get("caption", ""),
                "twinPlayer": twin_player,
                "twin": entries.get(twin_player) if twin_player else None,
                "score": round(score, 4),
                "alike": alike,
                "tier": tier,
                "mutual": mutual,
                "points": alike + (MUTUAL_BONUS if mutual else 0),
            }
        )
    pairs.sort(key=lambda p: -p["points"])
    out = {"ready": True, "round": round_, "prompt": prompt_of_round(code, round_), "pairs": pairs}
    # Only asked once a round takes no more drawings, so the answer is final.
    await cache.set(_key(code, f"results{round_}"), json.dumps(out), ex=TTL)
    return out


async def _state(cache: CacheRedis, shapes: ShapesQdrant, code: str, me: str) -> dict[str, Any]:
    room = await _settle(cache, code, await _room(cache, code))
    n = int(room["round"])
    ids = [_text(p) for p in await cache.zrange(_key(code, "players"), 0, -1)]
    handles = {_text(k): _text(v) for k, v in (await cache.hgetall(_key(code, "handles"))).items()}
    done = {_text(p) for p in await cache.hkeys(_key(code, f"r{n}"))} if n else set()
    totals: dict[str, int] = dict.fromkeys(ids, 0)
    pair_counts: dict[tuple[str, str], int] = {}
    last = n if room["phase"] in ("reveal", "done") else n - 1
    for r in range(1, last + 1):
        results = await _results(cache, shapes, code, r)
        for pair in results.get("pairs", []):
            totals[pair["player"]] = totals.get(pair["player"], 0) + pair["points"]
            if pair["mutual"] and pair["twinPlayer"]:
                key = tuple(sorted((pair["player"], pair["twinPlayer"])))
                pair_counts[key] = pair_counts.get(key, 0) + 1  # type: ignore[index]
    soulmates = None
    if pair_counts:
        (a, b), count = max(pair_counts.items(), key=lambda kv: kv[1])
        soulmates = {"players": [a, b], "rounds": count // 2}
    drawing_now = room["phase"] == "drawing"
    return {
        "code": code,
        "phase": room["phase"],
        "round": n,
        "rounds": int(room["rounds"]),
        "seconds": int(room["seconds"]),
        "closesAt": float(room["closes"]) if drawing_now else None,
        "prompt": prompt_of_round(code, n) if n else None,
        "host": room["host"],
        "version": int(room["version"]),
        "players": [
            {"id": p, "handle": handles.get(p, "someone"), "done": p in done, "score": totals.get(p, 0)} for p in ids
        ],
        "me": me,
        "joined": me in ids,
        "soulmates": soulmates,
        "serverTime": time.time(),
    }


class RoomIn(BaseModel):
    rounds: int = Field(default=5, ge=1, le=10)
    seconds: Annotated[int, Field(ge=20, le=90)] = 45


async def _join(cache: CacheRedis, session: DbSession, code: str, player: str) -> None:
    if await cache.zscore(_key(code, "players"), player) is not None:
        return
    if await cache.zcard(_key(code, "players")) >= MAX_PLAYERS:
        raise HTTPException(status.HTTP_409_CONFLICT, f"this room is full: {MAX_PLAYERS} players at most")
    record = await session.get(Player, player)
    if record is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "unknown player")
    await cache.zadd(_key(code, "players"), {player: time.time()}, nx=True)
    await cache.hset(_key(code, "handles"), player, record.handle)
    await cache.hincrby(_key(code), "version", 1)


@router.post("/rooms", status_code=status.HTTP_201_CREATED)
async def create(
    body: RoomIn, user: CurrentUser, session: DbSession, cache: CacheRedis, shapes: ShapesQdrant, response: Response
) -> dict[str, Any]:
    private(response)
    for _ in range(10):
        code = "".join(secrets.choice(LETTERS) for _ in range(5))
        created = await cache.hsetnx(_key(code), "host", user.id)
        if created:
            break
    else:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "try again")
    await cache.hset(
        _key(code),
        mapping={
            "phase": "lobby",
            "round": 0,
            "rounds": body.rounds,
            "seconds": body.seconds,
            "closes": 0,
            "version": 1,
        },
    )
    await _join(cache, session, code, user.id)
    await _touch(cache, code, body.rounds)
    return await _state(cache, shapes, code, user.id)


@router.get("/rooms/{code}")
async def room(
    code: RoomCode, user: CurrentUser, cache: CacheRedis, shapes: ShapesQdrant, response: Response
) -> dict[str, Any]:
    """The room as it is now. Players poll it every second or two; it is cheap: a few Redis reads."""
    private(response)
    return await _state(cache, shapes, code, user.id)


@router.post("/rooms/{code}/join")
async def join(
    code: RoomCode, user: CurrentUser, session: DbSession, cache: CacheRedis, shapes: ShapesQdrant, response: Response
) -> dict[str, Any]:
    """Join, also mid-game: a late player draws from the next round."""
    private(response)
    room_ = await _room(cache, code)
    if room_["phase"] == "done":
        raise HTTPException(status.HTTP_409_CONFLICT, "this game has finished")
    await _join(cache, session, code, user.id)
    await _touch(cache, code, int(room_["rounds"]))
    return await _state(cache, shapes, code, user.id)


@router.post("/rooms/{code}/leave", status_code=status.HTTP_204_NO_CONTENT)
async def leave(code: RoomCode, user: CurrentUser, cache: CacheRedis) -> None:
    room_ = await _room(cache, code)
    await cache.zrem(_key(code, "players"), user.id)
    await cache.hincrby(_key(code), "version", 1)
    remaining = [_text(p) for p in await cache.zrange(_key(code, "players"), 0, 0)]
    if room_["host"] == user.id and remaining:
        await cache.hset(_key(code), "host", remaining[0])  # the longest-waiting player hosts now
    await _settle(cache, code, await _room(cache, code))


@router.post("/rooms/{code}/next")
async def next_round(
    code: RoomCode, user: CurrentUser, cache: CacheRedis, shapes: ShapesQdrant, response: Response
) -> dict[str, Any]:
    """The host starts the next round, or ends the game after the last one."""
    private(response)
    room_ = await _settle(cache, code, await _room(cache, code))
    if room_["host"] != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "only the host can start a round")
    n = int(room_["round"])
    if room_["phase"] not in ("lobby", "reveal"):
        raise HTTPException(status.HTTP_409_CONFLICT, "a round is still being drawn")
    if room_["phase"] == "reveal" and n >= int(room_["rounds"]):
        await _move(cache, code, "reveal", room_["round"], phase="done")
    else:
        if await cache.zcard(_key(code, "players")) < 2:
            raise HTTPException(status.HTTP_409_CONFLICT, "wait for at least one friend to join")
        closes = time.time() + int(room_["seconds"]) + START_GRACE_S
        await _move(cache, code, room_["phase"], room_["round"], phase="drawing", round=n + 1, closes=closes)
    await _touch(cache, code, int(room_["rounds"]))
    return await _state(cache, shapes, code, user.id)


@router.post("/rooms/{code}/draw", status_code=status.HTTP_201_CREATED)
async def draw(
    code: RoomCode, user: CurrentUser, session: DbSession, cache: CacheRedis, response: Response
) -> dict[str, Any]:
    """Start this player's drawing for the current round. Starting twice returns the same drawing."""
    from app.routes import open_drawing  # routes imports this module

    private(response)
    room_ = await _settle(cache, code, await _room(cache, code))
    if room_["phase"] != "drawing":
        raise HTTPException(status.HTTP_409_CONFLICT, "no round is being drawn")
    if await cache.zscore(_key(code, "players"), user.id) is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "join the room first")
    n = int(room_["round"])
    if await cache.hexists(_key(code, f"r{n}"), user.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "you've drawn this round")
    closes = float(room_["closes"])
    left = closes - time.time()
    if left < 3:
        raise HTTPException(status.HTTP_410_GONE, "this round's time is up")
    opened = _key(code, f"open{n}")
    existing = await cache.hget(opened, user.id)
    if existing is not None:
        drawing_id = _text(existing)
    else:
        seconds = int(room_["seconds"])
        drawing = await open_drawing(session, cache, user.id, seconds=seconds, closes=closes, room=code, round_=n)
        drawing_id = drawing.id
        await cache.hset(opened, user.id, drawing_id)
        await cache.expire(opened, TTL)
    return {
        "id": drawing_id,
        "round": n,
        "prompt": prompt_of_round(code, n),
        "closesAt": closes,
        "serverTime": time.time(),
    }


@router.get("/rooms/{code}/rounds/{round_}")
async def round_results(
    code: RoomCode,
    round_: Annotated[int, Path(ge=1, le=10)],
    user: CurrentUser,
    cache: CacheRedis,
    shapes: ShapesQdrant,
    response: Response,
) -> dict[str, Any]:
    private(response)
    room_ = await _room(cache, code)
    if round_ > int(room_["round"]) or (round_ == int(room_["round"]) and room_["phase"] == "drawing"):
        raise HTTPException(status.HTTP_409_CONFLICT, "this round isn't over yet")
    return await _results(cache, shapes, code, round_)
