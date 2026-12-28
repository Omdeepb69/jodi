"""Message handlers for shaper. This file is yours: Covise created it once and never overwrites it.

shaper is the only writer of three stores, all of which can be rebuilt from Postgres and the
ink: the shape vectors (Qdrant), the cards (MongoDB) and the search index (Elasticsearch).

Delivery is at-least-once, so every write here is an upsert keyed by the drawing: a message
handled twice leaves the same state as once. A finished drawing is written to the card and
the index before its vector, because a twin is found through the vector and must already
have a card to show.
"""

import asyncio
import uuid
from datetime import datetime
from typing import Any

from elasticsearch import BadRequestError
from qdrant_client import models
from qdrant_client.http.exceptions import UnexpectedResponse

from app.shape import DIMENSIONS, preview, vector
from gen.context import MessageContext
from gen.logging import get_logger
from gen.resources import resources

log = get_logger(__name__)

INDEX = "shaper-cards"
COLLECTION = "shaper-shapes"
# The same namespace as api's: both turn a drawing id into the same Qdrant point id.
POINT_NAMESPACE = uuid.UUID("7a3c9e1e-5d0b-4c43-9a51-0f2f6f0f4a11")
# api's table, read here (see api/app/ink.py).
READ_INK = "SELECT chunk, stroke, xs, ys, ts FROM api.points WHERE drawing = %s"

_ready = asyncio.Lock()
_set_up = False


def point_id(drawing: str) -> str:
    return str(uuid.uuid5(POINT_NAMESPACE, drawing))


async def _set_up_stores() -> None:
    """Create the collection, index and Mongo indexes on first use. Safe to race: each tolerates 'exists'."""
    global _set_up
    if _set_up:
        return
    async with _ready:
        if _set_up:
            return
        shapes = resources.shapes
        if not await shapes.collection_exists(COLLECTION):
            try:
                await shapes.create_collection(
                    COLLECTION, vectors_config=models.VectorParams(size=DIMENSIONS, distance=models.Distance.COSINE)
                )
            except UnexpectedResponse as exc:
                if exc.status_code != 409:
                    raise
            # A pool is where a twin is looked for: one day of daily drawings, or one round in one room.
            for field in ("day", "player", "pool", "kind"):
                await shapes.create_payload_index(
                    COLLECTION, field_name=field, field_schema=models.PayloadSchemaType.KEYWORD
                )
            await shapes.create_payload_index(
                COLLECTION, field_name="hidden", field_schema=models.PayloadSchemaType.BOOL
            )
        es = resources.search
        if not await es.indices.exists(index=INDEX):
            try:
                await es.indices.create(
                    index=INDEX,
                    settings={"number_of_replicas": 0},
                    mappings={
                        "properties": {
                            "caption": {"type": "text"},
                            "prompt": {"type": "text"},
                            "handle": {"type": "text"},
                            "player": {"type": "keyword"},
                            "day": {"type": "keyword"},
                            "hidden": {"type": "boolean"},
                        }
                    },
                )
            except BadRequestError as exc:
                if "resource_already_exists" not in str(exc):
                    raise
        cards = resources.cards["cards"]
        await cards.create_index([("day", 1), ("finished_at", -1)])
        await cards.create_index([("player", 1), ("day", -1)])
        _set_up = True


async def read_strokes(drawing: str, removed: set[int]) -> list[list[list[int]]]:
    """The points of every stroke, skipping undone ones. Colour and size don't change a shape."""
    rows = await resources.ink.execute(READ_INK, [drawing])
    strokes: dict[int, list[list[int]]] = {}
    for row in rows:
        if row["stroke"] in removed:
            continue
        points = strokes.setdefault(row["stroke"], [])
        points.extend([x, y, t] for x, y, t in zip(row["xs"] or [], row["ys"] or [], row["ts"] or [], strict=False))
    return [strokes[k] for k in sorted(strokes) if strokes[k]]


async def finished(payload: dict[str, Any]) -> None:
    drawing = payload["id"]
    room = payload.get("room")
    pool = f"room:{room}:{payload['round']}" if room else payload["day"]
    strokes = await read_strokes(drawing, set(payload.get("removed") or ()))
    if not strokes:
        raise RuntimeError(f"no ink for {drawing} yet")
    shape = await asyncio.to_thread(vector, strokes)
    path = await asyncio.to_thread(preview, strokes)
    card = {
        "day": payload["day"],
        "prompt": payload["prompt"],
        "player": payload["player"],
        "handle": payload["handle"],
        "caption": payload["caption"],
        "preview": path,
        "duration_ms": payload["durationMs"],
        "strokes": len(strokes),
        "points": sum(len(s) for s in strokes),
        "finished_at": datetime.fromisoformat(payload["finishedAt"]),
        # Room drawings stay out of the crowd, sketchbooks and search.
        "room": room,
    }
    # A drawing hidden before this message arrived stays hidden.
    await resources.cards["cards"].update_one(
        {"_id": drawing}, {"$set": card, "$setOnInsert": {"hidden": False}}, upsert=True
    )
    stored = await resources.cards["cards"].find_one({"_id": drawing}, {"hidden": 1})
    hidden = bool(stored and stored.get("hidden"))
    if not room:
        await resources.search.index(
            index=INDEX,
            id=drawing,
            document={
                "caption": payload["caption"],
                "prompt": payload["prompt"],
                "handle": payload["handle"],
                "player": payload["player"],
                "day": payload["day"],
                "hidden": hidden,
            },
        )
    await resources.shapes.upsert(
        COLLECTION,
        points=[
            models.PointStruct(
                id=point_id(drawing),
                vector=shape,
                payload={
                    "drawing": drawing,
                    "day": payload["day"],
                    "pool": pool,
                    "kind": "room" if room else "daily",
                    "player": payload["player"],
                    "hidden": hidden,
                },
            )
        ],
    )
    log.info("shaped", drawing=drawing, strokes=len(strokes), preview_bytes=len(path))


async def hidden(drawing: str) -> None:
    await resources.cards["cards"].update_one({"_id": drawing}, {"$set": {"hidden": True}}, upsert=True)
    if await resources.search.exists(index=INDEX, id=drawing):
        await resources.search.update(index=INDEX, id=drawing, doc={"hidden": True})
    if await resources.shapes.retrieve(COLLECTION, ids=[point_id(drawing)]):
        await resources.shapes.set_payload(COLLECTION, payload={"hidden": True}, points=[point_id(drawing)])


async def renamed(player: str, handle: str) -> None:
    await resources.cards["cards"].update_many({"player": player}, {"$set": {"handle": handle}})
    await resources.search.update_by_query(
        index=INDEX,
        query={"term": {"player": player}},
        script={"source": "ctx._source.handle = params.handle", "params": {"handle": handle}},
        conflicts="proceed",
    )


async def handle_drawings(payload: dict[str, Any], ctx: MessageContext) -> None:
    """One message from queue "drawings" on mq, published by api through its outbox.

    Raise to retry (with backoff, up to 5 times) and then dead-letter.
    """
    await _set_up_stores()
    match payload.get("type"):
        case "finished":
            await finished(payload)
        case "hidden":
            await hidden(payload["id"])
        case "renamed":
            await renamed(payload["player"], payload["handle"])
        case other:
            log.warning("unknown message, dropped", type=other, message_id=ctx.message_id)
