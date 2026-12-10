"""task archive, weekly bucket and estimate: archived_at, target_week, est_minutes, completed_at, rollover_count, day_position

Additive only. Five nullable columns without defaults plus rollover_count with a constant server default: on Postgres 11+
each ADD COLUMN is a catalog-only change (no table rewrite, a momentary ACCESS EXCLUSIVE lock). The two indexes are a short
build on planner_tasks (SHARE lock: reads go on, writes wait for the build). Nothing is backfilled; an older image never
names these columns, so it keeps inserting tasks (rollover_count takes its default).

Revision ID: c6e8a0b2d4f7
Revises: b4d6f8a0c2e5
Create Date: 2026-12-10 09:00:00
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "c6e8a0b2d4f7"
down_revision: Union[str, None] = "b4d6f8a0c2e5"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

COLUMNS = ("archived_at", "target_week", "est_minutes", "completed_at", "rollover_count", "day_position")
INDEXES = (("ix_planner_tasks_archived_at", "archived_at"), ("ix_planner_tasks_target_week", "target_week"))


def upgrade() -> None:
    op.add_column("planner_tasks", sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("planner_tasks", sa.Column("target_week", sa.String(10), nullable=True))
    op.add_column("planner_tasks", sa.Column("est_minutes", sa.SmallInteger(), nullable=True))
    op.add_column("planner_tasks", sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("planner_tasks", sa.Column("rollover_count", sa.SmallInteger(), nullable=False, server_default=sa.text("0")))
    op.add_column("planner_tasks", sa.Column("day_position", sa.Integer(), nullable=True))
    for name, column in INDEXES:
        op.create_index(name, "planner_tasks", [column])


def downgrade() -> None:
    # Drops the archive stamps, weekly buckets and estimates; the tasks themselves stay (an archived task shows again).
    for name, _ in reversed(INDEXES):
        op.drop_index(name, table_name="planner_tasks")
    with op.batch_alter_table("planner_tasks") as batch:
        for name in reversed(COLUMNS):
            batch.drop_column(name)
