"""Database models for api. This file is yours: Covise created it once and never overwrites it.

Tables live in the Postgres schema "api" (see gen/db.py). After changing a model, add a
migration under migrations/versions/.

Postgres holds what must be exact: who drew what, on which day, and who reported it. The ink
itself is in Cassandra, the shape vectors in Qdrant, the cards in MongoDB and the search
index in Elasticsearch; each of those can be rebuilt from here and the ink.
"""

from datetime import date, datetime

from sqlalchemy import ARRAY, Date, DateTime, ForeignKey, Index, Integer, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from gen.db import Base


class Player(Base):
    """Someone who draws. Anonymous: a handle and a long-lived token, no email or password."""

    __tablename__ = "players"

    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    handle: Mapped[str] = mapped_column(String(24), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Prompt(Base):
    """The prompt of one day (UTC). Written the first time the day is asked for, then fixed."""

    __tablename__ = "prompts"

    day: Mapped[date] = mapped_column(Date, primary_key=True)
    text: Mapped[str] = mapped_column(String(120))


class Drawing(Base):
    __tablename__ = "drawings"
    __table_args__ = (
        # One finished daily drawing per player per day: the daily limit, enforced by the database.
        # Drawings made in a room with friends don't count.
        Index(
            "uq_drawings_player_day_done",
            "player_id",
            "day",
            unique=True,
            postgresql_where=text("status <> 'drawing' AND room IS NULL"),
        ),
    )

    id: Mapped[str] = mapped_column(String(12), primary_key=True)
    player_id: Mapped[str] = mapped_column(ForeignKey("players.id", ondelete="CASCADE"), index=True)
    day: Mapped[date] = mapped_column(Date, ForeignKey("prompts.day"), index=True)
    caption: Mapped[str] = mapped_column(String(80), default="")
    # drawing -> finished -> hidden (reported, or deleted by its owner)
    status: Mapped[str] = mapped_column(String(10), default="drawing")
    points: Mapped[int] = mapped_column(Integer, default=0)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    reports: Mapped[int] = mapped_column(Integer, default=0)
    # Strokes undone before finishing. The ink stays in Cassandra; readers skip these.
    removed: Mapped[list[int]] = mapped_column(ARRAY(Integer), default=list)
    # Set for a drawing made in a room with friends: the room's code and the round.
    room: Mapped[str | None] = mapped_column(String(5), index=True)
    round: Mapped[int | None] = mapped_column(Integer)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Report(Base):
    """One player's report of one drawing. The primary key makes a second report a no-op."""

    __tablename__ = "reports"

    drawing_id: Mapped[str] = mapped_column(ForeignKey("drawings.id", ondelete="CASCADE"), primary_key=True)
    player_id: Mapped[str] = mapped_column(ForeignKey("players.id", ondelete="CASCADE"), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
