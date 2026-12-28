"""Finding a drawing's twin: the nearest shape in its pool, by someone else.

A pool is one day's daily drawings, or one round in one room. When a daily drawing is alone
in its day (the first player of the morning), the twin comes from the archive: every earlier
daily drawing. A lone first player otherwise leaves with nothing.
"""

import json
from typing import Any

from qdrant_client import models

from app.common import COLLECTION, card_out, cards, likeness, point_id
from gen.deps import CacheRedis, ShapesQdrant

CACHE_SECONDS = 15


def _filter(*, pool: str | None, player: str, kind: str | None = None) -> models.Filter:
    must: list[models.Condition] = [models.FieldCondition(key="hidden", match=models.MatchValue(value=False))]
    if pool is not None:
        must.append(models.FieldCondition(key="pool", match=models.MatchValue(value=pool)))
    if kind is not None:
        must.append(models.FieldCondition(key="kind", match=models.MatchValue(value=kind)))
    return models.Filter(
        must=must, must_not=[models.FieldCondition(key="player", match=models.MatchValue(value=player))]
    )


async def vector_of(shapes: ShapesQdrant, point: str | int) -> tuple[list[float], dict[str, Any]] | None:
    got = await shapes.retrieve(COLLECTION, ids=[point], with_vectors=True, with_payload=True)
    if not got or got[0].payload is None or not isinstance(got[0].vector, list):
        return None
    return [float(v) for v in got[0].vector], got[0].payload


async def nearest(
    shapes: ShapesQdrant, vector: list[float], *, pool: str | None, player: str, kind: str | None = None, limit: int = 1
) -> list[models.ScoredPoint]:
    found = await shapes.query_points(
        COLLECTION,
        query=vector,
        query_filter=_filter(pool=pool, player=player, kind=kind),
        limit=limit,
        with_payload=True,
    )
    return found.points


async def find(shapes: ShapesQdrant, drawing: str) -> dict[str, Any]:
    """{"ready": False} until shaper has placed the drawing; then its twin, or none."""
    if not await shapes.collection_exists(COLLECTION):
        return {"ready": False}
    mine = await vector_of(shapes, point_id(drawing))
    if mine is None:
        return {"ready": False}
    vector, payload = mine
    pool, player = payload["pool"], payload["player"]
    source = "today" if payload["kind"] == "daily" else "room"
    best = await nearest(shapes, vector, pool=pool, player=player)
    if not best and payload["kind"] == "daily":
        best = await nearest(shapes, vector, pool=None, player=player, kind="daily")
        source = "archive"
    out: dict[str, Any] = {
        "ready": True,
        "twin": None,
        "score": None,
        "alike": 0,
        "tier": "far",
        "mutual": False,
        "source": source,
    }
    if not best or best[0].payload is None:
        return out
    card = await cards().find_one({"_id": best[0].payload["drawing"]})
    if card is None or card.get("hidden"):
        return out
    mutual = False
    if source != "archive":
        theirs = await vector_of(shapes, best[0].id)
        if theirs:
            back = await nearest(shapes, theirs[0], pool=pool, player=best[0].payload["player"])
            mutual = bool(back and back[0].payload and back[0].payload["drawing"] == drawing)
    score = float(best[0].score)
    alike, tier = likeness(score)
    # Being each other's closest means nothing when neither is close.
    out.update(twin=card_out(card), score=round(score, 4), alike=alike, tier=tier, mutual=mutual and tier != "far")
    return out


async def cached(shapes: ShapesQdrant, cache: CacheRedis, drawing: str) -> dict[str, Any]:
    hit = await cache.get(f"twin:{drawing}")
    if hit is not None:
        return json.loads(hit)
    out = await find(shapes, drawing)
    if out["ready"]:
        # Short: a closer twin may arrive any minute while people are drawing.
        await cache.set(f"twin:{drawing}", json.dumps(out), ex=CACHE_SECONDS)
    return out
