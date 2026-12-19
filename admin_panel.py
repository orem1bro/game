"""Локальная визуальная админ-панель для управления базой данных «Драг на районе».
Работает ТОЛЬКО локально на http://127.0.0.1:8088 (снаружи и через Tuna недоступна!).
Запуск:  Открыть_Админку.bat   или   .venv\\Scripts\\python admin_panel.py
"""
import json
import os
import shutil
import sqlite3
import threading
import time
import webbrowser
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from backend.config import BOT_TOKEN
from backend.game_logic import (ACHIEVEMENTS, ADMIN_EXCLUSIVE_OPTIONS, ADMIN_ONLY_CAR_CODES,
                                BOSSES, DEFAULT_TUNING, STAGE_CONFLICTS, TUNING_CATALOG,
                                normalize_tuning, xp_needed)
from backend.seed import CARS as SEED_CARS

try:
    import psycopg2
    import psycopg2.extras
    import psycopg2.pool
except ImportError:
    psycopg2 = None

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "drag.db"
NEON_FILE = ROOT / ".admin_neon_url"
BACKUP_DIR = ROOT / "backups"
HOST = "127.0.0.1"
PORT = 8088

app = FastAPI(title="Драг на районе — Админ-панель БД")


def _active_neon_url() -> str:
    if NEON_FILE.exists():
        u = NEON_FILE.read_text(encoding="utf-8").strip()
        if u.startswith(("postgres://", "postgresql://")):
            return u
    env_u = os.getenv("DATABASE_URL", "").strip()
    if env_u.startswith(("postgres://", "postgresql://")):
        return env_u
    return ""


def _normalize_pg_dsn(url: str) -> str:
    u = url.strip()
    if u.startswith("postgresql+asyncpg://"):
        u = "postgresql://" + u[len("postgresql+asyncpg://"):]
    elif u.startswith("postgres://"):
        u = "postgresql://" + u[len("postgres://"):]
    return u


def _val0(row):
    if row is None:
        return 0
    if isinstance(row, dict):
        return next(iter(row.values()))
    return row[0]


_pg_lock = threading.Lock()
_pg_pools: dict[str, "psycopg2.pool.ThreadedConnectionPool"] = {}
_schema_ready_keys: set[str] = set()


def _get_pg_pool(dsn: str):
    with _pg_lock:
        pool = _pg_pools.get(dsn)
        if pool is None or getattr(pool, "closed", False):
            pool = psycopg2.pool.ThreadedConnectionPool(
                1, 6, dsn, connect_timeout=10,
                keepalives=1, keepalives_idle=20, keepalives_interval=5, keepalives_count=3,
            )
            _pg_pools[dsn] = pool
        return pool


def _reset_pg_pools():
    with _pg_lock:
        for p in _pg_pools.values():
            try:
                p.closeall()
            except Exception:
                pass
        _pg_pools.clear()
        _schema_ready_keys.clear()


class DBConn:
    """Единая потокобезопасная обёртка над SQLite (drag.db) и пулом соединений Neon PostgreSQL."""
    def __init__(self, pg_url: str = ""):
        self.is_pg = bool(pg_url)
        self._pool = None
        if self.is_pg:
            if psycopg2 is None:
                raise HTTPException(500, "Не установлен psycopg2-binary для подключения к PostgreSQL")
            self._dsn = _normalize_pg_dsn(pg_url)
            self._pool = _get_pg_pool(self._dsn)
            self.raw = self._pool.getconn()
        else:
            self._dsn = ""
            self.raw = sqlite3.connect(DB_PATH, timeout=10.0)
            self.raw.row_factory = sqlite3.Row
            self.raw.execute("PRAGMA busy_timeout = 8000")

    def execute(self, sql: str, params=()):
        if self.is_pg:
            for attempt in range(2):
                try:
                    cur = self.raw.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
                    cur.execute(sql.replace("?", "%s"), tuple(params))
                    return cur
                except (psycopg2.InterfaceError, psycopg2.OperationalError):
                    if attempt == 0:
                        try:
                            self._pool.putconn(self.raw, close=True)
                        except Exception:
                            pass
                        self.raw = self._pool.getconn()
                        continue
                    raise
        return self.raw.execute(sql, tuple(params))

    def commit(self):
        self.raw.commit()

    def close(self):
        if self.is_pg and self._pool is not None:
            try:
                if not getattr(self.raw, "closed", 1):
                    self.raw.rollback()
                self._pool.putconn(self.raw, close=bool(getattr(self.raw, "closed", 1)))
            except Exception:
                pass
            return
        self.raw.close()


def _ensure_schema_once(conn: DBConn):
    key = conn._dsn or str(DB_PATH)
    if key in _schema_ready_keys:
        return
    for tbl, cname, cdef in (
        ("users", "energy", "INTEGER DEFAULT 100"),
        ("users", "energy_updated_at", "TIMESTAMP"),
        ("users", "best_offroad_m", "INTEGER DEFAULT 0"),
        ("users", "xp_boost_x2", "BOOLEAN DEFAULT FALSE"),
        ("users", "max_plates", "INTEGER DEFAULT 3"),
        ("users", "last_wheel_day", "VARCHAR(10)"),
        ("users", "ads_state", "TEXT DEFAULT '{}'"),
        ("users", "rub_x2_until", "TIMESTAMP"),
        ("cars", "price_crystals", "INTEGER DEFAULT 0"),
    ):
        try:
            conn.execute(f"SELECT {cname} FROM {tbl} LIMIT 1").fetchall()
        except Exception:
            if conn.is_pg:
                conn.raw.rollback()
            conn.execute(f"ALTER TABLE {tbl} ADD COLUMN {cname} {cdef}")
            conn.commit()
    existing_codes = {r["code"] for r in conn.execute("SELECT code FROM cars").fetchall()}
    missing = [c for c in SEED_CARS if c["code"] not in existing_codes]
    if missing:
        for c in missing:
            conn.execute(
                """INSERT INTO cars (code, name, car_class, power, weight, max_rpm, idle_rpm,
                                     gear_ratios, final_drive, wheel_radius, grip, drive_factor,
                                     drag_area, price, price_crystals, min_level, min_rating, description)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (c["code"], c["name"], c["car_class"], c["power"], c["weight"], c["max_rpm"],
                 c["idle_rpm"], json.dumps(c["gear_ratios"]), c["final_drive"], c["wheel_radius"],
                 c["grip"], c["drive_factor"], c["drag_area"], c["price"], c.get("price_crystals", 0),
                 c["min_level"], c["min_rating"], c["description"]),
            )
        conn.commit()
    _schema_ready_keys.add(key)


def db() -> DBConn:
    return DBConn(_active_neon_url())


def _jload(val, default):
    if val is None:
        return default
    if isinstance(val, (dict, list)):
        return val
    try:
        return json.loads(val)
    except Exception:
        return default


def xp_for_level(lvl: int) -> int:
    lvl = max(1, min(30, int(lvl)))
    return sum(xp_needed(l) for l in range(1, lvl))


# ---------- Pydantic схемы ----------
class UserUpdateIn(BaseModel):
    first_name: str | None = None
    balance: int | None = None
    crystals: int | None = None
    energy: int | None = None
    best_offroad_m: int | None = None
    xp_boost_x2: bool | None = None
    rating: int | None = None
    level: int | None = None
    win_streak: int | None = None
    races: int | None = None
    wins: int | None = None
    selected_car_id: int | None = None


class CarActionIn(BaseModel):
    car_id: int
    action: str  # give | give_max | take | max_tune | stock_tune | select


class CarTuneSaveIn(BaseModel):
    car_id: int
    tuning: dict


class PlateActionIn(BaseModel):
    action: str  # add | remove | equip | clear_pending
    plate: str | None = None


class BossToggleIn(BaseModel):
    boss_id: int


class AchActionIn(BaseModel):
    ach_id: str | None = None
    action: str  # toggle | reset_all | unlock_all


class ListingDeleteIn(BaseModel):
    listing_id: int
    return_to_seller: bool = True


class DbConnectIn(BaseModel):
    url: str = ""


# ---------- Подключение к Neon / SQLite и миграция ----------
@app.get("/admin/api/db_info")
def api_db_info():
    nu = _active_neon_url()
    if nu:
        host = urlsplit(_normalize_pg_dsn(nu)).hostname or "neon.tech"
        return {"mode": "neon", "host": host, "has_local_db": DB_PATH.exists()}
    return {"mode": "sqlite", "host": "drag.db (локально)", "has_local_db": DB_PATH.exists()}


@app.post("/admin/api/db_connect")
def api_db_connect(body: DbConnectIn):
    raw = (body.url or "").strip()
    _reset_pg_pools()
    if not raw:
        if NEON_FILE.exists():
            NEON_FILE.unlink()
        return {"ok": True, "mode": "sqlite", "host": "drag.db (локально)"}
    if not raw.startswith(("postgres://", "postgresql://", "postgresql+asyncpg://")):
        raise HTTPException(400, "Ссылка должна начинаться с postgresql:// (скопируй Connection string из Neon)")
    dsn = _normalize_pg_dsn(raw)
    try:
        test = DBConn(dsn)
        _val0(test.execute("SELECT 1").fetchone())
        test.close()
    except Exception as e:
        _reset_pg_pools()
        raise HTTPException(400, f"Не удалось подключиться к Neon: {e}")
    NEON_FILE.write_text(dsn, encoding="utf-8")
    host = urlsplit(dsn).hostname or "neon.tech"
    return {"ok": True, "mode": "neon", "host": host}


@app.post("/admin/api/migrate_local_to_neon")
def api_migrate_local_to_neon():
    """Переносит всех реальных игроков (кроме Dev Racer), их машины, тюнинг, номера,
    боссов, ачивки, призраки и лоты из локальной drag.db в подключённый Neon."""
    nu = _active_neon_url()
    if not nu:
        raise HTTPException(400, "Сначала подключи Neon (вставь строку подключения)")
    if not DB_PATH.exists():
        raise HTTPException(404, "Локальная база drag.db не найдена")

    src = sqlite3.connect(DB_PATH)
    src.row_factory = sqlite3.Row
    dst = DBConn(nu)
    try:
        pg_cars = {r["code"]: r["id"] for r in dst.execute("SELECT id, code FROM cars").fetchall()}
        if not pg_cars:
            raise HTTPException(400, "В Neon ещё нет таблицы cars — сначала дождись первого запуска Render (статус Live)!")
        src_car_code = {r["id"]: r["code"] for r in src.execute("SELECT id, code FROM cars").fetchall()}

        def map_cid(old_id):
            return pg_cars.get(src_car_code.get(old_id)) if old_id else None

        users = src.execute("SELECT * FROM users WHERE COALESCE(is_bot, 0) = 0 AND telegram_id != 1").fetchall()
        u_added, u_updated, c_synced, l_synced = 0, 0, 0, 0

        for r in users:
            uid = r["telegram_id"]
            sel_id = map_cid(r["selected_car_id"]) or pg_cars.get("vaz2101")
            owned_p = json.dumps(_jload(r["owned_plates"], []), ensure_ascii=False)
            bosses_d = json.dumps(_jload(r["bosses_defeated"], []), ensure_ascii=False)
            ach_j = json.dumps(_jload(r["achievements"], {}), ensure_ascii=False)
            exists = dst.execute("SELECT telegram_id FROM users WHERE telegram_id = ?", (uid,)).fetchone()
            if not exists:
                dst.execute(
                    """INSERT INTO users (
                           telegram_id, username, first_name, photo_url, balance, crystals, xp, level,
                           rating, selected_car_id, races, wins, win_streak, best_streak,
                           plate, pending_plate, owned_plates, referred_by, referrals_count,
                           bosses_defeated, achievements, is_bot
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE)""",
                    (uid, r["username"], r["first_name"], r["photo_url"], r["balance"], r["crystals"] or 0,
                     r["xp"] or 0, r["level"] or 1, r["rating"], sel_id, r["races"] or 0, r["wins"] or 0,
                     r["win_streak"] or 0, r["best_streak"] or 0, r["plate"], r["pending_plate"],
                     owned_p, r["referred_by"], r["referrals_count"] or 0, bosses_d, ach_j),
                )
                u_added += 1
            else:
                dst.execute(
                    """UPDATE users SET username=?, first_name=?, photo_url=?, balance=?, crystals=?, xp=?, level=?,
                           rating=?, selected_car_id=?, races=?, wins=?, win_streak=?, best_streak=?,
                           plate=?, pending_plate=?, owned_plates=?, referred_by=?, referrals_count=?,
                           bosses_defeated=?, achievements=? WHERE telegram_id=?""",
                    (r["username"], r["first_name"], r["photo_url"], r["balance"], r["crystals"] or 0,
                     r["xp"] or 0, r["level"] or 1, r["rating"], sel_id, r["races"] or 0, r["wins"] or 0,
                     r["win_streak"] or 0, r["best_streak"] or 0, r["plate"], r["pending_plate"],
                     owned_p, r["referred_by"], r["referrals_count"] or 0, bosses_d, ach_j, uid),
                )
                u_updated += 1

        # Гаражи и тюнинг (включая свапы и админ-тюнинг!)
        ucs = src.execute(
            "SELECT uc.* FROM user_cars uc JOIN users u ON u.telegram_id=uc.user_id "
            "WHERE COALESCE(u.is_bot, 0) = 0 AND u.telegram_id != 1"
        ).fetchall()
        for r in ucs:
            cid = map_cid(r["car_id"])
            if not cid:
                continue
            t = _jload(r["tuning"], {})
            if isinstance(t, dict) and t.get("engine_car_id"):
                t["engine_car_id"] = map_cid(t["engine_car_id"])
            tj = json.dumps(normalize_tuning(t), ensure_ascii=False)
            ex = dst.execute("SELECT id FROM user_cars WHERE user_id = ? AND car_id = ?", (r["user_id"], cid)).fetchone()
            if not ex:
                dst.execute("INSERT INTO user_cars (user_id, car_id, tuning) VALUES (?, ?, ?)", (r["user_id"], cid, tj))
            else:
                dst.execute("UPDATE user_cars SET tuning = ? WHERE id = ?", (tj, ex["id"]))
            c_synced += 1

        # Лоты на торговой площадке
        for r in src.execute("SELECT * FROM plate_listings WHERE seller_id != 1").fetchall():
            ex_l = dst.execute("SELECT id FROM plate_listings WHERE plate = ?", (r["plate"],)).fetchone()
            ex_u = dst.execute("SELECT telegram_id FROM users WHERE telegram_id = ?", (r["seller_id"],)).fetchone()
            if not ex_l and ex_u:
                dst.execute(
                    "INSERT INTO plate_listings (seller_id, plate, rarity, currency, price) VALUES (?, ?, ?, ?, ?)",
                    (r["seller_id"], r["plate"], r["rarity"], r["currency"], r["price"]),
                )
                l_synced += 1

        dst.commit()
        return {"ok": True, "users_added": u_added, "users_updated": u_updated, "cars_synced": c_synced, "listings_synced": l_synced}
    finally:
        src.close()
        dst.close()


# ---------- API админки ----------
@app.get("/admin/api/overview")
def api_overview(include_bots: bool = False, q: str = ""):
    conn = db()
    try:
        where = []
        params = []
        if not include_bots:
            where.append("u.is_bot = FALSE")
        if q.strip():
            like = f"%{q.strip().lower()}%"
            where.append("(lower(u.first_name) LIKE ? OR lower(COALESCE(u.username, '')) LIKE ? OR CAST(u.telegram_id AS TEXT) LIKE ?)")
            params.extend([like, like, like])
        wsql = ("WHERE " + " AND ".join(where)) if where else ""
        rows = conn.execute(
            f"""SELECT u.telegram_id, u.username, u.first_name, u.balance, u.crystals, u.rating,
                       u.level, u.races, u.wins, u.plate, u.is_bot,
                       (SELECT COUNT(*) FROM user_cars uc WHERE uc.user_id = u.telegram_id) AS cars_cnt
                FROM users u {wsql}
                ORDER BY u.is_bot ASC, u.rating DESC, u.balance DESC
                LIMIT 300""",
            params,
        ).fetchall()
        stats_row = conn.execute(
            """SELECT
                   (SELECT COUNT(*) FROM users WHERE is_bot = FALSE) AS real_users,
                   (SELECT COUNT(*) FROM users WHERE is_bot = TRUE) AS bots,
                   (SELECT COUNT(*) FROM cars) AS cars_total,
                   (SELECT COUNT(*) FROM plate_listings) AS listings,
                   (SELECT COUNT(*) FROM races_ghosts) AS ghosts"""
        ).fetchone()
        stats = dict(stats_row) if stats_row else {"real_users": 0, "bots": 0, "cars_total": 0, "listings": 0, "ghosts": 0}
        return {"stats": stats, "users": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.get("/admin/api/user/{uid}")
def api_user_detail(uid: int):
    conn = db()
    try:
        _ensure_schema_once(conn)
        u = conn.execute("SELECT * FROM users WHERE telegram_id = ?", (uid,)).fetchone()
        if not u:
            raise HTTPException(404, "Игрок не найден")
        ud = dict(u)
        ud["owned_plates"] = _jload(ud.get("owned_plates"), [])
        ud["bosses_defeated"] = _jload(ud.get("bosses_defeated"), [])
        ud["achievements"] = _jload(ud.get("achievements"), {"unlocked": [], "claimed": []})

        all_cars = [dict(r) for r in conn.execute(
            "SELECT id, code, name, car_class, power, price, COALESCE(price_crystals, 0) AS price_crystals, min_level, min_rating FROM cars "
            "ORDER BY CASE WHEN min_level >= 999 THEN 0 WHEN COALESCE(price_crystals, 0) > 0 THEN 1 WHEN min_rating > 0 THEN 3 ELSE 2 END ASC, "
            "COALESCE(price_crystals, 0) ASC, min_rating ASC, min_level ASC, price ASC, id ASC"
        ).fetchall()]
        uc_rows = conn.execute("SELECT car_id, tuning FROM user_cars WHERE user_id = ?", (uid,)).fetchall()
        owned_map = {r["car_id"]: normalize_tuning(_jload(r["tuning"], {})) for r in uc_rows}
        for c in all_cars:
            c["owned"] = c["id"] in owned_map
            c["tuning"] = owned_map.get(c["id"])
            c["admin_only"] = c["code"] in ADMIN_ONLY_CAR_CODES
        ghosts_cnt = _val0(conn.execute("SELECT COUNT(*) FROM races_ghosts WHERE user_id = ?", (uid,)).fetchone())
        return {
            "user": ud,
            "cars": all_cars,
            "ghosts_cnt": ghosts_cnt,
            "bosses": [{"id": b["id"], "name": b["name"], "emoji": b["emoji"]} for b in BOSSES],
            "achievements_meta": ACHIEVEMENTS,
            "tuning_catalog": TUNING_CATALOG,
            "admin_exclusive": ADMIN_EXCLUSIVE_OPTIONS,
        }
    finally:
        conn.close()


@app.post("/admin/api/user/{uid}/update")
def api_user_update(uid: int, body: UserUpdateIn):
    conn = db()
    try:
        u = conn.execute("SELECT * FROM users WHERE telegram_id = ?", (uid,)).fetchone()
        if not u:
            raise HTTPException(404, "Игрок не найден")
        updates = {}
        if body.first_name is not None:
            updates["first_name"] = body.first_name.strip() or u["first_name"]
        if body.balance is not None:
            updates["balance"] = max(0, int(body.balance))
        if body.crystals is not None:
            updates["crystals"] = max(0, int(body.crystals))
        if body.energy is not None:
            updates["energy"] = max(0, min(100, int(body.energy)))
            updates["energy_updated_at"] = datetime.utcnow()
        if body.best_offroad_m is not None:
            updates["best_offroad_m"] = max(0, int(body.best_offroad_m))
        if body.xp_boost_x2 is not None:
            updates["xp_boost_x2"] = bool(body.xp_boost_x2)
        if body.rating is not None:
            updates["rating"] = max(0, int(body.rating))
        if body.level is not None:
            lvl = max(1, min(30, int(body.level)))
            updates["level"] = lvl
            updates["xp"] = xp_for_level(lvl)
        if body.win_streak is not None:
            ws = max(0, int(body.win_streak))
            updates["win_streak"] = ws
            updates["best_streak"] = max(ws, int(u["best_streak"] or 0))
        if body.races is not None:
            updates["races"] = max(0, int(body.races))
        if body.wins is not None:
            updates["wins"] = max(0, int(body.wins))
        if body.selected_car_id is not None:
            updates["selected_car_id"] = int(body.selected_car_id)
        if updates:
            set_sql = ", ".join(f"{k} = ?" for k in updates)
            conn.execute(f"UPDATE users SET {set_sql} WHERE telegram_id = ?", [*updates.values(), uid])
            conn.commit()
        u_new = dict(conn.execute("SELECT * FROM users WHERE telegram_id = ?", (uid,)).fetchone())
        u_new["owned_plates"] = _jload(u_new.get("owned_plates"), [])
        u_new["bosses_defeated"] = _jload(u_new.get("bosses_defeated"), [])
        u_new["achievements"] = _jload(u_new.get("achievements"), {"unlocked": [], "claimed": []})
        return {"ok": True, "user": u_new}
    finally:
        conn.close()



@app.post("/admin/api/user/{uid}/car")
def api_user_car(uid: int, body: CarActionIn):
    conn = db()
    try:
        car = conn.execute("SELECT id FROM cars WHERE id = ?", (body.car_id,)).fetchone()
        if not car:
            raise HTTPException(404, "Машина не найдена")
        uc = conn.execute("SELECT id, tuning FROM user_cars WHERE user_id = ? AND car_id = ?", (uid, body.car_id)).fetchone()
        max_t = {
            **DEFAULT_TUNING,
            "engine": 3, "turbo": 3, "gearbox": 3, "tires": 3, "weight": 3,
            "intake": 3, "exhaust": 3, "ecu": 3, "nitro": 3,
            "owned": {},
        }
        if body.action in ("give", "give_max"):
            t = max_t if body.action == "give_max" else dict(DEFAULT_TUNING)
            if not uc:
                conn.execute("INSERT INTO user_cars (user_id, car_id, tuning) VALUES (?, ?, ?)",
                             (uid, body.car_id, json.dumps(t, ensure_ascii=False)))
            elif body.action == "give_max":
                conn.execute("UPDATE user_cars SET tuning = ? WHERE id = ?", (json.dumps(t, ensure_ascii=False), uc["id"]))
        elif body.action == "take":
            cnt = _val0(conn.execute("SELECT COUNT(*) FROM user_cars WHERE user_id = ?", (uid,)).fetchone())
            if cnt <= 1:
                raise HTTPException(400, "Нельзя забрать последнюю машину — в гараже должна остаться хотя бы 1")
            conn.execute("DELETE FROM user_cars WHERE user_id = ? AND car_id = ?", (uid, body.car_id))
            u = conn.execute("SELECT selected_car_id FROM users WHERE telegram_id = ?", (uid,)).fetchone()
            if u and u["selected_car_id"] == body.car_id:
                nxt = conn.execute("SELECT car_id FROM user_cars WHERE user_id = ? LIMIT 1", (uid,)).fetchone()
                conn.execute("UPDATE users SET selected_car_id = ? WHERE telegram_id = ?",
                             (nxt["car_id"] if nxt else None, uid))
        elif body.action == "max_tune":
            if not uc:
                raise HTTPException(400, "Сначала выдайте эту машину")
            cur_t = normalize_tuning(_jload(uc["tuning"], {}))
            for k in ("engine", "turbo", "gearbox", "tires", "weight", "intake", "exhaust", "ecu", "nitro"):
                cur_t[k] = 3
            conn.execute("UPDATE user_cars SET tuning = ? WHERE id = ?", (json.dumps(cur_t, ensure_ascii=False), uc["id"]))
        elif body.action == "stock_tune":
            if not uc:
                raise HTTPException(400, "Машины нет у игрока")
            conn.execute("UPDATE user_cars SET tuning = ? WHERE id = ?",
                         (json.dumps(DEFAULT_TUNING, ensure_ascii=False), uc["id"]))
        elif body.action == "repair":
            if not uc:
                raise HTTPException(400, "Машины нет у игрока")
            cur_t = normalize_tuning(_jload(uc["tuning"], {}))
            cur_t["wear"] = 0
            conn.execute("UPDATE user_cars SET tuning = ? WHERE id = ?", (json.dumps(cur_t, ensure_ascii=False), uc["id"]))
        elif body.action == "select":
            if not uc:
                raise HTTPException(400, "Сначала выдайте эту машину")
            conn.execute("UPDATE users SET selected_car_id = ? WHERE telegram_id = ?", (body.car_id, uid))
        else:
            raise HTTPException(400, "Неизвестное действие")
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()



@app.post("/admin/api/user/{uid}/car/tune")
def api_user_car_tune(uid: int, body: CarTuneSaveIn):
    conn = db()
    try:
        uc = conn.execute("SELECT id, tuning FROM user_cars WHERE user_id = ? AND car_id = ?", (uid, body.car_id)).fetchone()
        if not uc:
            raise HTTPException(400, "Сначала выдайте эту машину игроку")
        cur_t = normalize_tuning(_jload(uc["tuning"], {}))
        merged = {**cur_t, **(body.tuning or {})}
        t = normalize_tuning(merged)
        owned = {k: list(v) for k, v in (t.get("owned") or {}).items()}
        for opt_k in TUNING_CATALOG["options"]:
            val = t.get(opt_k)
            if val and val not in ("none", "stock"):
                arr = owned.get(opt_k, [])
                if val not in arr:
                    arr.append(val)
                owned[opt_k] = arr
        t["owned"] = owned
        if t.get("engine_car_id") == body.car_id:
            t["engine_car_id"] = None
        conn.execute("UPDATE user_cars SET tuning = ? WHERE id = ?", (json.dumps(t, ensure_ascii=False), uc["id"]))
        conn.commit()
        return {"ok": True, "tuning": t}
    finally:
        conn.close()


@app.post("/admin/api/user/{uid}/plate")
def api_user_plate(uid: int, body: PlateActionIn):
    conn = db()
    try:
        u = conn.execute("SELECT plate, pending_plate, owned_plates FROM users WHERE telegram_id = ?", (uid,)).fetchone()
        if not u:
            raise HTTPException(404, "Игрок не найден")
        owned = list(_jload(u["owned_plates"], []))
        active = u["plate"]
        pending = u["pending_plate"]

        if body.action == "add":
            p = (body.plate or "").strip().upper()
            if not p:
                raise HTTPException(400, "Введите номер, например А777АА 77")
            if p not in owned:
                owned.append(p)
            active = p
        elif body.action == "remove":
            p = body.plate
            if p in owned:
                owned.remove(p)
            if active == p:
                active = owned[0] if owned else None
        elif body.action == "equip":
            active = body.plate if body.plate in owned else None
        elif body.action == "clear_pending":
            pending = None
        else:
            raise HTTPException(400, "Неизвестное действие")
        conn.execute("UPDATE users SET plate = ?, pending_plate = ?, owned_plates = ? WHERE telegram_id = ?",
                     (active, pending, json.dumps(owned, ensure_ascii=False), uid))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()



@app.post("/admin/api/user/{uid}/boss")
def api_user_boss(uid: int, body: BossToggleIn):
    conn = db()
    try:
        u = conn.execute("SELECT bosses_defeated FROM users WHERE telegram_id = ?", (uid,)).fetchone()
        if not u:
            raise HTTPException(404, "Игрок не найден")
        defs = list(_jload(u["bosses_defeated"], []))
        if body.boss_id in defs:
            defs.remove(body.boss_id)
        else:
            defs.append(body.boss_id)
            defs.sort()
        conn.execute("UPDATE users SET bosses_defeated = ? WHERE telegram_id = ?", (json.dumps(defs), uid))
        conn.commit()
        return {"ok": True, "bosses_defeated": defs}
    finally:
        conn.close()


@app.post("/admin/api/user/{uid}/ach")
def api_user_ach(uid: int, body: AchActionIn):
    conn = db()
    try:
        u = conn.execute("SELECT achievements FROM users WHERE telegram_id = ?", (uid,)).fetchone()
        if not u:
            raise HTTPException(404, "Игрок не найден")
        st = _jload(u["achievements"], {"unlocked": [], "claimed": []})
        unl = list(st.get("unlocked", []))
        clm = list(st.get("claimed", []))
        if body.action == "reset_all":
            unl, clm = [], []
        elif body.action == "unlock_all":
            unl = [a["id"] for a in ACHIEVEMENTS]
        elif body.action == "toggle" and body.ach_id:
            if body.ach_id in unl:
                unl.remove(body.ach_id)
                if body.ach_id in clm:
                    clm.remove(body.ach_id)
            else:
                unl.append(body.ach_id)
        conn.execute("UPDATE users SET achievements = ? WHERE telegram_id = ?",
                     (json.dumps({"unlocked": unl, "claimed": clm}), uid))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()



@app.post("/admin/api/user/{uid}/clear_ghosts")
def api_clear_ghosts(uid: int):
    conn = db()
    try:
        conn.execute("DELETE FROM matches WHERE ghost_id IN (SELECT id FROM races_ghosts WHERE user_id = ?)", (uid,))
        cur = conn.execute("DELETE FROM races_ghosts WHERE user_id = ?", (uid,))
        conn.commit()
        return {"ok": True, "deleted": cur.rowcount}
    finally:
        conn.close()


@app.delete("/admin/api/user/{uid}")
def api_delete_user(uid: int):
    conn = db()
    try:
        for tbl in ("user_cars", "races_ghosts", "matches", "daily_quests", "chase_sessions", "plate_listings"):
            col = "seller_id" if tbl == "plate_listings" else "user_id"
            conn.execute(f"DELETE FROM {tbl} WHERE {col} = ?", (uid,))
        conn.execute("DELETE FROM users WHERE telegram_id = ?", (uid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()



@app.get("/admin/api/market")
def api_market():
    conn = db()
    try:
        rows = conn.execute(
            """SELECT p.id, p.seller_id, p.plate, p.rarity, p.currency, p.price, p.created_at,
                      u.first_name, u.username
               FROM plate_listings p
               LEFT JOIN users u ON u.telegram_id = p.seller_id
               ORDER BY p.id DESC"""
        ).fetchall()
        return {"items": [dict(r) for r in rows]}
    finally:
        conn.close()


@app.post("/admin/api/market/delete")
def api_market_delete(body: ListingDeleteIn):
    conn = db()
    try:
        lst = conn.execute("SELECT * FROM plate_listings WHERE id = ?", (body.listing_id,)).fetchone()
        if not lst:
            raise HTTPException(404, "Лот не найден")
        if body.return_to_seller:
            u = conn.execute("SELECT plate, owned_plates FROM users WHERE telegram_id = ?", (lst["seller_id"],)).fetchone()
            if u:
                owned = list(_jload(u["owned_plates"], []))
                if lst["plate"] not in owned:
                    owned.append(lst["plate"])
                active = u["plate"] or lst["plate"]
                conn.execute("UPDATE users SET plate = ?, owned_plates = ? WHERE telegram_id = ?",
                             (active, json.dumps(owned, ensure_ascii=False), lst["seller_id"]))
        conn.execute("DELETE FROM plate_listings WHERE id = ?", (body.listing_id,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()



@app.post("/admin/api/backup")
def api_backup():
    BACKUP_DIR.mkdir(exist_ok=True)
    ts = datetime.now().strftime('%Y%m%d_%H%M%S')
    if _active_neon_url():
        conn = db()
        try:
            snap = {
                "users": [dict(r) for r in conn.execute("SELECT * FROM users WHERE is_bot = FALSE").fetchall()],
                "user_cars": [dict(r) for r in conn.execute("SELECT * FROM user_cars").fetchall()],
                "plate_listings": [dict(r) for r in conn.execute("SELECT * FROM plate_listings").fetchall()],
            }
        finally:
            conn.close()
        dst = BACKUP_DIR / f"neon_backup_{ts}.json"
        dst.write_text(json.dumps(snap, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
        return {"ok": True, "file": str(dst)}
    dst = BACKUP_DIR / f"drag_backup_{ts}.db"
    shutil.copy2(DB_PATH, dst)
    return {"ok": True, "file": str(dst)}


class BotSendIn(BaseModel):
    telegram_id: int | None = None
    text: str


def _tg_send_message(chat_id: int, text: str) -> None:
    if not BOT_TOKEN:
        raise RuntimeError("BOT_TOKEN не задан в .env")
    payload = json.dumps({"chat_id": int(chat_id), "text": text}).encode("utf-8")
    req = Request(
        f"https://api.telegram.org/bot{BOT_TOKEN}/sendMessage",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(req, timeout=12) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        if not data.get("ok"):
            raise RuntimeError(data.get("description") or "Telegram API error")


@app.post("/admin/api/bot/send")
def api_bot_send(body: BotSendIn):
    txt = (body.text or "").strip()
    if not body.telegram_id or not txt:
        raise HTTPException(400, "Укажите получателя и текст сообщения")
    try:
        _tg_send_message(body.telegram_id, txt)
        return {"ok": True}
    except Exception as e:
        raise HTTPException(502, f"Ошибка Telegram: {e}")


@app.post("/admin/api/bot/broadcast")
def api_bot_broadcast(body: BotSendIn):
    txt = (body.text or "").strip()
    if not txt:
        raise HTTPException(400, "Введите текст рассылки")
    conn = db()
    try:
        rows = conn.execute(
            "SELECT telegram_id FROM users WHERE is_bot = FALSE AND telegram_id > 10"
        ).fetchall()
    finally:
        conn.close()
    sent, failed = 0, 0
    for r in rows:
        try:
            _tg_send_message(int(r["telegram_id"]), txt)
            sent += 1
        except Exception:
            failed += 1
        time.sleep(0.05)
    return {"ok": True, "sent": sent, "failed": failed, "total": len(rows)}


# ---------- HTML интерфейс админки ----------
ADMIN_HTML = r"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<title>🛠️ Админ-панель БД — Драг на районе</title>
<style>
  :root { --bg:#0b0e19; --card:rgba(24,29,48,0.86); --card2:rgba(36,42,68,0.75); --bd:rgba(255,255,255,0.12);
    --txt:#eef2ff; --mut:#9aa4c2; --acc:#ff5533; --grn:#2ee07a; --blu:#3da5ff; --yel:#ffcf40; --red:#ff3b52; }
  * { box-sizing:border-box; margin:0; padding:0; }
  body { font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif; background:radial-gradient(circle at 10% 10%,#1b1640,#0b0e19 60%);
    color:var(--txt); height:100vh; display:flex; flex-direction:column; overflow:hidden; }
  header { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 18px;
    background:rgba(16,20,36,0.92); border-bottom:1px solid var(--bd); }
  header h1 { font-size:18px; display:flex; align-items:center; gap:8px; }
  .pill { background:var(--card2); border:1px solid var(--bd); border-radius:99px; padding:4px 10px; font-size:12px; color:var(--mut); }
  .pill b { color:var(--txt); }
  .top-actions { display:flex; gap:8px; align-items:center; }
  button { border:none; border-radius:9px; padding:7px 12px; font-weight:700; font-size:12px; cursor:pointer;
    color:#fff; background:var(--card2); border:1px solid var(--bd); transition:.12s; }
  button:hover { filter:brightness(1.15); }
  button:active { transform:scale(.97); }
  button.primary { background:linear-gradient(180deg,#ff6a3d,#dc3018); border-color:transparent; }
  button.green { background:linear-gradient(180deg,#25b864,#178a47); border-color:transparent; }
  button.blue { background:linear-gradient(180deg,#2b9aff,#1568d4); border-color:transparent; }
  button.danger { background:linear-gradient(180deg,#e0314b,#a8182d); border-color:transparent; }
  button.sm { padding:5px 9px; font-size:11px; }
  button.tab.active { background:var(--acc); border-color:transparent; }

  .main { flex:1; display:grid; grid-template-columns:340px 1fr; min-height:0; }
  .sidebar { border-right:1px solid var(--bd); display:flex; flex-direction:column; min-height:0; background:rgba(14,17,30,0.65); }
  .search-box { padding:10px; display:flex; flex-direction:column; gap:8px; border-bottom:1px solid var(--bd); }
  input[type=text], input[type=number] { width:100%; padding:8px 10px; border-radius:9px; border:1px solid var(--bd);
    background:#101424; color:var(--txt); font-size:13px; outline:none; }
  input:focus { border-color:var(--blu); }
  .chk { display:flex; align-items:center; gap:6px; font-size:12px; color:var(--mut); cursor:pointer; }
  .user-list { flex:1; overflow-y:auto; padding:8px; display:flex; flex-direction:column; gap:6px; }
  .u-item { padding:10px; border-radius:11px; background:var(--card); border:1px solid var(--bd); cursor:pointer; }
  .u-item:hover { border-color:rgba(255,255,255,0.28); }
  .u-item.active { border-color:var(--acc); background:rgba(255,85,51,0.14); }
  .u-top { display:flex; justify-content:space-between; gap:6px; font-weight:800; font-size:14px; }
  .u-sub { font-size:11px; color:var(--mut); margin-top:3px; display:flex; justify-content:space-between; }

  .content { overflow-y:auto; padding:16px 20px; display:flex; flex-direction:column; gap:14px; }
  .card { background:var(--card); border:1px solid var(--bd); border-radius:14px; padding:14px 16px; display:flex; flex-direction:column; gap:11px; }
  .card h2 { font-size:15px; display:flex; align-items:center; justify-content:space-between; gap:8px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(170px,1fr)); gap:10px; }
  .field label { display:block; font-size:11px; color:var(--mut); margin-bottom:4px; font-weight:700; }
  .quick-btns { display:flex; flex-wrap:wrap; gap:5px; margin-top:5px; }
  .cars-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(260px,1fr)); gap:8px; max-height:420px; overflow-y:auto; padding-right:4px; }
  .car-row { background:rgba(16,20,34,0.75); border:1px solid var(--bd); border-radius:11px; padding:9px 10px; display:flex; flex-direction:column; gap:6px; }
  .car-row.owned { border-color:rgba(46,224,122,0.45); background:rgba(46,224,122,0.06); }
  .car-row.sel { border-color:var(--yel); box-shadow:0 0 12px rgba(255,207,64,0.2); }
  .car-row.admin-car { border-color:rgba(168,85,247,0.72); background:linear-gradient(135deg, rgba(168,85,247,0.14), rgba(245,158,11,0.09)); }
  .car-head { display:flex; justify-content:space-between; align-items:center; gap:6px; font-size:13px; font-weight:800; }
  .tag { font-size:10px; padding:2px 6px; border-radius:6px; font-weight:800; }
  .tag.own { background:rgba(46,224,122,0.2); color:var(--grn); }
  .tag.sel { background:rgba(255,207,64,0.22); color:var(--yel); }
  .tag.ex { background:rgba(168,85,247,0.25); color:#d8b4fe; }
  .tag.adm { background:linear-gradient(90deg, #f59e0b, #a855f7); color:#fff; }
  .tag.cry { background:linear-gradient(90deg, #06b6d4, #2563eb); color:#fff; }
  .car-meta { font-size:11px; color:var(--mut); }
  .chips { display:flex; flex-wrap:wrap; gap:6px; }
  .chip { padding:5px 9px; border-radius:9px; font-size:12px; font-weight:700; border:1px solid var(--bd);
    background:rgba(255,255,255,0.05); cursor:pointer; }
  .chip.on { background:rgba(46,224,122,0.2); border-color:var(--grn); color:#fff; }
  .plate-pill { display:inline-flex; align-items:center; gap:6px; background:#f5f7fa; color:#111; font-weight:900;
    padding:4px 8px; border-radius:7px; border:2px solid #222; font-size:13px; }
  .plate-pill.active { box-shadow:0 0 0 2px var(--grn); }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .empty { color:var(--mut); text-align:center; padding:48px 16px; font-size:14px; }
  #toast { position:fixed; right:18px; bottom:18px; background:#141a2e; border:1px solid var(--grn); color:#fff;
    padding:10px 16px; border-radius:11px; font-weight:700; font-size:13px; display:none; z-index:99; box-shadow:0 10px 30px #000a; }
  #market-view { display:none; flex:1; overflow-y:auto; padding:16px 20px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:9px 10px; border-bottom:1px solid var(--bd); }
  th { color:var(--mut); font-size:11px; text-transform:uppercase; }
  select { width:100%; padding:7px 9px; border-radius:9px; border:1px solid var(--bd);
    background:#101424; color:var(--txt); font-size:12px; outline:none; }
  select:focus { border-color:var(--blu); }
  .modal-bg { position:fixed; inset:0; background:rgba(4,6,14,0.78); backdrop-filter:blur(6px);
    display:none; align-items:center; justify-content:center; padding:18px; z-index:50; }
  .modal-bg.open { display:flex; }
  .modal-box { width:100%; max-width:780px; max-height:90vh; overflow-y:auto; background:#15192c;
    border:1px solid rgba(255,255,255,0.18); border-radius:16px; padding:18px; display:flex; flex-direction:column; gap:14px; }
  .modal-head { display:flex; justify-content:space-between; align-items:center; gap:10px; }
  .stage-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(220px,1fr)); gap:8px; }
  .stage-item { background:rgba(255,255,255,0.04); border:1px solid var(--bd); border-radius:10px; padding:8px 10px; }
  .stage-item label { display:block; font-size:12px; font-weight:800; margin-bottom:6px; }
  .lvl-btns { display:grid; grid-template-columns:repeat(4,1fr); gap:4px; }
  .lvl-btn { padding:5px 0; font-size:12px; border-radius:7px; background:#101424; border:1px solid var(--bd); color:var(--mut); }
  .lvl-btn.on { background:var(--grn); color:#07190e; border-color:transparent; font-weight:900; }
  .opt-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(175px,1fr)); gap:9px; }
</style>
</head>
<body>
<header>
  <h1>🛠️ Админ-панель БД · «Драг на районе» <span class="pill" id="db-mode-pill">💻 Локально</span> <span class="pill" id="stats-pill">Загрузка…</span></h1>
  <div class="top-actions">
    <button class="tab active" id="tab-users" onclick="switchView('users')">👥 Игроки</button>
    <button class="tab" id="tab-market" onclick="switchView('market')">🏪 Рынок номеров</button>
    <button class="primary" onclick="openBroadcastModal()">📢 Рассылка</button>
    <button class="green" onclick="openDbModal()">☁️ Neon / Перенос</button>
    <button class="blue" onclick="makeBackup()">💾 Бэкап</button>
    <button onclick="refreshAll()">🔄 Обновить</button>
  </div>
</header>

<div class="main" id="users-view">
  <aside class="sidebar">
    <div class="search-box">
      <input type="text" id="q-users" placeholder="🔍 Поиск по имени, @username, ID…" oninput="onSearchUsers()">
      <label class="chk"><input type="checkbox" id="chk-bots" onchange="loadUsers()"> Показать ботов</label>
    </div>
    <div class="user-list" id="user-list"></div>
  </aside>
  <section class="content" id="editor">
    <div class="empty">👈 Выбери игрока слева, чтобы выдать деньги, кристаллы, машины, номера или изменить характеристики.</div>
  </section>
</div>

<div id="market-view">
  <div class="card">
    <h2>🏪 Активные лоты на торговой площадке <button class="sm" onclick="loadMarket()">🔄 Обновить</button></h2>
    <div id="market-table-wrap"></div>
  </div>
</div>

<div id="tune-modal" class="modal-bg" onclick="if(event.target===this)closeTuneModal()">
  <div class="modal-box">
    <div class="modal-head">
      <h2 id="tm-title" style="font-size:17px">🔧 Тюнинг машины</h2>
      <div class="row">
        <button class="sm blue" onclick="tmSetAllStages(3)">⚡ Всё железо MAX</button>
        <button class="sm" onclick="tmSetAllStages(0)">🔄 Всё железо в 0</button>
        <button class="sm danger" onclick="closeTuneModal()">✕</button>
      </div>
    </div>
    <div>
      <div style="font-size:12px;color:var(--mut);font-weight:800;margin-bottom:7px">⚙️ ЖЕЛЕЗО ДРАГ (УРОВНИ 0–3)</div>
      <div class="stage-grid" id="tm-stages"></div>
    </div>
    <div>
      <div style="font-size:12px;color:#fbbf24;font-weight:800;margin-bottom:7px">🏔️ ОФФРОУД-ЖЕЛЕЗО (УРОВНИ 0–3 · несовместимые узлы сбрасывают друг друга в 0)</div>
      <div class="stage-grid" id="tm-offroad"></div>
    </div>
    <div style="background:linear-gradient(135deg,rgba(255,184,0,0.12),rgba(168,85,247,0.14));border:1px solid rgba(255,207,64,0.45);border-radius:12px;padding:11px 12px">
      <div style="font-size:12px;color:#ffd54a;font-weight:900;margin-bottom:8px">👑 ЭКСКЛЮЗИВНЫЙ АДМИН-ТЮНИНГ (недоступен в игре — только через эту прогу!)</div>
      <div class="opt-grid" id="tm-admin"></div>
    </div>
    <div>
      <div style="font-size:12px;color:var(--mut);font-weight:800;margin-bottom:7px">🎨 ВНЕШНИЙ ВИД</div>
      <div class="opt-grid" id="tm-options"></div>
    </div>
    <div>
      <div style="font-size:12px;color:var(--mut);font-weight:800;margin-bottom:7px">🎛️ НАСТРОЙКА И СВАП МОТОРА</div>
      <div class="opt-grid" id="tm-setup"></div>
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:4px">
      <button onclick="closeTuneModal()">Отмена</button>
      <button class="green" onclick="saveTuneModal()">💾 Сохранить тюнинг в БД</button>
    </div>
  </div>
</div>

<div id="db-modal" class="modal-bg" onclick="if(event.target===this)closeDbModal()">
  <div class="modal-box" style="max-width:560px">
    <div class="modal-head">
      <h2 style="font-size:17px">☁️ Подключение к облачной БД Neon</h2>
      <button class="sm danger" onclick="closeDbModal()">✕</button>
    </div>
    <p style="font-size:12px;color:var(--mut);line-height:1.45">
      Вставь сюда <b>Connection string</b> из Neon (<code>postgresql://neondb_owner:...@ep-xxx.aws.neon.tech/neondb?sslmode=require</code>).
      Строка сохранится <b>только локально</b> на твоём ноутбуке в <code>.admin_neon_url</code> (в GitHub не попадёт), и вся админка начнёт управлять живой базой на Render!
    </p>
    <div class="field">
      <label>Neon Connection String (PostgreSQL)</label>
      <input type="text" id="f-neon-url" placeholder="postgresql://neondb_owner:...@ep-xxx.aws.neon.tech/neondb?sslmode=require">
    </div>
    <div class="row">
      <button class="green" onclick="connectNeon()">🔌 Подключить Neon</button>
      <button onclick="disconnectNeon()">💻 Вернуться к локальной drag.db</button>
    </div>
    <hr style="border:none;border-top:1px solid var(--bd)">
    <div style="display:flex;flex-direction:column;gap:8px">
      <b style="font-size:13px">📤 Перенести всех игроков с ноута (drag.db) в Neon</b>
      <p style="font-size:12px;color:var(--mut)">Копирует всех реальных игроков (без Dev Racer), их баланс, кристаллы, машины, тюнинг, свапы, админ-тюнинг, номера, боссов, ачивки и лоты в подключённый Neon.</p>
      <button class="blue" onclick="migrateToNeon()">📤 Перенести данные из drag.db → Neon</button>
    </div>
  </div>
</div>

<div id="broadcast-modal" class="modal-bg" onclick="if(event.target===this)closeBroadcastModal()">
  <div class="modal-box" style="max-width:540px">
    <div class="modal-head">
      <h2 style="font-size:17px">📢 Рассылка всем игрокам от имени бота</h2>
      <button class="sm danger" onclick="closeBroadcastModal()">✕</button>
    </div>
    <p style="font-size:12px;color:var(--mut);line-height:1.45">
      Сообщение получат все реальные игроки из текущей подключённой базы. Также можно писать прямо в Telegram боту командой <code>/sendall текст</code> или <code>/send ID текст</code>.
    </p>
    <textarea id="f-bc-text" rows="5" placeholder="Напиши сообщение для всех игроков…" style="width:100%;padding:10px;border-radius:10px;border:1px solid var(--bd);background:#101424;color:var(--txt);font-family:inherit;font-size:13px;resize:vertical"></textarea>
    <div class="row" style="justify-content:flex-end">
      <button onclick="closeBroadcastModal()">Отмена</button>
      <button class="primary" onclick="sendBroadcast()">📢 Отправить всем</button>
    </div>
  </div>
</div>

<div id="toast"></div>

<script>
let selectedUid = null;
let curDetail = null;
let usersCache = [];
let carFilter = '';
let onlyOwned = false;
let onlyAdminCars = false;
let profileDirty = false;
let profileSaving = false;
let selectReqSeq = 0;
let usersAbort = null;
let searchTimer = null;

function toast(msg, isErr = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.borderColor = isErr ? 'var(--red)' : 'var(--grn)';
  t.style.display = 'block';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.style.display = 'none', 2800);
}
async function api(url, opts = {}) {
  const r = await fetch(url, { cache: 'no-store', headers: { 'Content-Type': 'application/json' }, ...opts });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.detail || ('Ошибка ' + r.status));
  return d;
}
const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');

function switchView(v) {
  document.getElementById('users-view').style.display = v === 'users' ? 'grid' : 'none';
  document.getElementById('market-view').style.display = v === 'market' ? 'block' : 'none';
  document.getElementById('tab-users').classList.toggle('active', v === 'users');
  document.getElementById('tab-market').classList.toggle('active', v === 'market');
  if (v === 'market') loadMarket();
}

function onSearchUsers() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadUsers(), 220);
}

function renderUsersList() {
  const list = document.getElementById('user-list');
  list.innerHTML = '';
  usersCache.forEach((u) => {
    const el = document.createElement('div');
    el.className = 'u-item' + (u.telegram_id === selectedUid ? ' active' : '');
    el.dataset.uid = String(u.telegram_id);
    el.onclick = () => selectUser(u.telegram_id);
    el.innerHTML = `
      <div class="u-top">
        <span>${u.is_bot ? '🤖 ' : ''}${u.first_name || 'Без имени'}</span>
        <span style="color:var(--yel)">🏆 ${fmt(u.rating)}</span>
      </div>
      <div class="u-sub">
        <span>ID ${u.telegram_id}${u.username ? ' · @' + u.username : ''}</span>
        <span>Ур.${u.level} · 🚗 ${u.cars_cnt}</span>
      </div>
      <div class="u-sub">
        <span style="color:var(--grn)">${fmt(u.balance)} ₽</span>
        <span style="color:#60d5ff">💎 ${fmt(u.crystals)}</span>
      </div>`;
    list.appendChild(el);
  });
}

function syncSidebarUser(u) {
  if (!u) return;
  const idx = usersCache.findIndex(x => x.telegram_id === u.telegram_id);
  if (idx >= 0) {
    const ownedCnt = (curDetail && curDetail.cars) ? curDetail.cars.filter(c => c.owned).length : usersCache[idx].cars_cnt;
    usersCache[idx] = { ...usersCache[idx], first_name: u.first_name, balance: u.balance, crystals: u.crystals, rating: u.rating, level: u.level, cars_cnt: ownedCnt };
    renderUsersList();
  }
}

async function loadUsers() {
  if (usersAbort) usersAbort.abort();
  usersAbort = new AbortController();
  const q = encodeURIComponent(document.getElementById('q-users').value || '');
  const bots = document.getElementById('chk-bots').checked ? 'true' : 'false';
  try {
    const d = await api(`/admin/api/overview?include_bots=${bots}&q=${q}`, { signal: usersAbort.signal });
    const s = d.stats;
    document.getElementById('stats-pill').innerHTML =
      `Игроков: <b>${s.real_users}</b> · Машин: <b>${s.cars_total}</b> · Лотов: <b>${s.listings}</b>`;
    usersCache = d.users || [];
    renderUsersList();
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message, true);
  }
}

function collectProfileDraft() {
  const nameEl = document.getElementById('f-name');
  if (!nameEl) return null;
  const numVal = (id, def = 0) => {
    const el = document.getElementById(id);
    if (!el) return def;
    const raw = String(el.value || '').replace(/\s+/g, '');
    const n = Number(raw);
    return Number.isFinite(n) && raw !== '' ? n : def;
  };
  return {
    first_name: nameEl.value,
    balance: numVal('f-bal', 0),
    crystals: numVal('f-cryst', 0),
    energy: numVal('f-energy', 100),
    best_offroad_m: numVal('f-offroad', 0),
    xp_boost_x2: Boolean(document.getElementById('f-xp2') && document.getElementById('f-xp2').checked),
    rating: numVal('f-rating', 1000),
    level: numVal('f-lvl', 1),
    win_streak: numVal('f-streak', 0),
    races: numVal('f-races', 0),
    wins: numVal('f-wins', 0),
  };
}

function applyProfileDraft(draft) {
  if (!draft) return;
  const setIf = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
  setIf('f-name', draft.first_name);
  setIf('f-bal', draft.balance);
  setIf('f-cryst', draft.crystals);
  setIf('f-energy', draft.energy);
  setIf('f-offroad', draft.best_offroad_m);
  setIf('f-rating', draft.rating);
  setIf('f-lvl', draft.level);
  setIf('f-streak', draft.win_streak);
  setIf('f-races', draft.races);
  setIf('f-wins', draft.wins);
  const xpEl = document.getElementById('f-xp2');
  if (xpEl) xpEl.checked = Boolean(draft.xp_boost_x2);
}

function setDirty(dirty) {
  profileDirty = dirty;
  const btn = document.getElementById('btn-save-profile');
  if (btn) {
    btn.className = dirty ? 'primary' : 'green';
    btn.textContent = dirty ? '🟡 Сохранить изменения *' : '💾 Сохранить изменения';
  }
}

async function selectUser(uid, preserveDraft = false) {
  const prevUid = selectedUid;
  const draft = (preserveDraft && prevUid === uid && profileDirty) ? collectProfileDraft() : null;
  selectedUid = uid;
  // Мгновенно подсвечиваем выбранного игрока в списке (без тормозного повторного запроса loadUsers!)
  document.querySelectorAll('#user-list .u-item').forEach((el) => {
    el.classList.toggle('active', el.dataset.uid === String(uid));
  });
  const reqId = ++selectReqSeq;
  if (prevUid !== uid) {
    profileDirty = false;
    document.getElementById('editor').innerHTML = '<div class="empty">⏳ Загружаю профиль игрока…</div>';
  }
  try {
    const detail = await api(`/admin/api/user/${uid}`);
    if (reqId !== selectReqSeq || selectedUid !== uid) return; // устаревший медленный ответ игнорируем!
    curDetail = detail;
    renderEditor();
    if (draft) {
      applyProfileDraft(draft);
      setDirty(true);
    } else {
      setDirty(false);
    }
    syncSidebarUser(detail.user);
  } catch (e) {
    if (reqId === selectReqSeq) toast(e.message, true);
  }
}

function addVal(id, delta) {
  const el = document.getElementById(id);
  const raw = String(el.value || '').replace(/\s+/g, '');
  el.value = Math.max(0, Math.round((Number(raw) || 0) + delta));
  setDirty(true);
}
function setVal(id, val) {
  document.getElementById(id).value = val;
  setDirty(true);
}

function renderEditor() {
  if (!curDetail) return;
  const { user: u, cars, ghosts_cnt, bosses, achievements_meta } = curDetail;
  const ed = document.getElementById('editor');
  const achUnl = new Set((u.achievements && u.achievements.unlocked) || []);
  const bossSet = new Set(u.bosses_defeated || []);

  ed.innerHTML = `
    <div class="card">
      <h2>
        <span>👤 ${u.first_name} <span style="color:var(--mut);font-size:12px">ID ${u.telegram_id}${u.username ? ' · @' + u.username : ''}</span></span>
        <button class="green" id="btn-save-profile" onclick="saveProfile()">💾 Сохранить изменения</button>
      </h2>
      <div class="grid" id="profile-inputs">
        <div class="field">
          <label>Имя</label>
          <input type="text" id="f-name" value="${(u.first_name || '').replace(/"/g, '&quot;')}">
        </div>
        <div class="field">
          <label>💰 Баланс (₽)</label>
          <input type="number" id="f-bal" value="${u.balance}">
          <div class="quick-btns">
            <button class="sm green" onclick="addVal('f-bal', 10000)">+10к</button>
            <button class="sm green" onclick="addVal('f-bal', 100000)">+100к</button>
            <button class="sm green" onclick="addVal('f-bal', 1000000)">+1М</button>
            <button class="sm" onclick="addVal('f-bal', -10000)">−10к</button>
            <button class="sm danger" onclick="setVal('f-bal', 0)">0</button>
          </div>
        </div>
        <div class="field">
          <label>💎 Кристаллы</label>
          <input type="number" id="f-cryst" value="${u.crystals || 0}">
          <div class="quick-btns">
            <button class="sm blue" onclick="addVal('f-cryst', 10)">+10</button>
            <button class="sm blue" onclick="addVal('f-cryst', 50)">+50</button>
            <button class="sm blue" onclick="addVal('f-cryst', 500)">+500</button>
            <button class="sm" onclick="addVal('f-cryst', -10)">−10</button>
            <button class="sm danger" onclick="setVal('f-cryst', 0)">0</button>
          </div>
        </div>
        <div class="field">
          <label>🏆 Кубки (Рейтинг)</label>
          <input type="number" id="f-rating" value="${u.rating}">
          <div class="quick-btns">
            <button class="sm" onclick="addVal('f-rating', 100)">+100</button>
            <button class="sm" onclick="addVal('f-rating', 500)">+500</button>
            <button class="sm" onclick="setVal('f-rating', 1000)">Сброс 1000</button>
          </div>
        </div>
        <div class="field">
          <label>⭐ Уровень (1–30, XP авто)</label>
          <input type="number" id="f-lvl" min="1" max="30" value="${u.level || 1}">
          <div class="quick-btns">
            <button class="sm" onclick="setVal('f-lvl', 1)">1</button>
            <button class="sm" onclick="setVal('f-lvl', 15)">15</button>
            <button class="sm blue" onclick="setVal('f-lvl', 30)">MAX 30</button>
          </div>
        </div>
        <div class="field">
          <label>🔥 Серия побед</label>
          <input type="number" id="f-streak" value="${u.win_streak || 0}">
        </div>
        <div class="field">
          <label>⚡ Энергия (0–100)</label>
          <input type="number" id="f-energy" min="0" max="100" value="${u.energy != null ? u.energy : 100}">
          <div class="quick-btns">
            <button class="sm green" onclick="setVal('f-energy', 100)">⚡ 100</button>
            <button class="sm" onclick="setVal('f-energy', 0)">0</button>
          </div>
        </div>
        <div class="field">
          <label>🏔️ Рекорд бездорожья (м)</label>
          <input type="number" id="f-offroad" min="0" value="${u.best_offroad_m || 0}">
        </div>
        <div class="field">
          <label>⚡ Бустер уровня ×2 XP</label>
          <label class="chk" style="padding:7px 2px"><input type="checkbox" id="f-xp2" ${u.xp_boost_x2 ? 'checked' : ''}> Активен ×2 XP навсегда</label>
        </div>
        <div class="field">
          <label>🏁 Заездов / Побед</label>
          <div class="row">
            <input type="number" id="f-races" value="${u.races || 0}" style="width:48%">
            <input type="number" id="f-wins" value="${u.wins || 0}" style="width:48%">
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <h2>📨 Написать игроку от имени бота</h2>
      <div class="row">
        <input type="text" id="f-dm-text" placeholder="Текст сообщения для ${u.first_name.replace(/"/g, '&quot;')}…" style="flex:1;min-width:220px" onkeydown="if(event.key==='Enter')sendDirectMsg()">
        <button class="primary" onclick="sendDirectMsg()">📨 Отправить от бота</button>
      </div>
    </div>

    <div class="card">
      <h2>
        <span>🚗 Гараж игрока (${cars.filter(c => c.owned).length} / ${cars.length})</span>
        <div class="row">
          <input type="text" id="f-car-search" placeholder="Фильтр авто…" value="${carFilter}" style="width:170px" oninput="carFilter=this.value;renderCarsGrid()">
          <label class="chk"><input type="checkbox" ${onlyAdminCars ? 'checked' : ''} onchange="onlyAdminCars=this.checked;renderCarsGrid()"> 👑 Рофл-авто</label>
          <label class="chk"><input type="checkbox" ${onlyOwned ? 'checked' : ''} onchange="onlyOwned=this.checked;renderCarsGrid()"> Только в гараже</label>
        </div>
      </h2>
      <div class="cars-grid" id="cars-grid"></div>
    </div>

    <div class="card">
      <h2>🪪 Номера РФ</h2>
      <div class="row">
        ${(u.owned_plates || []).length ? u.owned_plates.map(p => `
          <span class="plate-pill ${u.plate === p ? 'active' : ''}">
            ${p}
            <button class="sm green" onclick="plateAct('equip','${p}')">Надеть</button>
            <button class="sm danger" onclick="plateAct('remove','${p}')">✕</button>
          </span>`).join('') : '<span style="color:var(--mut);font-size:12px">Номеров пока нет</span>'}
        ${u.pending_plate ? `<span class="pill">Ожидает решения: <b>${u.pending_plate}</b> <button class="sm danger" onclick="plateAct('clear_pending')">Сбросить</button></span>` : ''}
      </div>
      <div class="row">
        <input type="text" id="f-new-plate" placeholder="Выдать номер, напр. А777АА 77" style="max-width:260px">
        <button class="blue" onclick="plateAct('add', document.getElementById('f-new-plate').value)">➕ Выдать и надеть</button>
      </div>
    </div>

    <div class="card">
      <h2>👑 Побеждённые боссы (${bossSet.size}/10) — клик чтобы включить/выключить</h2>
      <div class="chips">
        ${bosses.map(b => `<div class="chip ${bossSet.has(b.id) ? 'on' : ''}" onclick="toggleBoss(${b.id})">${b.emoji} #${b.id} ${b.name}</div>`).join('')}
      </div>
    </div>

    <div class="card">
      <h2>
        <span>🏅 Ачивки (${achUnl.size}/${achievements_meta.length})</span>
        <div class="row">
          <button class="sm green" onclick="achAct('unlock_all')">Открыть все</button>
          <button class="sm danger" onclick="achAct('reset_all')">Сбросить все</button>
        </div>
      </h2>
      <div class="chips">
        ${achievements_meta.map(a => `<div class="chip ${achUnl.has(a.id) ? 'on' : ''}" onclick="achAct('toggle','${a.id}')">${a.icon} ${a.title} (${a.reward}💎)</div>`).join('')}
      </div>
    </div>

    <div class="card">
      <h2>⚠️ Служебные действия</h2>
      <div class="row">
        <button onclick="clearGhosts()">🧹 Очистить призраки игрока (${ghosts_cnt} шт.)</button>
        <button class="danger" onclick="deleteUser()">🗑️ Удалить игрока из БД</button>
      </div>
    </div>
  `;
  const profGrid = document.getElementById('profile-inputs');
  if (profGrid) {
    profGrid.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('input', () => setDirty(true));
      inp.addEventListener('change', () => setDirty(true));
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); saveProfile(); }
      });
    });
  }
  renderCarsGrid();
}

function renderCarsGrid() {
  const { user: u, cars } = curDetail;
  const grid = document.getElementById('cars-grid');
  const q = carFilter.trim().toLowerCase();
  const list = cars.filter(c => (!onlyOwned || c.owned) && (!onlyAdminCars || c.admin_only) && (!q || c.name.toLowerCase().includes(q) || c.code.includes(q)));
  grid.innerHTML = '';
  list.forEach(c => {
    const isSel = c.id === u.selected_car_id;
    const t = c.tuning || {};
    const apNote = t.admin_power ? ` · ${t.admin_power_lock ? '🔒' : '⚡'}${t.admin_power} л.с.` : '';
    const wearNote = c.owned ? ` · 🔧${Math.max(0, 15 - (t.wear || 0))}/15` : '';
    const tSum = c.owned ? `Дв.${t.engine||0} · Трб.${t.turbo||0} · КПП.${t.gearbox||0} · NOS.${t.nitro||0}${apNote}${wearNote}` : (c.admin_only ? '👑 Только через админку' : (c.price_crystals > 0 ? `💎 ${fmt(c.price_crystals)} кристаллов` : (c.min_rating > 0 ? `Эксклюзив ${c.min_rating} 🏆` : `${fmt(c.price)} ₽ · Ур.${c.min_level}`)));
    const row = document.createElement('div');
    row.className = 'car-row' + (c.admin_only ? ' admin-car' : '') + (c.owned ? ' owned' : '') + (isSel ? ' sel' : '');
    row.innerHTML = `
      <div class="car-head">
        <span>${c.name}</span>
        <span>
          ${c.admin_only ? '<span class="tag adm">👑 АДМИН</span>' : ''}
          ${c.price_crystals > 0 ? `<span class="tag cry">💎 ${fmt(c.price_crystals)}</span>` : ''}
          ${isSel ? '<span class="tag sel">АКТИВНАЯ</span>' : ''}
          ${c.owned ? '<span class="tag own">ЕСТЬ</span>' : (c.min_rating > 0 ? '<span class="tag ex">ЭКСКЛ</span>' : '')}
        </span>
      </div>
      <div class="car-meta">Класс ${c.car_class} · ${c.power} л.с. · ${tSum}</div>
      <div class="row">
        ${c.owned ? `
          ${!isSel ? `<button class="sm" onclick="carAct(${c.id},'select')">⭐ Выбрать</button>` : ''}
          <button class="sm primary" onclick="openTuneModal(${c.id})">🔧 Тюнинг</button>
          ${(t.wear || 0) > 0 ? `<button class="sm green" onclick="carAct(${c.id},'repair')">🩹 Починить</button>` : ''}
          <button class="sm blue" onclick="carAct(${c.id},'max_tune')">⚡ MAX</button>
          <button class="sm" onclick="carAct(${c.id},'stock_tune')">🔄 Сток</button>
          <button class="sm danger" onclick="carAct(${c.id},'take')">🗑️ Отобрать</button>
        ` : `
          <button class="sm green" onclick="carAct(${c.id},'give')">➕ Выдать</button>
          <button class="sm blue" onclick="carAct(${c.id},'give_max')">➕ Выдать MAX</button>
        `}
      </div>`;
    grid.appendChild(row);
  });
}

async function saveProfile() {
  if (profileSaving || !selectedUid) return;
  const payload = collectProfileDraft();
  if (!payload) return;
  profileSaving = true;
  const btn = document.getElementById('btn-save-profile');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Сохраняю…'; }
  try {
    const res = await api(`/admin/api/user/${selectedUid}/update`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.user && curDetail) {
      curDetail.user = res.user;
      applyProfileDraft(res.user);
      syncSidebarUser(res.user);
    }
    setDirty(false);
    toast('✅ Профиль сохранён в БД!');
  } catch (e) {
    toast(e.message, true);
  } finally {
    profileSaving = false;
    const b = document.getElementById('btn-save-profile');
    if (b) b.disabled = false;
    setDirty(profileDirty);
  }
}

async function carAct(carId, action) {
  try {
    await api(`/admin/api/user/${selectedUid}/car`, { method: 'POST', body: JSON.stringify({ car_id: carId, action }) });
    toast('✅ Гараж обновлён!');
    await selectUser(selectedUid, true);
  } catch (e) { toast(e.message, true); }
}

let tmCarId = null;
let tmDraft = null;

function openTuneModal(carId) {
  const car = curDetail.cars.find(c => c.id === carId);
  if (!car || !car.owned) return;
  tmCarId = carId;
  tmDraft = JSON.parse(JSON.stringify(car.tuning || {}));
  document.getElementById('tm-title').textContent = `🔧 Тюнинг: ${car.name} (игрок ${curDetail.user.first_name})`;
  renderTuneModal();
  document.getElementById('tune-modal').classList.add('open');
}

function closeTuneModal() {
  document.getElementById('tune-modal').classList.remove('open');
  tmCarId = null; tmDraft = null;
}

const JS_CONFLICTS = { off_tires:'tires', tires:'off_tires', off_gearbox:'gearbox', gearbox:'off_gearbox', off_snorkel:'intake', intake:'off_snorkel', off_bumper:'weight', weight:'off_bumper' };
function tmSetStage(key, lvl) {
  tmDraft[key] = lvl;
  if (!tmDraft.max_stages) tmDraft.max_stages = {};
  if (lvl > (tmDraft.max_stages[key] || 0)) tmDraft.max_stages[key] = lvl;
  if (lvl > 0 && JS_CONFLICTS[key]) tmDraft[JS_CONFLICTS[key]] = 0;
  if (lvl > 0 && key === 'off_susp' && (tmDraft.suspension === 'low1' || tmDraft.suspension === 'low2')) tmDraft.suspension = 'stock';
  renderTuneModal();
}

function tmSetAllStages(lvl) {
  Object.keys(curDetail.tuning_catalog.stages).forEach(k => { tmDraft[k] = lvl; });
  renderTuneModal();
}

function renderTuneModal() {
  const cat = curDetail.tuning_catalog;
  const stWrap = document.getElementById('tm-stages');
  stWrap.innerHTML = Object.entries(cat.stages).map(([k, m]) => {
    const cur = Number(tmDraft[k] || 0);
    return `<div class="stage-item">
      <label>${m.icon} ${m.name} <span style="color:var(--mut);font-weight:600">(${m.labels[cur] || cur})</span></label>
      <div class="lvl-btns">
        ${[0,1,2,3].map(v => `<button class="lvl-btn ${cur === v ? 'on' : ''}" onclick="tmSetStage('${k}', ${v})">${v}</button>`).join('')}
      </div>
    </div>`;
  }).join('');

  const offWrap = document.getElementById('tm-offroad');
  if (offWrap && cat.offroad) {
    offWrap.innerHTML = Object.entries(cat.offroad).map(([k, m]) => {
      const cur = Number(tmDraft[k] || 0);
      return `<div class="stage-item">
        <label>${m.icon} ${m.name} <span style="color:var(--mut);font-weight:600">(${m.labels[cur] || cur})</span></label>
        <div class="lvl-btns">
          ${[0,1,2,3].map(v => `<button class="lvl-btn ${cur === v ? 'on' : ''}" onclick="tmSetStage('${k}', ${v})">${v}</button>`).join('')}
        </div>
      </div>`;
    }).join('');
  }

  const admEx = curDetail.admin_exclusive || {};
  const apwr = tmDraft.admin_power ? Number(tmDraft.admin_power) : '';
  document.getElementById('tm-admin').innerHTML = Object.entries(admEx).map(([k, m]) => {
    const cur = tmDraft[k] || 'none';
    return `<div class="field">
      <label style="color:#ffe27a">${m.icon} ${m.name}</label>
      <select onchange="tmDraft['${k}']=this.value">
        ${m.items.map(it => `<option value="${it.id}" ${cur === it.id ? 'selected' : ''}>${it.label}</option>`).join('')}
      </select>
    </div>`;
  }).join('') + `<div class="field">
      <label style="color:#ffe27a">⚡ Свои л.с. (пусто = сток)</label>
      <input type="number" min="0" max="50000" placeholder="Сток" value="${apwr}"
        oninput="tmDraft.admin_power = (Number(this.value) > 0) ? Math.round(Number(this.value)) : null">
      <label class="chk" style="margin-top:6px;color:#fda4af"><input type="checkbox" ${tmDraft.admin_power_lock ? 'checked' : ''}
        onchange="tmDraft.admin_power_lock = this.checked"> 🔒 Зафиксировать л.с. (игрок не сможет менять!)</label>
    </div>`;

  const optWrap = document.getElementById('tm-options');
  optWrap.innerHTML = Object.entries(cat.options).map(([k, m]) => {
    const cur = tmDraft[k] || m.items[0].id;
    return `<div class="field">
      <label>${m.icon} ${m.name}</label>
      <select onchange="tmDraft['${k}']=this.value">
        ${m.items.map(it => `<option value="${it.id}" ${cur === it.id ? 'selected' : ''}>${it.label}</option>`).join('')}
      </select>
    </div>`;
  }).join('');

  const psi = tmDraft.tire_psi != null ? Number(tmDraft.tire_psi) : 2.2;
  const fm = tmDraft.final_mult != null ? Number(tmDraft.final_mult) : 1.0;
  const engId = tmDraft.engine_car_id || '';
  document.getElementById('tm-setup').innerHTML = `
    <div class="field">
      <label>🛞 Давление шин: <b id="tm-psi-v" style="color:var(--yel)">${psi.toFixed(1)} бар</b></label>
      <input type="range" min="1.2" max="3.2" step="0.1" value="${psi}" style="width:100%"
        oninput="tmDraft.tire_psi=Number(this.value);document.getElementById('tm-psi-v').textContent=Number(this.value).toFixed(1)+' бар'">
    </div>
    <div class="field">
      <label>⚙️ Главная пара (ПЧ): <b id="tm-fm-v" style="color:var(--yel)">×${fm.toFixed(2)}</b></label>
      <input type="range" min="0.75" max="1.35" step="0.02" value="${fm}" style="width:100%"
        oninput="tmDraft.final_mult=Number(this.value);document.getElementById('tm-fm-v').textContent='×'+Number(this.value).toFixed(2)">
    </div>
    <div class="field">
      <label>🔁 Мотор (свап от любой машины)</label>
      <select onchange="tmDraft.engine_car_id=this.value?Number(this.value):null">
        <option value="">Родной двигатель</option>
        ${curDetail.cars.map(c => `<option value="${c.id}" ${Number(engId) === c.id ? 'selected' : ''}>${c.name} (${c.power} л.с.)</option>`).join('')}
      </select>
    </div>`;
}

async function saveTuneModal() {
  try {
    await api(`/admin/api/user/${selectedUid}/car/tune`, {
      method: 'POST',
      body: JSON.stringify({ car_id: tmCarId, tuning: tmDraft }),
    });
    toast('✅ Тюнинг сохранён в БД!');
    closeTuneModal();
    await selectUser(selectedUid, true);
  } catch (e) { toast(e.message, true); }
}

async function plateAct(action, plate = null) {
  try {
    await api(`/admin/api/user/${selectedUid}/plate`, { method: 'POST', body: JSON.stringify({ action, plate }) });
    toast('✅ Номера обновлены!');
    await selectUser(selectedUid, true);
  } catch (e) { toast(e.message, true); }
}

async function toggleBoss(bossId) {
  try {
    await api(`/admin/api/user/${selectedUid}/boss`, { method: 'POST', body: JSON.stringify({ boss_id: bossId }) });
    await selectUser(selectedUid, true);
  } catch (e) { toast(e.message, true); }
}

async function achAct(action, achId = null) {
  try {
    await api(`/admin/api/user/${selectedUid}/ach`, { method: 'POST', body: JSON.stringify({ action, ach_id: achId }) });
    await selectUser(selectedUid, true);
  } catch (e) { toast(e.message, true); }
}

async function clearGhosts() {
  if (!confirm('Удалить все призраки (историю заездов) этого игрока?')) return;
  const r = await api(`/admin/api/user/${selectedUid}/clear_ghosts`, { method: 'POST' });
  toast(`🧹 Удалено призраков: ${r.deleted}`);
  await selectUser(selectedUid, true);
}

async function deleteUser() {
  if (!confirm(`Точно удалить игрока ${curDetail.user.first_name} (ID ${selectedUid}) НАВСЕГДА?`)) return;
  await api(`/admin/api/user/${selectedUid}`, { method: 'DELETE' });
  selectedUid = null; curDetail = null;
  document.getElementById('editor').innerHTML = '<div class="empty">Игрок удалён.</div>';
  toast('🗑️ Игрок удалён');
  await loadUsers();
}

async function loadMarket() {
  const d = await api('/admin/api/market');
  const wrap = document.getElementById('market-table-wrap');
  if (!d.items.length) { wrap.innerHTML = '<div class="empty">На рынке пусто</div>'; return; }
  wrap.innerHTML = `<table>
    <tr><th>ID</th><th>Номер</th><th>Редкость</th><th>Цена</th><th>Продавец</th><th>Создан</th><th>Действия</th></tr>
    ${d.items.map(it => `<tr>
      <td>#${it.id}</td>
      <td><span class="plate-pill">${it.plate}</span></td>
      <td>${it.rarity}</td>
      <td><b>${fmt(it.price)} ${it.currency === 'crystals' ? '💎' : '₽'}</b></td>
      <td>${it.first_name || '?'} (ID ${it.seller_id})</td>
      <td style="color:var(--mut)">${it.created_at || ''}</td>
      <td>
        <button class="sm blue" onclick="delListing(${it.id}, true)">↩️ Вернуть</button>
        <button class="sm danger" onclick="delListing(${it.id}, false)">🗑️ Удалить</button>
      </td>
    </tr>`).join('')}
  </table>`;
}

async function delListing(id, ret) {
  await api('/admin/api/market/delete', { method: 'POST', body: JSON.stringify({ listing_id: id, return_to_seller: ret }) });
  toast(ret ? '↩️ Лот снят и возвращён продавцу' : '🗑️ Лот удалён');
  await loadMarket();
  await loadUsers();
}

async function makeBackup() {
  const r = await api('/admin/api/backup', { method: 'POST' });
  toast('💾 Бэкап сохранён: ' + r.file);
}

async function loadDbInfo() {
  const info = await api('/admin/api/db_info');
  const p = document.getElementById('db-mode-pill');
  if (info.mode === 'neon') {
    p.innerHTML = `☁️ <b style="color:var(--grn)">NEON: ${info.host}</b>`;
  } else {
    p.innerHTML = `💻 <b style="color:var(--yel)">SQLite: ${info.host}</b>`;
  }
}
function openDbModal() { document.getElementById('db-modal').classList.add('open'); }
function closeDbModal() { document.getElementById('db-modal').classList.remove('open'); }
async function connectNeon() {
  const url = document.getElementById('f-neon-url').value.trim();
  if (!url) { toast('Вставь строку подключения Neon!', true); return; }
  try {
    const r = await api('/admin/api/db_connect', { method: 'POST', body: JSON.stringify({ url }) });
    toast('☁️ Подключено к Neon: ' + r.host);
    selectedUid = null; curDetail = null;
    document.getElementById('editor').innerHTML = '<div class="empty">☁️ Подключено к Neon! Выбери игрока слева.</div>';
    await loadDbInfo(); await loadUsers();
  } catch (e) { toast(e.message, true); }
}
async function disconnectNeon() {
  await api('/admin/api/db_connect', { method: 'POST', body: JSON.stringify({ url: '' }) });
  toast('💻 Переключено на локальную drag.db');
  selectedUid = null; curDetail = null;
  document.getElementById('editor').innerHTML = '<div class="empty">💻 Локальная база drag.db. Выбери игрока слева.</div>';
  await loadDbInfo(); await loadUsers();
}
async function migrateToNeon() {
  if (!confirm('Перенести всех реальных игроков, их машины, тюнинг и номера из локальной drag.db в подключённый Neon?')) return;
  try {
    const r = await api('/admin/api/migrate_local_to_neon', { method: 'POST' });
    toast(`✅ Готово! Игроков +${r.users_added} (обновл. ${r.users_updated}), машин: ${r.cars_synced}, лотов: ${r.listings_synced}`);
    await loadUsers();
  } catch (e) { toast(e.message, true); }
}

function openBroadcastModal() { document.getElementById('broadcast-modal').classList.add('open'); }
function closeBroadcastModal() { document.getElementById('broadcast-modal').classList.remove('open'); }
async function sendDirectMsg() {
  const inp = document.getElementById('f-dm-text');
  const txt = (inp.value || '').trim();
  if (!txt || !selectedUid) { toast('Введи текст сообщения', true); return; }
  try {
    await api('/admin/api/bot/send', { method: 'POST', body: JSON.stringify({ telegram_id: selectedUid, text: txt }) });
    inp.value = '';
    toast('📨 Сообщение отправлено игроку от имени бота!');
  } catch (e) { toast(e.message, true); }
}
async function sendBroadcast() {
  const ta = document.getElementById('f-bc-text');
  const txt = (ta.value || '').trim();
  if (!txt) { toast('Введи текст рассылки', true); return; }
  if (!confirm('Отправить это сообщение ВСЕМ реальным игрокам от имени бота?')) return;
  try {
    const r = await api('/admin/api/bot/broadcast', { method: 'POST', body: JSON.stringify({ text: txt }) });
    ta.value = '';
    closeBroadcastModal();
    toast(`📢 Доставлено: ${r.sent} из ${r.total} (ошибок: ${r.failed})`);
  } catch (e) { toast(e.message, true); }
}

async function refreshAll() {
  await loadDbInfo();
  await loadUsers();
  if (selectedUid) await selectUser(selectedUid);
}

loadDbInfo();
loadUsers();
</script>
</body>
</html>"""


@app.get("/", response_class=HTMLResponse)
def index():
    return ADMIN_HTML


def _open_browser_later():
    time.sleep(1.1)
    webbrowser.open(f"http://{HOST}:{PORT}/")


if __name__ == "__main__":
    print(f"Админ-панель БД запущена: http://{HOST}:{PORT}  (только локально!)")
    if os.environ.get("NO_OPEN_BROWSER") != "1":
        threading.Thread(target=_open_browser_later, daemon=True).start()
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")
