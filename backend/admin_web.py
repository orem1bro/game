"""Облачная веб-админка (FastAPI router), доступная 24/7 на Render через Telegram Mini App.
Строго закрыта по криптографической подписи Telegram initData (HMAC-SHA256) только для ADMIN_TELEGRAM_IDS.
"""
import asyncio
import json
import logging
import time
from datetime import datetime, timezone
from urllib.request import Request, urlopen

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from sqlalchemy import case, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from .auth import InitDataError, parse_unverified, validate_init_data
from .config import ADMIN_TELEGRAM_IDS, BOT_TOKEN, DEV_MODE, FRONTEND_DIR
from .database import get_session
from .game_logic import (ACHIEVEMENTS, ADMIN_EXCLUSIVE_OPTIONS, ADMIN_ONLY_CAR_CODES,
                         BOSSES, DEFAULT_TUNING, TUNING_CATALOG, normalize_tuning, xp_needed)
from .models import (Car, ChaseSession, DailyQuests, Match, OffroadSession, PlateListing,
                     RaceGhost, User, UserCar)

log = logging.getLogger("admin_web")
router = APIRouter()


async def require_admin(x_telegram_init_data: str | None = Header(default=None)) -> int:
    """Пускает ТОЛЬКО Telegram ID из ADMIN_TELEGRAM_IDS с валидной подписью initData."""
    if x_telegram_init_data:
        try:
            if BOT_TOKEN:
                tg_user = validate_init_data(x_telegram_init_data, BOT_TOKEN)
            elif DEV_MODE:
                tg_user = parse_unverified(x_telegram_init_data)
            else:
                raise InitDataError("BOT_TOKEN не задан")
        except (InitDataError, KeyError, ValueError) as e:
            raise HTTPException(401, f"Авторизация Telegram не пройдена: {e}")
        uid = int(tg_user["id"])
        if uid not in ADMIN_TELEGRAM_IDS:
            raise HTTPException(403, "Доступ закрыт: только для администратора")
        return uid
    if DEV_MODE and not BOT_TOKEN:
        # Локальный режим разработки (без BOT_TOKEN)
        return next(iter(ADMIN_TELEGRAM_IDS), 1)
    raise HTTPException(403, "Откройте админ-панель через Telegram-бота (команда /admin)")


def _xp_for_level(lvl: int) -> int:
    lvl = max(1, min(30, int(lvl)))
    return sum(xp_needed(i) for i in range(1, lvl))


def _jload(val, default):
    if val is None:
        return default
    if isinstance(val, (dict, list)):
        return val
    try:
        return json.loads(val)
    except Exception:
        return default


def _user_dict(u: User) -> dict:
    return {
        "telegram_id": u.telegram_id,
        "username": u.username,
        "first_name": u.first_name,
        "photo_url": u.photo_url,
        "balance": u.balance,
        "crystals": u.crystals or 0,
        "xp": u.xp or 0,
        "level": u.level or 1,
        "rating": u.rating,
        "selected_car_id": u.selected_car_id,
        "races": u.races or 0,
        "wins": u.wins or 0,
        "win_streak": u.win_streak or 0,
        "best_streak": u.best_streak or 0,
        "energy": u.energy if u.energy is not None else 100,
        "best_offroad_m": u.best_offroad_m or 0,
        "xp_boost_x2": bool(getattr(u, "xp_boost_x2", False)),
        "plate": u.plate,
        "pending_plate": u.pending_plate,
        "owned_plates": list(_jload(u.owned_plates, [])),
        "max_plates": getattr(u, "max_plates", None) or 3,
        "bosses_defeated": list(_jload(u.bosses_defeated, [])),
        "achievements": dict(_jload(u.achievements, {"unlocked": [], "claimed": []})),
        "referrals_count": u.referrals_count or 0,
        "is_bot": bool(u.is_bot),
    }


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
    action: str  # give | give_max | take | max_tune | stock_tune | repair | select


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


class BotSendIn(BaseModel):
    telegram_id: int | None = None
    text: str


# ---------- HTML страница веб-админки ----------
@router.get("/admin", include_in_schema=False)
@router.get("/admin/", include_in_schema=False)
async def admin_page():
    return FileResponse(FRONTEND_DIR / "admin.html", headers={"Cache-Control": "no-store"})


# ---------- API веб-админки ----------
@router.get("/admin/api/overview")
async def api_overview(
    include_bots: bool = False,
    q: str = "",
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    cars_cnt_sq = (
        select(func.count(UserCar.id))
        .where(UserCar.user_id == User.telegram_id)
        .correlate(User)
        .scalar_subquery()
    )
    stmt = select(User, cars_cnt_sq.label("cars_cnt"))
    if not include_bots:
        stmt = stmt.where(User.is_bot.is_(False))
    qs = q.strip().lower()
    if qs:
        like_raw = f"%{q.strip()}%"
        like_lo = f"%{qs}%"
        conds = [
            User.first_name.ilike(like_raw),
            func.lower(User.first_name).like(like_lo),
            func.coalesce(User.username, "").ilike(like_raw),
            func.lower(func.coalesce(User.username, "")).like(like_lo),
        ]
        if qs.isdigit():
            conds.append(User.telegram_id == int(qs))
        stmt = stmt.where(or_(*conds))
    stmt = stmt.order_by(User.is_bot.asc(), User.rating.desc(), User.balance.desc()).limit(300)
    rows = (await s.execute(stmt)).all()

    real_users = await s.scalar(select(func.count()).select_from(User).where(User.is_bot.is_(False))) or 0
    bots = await s.scalar(select(func.count()).select_from(User).where(User.is_bot.is_(True))) or 0
    cars_total = await s.scalar(select(func.count()).select_from(Car)) or 0
    listings = await s.scalar(select(func.count()).select_from(PlateListing)) or 0
    ghosts = await s.scalar(select(func.count()).select_from(RaceGhost)) or 0

    users = [
        {
            "telegram_id": u.telegram_id,
            "username": u.username,
            "first_name": u.first_name,
            "balance": u.balance,
            "crystals": u.crystals or 0,
            "rating": u.rating,
            "level": u.level or 1,
            "races": u.races or 0,
            "wins": u.wins or 0,
            "plate": u.plate,
            "is_bot": bool(u.is_bot),
            "cars_cnt": int(cnt or 0),
        }
        for u, cnt in rows
    ]
    return {
        "stats": {
            "real_users": real_users,
            "bots": bots,
            "cars_total": cars_total,
            "listings": listings,
            "ghosts": ghosts,
        },
        "users": users,
    }


@router.get("/admin/api/user/{uid}")
async def api_user_detail(
    uid: int,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    u = await s.get(User, uid)
    if not u:
        raise HTTPException(404, "Игрок не найден")

    order_cat = case(
        (Car.min_level >= 999, 0),
        (func.coalesce(Car.price_crystals, 0) > 0, 1),
        (Car.min_rating > 0, 3),
        else_=2,
    )
    cars_rows = (
        await s.scalars(
            select(Car).order_by(
                order_cat.asc(),
                func.coalesce(Car.price_crystals, 0).asc(),
                Car.min_rating.asc(),
                Car.min_level.asc(),
                Car.price.asc(),
                Car.id.asc(),
            )
        )
    ).all()
    uc_rows = (await s.scalars(select(UserCar).where(UserCar.user_id == uid))).all()
    owned_map = {uc.car_id: normalize_tuning(_jload(uc.tuning, {})) for uc in uc_rows}

    all_cars = [
        {
            "id": c.id,
            "code": c.code,
            "name": c.name,
            "car_class": c.car_class,
            "power": c.power,
            "price": c.price,
            "price_crystals": c.price_crystals or 0,
            "min_level": c.min_level,
            "min_rating": c.min_rating,
            "owned": c.id in owned_map,
            "tuning": owned_map.get(c.id),
            "admin_only": c.code in ADMIN_ONLY_CAR_CODES,
        }
        for c in cars_rows
    ]
    ghosts_cnt = await s.scalar(select(func.count()).select_from(RaceGhost).where(RaceGhost.user_id == uid)) or 0
    return {
        "user": _user_dict(u),
        "cars": all_cars,
        "ghosts_cnt": ghosts_cnt,
        "bosses": [{"id": b["id"], "name": b["name"], "emoji": b["emoji"]} for b in BOSSES],
        "achievements_meta": ACHIEVEMENTS,
        "tuning_catalog": TUNING_CATALOG,
        "admin_exclusive": ADMIN_EXCLUSIVE_OPTIONS,
    }


@router.post("/admin/api/user/{uid}/update")
async def api_user_update(
    uid: int,
    body: UserUpdateIn,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    u = await s.get(User, uid)
    if not u:
        raise HTTPException(404, "Игрок не найден")
    if body.first_name is not None:
        u.first_name = body.first_name.strip() or u.first_name
    if body.balance is not None:
        u.balance = max(0, int(body.balance))
    if body.crystals is not None:
        u.crystals = max(0, int(body.crystals))
    if body.energy is not None:
        u.energy = max(0, min(100, int(body.energy)))
        u.energy_updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    if body.best_offroad_m is not None:
        u.best_offroad_m = max(0, int(body.best_offroad_m))
    if body.xp_boost_x2 is not None:
        u.xp_boost_x2 = bool(body.xp_boost_x2)
    if body.rating is not None:
        u.rating = max(0, int(body.rating))
    if body.level is not None:
        lvl = max(1, min(30, int(body.level)))
        u.level = lvl
        u.xp = _xp_for_level(lvl)
    if body.win_streak is not None:
        ws = max(0, int(body.win_streak))
        u.win_streak = ws
        u.best_streak = max(ws, int(u.best_streak or 0))
    if body.races is not None:
        u.races = max(0, int(body.races))
    if body.wins is not None:
        u.wins = max(0, int(body.wins))
    if body.selected_car_id is not None:
        u.selected_car_id = int(body.selected_car_id)
    await s.commit()
    return {"ok": True, "user": _user_dict(u)}


@router.post("/admin/api/user/{uid}/car")
async def api_user_car(
    uid: int,
    body: CarActionIn,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    car = await s.get(Car, body.car_id)
    if not car:
        raise HTTPException(404, "Машина не найдена")
    u = await s.get(User, uid)
    if not u:
        raise HTTPException(404, "Игрок не найден")
    uc = await s.scalar(select(UserCar).where(UserCar.user_id == uid, UserCar.car_id == body.car_id))

    max_t = {
        **DEFAULT_TUNING,
        "engine": 3, "turbo": 3, "gearbox": 3, "tires": 3, "weight": 3,
        "intake": 3, "exhaust": 3, "ecu": 3, "nitro": 3,
        "owned": {},
        "max_stages": {k: 3 for k in ("engine", "turbo", "gearbox", "tires", "weight", "intake", "exhaust", "ecu", "nitro")},
    }
    if body.action in ("give", "give_max"):
        t = dict(max_t) if body.action == "give_max" else dict(DEFAULT_TUNING)
        if not uc:
            s.add(UserCar(user_id=uid, car_id=body.car_id, tuning=t))
        elif body.action == "give_max":
            uc.tuning = t
    elif body.action == "take":
        cnt = await s.scalar(select(func.count()).select_from(UserCar).where(UserCar.user_id == uid)) or 0
        if cnt <= 1:
            raise HTTPException(400, "Нельзя забрать последнюю машину — в гараже должна остаться хотя бы 1")
        if uc:
            await s.delete(uc)
            await s.flush()
        if u.selected_car_id == body.car_id:
            nxt = await s.scalar(select(UserCar.car_id).where(UserCar.user_id == uid).limit(1))
            u.selected_car_id = nxt
    elif body.action == "max_tune":
        if not uc:
            raise HTTPException(400, "Сначала выдайте эту машину")
        cur_t = normalize_tuning(_jload(uc.tuning, {}))
        ms = dict(cur_t.get("max_stages") or {})
        for k in ("engine", "turbo", "gearbox", "tires", "weight", "intake", "exhaust", "ecu", "nitro"):
            cur_t[k] = 3
            ms[k] = 3
        cur_t["max_stages"] = ms
        uc.tuning = dict(cur_t)
    elif body.action == "stock_tune":
        if not uc:
            raise HTTPException(400, "Машины нет у игрока")
        uc.tuning = dict(DEFAULT_TUNING)
    elif body.action == "repair":
        if not uc:
            raise HTTPException(400, "Машины нет у игрока")
        cur_t = normalize_tuning(_jload(uc.tuning, {}))
        cur_t["wear"] = 0
        uc.tuning = dict(cur_t)
    elif body.action == "select":
        if not uc:
            raise HTTPException(400, "Сначала выдайте эту машину")
        u.selected_car_id = body.car_id
    else:
        raise HTTPException(400, "Неизвестное действие")
    await s.commit()
    return {"ok": True}


@router.post("/admin/api/user/{uid}/car/tune")
async def api_user_car_tune(
    uid: int,
    body: CarTuneSaveIn,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    uc = await s.scalar(select(UserCar).where(UserCar.user_id == uid, UserCar.car_id == body.car_id))
    if not uc:
        raise HTTPException(400, "Сначала выдайте эту машину игроку")
    cur_t = normalize_tuning(_jload(uc.tuning, {}))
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
    uc.tuning = dict(t)
    await s.commit()
    return {"ok": True, "tuning": t}


@router.post("/admin/api/user/{uid}/plate")
async def api_user_plate(
    uid: int,
    body: PlateActionIn,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    u = await s.get(User, uid)
    if not u:
        raise HTTPException(404, "Игрок не найден")
    owned = list(_jload(u.owned_plates, []))
    active = u.plate
    pending = u.pending_plate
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
    u.plate = active
    u.pending_plate = pending
    u.owned_plates = owned
    await s.commit()
    return {"ok": True}


@router.post("/admin/api/user/{uid}/boss")
async def api_user_boss(
    uid: int,
    body: BossToggleIn,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    u = await s.get(User, uid)
    if not u:
        raise HTTPException(404, "Игрок не найден")
    defs = list(_jload(u.bosses_defeated, []))
    if body.boss_id in defs:
        defs.remove(body.boss_id)
    else:
        defs.append(body.boss_id)
        defs.sort()
    u.bosses_defeated = defs
    await s.commit()
    return {"ok": True, "bosses_defeated": defs}


@router.post("/admin/api/user/{uid}/ach")
async def api_user_ach(
    uid: int,
    body: AchActionIn,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    u = await s.get(User, uid)
    if not u:
        raise HTTPException(404, "Игрок не найден")
    st = _jload(u.achievements, {"unlocked": [], "claimed": []})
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
    u.achievements = {"unlocked": unl, "claimed": clm}
    await s.commit()
    return {"ok": True}


@router.post("/admin/api/user/{uid}/clear_ghosts")
async def api_clear_ghosts(
    uid: int,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    ghost_ids = (await s.scalars(select(RaceGhost.id).where(RaceGhost.user_id == uid))).all()
    if ghost_ids:
        await s.execute(delete(Match).where(Match.ghost_id.in_(ghost_ids)))
        await s.execute(delete(RaceGhost).where(RaceGhost.id.in_(ghost_ids)))
        await s.commit()
    return {"ok": True, "deleted": len(ghost_ids)}


@router.delete("/admin/api/user/{uid}")
async def api_delete_user(
    uid: int,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    u = await s.get(User, uid)
    if not u:
        raise HTTPException(404, "Игрок не найден")
    ghost_ids = (await s.scalars(select(RaceGhost.id).where(RaceGhost.user_id == uid))).all()
    if ghost_ids:
        await s.execute(delete(Match).where(Match.ghost_id.in_(ghost_ids)))
    await s.execute(delete(Match).where(Match.user_id == uid))
    await s.execute(delete(RaceGhost).where(RaceGhost.user_id == uid))
    await s.execute(delete(UserCar).where(UserCar.user_id == uid))
    await s.execute(delete(DailyQuests).where(DailyQuests.user_id == uid))
    await s.execute(delete(ChaseSession).where(ChaseSession.user_id == uid))
    await s.execute(delete(OffroadSession).where(OffroadSession.user_id == uid))
    await s.execute(delete(PlateListing).where(PlateListing.seller_id == uid))
    await s.delete(u)
    await s.commit()
    return {"ok": True}


@router.get("/admin/api/market")
async def api_market(
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    rows = (
        await s.execute(
            select(PlateListing, User.first_name, User.username)
            .outerjoin(User, User.telegram_id == PlateListing.seller_id)
            .order_by(PlateListing.id.desc())
        )
    ).all()
    return {
        "items": [
            {
                "id": p.id,
                "seller_id": p.seller_id,
                "plate": p.plate,
                "rarity": p.rarity,
                "currency": p.currency,
                "price": p.price,
                "created_at": str(p.created_at) if p.created_at else "",
                "first_name": fn,
                "username": un,
            }
            for p, fn, un in rows
        ]
    }


@router.post("/admin/api/market/delete")
async def api_market_delete(
    body: ListingDeleteIn,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    lst = await s.get(PlateListing, body.listing_id)
    if not lst:
        raise HTTPException(404, "Лот не найден")
    if body.return_to_seller:
        u = await s.get(User, lst.seller_id)
        if u:
            owned = list(_jload(u.owned_plates, []))
            if lst.plate not in owned:
                owned.append(lst.plate)
            u.plate = u.plate or lst.plate
            u.owned_plates = owned
    await s.delete(lst)
    await s.commit()
    return {"ok": True}


@router.get("/admin/api/backup")
async def api_backup_download(
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    users = (await s.scalars(select(User).where(User.is_bot.is_(False)))).all()
    ucs = (await s.scalars(select(UserCar))).all()
    listings = (await s.scalars(select(PlateListing))).all()
    snap = {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "users": [_user_dict(u) for u in users],
        "user_cars": [{"id": x.id, "user_id": x.user_id, "car_id": x.car_id, "tuning": x.tuning} for x in ucs],
        "plate_listings": [
            {"id": l.id, "seller_id": l.seller_id, "plate": l.plate, "rarity": l.rarity, "currency": l.currency, "price": l.price}
            for l in listings
        ],
    }
    return JSONResponse(snap)


def _tg_send_sync(chat_id: int, text: str) -> None:
    if not BOT_TOKEN:
        raise RuntimeError("BOT_TOKEN не задан на сервере")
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


@router.post("/admin/api/bot/send")
async def api_bot_send(
    body: BotSendIn,
    _admin: int = Depends(require_admin),
):
    txt = (body.text or "").strip()
    if not body.telegram_id or not txt:
        raise HTTPException(400, "Укажите получателя и текст сообщения")
    try:
        await asyncio.to_thread(_tg_send_sync, int(body.telegram_id), txt)
        return {"ok": True}
    except Exception as e:
        raise HTTPException(502, f"Ошибка Telegram: {e}")


@router.post("/admin/api/bot/broadcast")
async def api_bot_broadcast(
    body: BotSendIn,
    _admin: int = Depends(require_admin),
    s: AsyncSession = Depends(get_session),
):
    txt = (body.text or "").strip()
    if not txt:
        raise HTTPException(400, "Введите текст рассылки")
    uids = (
        await s.scalars(
            select(User.telegram_id).where(User.is_bot.is_(False), User.telegram_id > 10)
        )
    ).all()

    def _run_bc():
        sent, failed = 0, 0
        for uid in uids:
            try:
                _tg_send_sync(int(uid), txt)
                sent += 1
            except Exception:
                failed += 1
            time.sleep(0.05)
        return sent, failed

    sent, failed = await asyncio.to_thread(_run_bc)
    return {"ok": True, "sent": sent, "failed": failed, "total": len(uids)}
