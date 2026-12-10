"""The task_archive_week_estimate revision: five nullable columns, rollover_count with a server default, two indexes on
planner_tasks; additive only, up/down/up on a scratch SQLite file keeps the rows, one head.

Earlier migrations are Postgres-only, so the table starts from today's metadata without the new columns, stamped at the parent.
The Postgres 17 run (alembic upgrade head / downgrade -1 / upgrade head) is done against a throwaway container before a release."""
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

from tests.migration_support import without_columns

API_DIR = Path(__file__).resolve().parent.parent
PARENT = "b4d6f8a0c2e5"
THIS = "c6e8a0b2d4f7"
NEW = ("archived_at", "target_week", "est_minutes", "completed_at", "rollover_count", "day_position")
INDEXES = {"ix_planner_tasks_archived_at", "ix_planner_tasks_target_week"}
SCRIPT = ScriptDirectory.from_config(Config(str(API_DIR / "alembic.ini")))


def _alembic(url: str, *args: str) -> str:
    env = {**os.environ, "DATABASE_URL": url, "APP_ENV": "development", "PYTHONPATH": str(API_DIR)}
    done = subprocess.run([sys.executable, "-m", "alembic", *args], cwd=API_DIR, env=env, check=True, capture_output=True, text=True)
    return done.stdout + done.stderr


def _old_tasks_table() -> str:
    from sqlalchemy.dialects import sqlite
    from sqlalchemy.schema import CreateTable

    from app.core.database import Base
    from app.models import planner, user  # noqa: F401

    ddl = lambda name: str(CreateTable(Base.metadata.tables[name]).compile(dialect=sqlite.dialect()))  # noqa: E731
    return ddl("users") + ";\n" + without_columns(ddl("planner_tasks"), NEW) + ";"


def _info(c: sqlite3.Connection) -> dict[str, tuple]:
    return {r[1]: r for r in c.execute("pragma table_info(planner_tasks)")}


def _indexes(c: sqlite3.Connection) -> set[str]:
    return {r[1] for r in c.execute("pragma index_list(planner_tasks)")}


def test_one_head_and_it_sits_on_the_capture_extras_revision():
    assert SCRIPT.get_heads() == [THIS]
    assert SCRIPT.get_revision(THIS).down_revision == PARENT


def test_revision_is_additive_ddl_only():
    src = next((API_DIR / "alembic" / "versions").glob(f"{THIS}_*.py")).read_text()
    assert "execute(" not in src and "bulk_insert" not in src and "app.services" not in src and "alter_column" not in src
    assert src.count("op.add_column") == 6
    assert src.count("nullable=False") == 1 and 'server_default=sa.text("0")' in src  # only rollover_count, with a constant default


def test_sqlite_upgrade_downgrade_upgrade_keeps_the_rows(tmp_path):
    db = tmp_path / "m.db"
    url = f"sqlite+aiosqlite:///{db}"
    with sqlite3.connect(db) as c:
        c.executescript(_old_tasks_table())
        assert not set(NEW) & set(_info(c))
        c.execute("insert into planner_tasks (user_id, text, done, products, description, position, status, weight, checklist, blocked_by)"
                  " values (1, 'old row', 0, '[]', '', 0, 'open', 0, '[]', '[]')")
    _alembic(url, "stamp", PARENT)
    _alembic(url, "upgrade", THIS)
    with sqlite3.connect(db) as c:
        info = _info(c)
        assert set(NEW) <= set(info)
        assert all(info[n][3] == 0 for n in NEW if n != "rollover_count") and info["rollover_count"][3] == 1
        assert INDEXES <= _indexes(c)
        assert c.execute("select archived_at, target_week, est_minutes, completed_at, rollover_count, day_position from planner_tasks").fetchone() == (None, None, None, None, 0, None)
        # an older image's insert (none of the new columns) still works: rollover_count takes its default
        c.execute("insert into planner_tasks (user_id, text, done, products, description, position, status, weight, checklist, blocked_by)"
                  " values (1, 'older image', 0, '[]', '', 1, 'open', 0, '[]', '[]')")
        assert c.execute("select rollover_count from planner_tasks where text = 'older image'").fetchone() == (0,)
        c.execute("update planner_tasks set archived_at = '2026-12-10 09:00:00', target_week = '2026-W50', est_minutes = 45")
    assert THIS in _alembic(url, "current")

    _alembic(url, "downgrade", PARENT)
    with sqlite3.connect(db) as c:
        assert not set(NEW) & set(_info(c)) and not INDEXES & _indexes(c)
        assert sorted(r[0] for r in c.execute("select text from planner_tasks")) == ["old row", "older image"]
    assert PARENT in _alembic(url, "current")

    _alembic(url, "upgrade", THIS)
    with sqlite3.connect(db) as c:
        assert set(NEW) <= set(_info(c)) and c.execute("select count(*) from planner_tasks").fetchone() == (2,)
