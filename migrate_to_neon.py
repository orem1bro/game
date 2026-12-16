"""Перенос всех реальных игроков, их машин, тюнинга, номеров и лотов из локальной drag.db в Neon PostgreSQL.
Запуск:
    $env:DATABASE_URL="postgresql://neondb_owner:...@ep-xxx.aws.neon.tech/neondb?sslmode=require"
    .\.venv\Scripts\python migrate_to_neon.py
"""
import asyncio
import json
import os
import sqlite3
import sys
from pathlib import Path

from sqlalchemy import select

from backend.config import BASE_DIR
from backend.database import SessionLocal
from backend.models import Car, PlateListing, RaceGhost, User, UserCar
from backend.seed import init_db


def _j(v, default):
    if v is None:
        return default
    if isinstance(v, (dict, list)):
        return v
    try:
        return json.loads(v)
    except Exception:
        return default


async def migrate():
    db_url = os.getenv("DATABASE_URL", "")
    if not db_url or db_url.startswith("sqlite"):
        print("ОШИБКА: укажите DATABASE_URL от Neon (postgresql://...) перед запуском!")
        sys.exit(1)

    sqlite_path = BASE_DIR / "drag.db"
    if not sqlite_path.exists():
        print("Локальная drag.db не найдена — просто инициализирую чистую Neon БД.")
        await init_db()
        return

    print("1/3 Инициализация таблиц, 34 авто и ботов в Neon PostgreSQL...")
    await init_db()

    src = sqlite3.connect(sqlite_path)
    src.row_factory = sqlite3.Row

    # Маппинг car_id (SQLite) -> car_id (Neon) по уникальному code
    src_car_code = {r["id"]: r["code"] for r in src.execute("SELECT id, code FROM cars").fetchall()}

    async with SessionLocal() as s:
        pg_cars = {c.code: c.id for c in (await s.scalars(select(Car))).all()}

        def map_car_id(old_id):
            if not old_id:
                return None
            code = src_car_code.get(old_id)
            return pg_cars.get(code)

        print("2/3 Перенос реальных игроков и их гаражей...")
        users = src.execute("SELECT * FROM users WHERE COALESCE(is_bot, 0) = 0").fetchall()
        migrated_users = 0
        for r in users:
            uid = r["telegram_id"]
            if uid == 1:  # Dev Racer не переносим в прод!
                continue
            existing = await s.get(User, uid)
            sel_id = map_car_id(r["selected_car_id"]) or pg_cars.get("vaz2101")
            if not existing:
                s.add(User(
                    telegram_id=uid, username=r["username"], first_name=r["first_name"],
                    photo_url=r["photo_url"], balance=r["balance"], crystals=r["crystals"] or 0,
                    xp=r["xp"] or 0, level=r["level"] or 1, rating=r["rating"],
                    selected_car_id=sel_id, races=r["races"] or 0, wins=r["wins"] or 0,
                    win_streak=r["win_streak"] or 0, best_streak=r["best_streak"] or 0,
                    plate=r["plate"], pending_plate=r["pending_plate"],
                    owned_plates=_j(r["owned_plates"], []),
                    referred_by=r["referred_by"], referrals_count=r["referrals_count"] or 0,
                    bosses_defeated=_j(r["bosses_defeated"], []),
                    achievements=_j(r["achievements"], {}),
                    is_bot=False,
                ))
                migrated_users += 1
        await s.flush()

        # Гаражи (user_cars) с пересчётом engine_car_id при свапе
        ucs = src.execute(
            "SELECT uc.* FROM user_cars uc JOIN users u ON u.telegram_id=uc.user_id "
            "WHERE COALESCE(u.is_bot, 0) = 0 AND u.telegram_id != 1"
        ).fetchall()
        migrated_cars = 0
        for r in ucs:
            cid = map_car_id(r["car_id"])
            if not cid:
                continue
            exists = await s.scalar(select(UserCar).where(UserCar.user_id == r["user_id"], UserCar.car_id == cid))
            if exists:
                continue
            t = _j(r["tuning"], {})
            if isinstance(t, dict) and t.get("engine_car_id"):
                t["engine_car_id"] = map_car_id(t["engine_car_id"])
            s.add(UserCar(user_id=r["user_id"], car_id=cid, tuning=t))
            migrated_cars += 1

        # Лоты на рынке
        listings = src.execute("SELECT * FROM plate_listings WHERE seller_id != 1").fetchall()
        for r in listings:
            exists = await s.scalar(select(PlateListing).where(PlateListing.plate == r["plate"]))
            if not exists and await s.get(User, r["seller_id"]):
                s.add(PlateListing(
                    seller_id=r["seller_id"], plate=r["plate"], rarity=r["rarity"],
                    currency=r["currency"], price=r["price"],
                ))

        await s.commit()
        print(f"3/3 Готово! Перенесено игроков: {migrated_users}, машин в гаражах: {migrated_cars}.")
    src.close()


if __name__ == "__main__":
    asyncio.run(migrate())
