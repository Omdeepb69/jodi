"""HTTP routes for api. This file is yours: Covise created it once and never overwrites it.

Each store has one writer. api writes Postgres (the record), Cassandra (the ink) and Redis
(what is happening now). shaper writes Qdrant, MongoDB and Elasticsearch from the messages
api sends it through the outbox, and api only reads those three.

Rooms with friends are in rooms.py, share images and link previews in share.py.
"""

import secrets
import time
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError

from app import ink, rooms, share, twins
from app.common import INDEX, INKS, SIZES, DrawingId, PlayerId, card_out, cards, private, public, today
from app.models import Drawing, Player, Prompt, Report
from app.prompts import prompt_for
from gen.auth import create_token
from gen.deps import CacheRedis, CurrentUser, DbSession, InkCql, SearchElastic, ShapesQdrant
from gen.messaging import publish_drawings

router = APIRouter()

SECONDS = 60
INK_GRACE_S = 10  # a batch sent at 0:59 may arrive a little later
FINISH_GRACE_S = 120
MAX_BATCHES = 60
MAX_POINTS = 9000
MAX_T_MS = 100_000
CANVAS = 1000  # the browser sends points on a 1000 x 1000 square
REPORTS_TO_HIDE = 3
HANDLE = r"^[a-z0-9][a-z0-9_-]{2,23}$"


def prompt_of_drawing(drawing: Drawing) -> str:
    if drawing.room and drawing.round:
        return rooms.prompt_of_round(drawing.room, drawing.round)
    return prompt_for(drawing.day)


async def prompt_of(session: DbSession, day: date) -> str:
    """The day's prompt, fixed the first time anyone asks for it."""
    await session.execute(insert(Prompt).values(day=day, text=prompt_for(day)).on_conflict_do_nothing())
    text = await session.scalar(select(Prompt.text).where(Prompt.day == day))
    await session.commit()
    return text or prompt_for(day)


@router.get("/")
async def index() -> dict[str, str]:
    return {"service": "api", "status": "ok"}


# ---------------------------------------------------------------- today


@router.get("/today")
async def today_view(session: DbSession, cache: CacheRedis, response: Response) -> dict[str, Any]:
    day = today()
    prompt = await prompt_of(session, day)
    now = time.time()
    drawing_now = await cache.zcount("now", now - 6, "+inf")
    finished = await cache.get(f"day:{day}:done")
    if finished is None:
        counted = await session.scalar(
            select(func.count())
            .select_from(Drawing)
            .where(Drawing.day == day, Drawing.status == "finished", Drawing.room.is_(None))
        )
        await cache.set(f"day:{day}:done", counted or 0, ex=172800, nx=True)
        finished = counted or 0
    tomorrow = datetime.combine(day + timedelta(days=1), datetime.min.time(), tzinfo=UTC)
    public(response, 5)
    return {
        "day": day.isoformat(),
        "prompt": prompt,
        "closesAt": tomorrow.isoformat(),
        "drawingNow": drawing_now,
        "finished": int(finished),
        "seconds": SECONDS,
    }


# ---------------------------------------------------------------- players


class PlayerIn(BaseModel):
    handle: str | None = Field(default=None, pattern=HANDLE)

    @field_validator("handle", mode="before")
    @classmethod
    def tidy(cls, value: object) -> object:
        return value.strip().lower().replace(" ", "-") if isinstance(value, str) else value


async def taken(session: DbSession, handle: str) -> bool:
    return (await session.scalar(select(func.count()).select_from(Player).where(Player.handle == handle)) or 0) > 0


# covise: public
@router.post("/players", status_code=status.HTTP_201_CREATED)
async def new_player(body: PlayerIn, session: DbSession, response: Response) -> dict[str, str]:
    """An anonymous player: a handle and a token that lasts 30 days, renewed on every visit."""
    private(response)
    handle = body.handle
    if handle and await taken(session, handle):
        raise HTTPException(status.HTTP_409_CONFLICT, "that name is taken")
    for _ in range(5):
        player = Player(id=secrets.token_urlsafe(9), handle=handle or f"stranger-{secrets.randbelow(90000) + 10000}")
        session.add(player)
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            if handle:
                raise HTTPException(status.HTTP_409_CONFLICT, "that name is taken") from None
            continue
        return {"id": player.id, "handle": player.handle, "token": create_token(player.id)}
    raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "try again")


@router.get("/players/me")
async def me(user: CurrentUser, session: DbSession, response: Response) -> dict[str, Any]:
    private(response)
    player = await session.get(Player, user.id)
    if player is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "unknown player")
    done = await session.scalar(
        select(Drawing.id).where(
            Drawing.player_id == player.id, Drawing.day == today(), Drawing.status != "drawing", Drawing.room.is_(None)
        )
    )
    return {"id": player.id, "handle": player.handle, "today": done, "token": create_token(player.id)}


@router.patch("/players/me")
async def rename(body: PlayerIn, user: CurrentUser, session: DbSession, response: Response) -> dict[str, str]:
    private(response)
    if not body.handle:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "choose a name")
    player = await session.get(Player, user.id)
    if player is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "unknown player")
    if player.handle == body.handle:
        return {"id": player.id, "handle": player.handle}
    if await taken(session, body.handle):
        raise HTTPException(status.HTTP_409_CONFLICT, "that name is taken")
    player.handle = body.handle
    # Cards carry the handle, so shaper rewrites them. Same transaction: never renamed in one place only.
    await publish_drawings(
        {"type": "renamed", "player": player.id, "handle": body.handle},
        session=session,
        message_id=f"renamed:{player.id}:{body.handle}",
    )
    try:
        await session.commit()
    except IntegrityError:
        raise HTTPException(status.HTTP_409_CONFLICT, "that name is taken") from None
    return {"id": player.id, "handle": player.handle}


@router.get("/players/{player_id}/sketchbook")
async def sketchbook(player_id: PlayerId, session: DbSession, response: Response) -> dict[str, Any]:
    player = await session.get(Player, player_id)
    if player is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such player")
    found = cards().find({"player": player_id, "hidden": False, "room": None}).sort("day", -1).limit(400)
    public(response, 30)
    return {"id": player.id, "handle": player.handle, "drawings": [card_out(c) async for c in found]}


# ---------------------------------------------------------------- drawing


async def open_drawing(
    session: DbSession,
    cache: CacheRedis,
    player: str,
    *,
    seconds: int,
    closes: float | None = None,
    room: str | None = None,
    round_: int | None = None,
) -> Drawing:
    """A new drawing and its clock. The clock is the server's: it closes on time whatever the browser says."""
    drawing = Drawing(id=secrets.token_urlsafe(8)[:10], player_id=player, day=today(), room=room, round=round_)
    session.add(drawing)
    await session.commit()
    started = time.time()
    ends = min(closes or started + seconds, started + seconds)
    await cache.set(f"owner:{drawing.id}", f"{player}|{started}|{ends}", ex=3600)
    return drawing


@router.post("/drawings", status_code=status.HTTP_201_CREATED)
async def start(user: CurrentUser, session: DbSession, cache: CacheRedis, response: Response) -> dict[str, Any]:
    """Start today's 60 seconds."""
    private(response)
    day = today()
    prompt = await prompt_of(session, day)
    done = await session.scalar(
        select(Drawing.id).where(
            Drawing.player_id == user.id, Drawing.day == day, Drawing.status != "drawing", Drawing.room.is_(None)
        )
    )
    if done:
        raise HTTPException(status.HTTP_409_CONFLICT, {"message": "you have drawn today already", "drawing": done})
    drawing = await open_drawing(session, cache, user.id, seconds=SECONDS)
    return {"id": drawing.id, "day": day.isoformat(), "prompt": prompt, "seconds": SECONDS}


async def owned(cache: CacheRedis, drawing: str, player: str) -> tuple[float, float]:
    """When the player's open drawing started and when it closes. 404 for anyone else, 410 once closed."""
    value = await cache.get(f"owner:{drawing}")
    if value is None:
        raise HTTPException(status.HTTP_410_GONE, "this drawing is closed")
    owner, started, closes = (value.decode() if isinstance(value, bytes) else value).split("|")
    if owner != player:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such drawing")
    return float(started), float(closes)


class StrokeIn(BaseModel):
    s: int = Field(ge=0, le=999)
    i: int = Field(default=0, ge=0, lt=INKS)
    w: int = Field(default=1, ge=0, lt=SIZES)
    p: list[Annotated[list[int], Field(min_length=3, max_length=3)]] = Field(min_length=1, max_length=600)

    @field_validator("p")
    @classmethod
    def on_canvas(cls, points: list[list[int]]) -> list[list[int]]:
        for x, y, t in points:
            if not (0 <= x <= CANVAS and 0 <= y <= CANVAS and 0 <= t <= MAX_T_MS):
                raise ValueError("point off the canvas")
        return points


class InkIn(BaseModel):
    batch: int = Field(ge=0, lt=MAX_BATCHES)
    strokes: list[StrokeIn] = Field(min_length=1, max_length=60)


@router.post("/drawings/{drawing_id}/ink", status_code=status.HTTP_204_NO_CONTENT)
async def add_ink(drawing_id: DrawingId, body: InkIn, user: CurrentUser, cql: InkCql, cache: CacheRedis) -> None:
    _, closes = await owned(cache, drawing_id, user.id)
    now = time.time()
    if now > closes + INK_GRACE_S:
        raise HTTPException(status.HTTP_410_GONE, "time is up")
    count = sum(len(s.p) for s in body.strokes)
    # A resent batch counts twice here, so the cap is loose; Cassandra still keeps one copy.
    total = await cache.incrby(f"points:{drawing_id}", count)
    await cache.expire(f"points:{drawing_id}", 3600)
    if total > MAX_POINTS * 2:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "too much ink")
    await ink.write_batch(cql, drawing_id, body.batch, [(s.s, s.i, s.w, s.p) for s in body.strokes])
    await cache.zadd("now", {drawing_id: now})
    await cache.zremrangebyscore("now", "-inf", now - 60)


class FinishIn(BaseModel):
    caption: str = Field(default="", max_length=80)
    removed: list[Annotated[int, Field(ge=0, le=999)]] = Field(default_factory=list, max_length=1000)

    @field_validator("caption", mode="before")
    @classmethod
    def tidy(cls, value: object) -> object:
        return " ".join(value.split()) if isinstance(value, str) else value


def finished_message(drawing: Drawing, handle: str) -> dict[str, Any]:
    """What shaper needs to place a finished drawing. Sent again by `app.admin reshape`."""
    assert drawing.finished_at is not None
    return {
        "type": "finished",
        "id": drawing.id,
        "day": drawing.day.isoformat(),
        "prompt": prompt_of_drawing(drawing),
        "player": drawing.player_id,
        "handle": handle,
        "caption": drawing.caption,
        "removed": list(drawing.removed or ()),
        "room": drawing.room,
        "round": drawing.round,
        "durationMs": drawing.duration_ms,
        "finishedAt": drawing.finished_at.isoformat(),
    }


@router.post("/drawings/{drawing_id}/finish", status_code=status.HTTP_202_ACCEPTED)
async def finish(
    drawing_id: DrawingId, body: FinishIn, user: CurrentUser, session: DbSession, cql: InkCql, cache: CacheRedis
) -> dict[str, str]:
    """Close the drawing and hand it to shaper, which finds its shape. The twin follows in a second or two."""
    _, closes = await owned(cache, drawing_id, user.id)
    if time.time() > closes + FINISH_GRACE_S:
        raise HTTPException(status.HTTP_410_GONE, "this drawing is closed")
    drawing = await session.get(Drawing, drawing_id)
    if drawing is None or drawing.player_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such drawing")
    if drawing.status != "drawing":
        return {"id": drawing.id}
    removed = sorted(set(body.removed))
    strokes = await ink.read_strokes(cql, drawing_id, removed)
    points = sum(len(s["p"]) for s in strokes)
    if points < 2:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "draw something first")
    player = await session.get(Player, user.id)
    drawing.status = "finished"
    drawing.caption = body.caption
    drawing.removed = removed
    drawing.points = points
    drawing.duration_ms = min(MAX_T_MS, max(p[2] for s in strokes for p in s["p"]))
    drawing.finished_at = datetime.now(UTC)
    await publish_drawings(
        finished_message(drawing, player.handle if player else "stranger"),
        session=session,
        message_id=f"finished:{drawing.id}",
    )
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "you have drawn today already") from None
    await cache.delete(f"owner:{drawing_id}")
    await cache.zrem("now", drawing_id)
    if drawing.room and drawing.round:
        await rooms.submitted(cache, drawing.room, drawing.round, user.id, drawing.id)
    else:
        await cache.incr(f"day:{drawing.day}:done")
    return {"id": drawing.id}


@router.get("/drawings/{drawing_id}")
async def drawing_view(drawing_id: DrawingId, session: DbSession, cql: InkCql, response: Response) -> dict[str, Any]:
    """A finished drawing with every stroke, for replays. Finished drawings never change."""
    row = (
        await session.execute(
            select(Drawing, Player.handle).join(Player, Player.id == Drawing.player_id).where(Drawing.id == drawing_id)
        )
    ).first()
    if row is None or row[0].status != "finished":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such drawing")
    drawing, handle = row
    public(response, 300)
    return {
        "id": drawing.id,
        "day": drawing.day.isoformat(),
        "prompt": prompt_of_drawing(drawing),
        "player": drawing.player_id,
        "handle": handle,
        "caption": drawing.caption,
        "durationMs": drawing.duration_ms,
        "room": drawing.room,
        "strokes": await ink.read_strokes(cql, drawing_id, drawing.removed or ()),
    }


@router.get("/drawings/{drawing_id}/twin")
async def twin(drawing_id: DrawingId, shapes: ShapesQdrant, cache: CacheRedis, response: Response) -> dict[str, Any]:
    """The closest drawing by someone else: same day, or same round in a room. It can change as more people draw."""
    private(response)
    return await twins.cached(shapes, cache, drawing_id)


@router.post("/drawings/{drawing_id}/report", status_code=status.HTTP_202_ACCEPTED)
async def report(drawing_id: DrawingId, user: CurrentUser, session: DbSession) -> dict[str, bool]:
    """Three reports from different players hide a drawing everywhere."""
    drawing = await session.get(Drawing, drawing_id)
    if drawing is None or drawing.status != "finished":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such drawing")
    added = await session.execute(
        insert(Report).values(drawing_id=drawing_id, player_id=user.id).on_conflict_do_nothing()
    )
    if added.rowcount:
        count = (
            await session.execute(
                update(Drawing)
                .where(Drawing.id == drawing_id)
                .values(reports=Drawing.reports + 1)
                .returning(Drawing.reports)
            )
        ).scalar_one()
        if count >= REPORTS_TO_HIDE:
            await hide(session, drawing)
    await session.commit()
    return {"reported": True}


@router.delete("/drawings/{drawing_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete(drawing_id: DrawingId, user: CurrentUser, session: DbSession) -> None:
    """The owner takes a drawing down. A daily one still counts as today's drawing."""
    drawing = await session.get(Drawing, drawing_id)
    if drawing is None or drawing.player_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such drawing")
    if drawing.status == "finished":
        await hide(session, drawing)
        await session.commit()


async def hide(session: DbSession, drawing: Drawing) -> None:
    drawing.status = "hidden"
    await publish_drawings({"type": "hidden", "id": drawing.id}, session=session, message_id=f"hidden:{drawing.id}")


# ---------------------------------------------------------------- crowd and search


@router.get("/crowd")
async def crowd(
    response: Response,
    day: Annotated[date | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 80,
) -> dict[str, Any]:
    """A day's drawings (today by default), newest first, as small previews."""
    wanted = (day or today()).isoformat()
    found = cards().find({"day": wanted, "hidden": False, "room": None}).sort("finished_at", -1).limit(limit)
    public(response, 10)
    return {"day": wanted, "drawings": [card_out(c) async for c in found]}


@router.get("/search")
async def search(
    q: Annotated[str, Query(min_length=2, max_length=60)], es: SearchElastic, response: Response
) -> dict[str, Any]:
    """Captions, prompts and names, typos forgiven."""
    if not await es.indices.exists(index=INDEX):
        return {"q": q, "drawings": []}
    found = await es.search(
        index=INDEX,
        query={
            "bool": {
                "must": {
                    "multi_match": {
                        "query": q,
                        "fields": ["caption^3", "prompt^2", "handle"],
                        "fuzziness": "AUTO",
                        "prefix_length": 1,
                    }
                },
                "filter": {"term": {"hidden": False}},
            }
        },
        size=40,
        source=False,
    )
    ids = [hit["_id"] for hit in found["hits"]["hits"]]
    by_id = {c["_id"]: c async for c in cards().find({"_id": {"$in": ids}, "hidden": False})}
    public(response, 30)
    return {"q": q, "drawings": [card_out(by_id[i]) for i in ids if i in by_id]}


router.include_router(rooms.router)
router.include_router(share.router)
