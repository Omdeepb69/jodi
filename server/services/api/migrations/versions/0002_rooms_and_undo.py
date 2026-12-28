"""Rooms with friends, and undone strokes.

Revision ID: 0002
Revises: 0001
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "drawings", sa.Column("removed", sa.ARRAY(sa.Integer()), nullable=False, server_default="{}"), schema="api"
    )
    op.add_column("drawings", sa.Column("room", sa.String(5)), schema="api")
    op.add_column("drawings", sa.Column("round", sa.Integer()), schema="api")
    op.create_index("ix_drawings_room", "drawings", ["room"], schema="api")
    op.drop_index("uq_drawings_player_day_done", "drawings", schema="api")
    op.create_index(
        "uq_drawings_player_day_done",
        "drawings",
        ["player_id", "day"],
        unique=True,
        schema="api",
        postgresql_where=sa.text("status <> 'drawing' AND room IS NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_drawings_player_day_done", "drawings", schema="api")
    op.execute("DELETE FROM api.drawings WHERE room IS NOT NULL")
    op.create_index(
        "uq_drawings_player_day_done",
        "drawings",
        ["player_id", "day"],
        unique=True,
        schema="api",
        postgresql_where=sa.text("status <> 'drawing'"),
    )
    op.drop_index("ix_drawings_room", "drawings", schema="api")
    op.drop_column("drawings", "round", schema="api")
    op.drop_column("drawings", "room", schema="api")
    op.drop_column("drawings", "removed", schema="api")
