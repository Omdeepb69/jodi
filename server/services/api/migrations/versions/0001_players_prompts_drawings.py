"""Players, prompts, drawings and reports.

Revision ID: 0001
Revises:
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "players",
        sa.Column("id", sa.String(16), primary_key=True),
        sa.Column("handle", sa.String(24), nullable=False, unique=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        schema="api",
    )
    op.create_table(
        "prompts",
        sa.Column("day", sa.Date(), primary_key=True),
        sa.Column("text", sa.String(120), nullable=False),
        schema="api",
    )
    op.create_table(
        "drawings",
        sa.Column("id", sa.String(12), primary_key=True),
        sa.Column("player_id", sa.String(16), sa.ForeignKey("api.players.id", ondelete="CASCADE"), nullable=False),
        sa.Column("day", sa.Date(), sa.ForeignKey("api.prompts.day"), nullable=False),
        sa.Column("caption", sa.String(80), nullable=False, server_default=""),
        sa.Column("status", sa.String(10), nullable=False, server_default="drawing"),
        sa.Column("points", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("duration_ms", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("reports", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("started_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        schema="api",
    )
    op.create_index("ix_drawings_player_id", "drawings", ["player_id"], schema="api")
    op.create_index("ix_drawings_day", "drawings", ["day"], schema="api")
    op.create_index(
        "uq_drawings_player_day_done",
        "drawings",
        ["player_id", "day"],
        unique=True,
        schema="api",
        postgresql_where=sa.text("status <> 'drawing'"),
    )
    op.create_table(
        "reports",
        sa.Column("drawing_id", sa.String(12), sa.ForeignKey("api.drawings.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("player_id", sa.String(16), sa.ForeignKey("api.players.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        schema="api",
    )


def downgrade() -> None:
    op.drop_table("reports", schema="api")
    op.drop_table("drawings", schema="api")
    op.drop_table("prompts", schema="api")
    op.drop_table("players", schema="api")
