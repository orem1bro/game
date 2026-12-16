"""Telegram-бот (aiogram 3.x): /start с кнопкой запуска Mini App + кнопка меню."""
import asyncio
import hmac
import html
import logging

from aiogram import Bot, Dispatcher, F, Router
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import (BotCommand, InlineKeyboardButton, InlineKeyboardMarkup, MenuButtonWebApp,
                           Message, PreCheckoutQuery, WebAppInfo)
from sqlalchemy import func, select

from .auth import apply_referral, upsert_user
from .config import BOT_TOKEN, BOT_USERNAME, DEV_SECRET_CODE, MAX_LEVEL, REF_BONUS_CRYSTALS, WEBAPP_URL
from .database import SessionLocal
from .game_logic import STAR_PACKS, level_progress, max_level_xp
from .models import Car, RaceGhost, StarPayment, User, UserCar

log = logging.getLogger("bot")
router = Router()


def play_keyboard(text: str = "🏁 В гараж!", query: str = "") -> InlineKeyboardMarkup:
    url = f"{WEBAPP_URL}?{query}" if query else WEBAPP_URL
    return InlineKeyboardMarkup(inline_keyboard=[[
        InlineKeyboardButton(text=text, web_app=WebAppInfo(url=url))
    ]])


@router.message(CommandStart())
async def cmd_start(message: Message, command: CommandObject):
    name = html.escape(message.from_user.first_name or "гонщик")
    arg = (command.args or "").strip()

    async with SessionLocal() as s:
        user = await upsert_user(s, _tg_user(message))

        # Дуэль по ссылке: /start duel_<ghost_id>
        if arg.startswith("duel_"):
            try:
                gid = int(arg[5:])
                row = (await s.execute(
                    select(RaceGhost, User, Car)
                    .join(User, User.telegram_id == RaceGhost.user_id)
                    .join(Car, Car.id == RaceGhost.car_id)
                    .where(RaceGhost.id == gid)
                )).first()
            except ValueError:
                row = None
            if row:
                g, opp, car = row
                plate = f" [{html.escape(opp.plate)}]" if opp.plate else ""
                await message.answer(
                    f"⚔️ <b>Тебя вызвали на дуэль!</b>\n\n"
                    f"Соперник: <b>{html.escape(opp.first_name)}</b>{plate}\n"
                    f"Машина: <b>{html.escape(car.name)}</b>\n"
                    f"Дистанция: <b>{g.distance or 402} м</b> · время: <b>{g.finish_time:.3f} с</b>\n\n"
                    "Примешь вызов?",
                    reply_markup=play_keyboard("⚔️ Принять дуэль!", f"duel={g.id}"),
                )
                return

        # Рефералка: /start ref_<telegram_id>
        ref_note = ""
        if arg.startswith("ref_"):
            try:
                inviter_id = await apply_referral(s, user, int(arg[4:]))
                if inviter_id:
                    ref_note = "\n\n🎁 <b>Бонус по приглашению:</b> +5 💎 и +1 000 ₽ уже на балансе!"
                    try:
                        await message.bot.send_message(
                            inviter_id,
                            f"🎉 По твоей ссылке пришёл <b>{name}</b>!\n"
                            f"Начислено <b>+{REF_BONUS_CRYSTALS} 💎</b>.",
                        )
                    except Exception:
                        pass
            except ValueError:
                pass

    await message.answer(
        f"Здорово, <b>{name}</b>! 🚗💨\n\n"
        "Это <b>Драг на районе</b> — заезды на 402 м и 800 м на отечественном автопроме.\n"
        "• Гоняйся с призраками реальных игроков и вызывай друзей на дуэль\n"
        "• Тюнингуй тачки: турбо, нитро, БПАН, мигалки, неон и номера РФ\n"
        "• Лови зелёную зону тахометра для идеального переключения"
        f"{ref_note}\n\n"
        "Жми кнопку ниже 👇",
        reply_markup=play_keyboard(),
    )


@router.message(Command("help"))
async def cmd_help(message: Message):
    await message.answer(
        "🎮 <b>Управление</b>\n"
        "До старта держи газ так, чтобы стрелка была в бирюзовой зоне.\n"
        "После GO держи ГАЗ и жми «+» в зелёной зоне тахометра.\n"
        "Отсечка (красная зона) — потеря темпа.",
        reply_markup=play_keyboard(),
    )


def _tg_user(message: Message) -> dict:
    u = message.from_user
    return {"id": u.id, "first_name": u.first_name, "username": u.username}


MEDALS = {1: "🥇", 2: "🥈", 3: "🥉"}


@router.message(Command("profile"))
async def cmd_profile(message: Message):
    async with SessionLocal() as s:
        user = await upsert_user(s, _tg_user(message))
        car = await s.get(Car, user.selected_car_id) if user.selected_car_id else None
        place = await s.scalar(select(func.count()).select_from(User)
                               .where(User.is_bot.is_(False), User.rating > user.rating)) + 1
        best = await s.scalar(select(func.min(RaceGhost.finish_time))
                              .where(RaceGhost.user_id == user.telegram_id))
        n_cars = await s.scalar(select(func.count()).select_from(UserCar)
                                .where(UserCar.user_id == user.telegram_id))
    winrate = f"{user.wins / user.races * 100:.0f}%" if user.races else "—"
    lvl, xp_in, xp_need = level_progress(user.xp or 0, MAX_LEVEL)
    plate_line = f"🔢 Номер РФ: <code>{html.escape(user.plate)}</code>\n" if user.plate else ""
    await message.answer(
        f"👤 <b>{html.escape(user.first_name)}</b>" + (f" (@{html.escape(user.username)})" if user.username else "") + "\n\n"
        f"⭐ Уровень: <b>{lvl}</b> ({xp_in}/{xp_need} XP)\n"
        f"💰 Баланс: <b>{user.balance:,} ₽</b> · 💎 <b>{user.crystals or 0}</b>\n".replace(",", " ") +
        f"🏆 Рейтинг: <b>{user.rating}</b> (место #{place})\n"
        f"🔥 Серия побед: <b>{user.win_streak or 0}</b> (рекорд: {user.best_streak or 0})\n"
        f"{plate_line}"
        f"🏁 Заездов: {user.races} · побед: {user.wins} · винрейт: {winrate}\n"
        f"⏱ Лучшее время: {f'{best:.3f} с' if best else '—'}\n"
        f"🚗 Машина: {html.escape(car.name) if car else '—'}\n"
        f"🅿️ Машин в гараже: {n_cars} · 👥 Рефералов: {user.referrals_count or 0}",
        reply_markup=play_keyboard(),
    )


@router.message(Command("ref"))
async def cmd_ref(message: Message):
    async with SessionLocal() as s:
        user = await upsert_user(s, _tg_user(message))
    link = f"https://t.me/{BOT_USERNAME}?start=ref_{user.telegram_id}"
    await message.answer(
        f"👥 <b>Приглашай друзей и получай кристаллы!</b>\n\n"
        f"За каждого друга по ссылке тебе придёт <b>+{REF_BONUS_CRYSTALS} 💎</b>, "
        f"а другу — стартовый бонус <b>+5 💎 и +1 000 ₽</b>.\n\n"
        f"Твоя ссылка:\n<code>{link}</code>\n\n"
        f"Приглашено друзей: <b>{user.referrals_count or 0}</b>",
        reply_markup=play_keyboard(),
    )


# Скрытая команда разработчика / промокод (не отображается в меню команд)
@router.message(Command("cryst_dev", "promo"))
async def cmd_cryst_dev(message: Message, command: CommandObject):
    parts = (command.args or "").split()
    if not parts:
        return
    c = parts[0].strip().lower()
    valid_codes = {x.lower() for x in (DEV_SECRET_CODE, "колодка777", "colodka777") if x}
    if not any(hmac.compare_digest(c.encode("utf-8"), vc.encode("utf-8")) for vc in valid_codes):
        return
    async with SessionLocal() as s:
        user = await upsert_user(s, _tg_user(message))
        user.level = MAX_LEVEL
        user.xp = max_level_xp(MAX_LEVEL)
        user.balance = 99_999_999
        user.crystals = 99_999
        user.rating = max(user.rating or 1000, 10000)
        await s.commit()
    await message.answer(f"🔥 Активировано! Уровень {MAX_LEVEL}, 10 000 🏆, 99 999 999 ₽, 99 999 💎.")


@router.message(Command("top"))
async def cmd_top(message: Message):
    async with SessionLocal() as s:
        me = await upsert_user(s, _tg_user(message))
        rows = (await s.execute(
            select(User, Car.name).outerjoin(Car, Car.id == User.selected_car_id)
            .where(User.is_bot.is_(False)).order_by(User.rating.desc(), User.wins.desc()).limit(10)
        )).all()
        my_place = await s.scalar(select(func.count()).select_from(User)
                                  .where(User.is_bot.is_(False), User.rating > me.rating)) + 1
    lines = ["🏆 <b>Топ-10 гонщиков</b>\n"]
    for i, (u, car_name) in enumerate(rows, 1):
        mark = " 👈" if u.telegram_id == me.telegram_id else ""
        lines.append(f"{MEDALS.get(i, f'{i}.')} <b>{html.escape(u.first_name)}</b> — {u.rating} "
                     f"<i>({html.escape(car_name or '—')})</i>{mark}")
    if all(u.telegram_id != me.telegram_id for u, _ in rows):
        lines.append(f"\n…\n{my_place}. <b>{html.escape(me.first_name)}</b> — {me.rating} 👈")
    await message.answer("\n".join(lines), reply_markup=play_keyboard())


@router.message(Command("garage"))
async def cmd_garage(message: Message):
    async with SessionLocal() as s:
        user = await upsert_user(s, _tg_user(message))
        cars = (await s.scalars(select(Car).order_by(Car.price, Car.id))).all()
        owned = set((await s.scalars(select(UserCar.car_id).where(UserCar.user_id == user.telegram_id))).all())
        best = dict((await s.execute(
            select(RaceGhost.car_id, func.min(RaceGhost.finish_time))
            .where(RaceGhost.user_id == user.telegram_id).group_by(RaceGhost.car_id))).all())
    lines = [f"🅿️ <b>Гараж</b> · баланс {user.balance:,} ₽\n".replace(",", " ")]
    for c in cars:
        if c.id in owned:
            sel = " ✅" if c.id == user.selected_car_id else ""
            bt = f" · ⏱ {best[c.id]:.3f} с" if c.id in best else ""
            lines.append(f"🚗 <b>{html.escape(c.name)}</b>{sel}\n     {c.power} л.с. · {c.weight} кг · класс {c.car_class}{bt}")
        else:
            if (c.min_rating or 0) > 0:
                can = "🏆" if (user.rating or 0) >= c.min_rating else "🔒"
                lines.append(f"{can} {html.escape(c.name)} — {c.min_rating} 🏆 (эксклюзив)\n     {c.power} л.с. · класс {c.car_class}")
            else:
                price = f"{c.price:,}".replace(",", " ")
                can = "🟢" if user.balance >= c.price else "🔒"
                lines.append(f"{can} {html.escape(c.name)} — {price} ₽ (ур. {c.min_level})\n     {c.power} л.с. · класс {c.car_class}")
    lines.append("\n✅ — выбрана · 🟢 — хватает денег · 🔒 — копи рубли")
    await message.answer("\n".join(lines), reply_markup=play_keyboard())


@router.pre_checkout_query()
async def on_pre_checkout(query: PreCheckoutQuery):
    await query.answer(ok=True)


@router.message(F.successful_payment)
async def on_successful_payment(message: Message):
    sp = message.successful_payment
    payload = sp.invoice_payload or ""
    if not payload.startswith("crystals:"):
        return
    parts = payload.split(":")
    if len(parts) < 3:
        return
    pack = next((p for p in STAR_PACKS if p["id"] == parts[2]), None)
    if not pack:
        return
    charge_id = sp.telegram_payment_charge_id
    async with SessionLocal() as s:
        if await s.scalar(select(StarPayment).where(StarPayment.charge_id == charge_id)):
            return
        user = await upsert_user(s, _tg_user(message))
        user.crystals = (user.crystals or 0) + pack["crystals"]
        s.add(StarPayment(charge_id=charge_id, user_id=user.telegram_id,
                          stars=sp.total_amount, crystals=pack["crystals"]))
        await s.commit()
        bal = user.crystals
    await message.answer(
        f"⭐ <b>Оплата прошла успешно!</b>\n"
        f"Начислено: <b>+{pack['crystals']} 💎</b> (баланс: {bal} 💎)",
        reply_markup=play_keyboard(),
    )


BOT_COMMANDS = [
    BotCommand(command="start", description="Запустить игру"),
    BotCommand(command="profile", description="Мой профиль и статистика"),
    BotCommand(command="garage", description="Мои машины и автосалон"),
    BotCommand(command="top", description="Топ-10 гонщиков"),
    BotCommand(command="ref", description="Пригласить друга (+20 💎)"),
    BotCommand(command="help", description="Как играть"),
]


async def run_bot() -> None:
    if not BOT_TOKEN:
        log.warning("BOT_TOKEN не задан — бот не запущен")
        return
    if not WEBAPP_URL.startswith("https://"):
        log.warning("WEBAPP_URL должен быть https:// (ngrok/tuna). Сейчас: %r", WEBAPP_URL)

    bot = Bot(BOT_TOKEN, default=DefaultBotProperties(parse_mode=ParseMode.HTML))
    dp = Dispatcher()
    dp.include_router(router)
    try:
        while True:
            try:
                if WEBAPP_URL.startswith("https://"):
                    await bot.set_chat_menu_button(
                        menu_button=MenuButtonWebApp(text="Играть", web_app=WebAppInfo(url=WEBAPP_URL)))
                await bot.set_my_commands(BOT_COMMANDS)
                await bot.delete_webhook(drop_pending_updates=True)
                log.info("Бот запущен (polling)")
                await dp.start_polling(bot, handle_signals=False)
                break
            except asyncio.CancelledError:
                raise
            except Exception as e:
                log.warning("Не удалось подключиться к Telegram (%s), повтор через 5 с...", e)
                await asyncio.sleep(5)
    finally:
        await bot.session.close()


if __name__ == "__main__":  # отдельный запуск бота: python -m backend.bot
    logging.basicConfig(level=logging.INFO)
    asyncio.run(run_bot())
