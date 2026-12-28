"""The ink: every pen point, kept in Cassandra as an append-only log.

While someone draws, the browser sends a batch every two seconds. A batch is one row per
stroke it touches, keyed (drawing, chunk, stroke): the partition is the drawing, so a replay
reads one partition in order, and a batch sent twice overwrites itself instead of doubling.
Each row also carries the stroke's ink (a colour index) and size.

Undo never deletes ink. Finishing a drawing records which strokes were undone (Postgres,
drawings.removed), and every reader skips them: a tombstone, not an erase.

api is the only writer of this table. shaper reads it as api.points, a coupling kept on
purpose: the alternative is copying every point into the message that announces the drawing.
"""

import asyncio
from collections.abc import Collection, Sequence
from typing import Any

from cassandra import InvalidRequest
from cassandra.query import PreparedStatement

from gen.cql import CqlSession

TABLE = """
CREATE TABLE IF NOT EXISTS points (
    drawing text,
    chunk int,
    stroke int,
    xs list<int>,
    ys list<int>,
    ts list<int>,
    ink int,
    size int,
    PRIMARY KEY ((drawing), chunk, stroke)
) WITH CLUSTERING ORDER BY (chunk ASC, stroke ASC)
"""
# For a table made before strokes had colour and size.
UPGRADES = ["ALTER TABLE points ADD ink int", "ALTER TABLE points ADD size int"]

_ready = asyncio.Lock()
_insert: PreparedStatement | None = None
_select: PreparedStatement | None = None

Stroke = dict[str, Any]  # {"i": ink, "w": size, "p": [[x, y, t], ...]}


async def _statements(cql: CqlSession) -> tuple[PreparedStatement, PreparedStatement]:
    global _insert, _select
    if _insert is None or _select is None:
        async with _ready:
            if _insert is None or _select is None:
                await cql.execute(TABLE)
                for upgrade in UPGRADES:
                    try:
                        await cql.execute(upgrade)
                    except InvalidRequest:
                        pass  # the column is there already
                _insert = await cql.prepare(
                    "INSERT INTO points (drawing, chunk, stroke, xs, ys, ts, ink, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                )
                _select = await cql.prepare("SELECT chunk, stroke, xs, ys, ts, ink, size FROM points WHERE drawing = ?")
    return _insert, _select


async def write_batch(
    cql: CqlSession, drawing: str, chunk: int, strokes: Sequence[tuple[int, int, int, list[list[int]]]]
) -> None:
    """strokes: (stroke number, ink, size, points)."""
    insert, _ = await _statements(cql)
    await asyncio.gather(
        *(
            cql.execute(
                insert,
                (
                    drawing,
                    chunk,
                    stroke,
                    [p[0] for p in points],
                    [p[1] for p in points],
                    [p[2] for p in points],
                    ink,
                    size,
                ),
            )
            for stroke, ink, size, points in strokes
        )
    )


def assemble(rows: list[dict[str, Any]], removed: Collection[int] = ()) -> list[Stroke]:
    """Rows to strokes in drawing order, skipping undone ones. A stroke can span chunks."""
    strokes: dict[int, Stroke] = {}
    for row in rows:
        if row["stroke"] in removed:
            continue
        stroke = strokes.setdefault(row["stroke"], {"i": row.get("ink") or 0, "w": row.get("size") or 1, "p": []})
        stroke["p"].extend(
            [x, y, t] for x, y, t in zip(row["xs"] or [], row["ys"] or [], row["ts"] or [], strict=False)
        )
    return [strokes[k] for k in sorted(strokes) if strokes[k]["p"]]


async def read_strokes(cql: CqlSession, drawing: str, removed: Collection[int] = ()) -> list[Stroke]:
    _, select = await _statements(cql)
    return assemble(await cql.execute(select, (drawing,)), removed)


async def stroke_numbers(cql: CqlSession, drawing: str) -> set[int]:
    _, select = await _statements(cql)
    return {row["stroke"] for row in await cql.execute(select, (drawing,))}
