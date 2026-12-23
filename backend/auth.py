"""Валидация Telegram WebApp initData (HMAC-SHA256) + зависимость FastAPI."""
import hashlib
import hmac
import json
import time
from urllib.parse import parse_qsl

from fastapi import Depends, Header, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import BOT_TOKEN, DEV_MODE, DEV_USER_ID, INITDATA_MAX_AGE, REF_BONUS_CRYSTALS
from .database import get_session
from .game_logic import ADMIN_ONLY_CAR_CODES
from .models import Car, User, UserCar


class InitDataError(Exception):
    pass


def validate_init_data(init_data: str, bot_token: str, max_age: int = INITDATA_MAX_AGE) -> dict:
    """Проверка подписи по документации:
    https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
    Возвращает dict пользователя Telegram."""
    pairs = dict(parse_qsl(init_data, keep_blank_values=True, strict_parsing=False))
    received_hash = pairs.pop("hash", None)
    if not received_hash:
        raise InitDataError("hash отсутствует")

    data_check_string = "\n".join(f"{k}={v}" for k, v in sorted(pairs.items()))
    secret_key = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    calc_hash = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(calc_hash, received_hash):
        raise InitDataError("неверная подпись initData")

    auth_date = int(pairs.get("auth_date", "0"))
    if max_age and time.time() - auth_date > max_age:
        raise InitDataError("initData устарела")

    if "user" not in pairs:
        raise InitDataError("нет данных пользователя")
    return json.loads(pairs["user"])


def parse_unverified(init_data: str) -> dict:
    pairs = dict(parse_qsl(init_data, keep_blank_values=True))
    return json.loads(pairs["user"])


async def upsert_user(session: AsyncSession, tg_user: dict) -> User:
    user = await session.get(User, int(tg_user["id"]))
    if user is None:
        starter = await session.scalar(select(Car).where(Car.code == "vaz2101"))
        if starter is None:
            starter = await session.scalar(
                select(Car).where(
                    Car.price == 0,
                    Car.price_crystals == 0,
                    Car.min_rating == 0,
                    Car.min_level <= 1,
                    Car.code.notin_(ADMIN_ONLY_CAR_CODES),
                ).order_by(Car.id)
            )
        user = User(
            telegram_id=int(tg_user["id"]),
            username=tg_user.get("username"),
            first_name=tg_user.get("first_name") or "Гонщик",
            photo_url=tg_user.get("photo_url"),
            selected_car_id=starter.id if starter else None,
        )
        session.add(user)
        await session.flush()
        if starter:
            session.add(UserCar(
                user_id=user.telegram_id,
                car_id=starter.id,
                tuning={"color": "#e8ecf2", "owned": {"color": ["#e8ecf2"]}},
            ))
        await session.commit()
    else:
        changed = False
        for field, key in (("username", "username"), ("first_name", "first_name"), ("photo_url", "photo_url")):
            val = tg_user.get(key)
            if val and getattr(user, field) != val:
                setattr(user, field, val)
                changed = True
        if changed:
            await session.commit()
    return user


async def apply_referral(session: AsyncSession, user: User, ref_id: int | None) -> int | None:
    """Начисляет +20 кристаллов пригласившему (один раз новому игроку). Возвращает ref_id при успехе."""
    if not ref_id or ref_id == user.telegram_id or user.referred_by is not None or user.races > 0:
        return None
    inviter = await session.get(User, int(ref_id))
    if not inviter or inviter.is_bot:
        return None
    user.referred_by = inviter.telegram_id
    user.crystals = (user.crystals or 0) + 5
    user.balance = (user.balance or 0) + 1000
    inviter.crystals = (inviter.crystals or 0) + REF_BONUS_CRYSTALS
    inviter.referrals_count = (inviter.referrals_count or 0) + 1
    await session.commit()
    return inviter.telegram_id


async def get_current_user(
    x_telegram_init_data: str | None = Header(default=None),
    session: AsyncSession = Depends(get_session),
) -> User:
    if x_telegram_init_data:
        try:
            if BOT_TOKEN:
                tg_user = validate_init_data(x_telegram_init_data, BOT_TOKEN)
            elif DEV_MODE:
                tg_user = parse_unverified(x_telegram_init_data)
            else:
                raise InitDataError("BOT_TOKEN не задан")
        except (InitDataError, KeyError, ValueError) as e:
            raise HTTPException(status_code=401, detail=f"Авторизация не пройдена: {e}")
    elif DEV_MODE:
        tg_user = {"id": DEV_USER_ID, "first_name": "Dev Racer", "username": "dev_racer"}
    else:
        raise HTTPException(status_code=401, detail="Откройте игру через Telegram")
    return await upsert_user(session, tg_user)
