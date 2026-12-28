"""Moderation from the command line, for whoever runs the server.

    docker compose exec api python -m app.admin hide <drawing id>
    docker compose exec api python -m app.admin show <drawing id>
    docker compose exec api python -m app.admin reshape <tag>

Hiding goes through the same outbox as three reports do, so shaper takes the drawing out of
the crowd, search and twins.

reshape sends every finished drawing through shaper again, after its shape vector changes. The
tag (anything new, such as v2) keeps the messages apart from earlier runs. Shaper's writes are
upserts, so drawings keep their place while it works, and hidden ones stay hidden.
"""

import asyncio
import sys

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.models import Drawing, Player
from app.routes import finished_message, hide
from gen.messaging import publish_drawings
from gen.settings import settings


async def reshape(tag: str) -> int:
    engine = create_async_engine(settings.db_url)
    sent = 0
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as session:
            rows = (
                await session.execute(
                    select(Drawing, Player.handle)
                    .join(Player, Player.id == Drawing.player_id)
                    .where(Drawing.status == "finished")
                )
            ).all()
            for drawing, handle in rows:
                await publish_drawings(
                    finished_message(drawing, handle), session=session, message_id=f"reshape:{tag}:{drawing.id}"
                )
                sent += 1
            await session.commit()
        print(f"Sent {sent} drawings to shaper again. Twins update as it works through them.")
        return 0
    finally:
        await engine.dispose()


async def main(command: str, drawing_id: str) -> int:
    if command == "reshape":
        return await reshape(drawing_id)
    engine = create_async_engine(settings.db_url)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as session:
            row = (
                await session.execute(
                    select(Drawing, Player.handle)
                    .join(Player, Player.id == Drawing.player_id)
                    .where(Drawing.id == drawing_id)
                )
            ).first()
            if row is None:
                print(f"No drawing {drawing_id}.")
                return 1
            drawing, handle = row
            if command == "show":
                state = f"{drawing.status}, {drawing.reports} reports"
                print(f"{drawing.id} by {handle} on {drawing.day}: {state}, '{drawing.caption}'")
                return 0
            if drawing.status == "hidden":
                print("Already hidden.")
                return 0
            await hide(session, drawing)
            await session.commit()
            print(f"Hidden: {drawing.id} by {handle}. It leaves the crowd, search and twins in a few seconds.")
            return 0
    finally:
        await engine.dispose()


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in ("hide", "show", "reshape"):
        print(__doc__)
        sys.exit(2)
    sys.exit(asyncio.run(main(sys.argv[1], sys.argv[2])))
