import os

os.environ.setdefault("APP_ENV", "development")  # tests use the default placeholder secrets

import asyncio
import shutil
import tempfile
from collections.abc import AsyncGenerator

import bcrypt
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.database import Base, get_db
from app.main import app


def _test_db_path() -> str:
    """One SQLite file per pytest-xdist worker (and per run), in RAM when /dev/shm exists."""
    shm = "/dev/shm"
    base = shm if os.path.isdir(shm) and os.access(shm, os.W_OK) else tempfile.gettempdir()
    worker = os.environ.get("PYTEST_XDIST_WORKER", "main")
    return os.path.join(base, f"niyyah-test-{os.getpid()}-{worker}.db")


# Every login fixture hashes and checks a password: bcrypt's minimum cost (4) instead of the default 12 makes that
# ~250x cheaper. Only the tests' hashes change; the app still calls gensalt() with its default in production.
_gensalt = bcrypt.gensalt
bcrypt.gensalt = lambda rounds=4, prefix=b"2b": _gensalt(rounds, prefix)

TEST_DB_PATH = _test_db_path()
TEST_DB_URL = f"sqlite+aiosqlite:///{TEST_DB_PATH}"

engine = create_async_engine(TEST_DB_URL, echo=False)


@event.listens_for(engine.sync_engine, "connect")
def _fast_sqlite(dbapi_conn, _record):
    # Throwaway test DB: skip fsync and keep the journal and temp tables in memory.
    cur = dbapi_conn.cursor()
    cur.execute("PRAGMA synchronous = OFF")
    cur.execute("PRAGMA journal_mode = MEMORY")
    cur.execute("PRAGMA temp_store = MEMORY")
    cur.close()


def pytest_unconfigure(config):
    for suffix in ("", "-journal", "-wal", "-shm", ".template", ".next"):
        try:
            os.remove(TEST_DB_PATH + suffix)
        except FileNotFoundError:
            pass


TestSession = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


@pytest.fixture(scope="session")
def event_loop():
    loop = asyncio.new_event_loop()
    yield loop
    loop.close()


@pytest.fixture(autouse=True)
def fresh_rate_limits():
    from app.core import ratelimit
    ratelimit.reset()
    yield


async def _fresh_schema() -> None:
    """Point TEST_DB_PATH at a new copy of an empty-schema template (built once per worker with create_all).

    Same starting state as create_all before and drop_all after every test, for a file copy instead of ~40 DDL
    statements each way. The copy lands on a new inode, so a connection left over from the last test cannot see it.
    """
    template = TEST_DB_PATH + ".template"
    if not os.path.exists(template):
        build = create_async_engine(f"sqlite+aiosqlite:///{template}")
        async with build.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await build.dispose()
    await engine.dispose()
    shutil.copyfile(template, TEST_DB_PATH + ".next")
    os.replace(TEST_DB_PATH + ".next", TEST_DB_PATH)


@pytest_asyncio.fixture(autouse=True)
async def setup_db():
    await _fresh_schema()
    yield
    await engine.dispose()


async def override_get_db() -> AsyncGenerator[AsyncSession, None]:
    async with TestSession() as session:
        yield session


app.dependency_overrides[get_db] = override_get_db


@pytest_asyncio.fixture
async def client() -> AsyncGenerator[AsyncClient, None]:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


@pytest_asyncio.fixture
async def auth_client(client: AsyncClient) -> AsyncClient:
    await client.post("/api/v1/auth/register", json={
        "email": "test@niyyah.app",
        "password": "testpass123",
    })
    resp = await client.post("/api/v1/auth/login", json={
        "email": "test@niyyah.app",
        "password": "testpass123",
    })
    token = resp.json()["access_token"]
    client.headers["Authorization"] = f"Bearer {token}"
    return client


@pytest_asyncio.fixture
async def db_client(auth_client: AsyncClient):
    """The logged-in user with the sample account (tests/sample_snapshot.py) loaded into their rows."""
    from zoneinfo import ZoneInfo

    from sqlalchemy import select

    from app.api.v1.vault import _local_now
    from app.models.user import User
    from app.schemas.snapshot import Snapshot
    from app.services.planner_import import import_snapshot
    from tests.sample_snapshot import sample_snapshot

    # Match sample_snapshot's schedule.meta.tz ("Asia/Dhaka") so _calendar().today agrees with the seeded day across UTC midnight.
    today = _local_now().astimezone(ZoneInfo("Asia/Dhaka")).date()
    async with TestSession() as db:
        user_id = (await db.execute(select(User.id))).scalar_one()
        await import_snapshot(db, user_id, Snapshot.model_validate(sample_snapshot(today)))
        await db.commit()
    return auth_client, today
