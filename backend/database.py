"""Подключение к БД: SQLite локально и Neon / PostgreSQL в продакшене (Render)."""
import ssl
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from .config import DATABASE_URL


def _prepare_async_db(url: str) -> tuple[str, dict]:
    """Приводит любую строку подключения Neon/Render (postgres://, postgresql://,
    ?sslmode=require&channel_binding=require) к формату SQLAlchemy + asyncpg."""
    u = url.strip()
    if u.startswith("sqlite"):
        return u, {}
    if u.startswith("postgres://"):
        u = "postgresql+asyncpg://" + u[len("postgres://"):]
    elif u.startswith("postgresql://"):
        u = "postgresql+asyncpg://" + u[len("postgresql://"):]

    parts = urlsplit(u)
    q_items = parse_qsl(parts.query, keep_blank_values=True)
    need_ssl = "neon.tech" in (parts.hostname or "").lower()
    clean_q = []
    for k, v in q_items:
        kl = k.lower()
        if kl == "sslmode":
            if v.lower() not in ("disable", "allow"):
                need_ssl = True
            continue
        if kl == "channel_binding":
            continue  # asyncpg не принимает channel_binding в query-параметрах
        clean_q.append((k, v))

    clean_url = urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(clean_q), parts.fragment))
    connect_args: dict = {"statement_cache_size": 0}  # обязательно для Neon -pooler (PgBouncer)
    if need_ssl:
        connect_args["ssl"] = ssl.create_default_context()
    kwargs: dict = {"pool_pre_ping": True, "pool_recycle": 240, "connect_args": connect_args}
    return clean_url, kwargs


_db_url, _engine_kwargs = _prepare_async_db(DATABASE_URL)
engine = create_async_engine(_db_url, echo=False, **_engine_kwargs)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


class Base(DeclarativeBase):
    pass


async def get_session():
    async with SessionLocal() as session:
        yield session
