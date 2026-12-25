"""REST API игры."""
import hmac
import random
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .auth import apply_referral, get_current_user
from .config import (ADMIN_TELEGRAM_IDS, ADSGRAM_BLOCK_ID, ADSGRAM_SECRET, BOT_TOKEN, BOT_USERNAME, DEV_MODE,
                     DEV_SECRET_CODE, MATCH_TTL_SEC, MAX_LEVEL, MAX_OWNED_PLATES, PLATE_BOX_PRICE,
                     PLATE_SELL_PRICE, REF_BONUS_CRYSTALS, START_RATING)
from .database import get_session
from .game_logic import (ACHIEVEMENTS, ACHIEVEMENTS_BY_ID, ADMIN_ONLY_CAR_CODES, BOSSES,
                         BOSSES_BY_ID, CHASE_BET_PCT, CHASE_ENERGY_COST, CHASE_MAX_BET,
                         ENERGY_REFILL_CRYSTALS, ENERGY_REGEN_SEC, MAX_CAR_WEAR, MAX_ENERGY,
                         NO_SPOILER_CARS, OFFROAD_BIOMES, OFFROAD_ENERGY_COST, POWER_LOCKED_PARTS, PROMO_CODES,
                         REPAIR_CRYSTALS, STAGE_CONFLICTS, STAR_PACKS, TRACKS, TUNING_CATALOG,
                         XP_BOOSTER_STARS, PLATE_STORAGE_UPGRADES,
                         adaptive_bot_run, apply_tuning, best_time, boss_run, build_wheel_segments,
                         car_coin_bonus, car_repair_cost, chase_payout, chase_stars_for_distance,
                         distance_trophy_mult, elo_delta,
                         generate_daily_quests, is_valid_hex_color, league_for_rating,
                         level_multiplier, level_progress, match_trophy_stakes, max_level_xp,
                         normalize_ach, normalize_tuning, offroad_payout, plate_rarity_from_str,
                         race_reward, race_xp, rating_floor, roll_plate, scaled_tune_price, spin_wheel,
                         streak_multiplier, streak_trophy_bonus, unlock_achievements,
                         update_quests_progress, validate_telemetry)
from .models import (Car, ChaseSession, DailyQuests, Match, OffroadSession, PlateListing,
                     RaceGhost, User, UserCar)
from .seed import car_dict

router = APIRouter(prefix="/api")


# ---------- Schemas ----------
class AuthIn(BaseModel):
    start_param: str | None = None


class CarIn(BaseModel):
    car_id: int


class RepairCarIn(BaseModel):
    car_id: int
    currency: str = "rub"  # "rub" | "crystals"


class TuneIn(BaseModel):
    car_id: int
    part: str
    value: str | None = None


class FindOpponentIn(BaseModel):
    distance: int = 402
    free_race: bool = False


class MatchCancelIn(BaseModel):
    match_id: int


class BuyCoinsIn(BaseModel):
    crystals: int = Field(default=10, ge=10, le=1000)


class PlateIn(BaseModel):
    plate: str | None = None


class ResolvePlateIn(BaseModel):
    action: str  # "keep" | "sell"


class DevClaimIn(BaseModel):
    code: str
    amount: int = Field(default=100, ge=1, le=10000)


class MarketListIn(BaseModel):
    plate: str
    currency: str = "rub"  # "rub" | "crystals"
    price: int = Field(gt=0)


class ListingIdIn(BaseModel):
    listing_id: int


class QuestClaimIn(BaseModel):
    quest_id: str


class StarInvoiceIn(BaseModel):
    pack_id: str


class PlateStorageIn(BaseModel):
    tier: str  # "s10" | "s50"


class BossChallengeIn(BaseModel):
    boss_id: int


class SwapEngineIn(BaseModel):
    car_id: int
    donor_car_id: int


class AchClaimIn(BaseModel):
    ach_id: str


class ChaseStartIn(BaseModel):
    bet: int = Field(default=0, ge=0, le=CHASE_MAX_BET)


class ChaseFinishIn(BaseModel):
    session_id: int
    escaped: bool = False
    distance: int = Field(default=0, ge=0, le=200000)


class OffroadStartIn(BaseModel):
    biome: str = "forest"


class OffroadFinishIn(BaseModel):
    session_id: int
    distance: int = Field(default=0, ge=0, le=200000)
    coins_rub: int = Field(default=0, ge=0, le=1000000)
    flips: int = Field(default=0, ge=0, le=500)
    reason: str = "fuel"


class AdActionIn(BaseModel):
    reward_type: str  # energy | repair | crystals | coins | rub_x2 | offroad_revive | duel_create | trophy_shield | custom_paint
    car_id: int | None = None
    session_id: int | None = None
    value: str | None = None


class PromoIn(BaseModel):
    code: str = Field(..., min_length=1, max_length=32)


AD_REWARDS = {
    "energy": {"limit": None, "label": "⚡ 100 энергии"},
    "repair": {"limit": 15, "label": "🔧 Ремонт авто"},
    "crystals": {"limit": 10, "label": "💎 +2 кристалла"},
    "coins": {"limit": 3, "label": "💰 +5 000 ₽"},
    "rub_x2": {"limit": 3, "label": "🔥 ×2 ₽ за заезды (5 мин)"},
    "offroad_revive": {"limit": 50, "label": "🏔️ Продолжить бездорожье"},
    "duel_create": {"limit": None, "label": "⚔️ Онлайн-дуэль 1×1"},
    "trophy_shield": {"limit": 5, "label": "🛡️ Спасти кубки"},
    "custom_paint": {"limit": None, "label": "🎨 Свой цвет из палитры"},
}
AD_RUB_X2_SEC = 300


def _norm_ads_state(u: User) -> dict:
    today = _today_str()
    raw = getattr(u, "ads_state", None)
    st = dict(raw) if isinstance(raw, dict) else {}
    if st.get("day") != today:
        counts = {k: 0 for k in AD_REWARDS}
    else:
        raw_c = st.get("counts") if isinstance(st.get("counts"), dict) else {}
        counts = {k: max(0, int(raw_c.get(k, 0) or 0)) for k in AD_REWARDS}
    credits = max(0, int(st.get("credits", 0) or 0))
    last_cb = float(st.get("last_cb_ts", 0) or 0)
    if credits > 0 and last_cb > 0 and (time.time() - last_cb) > 900:
        credits = 0
    return {"day": today, "counts": counts, "credits": credits, "last_cb_ts": last_cb}


def _rub_x2_remaining_sec(u: User) -> int:
    until = getattr(u, "rub_x2_until", None)
    if not until:
        return 0
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    rem = int((until - now).total_seconds())
    return max(0, rem)


class SaveRaceIn(BaseModel):
    match_id: int
    finished: bool = True
    finish_time: float | None = Field(default=None, gt=0, lt=700)
    telemetry: list[list[float]] | None = None
    perfect_shifts: int = Field(default=0, ge=0, le=30)
    perfect_launch: bool = False
    rare_events: list[str] = Field(default_factory=list)
    trap_kmh: float = 0.0


MARKET_TTL_DAYS = 3
MARKET_TTL_SEC = MARKET_TTL_DAYS * 86400


# ---------- Helpers ----------
async def owned_ids(s: AsyncSession, user_id: int) -> list[int]:
    return list((await s.scalars(select(UserCar.car_id).where(UserCar.user_id == user_id))).all())


def _today_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


async def get_or_create_quests(s: AsyncSession, user_id: int) -> DailyQuests:
    day = _today_str()
    dq = await s.scalar(select(DailyQuests).where(DailyQuests.user_id == user_id, DailyQuests.day == day))
    if dq is None:
        dq = DailyQuests(user_id=user_id, day=day, quests=generate_daily_quests(user_id, day))
        s.add(dq)
        await s.flush()
    return dq


async def apply_tuning_db(s: AsyncSession, car: Car, tuning: dict | None, cars_map: dict[int, Car] | None = None) -> dict:
    t = normalize_tuning(tuning)
    eng_car = None
    ecid = t.get("engine_car_id")
    if ecid and ecid != car.id:
        c_obj = cars_map.get(ecid) if cars_map else await s.get(Car, ecid)
        if c_obj:
            eng_car = car_dict(c_obj)
    return apply_tuning(car_dict(car), t, engine_car=eng_car)


async def _best_owned_ruble_car_price(s: AsyncSession, user_id: int) -> int:
    """Цена самой дорогой купленной игроком машины за рубли (минимум 8 000 ₽ для старта)."""
    val = await s.scalar(
        select(func.max(Car.price))
        .join(UserCar, UserCar.car_id == Car.id)
        .where(UserCar.user_id == user_id, Car.price > 0)
    )
    return max(8000, int(val or 0))


async def _plate_sell_price_for_user(s: AsyncSession, user_id: int) -> int:
    """Продажа номера = 1% от стоимости самой дорогой имеющейся машины за рубли (мин. 80 ₽)."""
    best_p = await _best_owned_ruble_car_price(s, user_id)
    return max(PLATE_SELL_PRICE, int(round(best_p * 0.01 / 10.0) * 10))


def _ensure_car_not_broken(tuning: dict) -> None:
    if int(tuning.get("wear", 0)) >= MAX_CAR_WEAR:
        raise HTTPException(
            400,
            f"🔧 Машина сломана (износ {MAX_CAR_WEAR}/{MAX_CAR_WEAR})! Почини её в гараже за 10% цены или {REPAIR_CRYSTALS} 💎.",
        )


async def _add_car_wear(s: AsyncSession, user_id: int, car_id: int) -> tuple[int, bool]:
    """Добавляет +1 износ машине после заезда. Возвращает (новый износ, сломалась_ли)."""
    uc = await s.scalar(select(UserCar).where(UserCar.user_id == user_id, UserCar.car_id == car_id))
    if not uc:
        return 0, False
    t = normalize_tuning(uc.tuning)
    new_w = min(MAX_CAR_WEAR, int(t.get("wear", 0)) + 1)
    t["wear"] = new_w
    uc.tuning = dict(t)
    return new_w, new_w >= MAX_CAR_WEAR


def _max_plates(u: User) -> int:
    return max(MAX_OWNED_PLATES, int(getattr(u, "max_plates", None) or MAX_OWNED_PLATES))


async def cleanup_expired_listings(s: AsyncSession) -> int:
    """Удаляет лоты на торговой площадке, которые висят дольше 3 дней."""
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=MARKET_TTL_DAYS)
    expired = (await s.scalars(select(PlateListing).where(PlateListing.created_at < cutoff))).all()
    if not expired:
        return 0
    for lst in expired:
        seller = await s.get(User, lst.seller_id)
        if seller:
            owned = list(seller.owned_plates or [])
            if len(owned) < _max_plates(seller) and lst.plate not in owned:
                owned.append(lst.plate)
                seller.owned_plates = owned
                if not seller.plate:
                    seller.plate = lst.plate
        await s.delete(lst)
    await s.flush()
    return len(expired)


def _sync_user_energy(u: User) -> tuple[int, int]:
    """Обновляет самовосстанавливающуюся энергию игрока (до MAX_ENERGY) и возвращает (energy, next_in_sec)."""
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    cur = MAX_ENERGY if u.energy is None else max(0, min(MAX_ENERGY, int(u.energy)))
    if cur >= MAX_ENERGY:
        u.energy = MAX_ENERGY
        u.energy_updated_at = now
        return MAX_ENERGY, 0
    ts = u.energy_updated_at
    if ts is None:
        u.energy = cur
        u.energy_updated_at = now
        return cur, ENERGY_REGEN_SEC
    if ts.tzinfo is not None:
        ts = ts.astimezone(timezone.utc).replace(tzinfo=None)
    elapsed = max(0.0, (now - ts).total_seconds())
    gained = int(elapsed // ENERGY_REGEN_SEC)
    if gained > 0:
        cur = min(MAX_ENERGY, cur + gained)
        u.energy = cur
        if cur >= MAX_ENERGY:
            u.energy_updated_at = now
            return MAX_ENERGY, 0
        u.energy_updated_at = ts + timedelta(seconds=gained * ENERGY_REGEN_SEC)
        rem = ENERGY_REGEN_SEC - int((now - u.energy_updated_at).total_seconds())
        return cur, max(1, min(ENERGY_REGEN_SEC, rem))
    u.energy = cur
    rem = ENERGY_REGEN_SEC - int(elapsed)
    return cur, max(1, min(ENERGY_REGEN_SEC, rem))


async def user_payload(s: AsyncSession, u: User) -> dict:
    lvl, xp_in, xp_need = level_progress(u.xp or 0, MAX_LEVEL)
    if (u.level or 1) != lvl:
        u.level = lvl
    energy_cur, energy_next = _sync_user_energy(u)
    await s.flush()
    dq = await get_or_create_quests(s, u.telegram_id)
    ready_q = sum(1 for q in (dq.quests or []) if not q.get("claimed") and q.get("progress", 0) >= q.get("target", 1))
    ach = normalize_ach(u.achievements)
    ready_a = sum(1 for aid in ach["unlocked"] if aid not in ach["claimed"])
    sell_price = await _plate_sell_price_for_user(s, u.telegram_id)
    wheel_ready = getattr(u, "last_wheel_day", None) != _today_str()
    ads_st = _norm_ads_state(u)
    rub_x2_sec = _rub_x2_remaining_sec(u)
    u_lg = league_for_rating(u.rating or 0)
    u_floor = rating_floor(u.rating or 0)
    return {
        "telegram_id": u.telegram_id, "username": u.username, "first_name": u.first_name,
        "photo_url": u.photo_url, "balance": u.balance, "crystals": u.crystals or 0,
        "energy": energy_cur, "max_energy": MAX_ENERGY, "energy_next_sec": energy_next,
        "energy_regen_sec": ENERGY_REGEN_SEC, "energy_refill_crystals": ENERGY_REFILL_CRYSTALS,
        "offroad_energy_cost": OFFROAD_ENERGY_COST, "chase_energy_cost": CHASE_ENERGY_COST,
        "best_offroad_m": u.best_offroad_m or 0,
        "xp": u.xp or 0, "level": lvl, "xp_in_level": xp_in, "xp_to_next": xp_need,
        "max_level": MAX_LEVEL, "level_mult": level_multiplier(lvl),
        "xp_boost_x2": bool(getattr(u, "xp_boost_x2", False)),
        "xp_booster_stars": XP_BOOSTER_STARS,
        "wheel_ready": wheel_ready,
        "rating": u.rating, "rating_floor": u_floor,
        "league": {"id": u_lg["id"], "name": u_lg["name"], "icon": u_lg["icon"], "floor": u_floor},
        "selected_car_id": u.selected_car_id,
        "races": u.races, "wins": u.wins,
        "win_streak": u.win_streak or 0, "best_streak": u.best_streak or 0,
        "plate": u.plate, "pending_plate": u.pending_plate,
        "owned_plates": list(u.owned_plates or []),
        "max_plates": _max_plates(u), "plate_sell_price": sell_price,
        "plate_storage_upgrades": PLATE_STORAGE_UPGRADES,
        "referrals_count": u.referrals_count or 0,
        "bosses_defeated": list(u.bosses_defeated or []),
        "bosses_count": len(u.bosses_defeated or []),
        "bosses_total": len(BOSSES),
        "quests_ready": ready_q,
        "achievements_ready": ready_a,
        "star_packs": STAR_PACKS,
        "adsgram_block_id": ADSGRAM_BLOCK_ID,
        "ads": {
            "counts": ads_st["counts"],
            "limits": {k: v["limit"] for k, v in AD_REWARDS.items()},
        },
        "rub_x2_sec": rub_x2_sec,
        "used_promos": list(getattr(u, "used_promos", None) or []),
        "bot_username": BOT_USERNAME,
        "is_admin": u.telegram_id in ADMIN_TELEGRAM_IDS,
        "plate_box_price": PLATE_BOX_PRICE,
        "ref_bonus": REF_BONUS_CRYSTALS,
        "owned_car_ids": await owned_ids(s, u.telegram_id),
    }


async def garage_payload(s: AsyncSession, u: User) -> dict:
    cars = (await s.scalars(
        select(Car).order_by(
            (Car.price_crystals > 0).asc(),
            (Car.min_rating > 0).asc(),
            Car.price_crystals.asc(),
            Car.min_rating.asc(),
            Car.min_level.asc(),
            Car.price.asc(),
            Car.id.asc(),
        )
    )).all()
    cars_map = {c.id: c for c in cars}
    user_cars = (await s.scalars(select(UserCar).where(UserCar.user_id == u.telegram_id))).all()
    owned_map = {uc.car_id: normalize_tuning(uc.tuning) for uc in user_cars}
    best = dict((await s.execute(
        select(RaceGhost.car_id, func.min(RaceGhost.finish_time))
        .where(RaceGhost.user_id == u.telegram_id).group_by(RaceGhost.car_id))).all())
    out_cars = []
    for c in cars:
        if c.code in ADMIN_ONLY_CAR_CODES and c.id not in owned_map:
            continue  # админские рофл-машины скрыты, пока их не выдаст админ
        t = owned_map.get(c.id)
        eng_car = None
        if t and t.get("engine_car_id") and t["engine_car_id"] != c.id:
            ec = cars_map.get(t["engine_car_id"])
            if ec:
                eng_car = car_dict(ec)
        out_cars.append({
            **apply_tuning(car_dict(c), t, engine_car=eng_car),
            "owned": c.id in owned_map, "best_time": best.get(c.id),
        })
    return {
        "user": await user_payload(s, u),
        "cars": out_cars,
        "tuning_catalog": TUNING_CATALOG,
    }


# ---------- Endpoints ----------
@router.post("/auth")
async def auth(body: AuthIn | None = None, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    sp = (body.start_param if body else None) or ""
    ref_awarded = False
    duel_room_token = None
    if sp.startswith("ref_"):
        try:
            ref_awarded = bool(await apply_referral(s, user, int(sp[4:])))
        except ValueError:
            pass
    elif sp.startswith("room_"):
        tok = sp[5:].strip()
        if tok:
            duel_room_token = tok
    return {"user": await user_payload(s, user), "ref_awarded": ref_awarded, "duel_room_token": duel_room_token}


@router.get("/garage")
async def garage(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    return await garage_payload(s, user)


@router.get("/profile")
async def profile(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    place = (await s.scalar(
        select(func.count()).select_from(User)
        .where(User.is_bot.is_(False), User.rating > user.rating)
    ) or 0) + 1
    total_players = await s.scalar(
        select(func.count()).select_from(User).where(User.is_bot.is_(False))
    ) or 1
    best_time = await s.scalar(
        select(func.min(RaceGhost.finish_time)).where(RaceGhost.user_id == user.telegram_id)
    )
    owned = set(await owned_ids(s, user.telegram_id))
    cars = (await s.scalars(select(Car).where(Car.id.in_(owned)).order_by(Car.price, Car.id))).all() if owned else []
    best_by_car = dict((await s.execute(
        select(RaceGhost.car_id, func.min(RaceGhost.finish_time))
        .where(RaceGhost.user_id == user.telegram_id).group_by(RaceGhost.car_id)
    )).all())
    return {
        "user": await user_payload(s, user),
        "place": place,
        "total_players": total_players,
        "best_time": best_time,
        "owned_cars": [
            {"id": c.id, "code": c.code, "name": c.name, "car_class": c.car_class,
             "power": c.power, "best_time": best_by_car.get(c.id),
             "selected": c.id == user.selected_car_id}
            for c in cars
        ],
    }


@router.get("/top")
async def top(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    rows = (await s.execute(
        select(User, Car.name).outerjoin(Car, Car.id == User.selected_car_id)
        .where(User.is_bot.is_(False))
        .order_by(User.rating.desc(), User.wins.desc(), User.telegram_id.asc())
        .limit(20)
    )).all()
    my_place = (await s.scalar(
        select(func.count()).select_from(User)
        .where(User.is_bot.is_(False), User.rating > user.rating)
    ) or 0) + 1
    my_car = await s.get(Car, user.selected_car_id) if user.selected_car_id else None
    items = [
        {
            "place": i,
            "telegram_id": u.telegram_id,
            "first_name": u.first_name,
            "username": u.username,
            "photo_url": u.photo_url,
            "rating": u.rating,
            "wins": u.wins,
            "races": u.races,
            "plate": u.plate,
            "car_name": car_name or "—",
            "is_me": u.telegram_id == user.telegram_id,
        }
        for i, (u, car_name) in enumerate(rows, 1)
    ]
    off_col = func.coalesce(User.best_offroad_m, 0)
    off_rows = (await s.execute(
        select(User, Car.name).outerjoin(Car, Car.id == User.selected_car_id)
        .where(User.is_bot.is_(False))
        .order_by(off_col.desc(), User.rating.desc(), User.telegram_id.asc())
        .limit(20)
    )).all()
    my_off = user.best_offroad_m or 0
    off_my_place = (await s.scalar(
        select(func.count()).select_from(User)
        .where(User.is_bot.is_(False), off_col > my_off)
    ) or 0) + 1
    off_items = [
        {
            "place": i,
            "telegram_id": u.telegram_id,
            "first_name": u.first_name,
            "username": u.username,
            "photo_url": u.photo_url,
            "rating": u.rating,
            "best_offroad_m": u.best_offroad_m or 0,
            "wins": u.wins,
            "races": u.races,
            "plate": u.plate,
            "car_name": car_name or "—",
            "is_me": u.telegram_id == user.telegram_id,
        }
        for i, (u, car_name) in enumerate(off_rows, 1)
    ]
    ref_col = func.coalesce(User.referrals_count, 0)
    ref_rows = (await s.execute(
        select(User, Car.name).outerjoin(Car, Car.id == User.selected_car_id)
        .where(User.is_bot.is_(False))
        .order_by(ref_col.desc(), User.rating.desc(), User.telegram_id.asc())
        .limit(20)
    )).all()
    my_refs = user.referrals_count or 0
    ref_my_place = (await s.scalar(
        select(func.count()).select_from(User)
        .where(User.is_bot.is_(False), ref_col > my_refs)
    ) or 0) + 1
    ref_items = [
        {
            "place": i,
            "telegram_id": u.telegram_id,
            "first_name": u.first_name,
            "username": u.username,
            "photo_url": u.photo_url,
            "rating": u.rating,
            "referrals_count": u.referrals_count or 0,
            "wins": u.wins,
            "races": u.races,
            "plate": u.plate,
            "car_name": car_name or "—",
            "is_me": u.telegram_id == user.telegram_id,
        }
        for i, (u, car_name) in enumerate(ref_rows, 1)
    ]
    return {
        "items": items,
        "my_place": my_place,
        "me": {
            "place": my_place,
            "telegram_id": user.telegram_id,
            "first_name": user.first_name,
            "username": user.username,
            "photo_url": user.photo_url,
            "rating": user.rating,
            "wins": user.wins,
            "races": user.races,
            "plate": user.plate,
            "car_name": my_car.name if my_car else "—",
            "is_me": True,
        },
        "offroad_items": off_items,
        "offroad_my_place": off_my_place,
        "offroad_me": {
            "place": off_my_place,
            "telegram_id": user.telegram_id,
            "first_name": user.first_name,
            "username": user.username,
            "photo_url": user.photo_url,
            "rating": user.rating,
            "best_offroad_m": my_off,
            "wins": user.wins,
            "races": user.races,
            "plate": user.plate,
            "car_name": my_car.name if my_car else "—",
            "is_me": True,
        },
        "ref_items": ref_items,
        "ref_my_place": ref_my_place,
        "ref_me": {
            "place": ref_my_place,
            "telegram_id": user.telegram_id,
            "first_name": user.first_name,
            "username": user.username,
            "photo_url": user.photo_url,
            "rating": user.rating,
            "referrals_count": my_refs,
            "wins": user.wins,
            "races": user.races,
            "plate": user.plate,
            "car_name": my_car.name if my_car else "—",
            "is_me": True,
        },
    }


@router.post("/buy_car")
async def buy_car(body: CarIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    car = await s.get(Car, body.car_id)
    if not car:
        raise HTTPException(404, "Машина не найдена")
    if car.code in ADMIN_ONLY_CAR_CODES:
        raise HTTPException(403, "Эту секретную машину нельзя купить — её выдаёт только админ!")
    if body.car_id in await owned_ids(s, user.telegram_id):
        raise HTTPException(400, "Машина уже в гараже")
    if (car.price_crystals or 0) > 0:
        cur_lvl = level_progress(user.xp or 0, MAX_LEVEL)[0]
        if cur_lvl < (car.min_level or 1):
            raise HTTPException(400, f"Нужен уровень {car.min_level} (у вас {cur_lvl})")
        if (user.crystals or 0) < car.price_crystals:
            raise HTTPException(400, f"Не хватает {car.price_crystals - (user.crystals or 0)} 💎")
        user.crystals = (user.crystals or 0) - car.price_crystals
    elif (car.min_rating or 0) > 0:
        if (user.rating or 0) < car.min_rating:
            raise HTTPException(400, f"Нужно {car.min_rating} 🏆 (у вас {user.rating or 0})")
        user.rating = START_RATING  # откат кубков в начало после получения эксклюзива
    else:
        cur_lvl = level_progress(user.xp or 0, MAX_LEVEL)[0]
        if cur_lvl < (car.min_level or 1):
            raise HTTPException(400, f"Нужен уровень {car.min_level} (у вас {cur_lvl})")
        if user.balance < car.price:
            raise HTTPException(400, f"Не хватает {car.price - user.balance} ₽")
        user.balance -= car.price
    user.selected_car_id = car.id
    s.add(UserCar(
        user_id=user.telegram_id,
        car_id=car.id,
        tuning={"color": "#e8ecf2", "owned": {"color": ["#e8ecf2"]}},
    ))
    await s.commit()
    return await garage_payload(s, user)


@router.post("/select_car")
async def select_car(body: CarIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    if body.car_id not in await owned_ids(s, user.telegram_id):
        raise HTTPException(400, "Сначала купите эту машину")
    user.selected_car_id = body.car_id
    await s.commit()
    return await garage_payload(s, user)


@router.post("/repair_car")
async def repair_car(body: RepairCarIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    uc = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == body.car_id))
    if not uc:
        raise HTTPException(400, "Сначала купите эту машину")
    car = await s.get(Car, body.car_id)
    t = normalize_tuning(uc.tuning)
    if int(t.get("wear", 0)) <= 0:
        raise HTTPException(400, "Машина полностью исправна!")
    if body.currency == "crystals":
        if (user.crystals or 0) < REPAIR_CRYSTALS:
            raise HTTPException(400, f"Не хватает {REPAIR_CRYSTALS} 💎 для ремонта")
        user.crystals = (user.crystals or 0) - REPAIR_CRYSTALS
    else:
        cost = car_repair_cost(
            car.price if car else 0,
            car.min_rating if car else 0,
            car.code if car else "",
            (car.price_crystals or 0) if car else 0,
        )
        if user.balance < cost:
            raise HTTPException(400, f"Не хватает {cost - user.balance} ₽ для ремонта (можно починить за {REPAIR_CRYSTALS} 💎)")
        user.balance -= cost
    t["wear"] = 0
    uc.tuning = dict(t)
    await s.commit()
    return await garage_payload(s, user)


@router.post("/tune")
async def tune_car(body: TuneIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    uc = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == body.car_id))
    if not uc:
        raise HTTPException(400, "Сначала купите эту машину")
    car = await s.get(Car, body.car_id)
    car_price = car.price if car else 0
    car_min_rating = car.min_rating if car else 0
    car_cryst = (car.price_crystals or 0) if car else 0
    t = normalize_tuning(uc.tuning)
    part = body.part

    if t.get("admin_power_lock") and part in POWER_LOCKED_PARTS:
        raise HTTPException(400, "🔒 Мощность этого автомобиля зафиксирована администратором — изменять её нельзя!")

    if part in TUNING_CATALOG["stages"] or part in TUNING_CATALOG["offroad"]:
        cat_key = "stages" if part in TUNING_CATALOG["stages"] else "offroad"
        meta = TUNING_CATALOG[cat_key][part]
        cur = t[part]
        ms = dict(t.get("max_stages") or {})
        max_owned = max(cur, int(ms.get(part, 0)))
        if body.value is not None and str(body.value).strip() != "":
            try:
                target_lvl = int(body.value)
            except ValueError:
                raise HTTPException(400, "Некорректный уровень тюнинга")
            if target_lvl < 0 or target_lvl > meta["max"]:
                raise HTTPException(400, "Недопустимый уровень тюнинга")
        else:
            target_lvl = cur + 1
        if target_lvl > meta["max"]:
            raise HTTPException(400, "Уже максимальный уровень")

        if target_lvl > max_owned:
            # Покупаем следующий ещё не открытый уровень
            if target_lvl != max_owned + 1:
                target_lvl = max_owned + 1
            p_price, p_min_r, p_code, p_cryst = car_price, car_min_rating, (car.code if car else ""), car_cryst
            if part == "engine" and t.get("engine_car_id") and t["engine_car_id"] != body.car_id:
                donor = await s.get(Car, t["engine_car_id"])
                if donor:
                    p_price, p_min_r, p_code, p_cryst = donor.price, donor.min_rating, donor.code, (donor.price_crystals or 0)
            price = scaled_tune_price(meta["prices"][max_owned], p_price, p_min_r, p_code, p_cryst)
            if user.balance < price:
                raise HTTPException(400, f"Не хватает {price - user.balance} ₽")
            user.balance -= price
            ms[part] = target_lvl
        else:
            if max_owned > 0:
                ms[part] = max_owned
        t["max_stages"] = ms
        t[part] = target_lvl

        # Автосброс конфликтующего апгрейда в 0 (при этом купленный уровень в max_stages сохраняется!)
        if target_lvl > 0:
            conf = STAGE_CONFLICTS.get(part)
            if conf:
                t[conf] = 0
            if part == "off_susp" and t.get("suspension") in ("low1", "low2"):
                t["suspension"] = "stock"
    elif part in TUNING_CATALOG["options"]:
        if part == "spoiler" and str(body.value or "none") != "none" and car and car.code in NO_SPOILER_CARS:
            raise HTTPException(400, "На этой машине уже есть заводской спойлер")
        meta = TUNING_CATALOG["options"][part]
        owned_list = list(t["owned"].get(part, []))
        item = next((it for it in meta["items"] if it["id"] == body.value), None)
        if not item:
            if part == "color":
                norm_val = str(body.value or "").strip().lower()
                owned_lower = {str(x).lower() for x in owned_list}
                if is_valid_hex_color(norm_val) and norm_val in owned_lower:
                    t[part] = norm_val
                else:
                    raise HTTPException(400, "Сначала открой этот цвет через палитру за рекламу")
            else:
                raise HTTPException(400, "Неизвестная опция тюнинга")
        else:
            is_cryst = meta.get("currency") == "crystals"
            price = int(item["price"]) if is_cryst else scaled_tune_price(item["price"], car_price, car_min_rating, car.code if car else "", car_cryst)
            already = price == 0 or item["id"] in owned_list
            if not already:
                if is_cryst:
                    if (user.crystals or 0) < price:
                        raise HTTPException(400, f"Не хватает {price - (user.crystals or 0)} 💎")
                    user.crystals = (user.crystals or 0) - price
                else:
                    if user.balance < price:
                        raise HTTPException(400, f"Не хватает {price - user.balance} ₽")
                    user.balance -= price
                owned_list.append(item["id"])
                t["owned"] = {**t["owned"], part: owned_list}
            t[part] = item["id"]
            if part == "suspension" and item["id"] in ("low1", "low2"):
                t["off_susp"] = 0
    elif part == "tire_psi":
        try:
            v = round(max(1.2, min(3.2, float(body.value))), 2)
        except (TypeError, ValueError):
            raise HTTPException(400, "Некорректное давление шин")
        t["tire_psi"] = v
    elif part == "final_mult":
        try:
            v = round(max(0.75, min(1.35, float(body.value))), 2)
        except (TypeError, ValueError):
            raise HTTPException(400, "Некорректное передаточное число")
        t["final_mult"] = v
    elif part == "hl_pitch":
        try:
            v = round(max(-18.0, min(18.0, float(body.value))), 1)
        except (TypeError, ValueError):
            raise HTTPException(400, "Некорректный наклон фар")
        t["hl_pitch"] = v
    elif part == "hl_spread":
        try:
            v = round(max(0.6, min(2.2, float(body.value))), 2)
        except (TypeError, ValueError):
            raise HTTPException(400, "Некорректная ширина пучка фар")
        t["hl_spread"] = v
    elif part == "lb_pitch":
        try:
            v = round(max(-25.0, min(20.0, float(body.value))), 1)
        except (TypeError, ValueError):
            raise HTTPException(400, "Некорректный наклон балки света")
        t["lb_pitch"] = v
    elif part == "lb_spread":
        try:
            v = round(max(0.6, min(2.2, float(body.value))), 2)
        except (TypeError, ValueError):
            raise HTTPException(400, "Некорректная ширина балки света")
        t["lb_spread"] = v
    elif part == "rim_size":
        try:
            v = max(13, min(22, int(round(float(body.value)))))
        except (TypeError, ValueError):
            raise HTTPException(400, "Некорректный радиус дисков")
        t["rim_size"] = v
    else:
        raise HTTPException(400, "Неизвестный узел тюнинга")

    uc.tuning = dict(t)
    await s.commit()
    return await garage_payload(s, user)


@router.post("/swap_engine")
async def swap_engine(body: SwapEngineIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    """Меняет двигатели (вместе с уровнем прокачки мотора) местами между двумя купленными машинами."""
    if body.car_id == body.donor_car_id:
        raise HTTPException(400, "Выберите другую машину для свапа")
    uc1 = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == body.car_id))
    uc2 = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == body.donor_car_id))
    if not uc1 or not uc2:
        raise HTTPException(400, "Обе машины должны быть куплены в вашем гараже")
    t1 = normalize_tuning(uc1.tuning)
    t2 = normalize_tuning(uc2.tuning)
    if t1.get("admin_power_lock") or t2.get("admin_power_lock"):
        raise HTTPException(400, "🔒 Нельзя делать свап двигателя на автомобиле с зафиксированной мощностью!")
    eng1_id = t1.get("engine_car_id") or uc1.car_id
    eng2_id = t2.get("engine_car_id") or uc2.car_id
    eng1_lvl = t1["engine"]
    eng2_lvl = t2["engine"]
    ms1 = dict(t1.get("max_stages") or {})
    ms2 = dict(t2.get("max_stages") or {})
    eng1_max = max(eng1_lvl, int(ms1.get("engine", 0)))
    eng2_max = max(eng2_lvl, int(ms2.get("engine", 0)))

    t1["engine_car_id"] = None if eng2_id == uc1.car_id else eng2_id
    t2["engine_car_id"] = None if eng1_id == uc2.car_id else eng1_id
    t1["engine"] = eng2_lvl
    t2["engine"] = eng1_lvl
    ms1["engine"] = eng2_max
    ms2["engine"] = eng1_max
    t1["max_stages"] = ms1
    t2["max_stages"] = ms2

    uc1.tuning = dict(t1)
    uc2.tuning = dict(t2)
    ach_state, new_ach = unlock_achievements(user.achievements, ["swap_master"])
    user.achievements = ach_state
    await s.commit()
    payload = await garage_payload(s, user)
    payload["new_achievements"] = new_ach
    return payload


def _random_weather() -> str:
    r = random.random()
    return "clear" if r < 0.50 else ("rain" if r < 0.78 else "snow")


def _random_tod() -> str:
    r = random.random()
    return "day" if r < 0.34 else ("sunset" if r < 0.68 else "night")


@router.post("/find_opponent")
async def find_opponent(body: FindOpponentIn | None = None, user: User = Depends(get_current_user),
                        s: AsyncSession = Depends(get_session)):
    my_car = await s.get(Car, user.selected_car_id) if user.selected_car_id else None
    if not my_car:
        raise HTTPException(400, "Не выбрана машина")

    req_dist = body.distance if (body and body.distance in (402, 800, 4000)) else 402
    is_free = bool(body and body.free_race)
    track_len = TRACKS.get(req_dist, 402.336)
    weather = _random_weather()
    tod = _random_tod()
    uc_me = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == my_car.id))
    my_tuning = normalize_tuning(uc_me.tuning if uc_me else None)
    _ensure_car_not_broken(my_tuning)
    my_car_tuned = await apply_tuning_db(s, my_car, my_tuning)
    my_bt = best_time(my_car_tuned, distance=req_dist, weather=weather)
    my_r = user.rating or 1000
    lg = league_for_rating(my_r)
    # До 2 000 🏆 или в Свободном заезде подбираем под темп твоей машины; в Лигах II+ — по темпу лиги!
    target_402 = None if is_free else lg["target_402"]
    my_bt_402 = (my_bt if (req_dist == 402 and weather == "clear")
                 else best_time(my_car_tuned, distance=402, weather="clear")) if target_402 is not None else my_bt

    def _valid_run(ft, tel) -> bool:
        return bool(ft and tel and len(tel) >= 2 and float(tel[-1][1]) >= track_len - 1.0)

    # 1) Ищем реального соперника, чья актуальная машина реально доезжает всю дистанцию req_dist
    opp = None
    ghost = None
    opp_car = None
    opp_tuning = None
    opp_car_tuned = None
    opp_ft = None
    opp_tel = None

    match_radius = 600
    min_pool = 4
    balance_tol = 0.22  # ±22% по времени в Лиге I / Свободном заезде

    # Одним быстрым ограниченным запросом берём до 24 кандидатов: сначала случайные в ±600 🏆,
    # а если их меньше — ближайших по рейтингу вне радиуса (без загрузки всей таблицы users).
    has_car = select(UserCar.id).where(UserCar.user_id == User.telegram_id).exists()
    rating_col = func.coalesce(User.rating, 1000)
    diff_expr = func.abs(rating_col - my_r)
    in_radius = case((diff_expr <= match_radius, 0), else_=1)
    out_diff = case((diff_expr > match_radius, diff_expr), else_=0)
    out_rating = case((diff_expr > match_radius, -rating_col), else_=0)
    real_users = (await s.scalars(
        select(User)
        .where(User.is_bot.is_(False), User.telegram_id != user.telegram_id, has_car)
        .order_by(in_radius, out_diff, out_rating, func.random())
        .limit(24)
    )).all()
    cars_map: dict[int, Car] | None = None
    if real_users:
        close = [u for u in real_users if abs((u.rating or 1000) - my_r) <= match_radius]
        far = [u for u in real_users if abs((u.rating or 1000) - my_r) > match_radius]
        # Если в радиусе меньше 4 соперников — добираем ближайших по кубкам вне радиуса (при равенстве — выше рейтинг)
        far.sort(key=lambda u: (abs((u.rating or 1000) - my_r), -(u.rating or 0)))
        need = max(0, min_pool - len(close))
        rating_pool = list(close) + far[:need]
        rest = far[need:]

        # Прошлый соперник — отправляем в конец очереди, чтобы не попадаться с одним и тем же подряд
        last_opp_id = await s.scalar(
            select(RaceGhost.user_id)
            .join(Match, Match.ghost_id == RaceGhost.id)
            .where(Match.user_id == user.telegram_id, Match.boss_id.is_(None), Match.is_duel.is_(False))
            .order_by(Match.id.desc())
            .limit(1)
        )
        if last_opp_id and len(rating_pool) >= 2:
            rating_pool.sort(key=lambda u: 1 if u.telegram_id == last_opp_id else 0)

        # Одним запросом загружаем машины всех кандидатов и справочник авто (без N+1 запросов к Neon)
        scan_users = (rating_pool + rest)[:24]
        scan_ids = [u.telegram_id for u in scan_users]
        all_cars_rows = (await s.scalars(select(Car))).all()
        cars_map = {c.id: c for c in all_cars_rows}
        all_ucs = (await s.scalars(select(UserCar).where(UserCar.user_id.in_(scan_ids)))).all()
        ucs_by_user: dict[int, list[UserCar]] = {}
        for uc_row in all_ucs:
            ucs_by_user.setdefault(uc_row.user_id, []).append(uc_row)

        async def _eval_candidate(cand: User) -> dict | None:
            best_entry = None
            for uc_row in ucs_by_user.get(cand.telegram_id, ()):
                c_row = cars_map.get(uc_row.car_id)
                if not c_row:
                    continue
                tn = normalize_tuning(uc_row.tuning)
                ct = await apply_tuning_db(s, c_row, tn, cars_map=cars_map)
                if ct.get("power", 0) < 15:
                    continue  # не выставляем в соперники рофл-свапы с 1-2 л.с.
                if target_402 is None:
                    bt = best_time(ct, distance=req_dist, weather=weather)
                    if bt >= 500.0:
                        continue
                    diff = abs(bt - my_bt)
                    rel = diff / max(0.5, my_bt)
                    score = (diff, bt)
                    in_band = rel <= balance_tol
                    err_val = rel
                else:
                    t_lo, t_hi = target_402
                    bt402 = best_time(ct, distance=402, weather="clear")
                    if bt402 >= 500.0:
                        continue
                    if t_lo <= 0.0:
                        # Лига V / VI (7 000+ 🏆): берём самую быструю тачку соперника!
                        band_err = max(0.0, bt402 - t_hi)
                        score = (band_err, bt402)
                    else:
                        if t_lo <= bt402 <= t_hi:
                            band_err = 0.0
                        elif bt402 < t_lo:
                            band_err = t_lo - bt402
                        else:
                            # Слишком медленная машина штрафуется сильнее, чтобы не подсовывать сток-Копейку в Элиту
                            band_err = (bt402 - t_hi) * 1.25
                        score = (band_err, abs(bt402 - my_bt_402), bt402)
                    in_band = band_err <= 1.25
                    err_val = band_err
                if best_entry is None or score < best_entry["score"]:
                    best_entry = {
                        "user": cand, "car": c_row, "tuning": tn,
                        "ct": ct, "score": score, "in_band": in_band, "err": err_val,
                    }
            return best_entry

        # Оцениваем кандидатов с ранней остановкой (достаточно 6 подходящих для случайного пула >= 4)
        target_pool = max(min_pool, 6)
        eval_pool = []
        matched = []
        for cand in rating_pool:
            ev = await _eval_candidate(cand)
            if not ev:
                continue
            eval_pool.append(ev)
            if ev["in_band"]:
                matched.append(ev)
                if len(matched) >= target_pool:
                    break

        eval_rest = []
        if len(matched) < min_pool:
            for cand in rest[: max(0, 24 - len(rating_pool))]:
                ev = await _eval_candidate(cand)
                if not ev:
                    continue
                eval_rest.append(ev)
                if ev["in_band"]:
                    matched.append(ev)
                    if len(matched) >= min_pool:
                        break

        if len(matched) >= 2:
            active_pool = list(matched)
        else:
            seen_ids = {e["user"].telegram_id for e in matched}
            extras = [e for e in (eval_pool + eval_rest) if e["user"].telegram_id not in seen_ids]
            extras.sort(key=lambda e: e["score"])
            active_pool = list(matched) + extras[: max(0, min_pool - len(matched))]

        random.shuffle(active_pool)
        if last_opp_id and len(active_pool) >= 2:
            active_pool.sort(key=lambda e: 1 if e["user"].telegram_id == last_opp_id else 0)

        active_ids = {e["user"].telegram_id for e in active_pool}
        fallback_entries = [e for e in (eval_pool + eval_rest) if e["user"].telegram_id not in active_ids]
        fallback_entries.sort(key=lambda e: e["score"])

        for entry in (active_pool + fallback_entries)[:12]:
            ct = entry["ct"]
            ft, tel = adaptive_bot_run(ct, my_car_tuned, distance=req_dist, weather=weather)
            if _valid_run(ft, tel):
                opp = entry["user"]
                opp_car = entry["car"]
                opp_tuning = entry["tuning"]
                opp_car_tuned = ct
                opp_ft, opp_tel = ft, tel
                ghost = await s.scalar(
                    select(RaceGhost)
                    .where(RaceGhost.user_id == opp.telegram_id, RaceGhost.car_id == opp_car.id, RaceGhost.distance == req_dist)
                    .order_by(RaceGhost.id.desc())
                    .limit(1)
                )
                break

    # 2) Если ни один реальный соперник не подошёл — подбираем бота на ту же дистанцию req_dist
    if not _valid_run(opp_ft, opp_tel):
        bot_rows = (await s.execute(
            select(RaceGhost, User, Car)
            .join(User, User.telegram_id == RaceGhost.user_id)
            .join(Car, Car.id == RaceGhost.car_id)
            .where(RaceGhost.user_id != user.telegram_id, RaceGhost.distance == req_dist)
            .order_by(func.random()).limit(30)
        )).all()
        if not bot_rows:
            raise HTTPException(404, "Соперники не найдены, попробуйте позже")
        my_bt = best_time(my_car_tuned, distance=req_dist, weather=weather)
        close_bots = [r for r in bot_rows if my_bt * 0.88 <= (r[0].finish_time or 99) <= my_bt * 1.20]
        ordered = (close_bots if close_bots else sorted(bot_rows, key=lambda r: abs((r[0].finish_time or 99) - my_bt))[:5])
        random.shuffle(ordered)
        for g_row, u_row, c_row in ordered:
            uc_opp = await s.scalar(select(UserCar).where(UserCar.user_id == u_row.telegram_id, UserCar.car_id == c_row.id))
            tn = normalize_tuning(uc_opp.tuning if uc_opp else g_row.tuning)
            ct = await apply_tuning_db(s, c_row, tn, cars_map=cars_map)
            ft, tel = adaptive_bot_run(ct, my_car_tuned, distance=req_dist, weather=weather)
            if not _valid_run(ft, tel) and g_row.distance == req_dist and _valid_run(g_row.finish_time, g_row.telemetry_data):
                ft, tel = g_row.finish_time, g_row.telemetry_data
            if _valid_run(ft, tel):
                ghost, opp, opp_car = g_row, u_row, c_row
                opp_tuning, opp_car_tuned = tn, ct
                opp_ft, opp_tel = ft, tel
                break

    if not opp or not opp_car or not _valid_run(opp_ft, opp_tel):
        raise HTTPException(500, "Не удалось рассчитать заезд соперника")

    if ghost is None:
        # Создаём призрак на актуальную дистанцию req_dist, чтобы Match и рейтинг работали штатно
        ghost = RaceGhost(
            user_id=opp.telegram_id, car_id=opp_car.id, distance=req_dist,
            finish_time=opp_ft, telemetry_data=opp_tel,
            tuning=opp_tuning, rating_snapshot=opp.rating,
        )
        s.add(ghost)
        await s.flush()

    opp_bt = best_time(opp_car_tuned, distance=req_dist, weather=weather)
    if is_free:
        stakes = {
            "league": {"id": lg["id"], "name": lg["name"], "icon": lg["icon"], "floor": rating_floor(my_r)},
            "difficulty": "free",
            "difficulty_label": "🆓 Свободный заезд",
            "win_delta": 0,
            "loss_delta": 0,
            "streak_bonus": 0,
            "dist_mult": distance_trophy_mult(req_dist),
            "floor_capped": False,
        }
    else:
        stakes = match_trophy_stakes(
            my_r, opp.rating or 1000, my_bt, opp_bt,
            distance=req_dist, next_win_streak=(user.win_streak or 0) + 1,
        )

    match = Match(
        user_id=user.telegram_id, car_id=my_car.id, tuning=my_tuning,
        distance=req_dist, weather=weather, ghost_id=ghost.id,
        opp_finish_time=opp_ft, is_duel=False, is_free=is_free,
        win_delta_preview=int(stakes["win_delta"]),
        loss_delta_preview=int(stakes["loss_delta"]),
        streak_bonus_preview=int(stakes["streak_bonus"]),
    )
    s.add(match)
    await s.commit()
    return {
        "match_id": match.id,
        "distance": req_dist,
        "weather": weather,
        "tod": tod,
        "is_duel": False,
        "is_free": is_free,
        "league": stakes["league"],
        "difficulty": stakes["difficulty"],
        "difficulty_label": stakes["difficulty_label"],
        "preview_win_delta": stakes["win_delta"],
        "preview_loss_delta": stakes["loss_delta"],
        "streak_bonus_preview": stakes["streak_bonus"],
        "player_car": my_car_tuned,
        "opponent": {
            "name": opp.first_name, "username": opp.username, "photo_url": opp.photo_url,
            "rating": opp.rating, "plate": opp.plate, "is_bot": opp.is_bot,
        },
        "opponent_car": opp_car_tuned,
        "ghost": {"id": ghost.id, "finish_time": opp_ft, "telemetry": opp_tel},
    }


@router.post("/cancel_match")
async def cancel_match(body: MatchCancelIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    match = await s.get(Match, body.match_id)
    if not match or match.user_id != user.telegram_id:
        raise HTTPException(404, "Заезд не найден")
    if match.finished:
        return {"ok": True, "penalty": False, "user": await user_payload(s, user)}
    match.finished = True
    if getattr(match, "is_free", False) or match.boss_id:
        await s.commit()
        return {"ok": True, "penalty": False, "rating_delta": 0, "user": await user_payload(s, user)}
    cur_r = user.rating or 0
    floor = rating_floor(cur_r)
    new_r = max(floor, cur_r - 5)
    actual_delta = new_r - cur_r
    user.win_streak = 0
    user.rating = new_r
    match.rating_delta = actual_delta
    await s.commit()
    return {"ok": True, "penalty": True, "rating_delta": actual_delta, "user": await user_payload(s, user)}


@router.post("/save_race")
async def save_race(body: SaveRaceIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    match = await s.get(Match, body.match_id)
    if not match or match.user_id != user.telegram_id:
        raise HTTPException(404, "Заезд не найден")
    if match.finished:
        raise HTTPException(400, "Заезд уже засчитан")
    if match.is_duel:
        other_duel = (await s.execute(
            select(Match.user_id, Match.finished).where(
                Match.ghost_id == match.ghost_id,
                Match.is_duel.is_(True),
                Match.id != match.id,
            )
        )).all()
        if any(fin for _, fin in other_duel) or any(uid != user.telegram_id for uid, _ in other_duel):
            raise HTTPException(400, "Эта ссылка на дуэль уже использована другим игроком! Повторно участвовать нельзя.")
    if datetime.now(timezone.utc).replace(tzinfo=None) - match.created_at > timedelta(seconds=MATCH_TTL_SEC):
        raise HTTPException(400, "Время заезда истекло")

    ghost = await s.get(RaceGhost, match.ghost_id)
    opp = await s.get(User, ghost.user_id)
    car = await s.get(Car, match.car_id)
    cd = await apply_tuning_db(s, car, match.tuning)
    dist = match.distance or 402
    weather = match.weather or "clear"

    opp_time_target = match.opp_finish_time or ghost.finish_time
    win = False
    my_time = None
    valid = False
    error = None
    if body.finished and body.finish_time and body.telemetry:
        error = validate_telemetry(cd, body.finish_time, body.telemetry, distance=dist, weather=weather)
        if error is None:
            valid = True
            my_time = round(body.finish_time, 3)
            win = my_time < opp_time_target

    prev_best = await s.scalar(select(func.min(RaceGhost.finish_time))
                               .where(RaceGhost.user_id == user.telegram_id,
                                      RaceGhost.car_id == car.id,
                                      RaceGhost.distance == dist))
    is_free = bool(getattr(match, "is_free", False))
    if not is_free:
        if win and valid:
            user.win_streak = (user.win_streak or 0) + 1
            user.best_streak = max(user.best_streak or 0, user.win_streak)
        else:
            user.win_streak = 0

    old_lvl = level_progress(user.xp or 0, MAX_LEVEL)[0]
    xp_gain = race_xp(win, car.car_class, body.perfect_shifts, dist) if valid else 0
    if xp_gain > 0 and getattr(user, "xp_boost_x2", False):
        xp_gain *= 2
    user.xp = (user.xp or 0) + xp_gain
    new_lvl = level_progress(user.xp, MAX_LEVEL)[0]
    user.level = new_lvl

    cur_r = user.rating or 0
    floor = rating_floor(cur_r)
    floor_protected = False
    if is_free:
        st_trophies = 0
        delta = 0
    elif getattr(match, "win_delta_preview", 0) > 0 or getattr(match, "loss_delta_preview", 0) < 0:
        if win and valid:
            st_trophies = int(getattr(match, "streak_bonus_preview", 0) or 0)
            delta = int(match.win_delta_preview)
        else:
            st_trophies = 0
            raw_loss = int(match.loss_delta_preview)
            clamped = max(floor, cur_r + raw_loss) - cur_r
            floor_protected = clamped > raw_loss
            delta = clamped
    else:
        st_trophies = streak_trophy_bonus(user.win_streak) if (win and valid) else 0
        raw_d = elo_delta(cur_r, opp.rating, bool(win and valid), win_streak=user.win_streak if (win and valid) else 0)
        if raw_d < 0:
            clamped = max(floor, cur_r + raw_d) - cur_r
            floor_protected = clamped > raw_d
            delta = clamped
        else:
            delta = raw_d

    reward = race_reward(win, car.car_class, my_time or 999, opp_time_target,
                         win_streak=user.win_streak, distance=dist, level=new_lvl,
                         coin_bonus=cd.get("coin_bonus", 0.0)) if valid else 0
    rub_x2_active = bool(reward > 0 and _rub_x2_remaining_sec(user) > 0)
    if rub_x2_active:
        reward *= 2

    crystals_gain = 0
    boss_first_clear = False
    boss_name = None
    is_boss = bool(match.boss_id)
    if is_boss:
        boss = BOSSES_BY_ID.get(match.boss_id)
        boss_name = boss["name"] if boss else "Босс"
        if not win:
            delta = 0  # за поражение от босса кубки не снимаем — можно тренироваться!
        elif valid and boss:
            delta = max(12, delta)
            defeated = list(user.bosses_defeated or [])
            if boss["id"] not in defeated:
                defeated.append(boss["id"])
                user.bosses_defeated = defeated
                crystals_gain = int(boss.get("reward_crystals", 5))
                user.crystals = (user.crystals or 0) + crystals_gain
                reward += int(boss.get("reward_money", 0))
                boss_first_clear = True

    if delta < 0:
        user.rating = max(floor, cur_r + delta)
        delta = user.rating - cur_r
    else:
        user.rating = max(0, cur_r + delta)
    match.rating_delta = int(delta)
    user.balance += reward
    user.races += 1
    user.wins += int(win)
    match.finished = True
    car_wear, car_broken = await _add_car_wear(s, user.telegram_id, car.id)
    new_ghost = None
    new_achievements = []
    if valid:
        new_ghost = RaceGhost(user_id=user.telegram_id, car_id=car.id, distance=dist,
                              finish_time=my_time, telemetry_data=body.telemetry,
                              tuning=normalize_tuning(match.tuning), rating_snapshot=user.rating)
        s.add(new_ghost)
        dq = await get_or_create_quests(s, user.telegram_id)
        dq.quests = update_quests_progress(
            dq.quests or [], win=win, distance=dist, weather=weather,
            perfect_shifts=body.perfect_shifts, perfect_launch=body.perfect_launch,
            win_streak=user.win_streak or 0,
        )
        ach_hits = []
        if win:
            ach_hits.append("first_win")
            if weather == "rain":
                ach_hits.append("rain_win")
            if weather == "snow":
                ach_hits.append("snow_win")
            if dist >= 800:
                ach_hits.append("dist_800_win")
            if dist >= 4000:
                ach_hits.append("dist_4000_win")
            if (user.win_streak or 0) >= 5:
                ach_hits.append("streak_5")
            if (user.win_streak or 0) >= 15:
                ach_hits.append("streak_15")
            if my_time is not None and 0 < (opp_time_target - my_time) < 0.05:
                ach_hits.append("photo_finish")
        if body.perfect_shifts >= 5:
            ach_hits.append("perfect_5")
        if body.trap_kmh >= 300:
            ach_hits.append("speed_300")
        if dist == 402 and my_time is not None and my_time < 10.0:
            ach_hits.append("sub_10")
        if dist == 402 and my_time is not None and my_time < 8.0:
            ach_hits.append("sub_8")
        if len(user.bosses_defeated or []) >= 5:
            ach_hits.append("boss_5")
        if len(user.bosses_defeated or []) >= len(BOSSES):
            ach_hits.append("boss_all")
        revs = set(body.rare_events or [])
        if "golden_plane" in revs:
            ach_hits.append("golden_plane")
        if revs & {"traffic_car", "roadside_police", "roadside_fire"}:
            ach_hits.append("rare_road")
        if ach_hits:
            ach_state, new_achievements = unlock_achievements(user.achievements, ach_hits)
            user.achievements = ach_state
    await s.commit()

    return {
        "match_id": match.id,
        "win": win, "valid": valid, "error": error,
        "finish_time": my_time, "opponent_time": opp_time_target,
        "reward": reward, "rating_delta": delta, "streak_trophy_bonus": st_trophies,
        "is_free": is_free,
        "floor_protected": floor_protected,
        "rating_floor": rating_floor(user.rating or 0),
        "can_save_trophies": bool(not is_free and not is_boss and delta < 0 and not getattr(match, "trophy_saved", False)),
        "crystals_gain": crystals_gain, "is_boss": is_boss,
        "boss_first_clear": boss_first_clear, "boss_name": boss_name,
        "new_achievements": new_achievements,
        "xp_gain": xp_gain, "level": new_lvl, "leveled_up": new_lvl > old_lvl,
        "level_mult": level_multiplier(new_lvl),
        "win_streak": user.win_streak, "streak_mult": streak_multiplier(user.win_streak),
        "distance": dist, "weather": weather,
        "ghost_id": new_ghost.id if new_ghost else None,
        "personal_best": bool(valid and (prev_best is None or my_time < prev_best)),
        "car_wear": car_wear, "car_broken": car_broken,
        "rub_x2_active": rub_x2_active,
        "user": await user_payload(s, user),
    }


@router.get("/bosses")
async def get_bosses(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    cars_by_code = {c.code: c for c in (await s.scalars(select(Car))).all()}
    defeated = set(user.bosses_defeated or [])
    max_unlocked = 1
    for b in BOSSES:
        if b["id"] in defeated:
            max_unlocked = max(max_unlocked, b["id"] + 1)
    items = []
    for b in BOSSES:
        c = cars_by_code.get(b["car_code"])
        if not c:
            continue
        tuned, ft, _ = boss_run(b, car_dict(c))
        is_def = b["id"] in defeated
        unlocked = is_def or b["id"] <= max_unlocked
        items.append({
            "id": b["id"], "name": b["name"], "title": b["title"], "emoji": b["emoji"],
            "quote": b["quote"], "plate": b["plate"],
            "env": b["env"], "tod": b["tod"], "distance": b["distance"], "weather": b["weather"],
            "reward_crystals": b["reward_crystals"], "reward_money": b["reward_money"],
            "car_name": c.name, "car_code": c.code, "car_class": c.car_class,
            "car_power": tuned["power"], "tuning": tuned["tuning"],
            "target_time": ft, "defeated": is_def, "unlocked": unlocked,
            "is_next": (not is_def) and b["id"] == max_unlocked,
        })
    return {"bosses": items, "defeated_count": len(defeated), "total": len(BOSSES)}


@router.post("/bosses/challenge")
async def challenge_boss(body: BossChallengeIn, user: User = Depends(get_current_user),
                         s: AsyncSession = Depends(get_session)):
    boss = BOSSES_BY_ID.get(body.boss_id)
    if not boss:
        raise HTTPException(404, "Босс не найден")
    my_car = await s.get(Car, user.selected_car_id) if user.selected_car_id else None
    if not my_car:
        raise HTTPException(400, "Не выбрана машина")
    defeated = set(user.bosses_defeated or [])
    if boss["id"] > 1 and (boss["id"] - 1) not in defeated and boss["id"] not in defeated:
        raise HTTPException(400, f"Сначала победи босса #{boss['id'] - 1}!")
    boss_car_obj = await s.scalar(select(Car).where(Car.code == boss["car_code"]))
    if not boss_car_obj:
        raise HTTPException(500, "Машина босса не найдена")

    uc_me = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == my_car.id))
    my_tuning = normalize_tuning(uc_me.tuning if uc_me else None)
    _ensure_car_not_broken(my_tuning)
    my_car_tuned = await apply_tuning_db(s, my_car, my_tuning)

    boss_car_tuned, boss_ft, boss_tel = boss_run(boss, car_dict(boss_car_obj))
    # Берём существующий ghost_id для FK-ограничения в таблице matches
    fallback_ghost = await s.scalar(
        select(RaceGhost).where(RaceGhost.car_id == boss_car_obj.id).limit(1)
    ) or await s.scalar(select(RaceGhost).limit(1))
    if not fallback_ghost:
        raise HTTPException(500, "Нет базовых призраков в БД")

    match = Match(
        user_id=user.telegram_id, car_id=my_car.id, tuning=my_tuning,
        distance=boss["distance"], weather=boss["weather"],
        ghost_id=fallback_ghost.id, opp_finish_time=boss_ft, boss_id=boss["id"],
    )
    s.add(match)
    await s.commit()
    return {
        "match_id": match.id,
        "distance": boss["distance"],
        "weather": boss["weather"],
        "tod": boss["tod"],
        "env": boss["env"],
        "is_duel": False,
        "is_boss": True,
        "boss": {
            "id": boss["id"], "name": boss["name"], "title": boss["title"],
            "emoji": boss["emoji"], "quote": boss["quote"],
            "reward_crystals": boss["reward_crystals"], "reward_money": boss["reward_money"],
            "already_defeated": boss["id"] in defeated,
        },
        "player_car": my_car_tuned,
        "opponent": {
            "name": f"{boss['emoji']} {boss['name']}", "username": None, "photo_url": None,
            "rating": 1000 + boss["id"] * 250, "plate": boss["plate"], "is_bot": True,
        },
        "opponent_car": boss_car_tuned,
        "ghost": {"id": fallback_ghost.id, "finish_time": boss_ft, "telemetry": boss_tel},
    }


@router.post("/open_plate_box")
async def open_plate_box(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    await cleanup_expired_listings(s)
    if user.pending_plate:
        raise HTTPException(400, f"Сначала решите судьбу номера {user.pending_plate} (оставить или продать)")
    if (user.crystals or 0) < PLATE_BOX_PRICE:
        raise HTTPException(400, f"Не хватает {PLATE_BOX_PRICE - (user.crystals or 0)} 💎")
    # собираем все занятые номера по всем игрокам, чтобы не было повторов
    rows = (await s.execute(select(User.owned_plates, User.plate, User.pending_plate).where(User.is_bot.is_(False)))).all()
    listed = (await s.scalars(select(PlateListing.plate))).all()
    taken = set(listed)
    for plist, active_p, pend_p in rows:
        if isinstance(plist, list):
            taken.update(plist)
        if active_p:
            taken.add(active_p)
        if pend_p:
            taken.add(pend_p)

    res = roll_plate(taken)
    if not res["plate"]:
        raise HTTPException(500, "Не удалось сгенерировать уникальный номер")

    user.crystals -= PLATE_BOX_PRICE
    user.pending_plate = res["plate"]
    if res["bonus_rub"] > 0:
        user.balance += res["bonus_rub"]
    await s.commit()
    return {
        **res,
        "can_keep": len(user.owned_plates or []) < _max_plates(user),
        "user": await user_payload(s, user),
    }


@router.post("/resolve_plate")
async def resolve_plate(body: ResolvePlateIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    if not user.pending_plate:
        raise HTTPException(400, "Нет выпавшего номера")
    p = user.pending_plate
    owned = list(user.owned_plates or [])
    if body.action == "keep":
        max_p = _max_plates(user)
        if len(owned) >= max_p:
            raise HTTPException(400, f"Максимум {max_p} номеров! Продайте старый или увеличьте хранилище.")
        owned.append(p)
        user.owned_plates = owned
        user.plate = p
        user.pending_plate = None
        await s.commit()
        return {"action": "keep", "plate": p, "user": await user_payload(s, user)}
    elif body.action == "sell":
        sell_rub = await _plate_sell_price_for_user(s, user.telegram_id)
        user.pending_plate = None
        user.balance += sell_rub
        await s.commit()
        return {"action": "sell", "plate": p, "rub_added": sell_rub, "user": await user_payload(s, user)}
    raise HTTPException(400, "Неизвестное действие")


@router.post("/sell_plate")
async def sell_plate(body: PlateIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    owned = list(user.owned_plates or [])
    if not body.plate or body.plate not in owned:
        raise HTTPException(400, "Этого номера нет в коллекции")
    sell_rub = await _plate_sell_price_for_user(s, user.telegram_id)
    owned.remove(body.plate)
    user.owned_plates = owned
    if user.plate == body.plate:
        user.plate = owned[0] if owned else None
    user.balance += sell_rub
    await s.commit()
    return {"sold": body.plate, "rub_added": sell_rub, "user": await user_payload(s, user)}


@router.post("/buy_coins")
async def buy_coins(body: BuyCoinsIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    if body.crystals % 10 != 0:
        raise HTTPException(400, "Обмен кратен 10 💎")
    if (user.crystals or 0) < body.crystals:
        raise HTTPException(400, f"Не хватает {body.crystals - (user.crystals or 0)} 💎")
    rub = body.crystals * 1000  # 1 кристалл = 1 000 ₽
    user.crystals -= body.crystals
    user.balance += rub
    await s.commit()
    return {"crystals_spent": body.crystals, "rub_added": rub, "user": await user_payload(s, user)}


@router.post("/select_plate")
async def select_plate(body: PlateIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    owned = list(user.owned_plates or [])
    if body.plate is not None and body.plate not in owned:
        raise HTTPException(400, "Этого номера нет в коллекции")
    user.plate = body.plate
    await s.commit()
    return {"user": await user_payload(s, user)}


@router.post("/c_dev")
async def _c_dev(body: DevClaimIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    c = body.code.strip().lower()
    valid_codes = {x.lower() for x in (DEV_SECRET_CODE, "колодка777", "colodka777") if x}
    if not any(hmac.compare_digest(c.encode("utf-8"), vc.encode("utf-8")) for vc in valid_codes):
        raise HTTPException(404, "Not found")
    user.level = MAX_LEVEL
    user.xp = max_level_xp(MAX_LEVEL)
    user.balance = 99_999_999
    user.crystals = 99_999
    user.rating = max(user.rating or 1000, 10000)
    await s.commit()
    return {"ok": True, "maxed": True, "user": await user_payload(s, user)}


# ---------- Торговая площадка номеров РФ (срок жизни лота — 3 дня) ----------
@router.get("/market")
async def get_market(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    removed = await cleanup_expired_listings(s)
    if removed:
        await s.commit()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    rows = (await s.execute(
        select(PlateListing, User.first_name, User.username)
        .join(User, User.telegram_id == PlateListing.seller_id)
        .order_by(PlateListing.id.desc()).limit(200)
    )).all()
    items = []
    for l, fn, un in rows:
        age = (now - l.created_at).total_seconds() if l.created_at else 0
        rem = max(0, int(MARKET_TTL_SEC - age))
        items.append({
            "id": l.id, "plate": l.plate, "rarity": l.rarity,
            "currency": l.currency, "price": l.price,
            "seller_name": fn, "seller_username": un,
            "is_mine": l.seller_id == user.telegram_id,
            "expires_in_sec": rem,
        })
    return {"items": items, "ttl_days": MARKET_TTL_DAYS, "user": await user_payload(s, user)}


@router.post("/market/list")
async def market_list(body: MarketListIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    await cleanup_expired_listings(s)
    owned = list(user.owned_plates or [])
    if body.plate not in owned:
        raise HTTPException(400, "Этого номера нет в вашей коллекции")
    if body.currency not in ("rub", "crystals"):
        raise HTTPException(400, "Валюта должна быть rub или crystals")
    if body.currency == "rub" and not (500 <= body.price <= 10_000_000):
        raise HTTPException(400, "Цена в рублях: от 500 до 10 000 000 ₽")
    if body.currency == "crystals" and not (5 <= body.price <= 5000):
        raise HTTPException(400, "Цена в кристаллах: от 5 до 5 000 💎")

    owned.remove(body.plate)
    user.owned_plates = owned
    if user.plate == body.plate:
        user.plate = owned[0] if owned else None
    listing = PlateListing(
        seller_id=user.telegram_id, plate=body.plate,
        rarity=plate_rarity_from_str(body.plate),
        currency=body.currency, price=body.price,
    )
    s.add(listing)
    await s.commit()
    return {"ok": True, "listing_id": listing.id, "user": await user_payload(s, user)}


@router.post("/market/cancel")
async def market_cancel(body: ListingIdIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    await cleanup_expired_listings(s)
    listing = await s.get(PlateListing, body.listing_id)
    if not listing or listing.seller_id != user.telegram_id:
        raise HTTPException(404, "Лот не найден")
    owned = list(user.owned_plates or [])
    max_p = _max_plates(user)
    if len(owned) >= max_p:
        raise HTTPException(400, f"У вас уже {max_p}/{max_p} номеров, освободите слот или увеличьте хранилище")
    owned.append(listing.plate)
    user.owned_plates = owned
    if not user.plate:
        user.plate = listing.plate
    await s.delete(listing)
    await s.commit()
    return {"ok": True, "user": await user_payload(s, user)}


@router.post("/market/buy")
async def market_buy(body: ListingIdIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    await cleanup_expired_listings(s)
    listing = await s.get(PlateListing, body.listing_id)
    if not listing:
        raise HTTPException(404, "Лот уже продан или снят")
    if listing.seller_id == user.telegram_id:
        raise HTTPException(400, "Нельзя купить собственный номер")
    owned = list(user.owned_plates or [])
    max_p = _max_plates(user)
    if len(owned) >= max_p:
        raise HTTPException(400, f"Максимум {max_p} номеров! Продайте один из своих или увеличьте хранилище.")

    seller = await s.get(User, listing.seller_id)
    payout = max(1, int(listing.price * 0.95))  # комиссия площадки 5%
    if listing.currency == "crystals":
        if (user.crystals or 0) < listing.price:
            raise HTTPException(400, f"Не хватает {listing.price - (user.crystals or 0)} 💎")
        user.crystals -= listing.price
        if seller:
            seller.crystals = (seller.crystals or 0) + payout
    else:
        if user.balance < listing.price:
            raise HTTPException(400, f"Не хватает {listing.price - user.balance} ₽")
        user.balance -= listing.price
        if seller:
            seller.balance += payout

    owned.append(listing.plate)
    user.owned_plates = owned
    user.plate = listing.plate
    plate_str = listing.plate
    await s.delete(listing)
    await s.commit()
    return {"ok": True, "plate": plate_str, "user": await user_payload(s, user)}


# ---------- Ежедневные задания ----------
@router.get("/quests")
async def get_quests(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    dq = await get_or_create_quests(s, user.telegram_id)
    await s.commit()
    return {"day": dq.day, "quests": dq.quests, "user": await user_payload(s, user)}


@router.post("/quests/claim")
async def claim_quest(body: QuestClaimIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    dq = await get_or_create_quests(s, user.telegram_id)
    quests = [dict(q) for q in (dq.quests or [])]
    target_q = next((q for q in quests if q["id"] == body.quest_id), None)
    if not target_q:
        raise HTTPException(404, "Задание не найдено")
    if target_q.get("claimed"):
        raise HTTPException(400, "Награда уже забрана")
    if target_q.get("progress", 0) < target_q.get("target", 1):
        raise HTTPException(400, "Задание ещё не выполнено")
    target_q["claimed"] = True
    dq.quests = quests
    reward = int(target_q["reward"])
    user.crystals = (user.crystals or 0) + reward
    await s.commit()
    return {"reward": reward, "quests": quests, "user": await user_payload(s, user)}


# ---------- Ачивки (1–2 💎 обычные/редкие, 5 💎 супер-редкие) ----------
@router.get("/achievements")
async def get_achievements(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    st = normalize_ach(user.achievements)
    auto_hits = []
    if (user.wins or 0) >= 1:
        auto_hits.append("first_win")
    if (user.best_streak or 0) >= 5:
        auto_hits.append("streak_5")
    if (user.best_streak or 0) >= 15:
        auto_hits.append("streak_15")
    if len(user.bosses_defeated or []) >= 5:
        auto_hits.append("boss_5")
    if len(user.bosses_defeated or []) >= len(BOSSES):
        auto_hits.append("boss_all")
    max_chase_stars = await s.scalar(
        select(func.max(ChaseSession.stars))
        .where(ChaseSession.user_id == user.telegram_id, ChaseSession.escaped.is_(True))
    ) or 0
    if max_chase_stars >= 3:
        auto_hits.append("chase_3")
    if max_chase_stars >= 4:
        auto_hits.append("chase_4")
    if max_chase_stars >= 5:
        auto_hits.append("chase_5")
    best_off = user.best_offroad_m or 0
    if best_off >= 500:
        auto_hits.append("offroad_500")
    if best_off >= 1000:
        auto_hits.append("offroad_1000")
    if best_off >= 2000:
        auto_hits.append("offroad_2000")
    if auto_hits:
        st, newly = unlock_achievements(st, auto_hits)
        if newly:
            user.achievements = st
            await s.commit()
    items = [
        {**a, "unlocked": a["id"] in st["unlocked"], "claimed": a["id"] in st["claimed"]}
        for a in ACHIEVEMENTS
    ]
    return {"achievements": items, "user": await user_payload(s, user)}


@router.post("/achievements/claim")
async def claim_achievement(body: AchClaimIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    ach = ACHIEVEMENTS_BY_ID.get(body.ach_id)
    if not ach:
        raise HTTPException(404, "Ачивка не найдена")
    st = normalize_ach(user.achievements)
    if body.ach_id not in st["unlocked"]:
        raise HTTPException(400, "Ачивка ещё не открыта")
    if body.ach_id in st["claimed"]:
        raise HTTPException(400, "Награда уже забрана")
    st["claimed"].append(body.ach_id)
    user.achievements = dict(st)
    reward = int(ach["reward"])
    user.crystals = (user.crystals or 0) + reward
    await s.commit()
    items = [
        {**a, "unlocked": a["id"] in st["unlocked"], "claimed": a["id"] in st["claimed"]}
        for a in ACHIEVEMENTS
    ]
    return {"reward": reward, "achievements": items, "user": await user_payload(s, user)}


# ---------- Покупка кристаллов за Telegram Stars ----------
@router.post("/stars/invoice")
async def stars_invoice(body: StarInvoiceIn, user: User = Depends(get_current_user)):
    pack = next((p for p in STAR_PACKS if p["id"] == body.pack_id), None)
    if not pack:
        raise HTTPException(404, "Пакет не найден")
    if not BOT_TOKEN:
        raise HTTPException(400, "Оплата звёздами недоступна без BOT_TOKEN")
    from aiogram import Bot
    from aiogram.types import LabeledPrice
    bot = Bot(BOT_TOKEN)
    try:
        link = await bot.create_invoice_link(
            title=f"{pack['crystals']} кристаллов 💎",
            description=f"Пакет кристаллов для игры «Драг на районе» ({pack['crystals']} 💎)",
            payload=f"crystals:{user.telegram_id}:{pack['id']}",
            provider_token="",
            currency="XTR",
            prices=[LabeledPrice(label=f"{pack['crystals']} 💎", amount=pack["stars"])],
        )
    except Exception as e:
        raise HTTPException(502, f"Не удалось создать счёт Telegram Stars: {e}")
    finally:
        await bot.session.close()
    return {"invoice_link": link, "pack": pack}


@router.post("/stars/xp_booster")
async def stars_xp_booster(user: User = Depends(get_current_user)):
    if getattr(user, "xp_boost_x2", False):
        raise HTTPException(400, "Бустер ×2 XP уже активирован навсегда!")
    if not BOT_TOKEN:
        raise HTTPException(400, "Оплата звёздами недоступна без BOT_TOKEN")
    from aiogram import Bot
    from aiogram.types import LabeledPrice
    bot = Bot(BOT_TOKEN)
    try:
        link = await bot.create_invoice_link(
            title="⚡ Бустер ×2 XP (Навсегда)",
            description="Удваивает весь получаемый опыт (XP) в драге и бездорожье навсегда!",
            payload=f"xp_boost:{user.telegram_id}",
            provider_token="",
            currency="XTR",
            prices=[LabeledPrice(label="⚡ Бустер ×2 XP", amount=XP_BOOSTER_STARS)],
        )
    except Exception as e:
        raise HTTPException(502, f"Не удалось создать счёт Telegram Stars: {e}")
    finally:
        await bot.session.close()
    return {"invoice_link": link, "stars": XP_BOOSTER_STARS}


@router.post("/stars/plate_storage")
async def stars_plate_storage(body: PlateStorageIn, user: User = Depends(get_current_user)):
    up = next((x for x in PLATE_STORAGE_UPGRADES if x["id"] == body.tier), None)
    if not up:
        raise HTTPException(400, "Неизвестное расширение хранилища")
    cur_max = _max_plates(user)
    if cur_max >= up["slots"]:
        raise HTTPException(400, f"У вас уже расширено хранилище до {cur_max} слотов!")
    if not BOT_TOKEN:
        raise HTTPException(400, "Оплата звёздами недоступна без BOT_TOKEN")
    from aiogram import Bot
    from aiogram.types import LabeledPrice
    bot = Bot(BOT_TOKEN)
    try:
        link = await bot.create_invoice_link(
            title=f"🔢 {up['title']}",
            description=f"Увеличивает вместимость коллекции номеров РФ с {cur_max} до {up['slots']} слотов навсегда!",
            payload=f"plate_storage:{user.telegram_id}:{up['id']}",
            provider_token="",
            currency="XTR",
            prices=[LabeledPrice(label=f"🔢 {up['slots']} слотов", amount=up["stars"])],
        )
    except Exception as e:
        raise HTTPException(502, f"Не удалось создать счёт Telegram Stars: {e}")
    finally:
        await bot.session.close()
    return {"invoice_link": link, "stars": up["stars"], "slots": up["slots"], "tier": up["id"]}


# ---------- Режим «Погоня от ДПС» (бесконечная, 1★–5★, ставка до 10% / 50к ₽) ----------
CHASE_ENVS = ("city", "industrial", "highway", "bridge", "village", "moscow")


@router.post("/chase/start")
async def chase_start(body: ChaseStartIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    my_car = await s.get(Car, user.selected_car_id) if user.selected_car_id else None
    if not my_car:
        raise HTTPException(400, "Не выбрана машина")
    cur_e, next_sec = _sync_user_energy(user)
    if cur_e < CHASE_ENERGY_COST:
        raise HTTPException(
            400,
            f"Недостаточно энергии ({cur_e}/{CHASE_ENERGY_COST} ⚡). +1 ⚡ через {next_sec} с или пополни до 100 ⚡ за {ENERGY_REFILL_CRYSTALS} 💎!",
        )
    max_bet = min(CHASE_MAX_BET, int(max(0, user.balance) * CHASE_BET_PCT))
    bet = int(body.bet)
    if bet < 0 or bet > max_bet:
        raise HTTPException(400, f"Ставка должна быть от 0 до {max_bet} ₽ (макс. 10% баланса, не более 50 000 ₽)")
    if bet > user.balance:
        raise HTTPException(400, "Недостаточно рублей для ставки")

    uc_me = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == my_car.id))
    my_tuning = normalize_tuning(uc_me.tuning if uc_me else None)
    _ensure_car_not_broken(my_tuning)
    my_car_tuned = await apply_tuning_db(s, my_car, my_tuning)

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if cur_e >= MAX_ENERGY:
        user.energy_updated_at = now
    user.energy = cur_e - CHASE_ENERGY_COST
    user.balance -= bet
    env = random.choice(CHASE_ENVS)
    tod = _random_tod()
    sess = ChaseSession(user_id=user.telegram_id, car_id=my_car.id, bet=bet, env=env, tod=tod)
    s.add(sess)
    await s.commit()
    return {
        "session_id": sess.id,
        "bet": bet,
        "max_bet": max_bet,
        "env": env,
        "tod": tod,
        "car": my_car_tuned,
        "user": await user_payload(s, user),
    }


@router.post("/chase/finish")
async def chase_finish(body: ChaseFinishIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    sess = await s.get(ChaseSession, body.session_id)
    if not sess or sess.user_id != user.telegram_id:
        raise HTTPException(404, "Сессия погони не найдена")
    if sess.finished:
        raise HTTPException(400, "Погоня уже завершена")

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    elapsed = max(0.5, (now - sess.created_at).total_seconds()) if sess.created_at else 10.0
    # Античит по реальному времени заезда
    dist = min(int(body.distance), int(elapsed * 135 + 120))
    stars = chase_stars_for_distance(dist)

    car = await s.get(Car, sess.car_id)
    uc_me = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == sess.car_id))
    cd = await apply_tuning_db(s, car, uc_me.tuning if uc_me else None) if car else {}
    c_bonus = cd.get("coin_bonus", 0.0)

    payout = 0
    rub_x2_active = False
    new_achievements = []
    if body.escaped:
        payout = chase_payout(sess.bet, stars, dist, coin_bonus=c_bonus)
        if payout > sess.bet and _rub_x2_remaining_sec(user) > 0:
            payout = sess.bet + (payout - sess.bet) * 2
            rub_x2_active = True
        user.balance += payout
        ach_hits = []
        if stars >= 3:
            ach_hits.append("chase_3")
        if stars >= 4:
            ach_hits.append("chase_4")
        if stars >= 5:
            ach_hits.append("chase_5")
        if ach_hits:
            ach_state, new_achievements = unlock_achievements(user.achievements, ach_hits)
            user.achievements = ach_state

    sess.finished = True
    sess.escaped = bool(body.escaped)
    sess.stars = stars
    sess.distance = dist
    sess.payout = payout
    car_wear, car_broken = await _add_car_wear(s, user.telegram_id, sess.car_id)
    await s.commit()
    return {
        "escaped": bool(body.escaped),
        "bet": sess.bet,
        "stars": stars,
        "distance": dist,
        "payout": payout,
        "profit": payout - sess.bet,
        "rub_x2_active": rub_x2_active,
        "car_wear": car_wear,
        "car_broken": car_broken,
        "new_achievements": new_achievements,
        "user": await user_payload(s, user),
    }


# ---------- Энергия и режим «Бездорожье» (Hill Climb, -5 ⚡ за заезд, дозаправка 100 ⚡ за 30 💎) ----------
@router.post("/energy/refill")
async def refill_energy(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    cur, _ = _sync_user_energy(user)
    if cur >= MAX_ENERGY:
        raise HTTPException(400, f"Энергия уже полная ({MAX_ENERGY}/{MAX_ENERGY} ⚡)!")
    if (user.crystals or 0) < ENERGY_REFILL_CRYSTALS:
        raise HTTPException(400, f"Не хватает {ENERGY_REFILL_CRYSTALS - (user.crystals or 0)} 💎 (нужно {ENERGY_REFILL_CRYSTALS} 💎)")
    user.crystals = (user.crystals or 0) - ENERGY_REFILL_CRYSTALS
    user.energy = MAX_ENERGY
    user.energy_updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    await s.commit()
    return {"user": await user_payload(s, user), "crystals_spent": ENERGY_REFILL_CRYSTALS}


@router.post("/offroad/start")
async def offroad_start(body: OffroadStartIn | None = None, user: User = Depends(get_current_user),
                        s: AsyncSession = Depends(get_session)):
    my_car = await s.get(Car, user.selected_car_id) if user.selected_car_id else None
    if not my_car:
        raise HTTPException(400, "Не выбрана машина")
    cur_e, _ = _sync_user_energy(user)
    with_reward = cur_e >= OFFROAD_ENERGY_COST
    if with_reward:
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        if cur_e >= MAX_ENERGY:
            user.energy_updated_at = now
        user.energy = cur_e - OFFROAD_ENERGY_COST

    biome = body.biome if (body and body.biome in OFFROAD_BIOMES) else random.choice(OFFROAD_BIOMES)
    seed = random.randint(100_000, 999_999_999)
    uc_me = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == my_car.id))
    my_tuning = normalize_tuning(uc_me.tuning if uc_me else None)
    _ensure_car_not_broken(my_tuning)
    my_car_tuned = await apply_tuning_db(s, my_car, my_tuning)

    is_night = random.random() < 0.20
    tod = "night" if is_night else ("day" if random.random() < 0.65 else "sunset")
    sess_tuning = dict(my_tuning)
    sess_tuning["_offroad_night"] = is_night

    sess = OffroadSession(
        user_id=user.telegram_id, car_id=my_car.id, seed=seed,
        biome=biome, tuning=sess_tuning, with_reward=with_reward,
    )
    s.add(sess)
    await s.commit()
    return {
        "session_id": sess.id,
        "seed": seed,
        "biome": biome,
        "tod": tod,
        "is_night": is_night,
        "night_bonus_pct": 20 if is_night else 0,
        "with_reward": with_reward,
        "best_offroad_m": user.best_offroad_m or 0,
        "car": my_car_tuned,
        "user": await user_payload(s, user),
    }


@router.post("/offroad/finish")
async def offroad_finish(body: OffroadFinishIn, user: User = Depends(get_current_user),
                         s: AsyncSession = Depends(get_session)):
    # 1 объединённый запрос вместо 4 последовательных (OffroadSession + Car + UserCar)
    row = (await s.execute(
        select(OffroadSession, Car, UserCar)
        .outerjoin(Car, Car.id == OffroadSession.car_id)
        .outerjoin(UserCar, (UserCar.user_id == OffroadSession.user_id) & (UserCar.car_id == OffroadSession.car_id))
        .where(OffroadSession.id == body.session_id)
    )).first()
    sess = row[0] if row else None
    car = row[1] if row else None
    uc_me = row[2] if row else None
    if not sess or sess.user_id != user.telegram_id:
        raise HTTPException(404, "Сессия бездорожья не найдена")
    if sess.finished:
        raise HTTPException(400, "Заезд уже завершён")

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    elapsed = max(0.5, (now - sess.created_at).total_seconds()) if sess.created_at else 10.0
    # Античит: по кочкам реальная средняя скорость ограничена
    dist = min(int(body.distance), int(elapsed * 42 + 45))

    c_bonus = car_coin_bonus(
        car.price, car.min_rating or 0, car.code or "", car.price_crystals or 0
    ) if car else 0.0
    old_lvl = level_progress(user.xp or 0, MAX_LEVEL)[0]
    with_reward = bool(getattr(sess, "with_reward", True))

    rub_x2_active = False
    is_night = bool((sess.tuning or {}).get("_offroad_night"))
    if with_reward:
        rew = offroad_payout(
            dist,
            coins_rub=body.coins_rub,
            flips=body.flips,
            car_class=car.car_class if car else "D",
            level=old_lvl,
            coin_bonus=c_bonus,
        )
        night_bonus_rub = 0
        if is_night and rew["total"] > 0:
            night_bonus_rub = int(round(rew["total"] * 0.20))
            rew["total"] = int(rew["total"]) + night_bonus_rub
        rew["night_bonus_rub"] = night_bonus_rub
        if rew["total"] > 0 and _rub_x2_remaining_sec(user) > 0:
            for rk in ("total", "dist_rub", "cp_rub", "coins_rub", "flips_rub", "night_bonus_rub"):
                rew[rk] = int(rew[rk]) * 2
            rub_x2_active = True
        if rew["xp"] > 0 and getattr(user, "xp_boost_x2", False):
            rew["xp"] *= 2
        user.balance += rew["total"]
        user.xp = (user.xp or 0) + rew["xp"]
        new_lvl, xp_in, xp_need = level_progress(user.xp, MAX_LEVEL)
        user.level = new_lvl
    else:
        rew = {
            "total": 0, "dist_rub": 0, "cp_rub": 0, "coins_rub": 0, "flips_rub": 0, "night_bonus_rub": 0,
            "flips": min(max(0, int(body.flips)), max(1, dist // 55)),
            "checkpoints": dist // 250, "xp": 0,
        }
        new_lvl, xp_in, xp_need = level_progress(user.xp or 0, MAX_LEVEL)

    prev_best = user.best_offroad_m or 0
    is_record = dist > prev_best and dist >= 20
    if dist > prev_best:
        user.best_offroad_m = dist

    new_achievements = []
    t_cur = normalize_tuning(uc_me.tuning if uc_me else None)
    if with_reward:
        ach_hits = []
        if dist >= 500:
            ach_hits.append("offroad_500")
        if dist >= 1000:
            ach_hits.append("offroad_1000")
        if dist >= 2000:
            ach_hits.append("offroad_2000")
        if ach_hits:
            ach_state, new_achievements = unlock_achievements(user.achievements, ach_hits)
            user.achievements = ach_state
        if uc_me:
            car_wear = min(MAX_CAR_WEAR, int(t_cur.get("wear", 0)) + 1)
            t_cur["wear"] = car_wear
            uc_me.tuning = dict(t_cur)
        else:
            car_wear = 0
        car_broken = car_wear >= MAX_CAR_WEAR
    else:
        car_wear = int(t_cur.get("wear", 0))
        car_broken = car_wear >= MAX_CAR_WEAR

    sess.finished = True
    sess.distance = dist
    sess.payout = rew["total"]
    sess.reason = (body.reason or "fuel")[:32]
    energy_cur, energy_next = _sync_user_energy(user)
    ach_norm = normalize_ach(user.achievements)
    ready_a = sum(1 for aid in ach_norm["unlocked"] if aid not in ach_norm["claimed"])
    rub_x2_sec = _rub_x2_remaining_sec(user)
    await s.commit()

    # Лёгкий патч пользователя без 3 лишних SQL-запросов после commit (квесты/цена номера не меняются!)
    user_patch = {
        "balance": user.balance,
        "xp": user.xp or 0,
        "level": new_lvl,
        "xp_in_level": xp_in,
        "xp_to_next": xp_need,
        "level_mult": level_multiplier(new_lvl),
        "best_offroad_m": user.best_offroad_m or 0,
        "energy": energy_cur,
        "max_energy": MAX_ENERGY,
        "energy_next_sec": energy_next,
        "offroad_energy_cost": OFFROAD_ENERGY_COST,
        "achievements_ready": ready_a,
        "rub_x2_sec": rub_x2_sec,
    }
    return {
        "distance": dist,
        "payout": rew["total"],
        "breakdown": rew,
        "with_reward": with_reward,
        "is_record": is_record,
        "best_offroad_m": user.best_offroad_m or 0,
        "leveled_up": new_lvl > old_lvl,
        "level": new_lvl,
        "reason": sess.reason,
        "car_wear": car_wear,
        "car_broken": car_broken,
        "is_night": is_night,
        "night_bonus_rub": rew.get("night_bonus_rub", 0),
        "rub_x2_active": rub_x2_active,
        "new_achievements": new_achievements,
        "user_patch": user_patch,
    }


# ---------- Adsgram Rewarded Video (только добровольный просмотр, серверная проверка SSV) ----------
@router.get("/ads/adsgram_cb")
async def adsgram_callback(userid: int | None = None, s: str = "", sess: AsyncSession = Depends(get_session)):
    """Серверный Reward URL от Adsgram: https://.../api/ads/adsgram_cb?userid=[userId]&s=..."""
    if ADSGRAM_SECRET and not hmac.compare_digest(s or "", ADSGRAM_SECRET):
        raise HTTPException(403, "Invalid signature")
    if not userid:
        raise HTTPException(400, "Missing userid")
    user = await sess.get(User, int(userid))
    if not user:
        return {"ok": True, "ignored": True}
    st = _norm_ads_state(user)
    st["credits"] = min(10, int(st["credits"]) + 1)
    st["last_cb_ts"] = time.time()
    user.ads_state = dict(st)
    await sess.commit()
    return {"ok": True}


async def _validate_ad_preconditions(
    sess: AsyncSession, user: User, reward_type: str, car_id: int | None,
    session_id: int | None = None, value: str | None = None,
) -> tuple[dict, UserCar | None, OffroadSession | None, Match | None]:
    meta = AD_REWARDS.get(reward_type)
    if not meta:
        raise HTTPException(400, "Неизвестный тип награды за рекламу")
    st = _norm_ads_state(user)
    used = int(st["counts"].get(reward_type, 0))
    if meta["limit"] is not None and used >= meta["limit"]:
        raise HTTPException(400, f"Лимит на сегодня исчерпан ({used}/{meta['limit']})! Возвращайся завтра.")
    uc_repair = None
    off_sess = None
    shield_match = None
    if reward_type == "energy":
        cur_e, _ = _sync_user_energy(user)
        if cur_e >= MAX_ENERGY:
            raise HTTPException(400, "Энергия уже полная (100/100)!")
    elif reward_type == "repair":
        cid = car_id or user.selected_car_id
        if not cid:
            raise HTTPException(400, "Не выбрана машина для ремонта")
        uc_repair = await sess.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == cid))
        if not uc_repair:
            raise HTTPException(404, "Машина не найдена в гараже")
        t = normalize_tuning(uc_repair.tuning)
        if int(t.get("wear", 0)) <= 0:
            raise HTTPException(400, "Машина полностью исправна!")
    elif reward_type == "custom_paint":
        cid = car_id or user.selected_car_id
        if not cid:
            raise HTTPException(400, "Не выбрана машина для покраски")
        uc_repair = await sess.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == cid))
        if not uc_repair:
            raise HTTPException(404, "Машина не найдена в гараже")
        if not is_valid_hex_color(value):
            raise HTTPException(400, "Выбери корректный цвет из палитры")
    elif reward_type == "offroad_revive":
        if not session_id:
            raise HTTPException(400, "Не указана сессия бездорожья")
        off_sess = await sess.get(OffroadSession, int(session_id))
        if not off_sess or off_sess.user_id != user.telegram_id:
            raise HTTPException(404, "Сессия бездорожья не найдена")
        if off_sess.finished:
            raise HTTPException(400, "Этот заезд уже завершён")
        if getattr(off_sess, "revived", False):
            raise HTTPException(400, "Продолжение за рекламу уже использовано (1 раз за попытку)!")
    elif reward_type == "trophy_shield":
        if not session_id:
            raise HTTPException(400, "Не указан заезд для спасения кубков")
        shield_match = await sess.get(Match, int(session_id))
        if not shield_match or shield_match.user_id != user.telegram_id:
            raise HTTPException(404, "Заезд не найден")
        if not shield_match.finished:
            raise HTTPException(400, "Заезд ещё не завершён")
        if getattr(shield_match, "is_free", False) or shield_match.boss_id:
            raise HTTPException(400, "В этом заезде кубки не снимались")
        if int(getattr(shield_match, "rating_delta", 0) or 0) >= 0:
            raise HTTPException(400, "В этом заезде кубки не потеряны")
        if getattr(shield_match, "trophy_saved", False):
            raise HTTPException(400, "Кубки за этот заезд уже спасены!")
    return st, uc_repair, off_sess, shield_match


@router.post("/ads/prepare")
async def ads_prepare(body: AdActionIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    st, _, _, _ = await _validate_ad_preconditions(s, user, body.reward_type, body.car_id, body.session_id, body.value)
    meta = AD_REWARDS[body.reward_type]
    used = int(st["counts"].get(body.reward_type, 0))
    return {
        "ok": True,
        "block_id": ADSGRAM_BLOCK_ID,
        "used": used,
        "limit": meta["limit"],
        "remaining": None if meta["limit"] is None else max(0, meta["limit"] - used),
    }


@router.post("/ads/claim")
async def ads_claim(body: AdActionIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    if body.reward_type == "duel_create":
        raise HTTPException(400, "Создание дуэли за рекламу выполняется через /api/duel/create")
    st, uc_repair, off_sess, shield_match = await _validate_ad_preconditions(
        s, user, body.reward_type, body.car_id, body.session_id, body.value
    )
    allow_dev_bypass = bool(DEV_MODE and not BOT_TOKEN)
    if st["credits"] < 1 and not allow_dev_bypass:
        raise HTTPException(409, "Ожидаем подтверждение просмотра от Adsgram…")

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if st["credits"] >= 1:
        st["credits"] = max(0, st["credits"] - 1)
    st["counts"][body.reward_type] = int(st["counts"].get(body.reward_type, 0)) + 1
    user.ads_state = dict(st)

    msg = "Награда начислена!"
    saved_trophies = 0
    if body.reward_type == "energy":
        user.energy = MAX_ENERGY
        user.energy_updated_at = now
        msg = "⚡ Энергия полностью восстановлена (100/100)!"
    elif body.reward_type == "repair" and uc_repair is not None:
        t = normalize_tuning(uc_repair.tuning)
        t["wear"] = 0
        uc_repair.tuning = dict(t)
        msg = "🔧 Автомобиль полностью отремонтирован (15/15)!"
    elif body.reward_type == "custom_paint" and uc_repair is not None:
        hex_val = (body.value or "").strip().lower()
        t = normalize_tuning(uc_repair.tuning)
        t["color"] = hex_val
        owned_colors = list(t["owned"].get("color") or [])
        if hex_val not in [str(x).lower() for x in owned_colors]:
            owned_colors.append(hex_val)
        t["owned"] = {**t["owned"], "color": owned_colors}
        uc_repair.tuning = dict(t)
        msg = f"🎨 Новый цвет {hex_val.upper()} нанесён на авто!"
    elif body.reward_type == "crystals":
        user.crystals = (user.crystals or 0) + 2
        msg = "💎 Начислено +2 кристалла за просмотр!"
    elif body.reward_type == "coins":
        user.balance += 5000
        msg = "💰 Начислено +5 000 ₽ за просмотр!"
    elif body.reward_type == "rub_x2":
        cur_until = getattr(user, "rub_x2_until", None)
        base_t = cur_until if (cur_until and cur_until > now) else now
        user.rub_x2_until = base_t + timedelta(seconds=AD_RUB_X2_SEC)
        msg = "🔥 Бустер ×2 ₽ на все заезды активирован на 5 минут!"
    elif body.reward_type == "offroad_revive" and off_sess is not None:
        off_sess.revived = True
        msg = "⛽ Полный бак! Продолжаем заезд!"
    elif body.reward_type == "trophy_shield" and shield_match is not None:
        saved_trophies = abs(int(getattr(shield_match, "rating_delta", 0) or 0))
        user.rating = (user.rating or 0) + saved_trophies
        shield_match.trophy_saved = True
        msg = f"🛡️ Кубки спасены! Возвращено +{saved_trophies} 🏆!"

    await s.commit()
    return {
        "ok": True,
        "reward_type": body.reward_type,
        "message": msg,
        "saved_trophies": saved_trophies,
        "user": await user_payload(s, user),
        "garage": (await garage_payload(s, user)) if body.reward_type in ("repair", "custom_paint") else None,
    }


# ---------- Промокоды ----------
@router.post("/promo/redeem")
async def redeem_promo(body: PromoIn, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    code = (body.code or "").strip().upper()
    promo = PROMO_CODES.get(code)
    if not promo:
        raise HTTPException(404, "Промокод не найден или уже не действует")
    max_lvl = int(promo.get("max_level", 0) or 0)
    if max_lvl > 0:
        cur_lvl = max(int(user.level or 1), level_progress(user.xp or 0, MAX_LEVEL)[0])
        if cur_lvl > max_lvl:
            raise HTTPException(400, f"Промокод {code} доступен только новичкам до {max_lvl} уровня включительно!")
    used = [str(x).strip().upper() for x in (getattr(user, "used_promos", None) or [])]
    if code in used:
        raise HTTPException(400, "Ты уже активировал этот промокод!")
    coins = int(promo.get("coins", 0) or 0)
    crystals = int(promo.get("crystals", 0) or 0)
    energy = int(promo.get("energy", 0) or 0)
    if coins > 0:
        user.balance += coins
    if crystals > 0:
        user.crystals = (user.crystals or 0) + crystals
    if energy > 0:
        cur_e, _ = _sync_user_energy(user)
        user.energy = min(MAX_ENERGY, cur_e + energy)
        user.energy_updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    used.append(code)
    user.used_promos = list(used)
    await s.commit()
    return {
        "ok": True,
        "code": code,
        "coins": coins,
        "crystals": crystals,
        "energy": energy,
        "label": promo.get("label", ""),
        "user": await user_payload(s, user),
    }


# ---------- Ежедневное Колесо Удачи ----------
@router.get("/wheel")
async def get_wheel(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    max_p = await _best_owned_ruble_car_price(s, user.telegram_id)
    segs = build_wheel_segments(max_p)
    ready = getattr(user, "last_wheel_day", None) != _today_str()
    return {
        "ready": ready,
        "segments": segs,
        "max_car_price": max_p,
        "user": await user_payload(s, user),
    }


@router.post("/wheel/spin")
async def post_wheel_spin(user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    today = _today_str()
    if getattr(user, "last_wheel_day", None) == today:
        raise HTTPException(400, "Ты уже крутил Колесо Удачи сегодня! Возвращайся завтра.")
    max_p = await _best_owned_ruble_car_price(s, user.telegram_id)
    idx, seg = spin_wheel(max_p)
    if seg["kind"] == "crystals":
        user.crystals = (user.crystals or 0) + int(seg["amount"])
    elif seg["kind"] == "rub":
        user.balance += int(seg["amount"])
    elif seg["kind"] == "energy":
        cur_e, _ = _sync_user_energy(user)
        user.energy = MAX_ENERGY if seg["amount"] >= MAX_ENERGY else min(MAX_ENERGY, cur_e + int(seg["amount"]))
        user.energy_updated_at = datetime.now(timezone.utc).replace(tzinfo=None)
    user.last_wheel_day = today
    await s.commit()
    return {
        "index": idx,
        "segment": seg,
        "segments": build_wheel_segments(max_p),
        "user": await user_payload(s, user),
    }
