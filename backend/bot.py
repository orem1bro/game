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
from .config import (ADMIN_TELEGRAM_IDS, BOT_TOKEN, BOT_USERNAME, DEV_SECRET_CODE, MAX_LEVEL,
                     REF_BONUS_CRYSTALS, WEBAPP_URL)
from .database import SessionLocal
from .game_logic import ADMIN_ONLY_CAR_CODES, PLATE_STORAGE_UPGRADES, STAR_PACKS, level_progress, max_level_xp
from .models import Car, DuelRoom, Match, RaceGhost, StarPayment, User, UserCar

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

        # Живая онлайн-дуэль по одноразовой ссылке: /start room_<token>
        if arg.startswith("room_"):
            tok = arg[5:].strip()
            room = await s.get(DuelRoom, tok) if tok else None
            if not room or room.status != "waiting":
                await message.answer(
                    "⛔ <b>Эта ссылка на онлайн-дуэль больше не действует!</b>\n\n"
                    "Комната уже закрыта или заезд уже состоялся (ссылка работает ровно 1 раз).",
                    reply_markup=play_keyboard(),
                )
                return
            if room.host_id == message.from_user.id:
                await message.answer(
                    "⚔️ Это твоя комната онлайн-дуэли — перешли ссылку другу, чтобы он зашёл в лобби!",
                    reply_markup=play_keyboard("⚔️ Вернуться в комнату", f"room={tok}"),
                )
                return
            if room.guest_id is not None and room.guest_id != message.from_user.id:
                await message.answer(
                    "⛔ <b>В эту дуэль уже зашёл другой игрок!</b>\n\n"
                    "Одноразовая ссылка работает только для одного соперника.",
                    reply_markup=play_keyboard(),
                )
                return
            host = await s.get(User, room.host_id)
            host_car = await s.get(Car, host.selected_car_id) if (host and host.selected_car_id) else None
            plate = f" [{html.escape(host.plate)}]" if (host and host.plate) else ""
            dist_lbl = "4 км" if (room.distance or 402) >= 4000 else f"{room.distance or 402} м"
            ENV_RU = {
                "city": "🏢 Район", "industrial": "🏭 Промзона", "highway": "🌲 Трасса",
                "bridge": "🌉 Мост", "airport": "✈️ Аэродром", "village": "🏡 Деревня", "moscow": "🏙️ Сити",
            }
            await message.answer(
                f"⚔️ <b>Тебя зовут на онлайн-дуэль 1×1!</b>\n\n"
                f"Соперник: <b>{html.escape(host.first_name if host else 'Гонщик')}</b>{plate}\n"
                f"Машина: <b>{html.escape(host_car.name if host_car else '—')}</b>\n"
                f"Трасса: <b>{dist_lbl}</b> · {ENV_RU.get(room.env, room.env)}\n"
                "Заезд в реальном времени на интерес (без ставок, износа и кубков).\n\n"
                "Жми кнопку ниже, чтобы зайти в лобби 👇",
                reply_markup=play_keyboard("⚔️ Войти в онлайн-дуэль!", f"room={tok}"),
            )
            return

        if arg.startswith("duel_"):
            await message.answer(
                "⚔️ <b>Асинхронные дуэли заменены на онлайн-дуэли в реальном времени!</b>\n"
                "Создай комнату в игре и отправь другу свежую ссылку.",
                reply_markup=play_keyboard(),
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
        "Это <b>Драг на районе</b> — заезды на 402 м, 800 м и 4 км на отечественном автопроме.\n"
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
        if c.code in ADMIN_ONLY_CAR_CODES and c.id not in owned:
            continue
        if c.id in owned:
            sel = " ✅" if c.id == user.selected_car_id else ""
            bt = f" · ⏱ {best[c.id]:.3f} с" if c.id in best else ""
            lines.append(f"🚗 <b>{html.escape(c.name)}</b>{sel}\n     {c.power} л.с. · {c.weight} кг · класс {c.car_class}{bt}")
        else:
            if (c.price_crystals or 0) > 0:
                can = "💎" if ((user.crystals or 0) >= c.price_crystals and (user.level or 1) >= (c.min_level or 1)) else "🔒"
                lines.append(f"{can} {html.escape(c.name)} — {c.price_crystals} 💎 (ур. {c.min_level})\n     {c.power} л.с. · класс {c.car_class}")
            elif (c.min_rating or 0) > 0:
                can = "🏆" if (user.rating or 0) >= c.min_rating else "🔒"
                lines.append(f"{can} {html.escape(c.name)} — {c.min_rating} 🏆 (эксклюзив)\n     {c.power} л.с. · класс {c.car_class}")
            else:
                price = f"{c.price:,}".replace(",", " ")
                can = "🟢" if user.balance >= c.price else "🔒"
                lines.append(f"{can} {html.escape(c.name)} — {price} ₽ (ур. {c.min_level})\n     {c.power} л.с. · класс {c.car_class}")
    lines.append("\n✅ — выбрана · 🟢 — хватает денег · 🔒 — копи рубли")
    await message.answer("\n".join(lines), reply_markup=play_keyboard())


def _is_admin(message: Message) -> bool:
    return bool(message.from_user and message.from_user.id in ADMIN_TELEGRAM_IDS)


async def _deliver_admin_msg(bot: Bot, target_chat_id: int, src: Message, text: str | None) -> None:
    """Отправляет игроку текст, фото с подписью или копию реплай-сообщения."""
    if src.reply_to_message and not text and not src.photo:
        await bot.copy_message(
            chat_id=target_chat_id,
            from_chat_id=src.chat.id,
            message_id=src.reply_to_message.message_id,
        )
    elif src.photo:
        await bot.send_photo(
            chat_id=target_chat_id,
            photo=src.photo[-1].file_id,
            caption=html.escape(text) if text else None,
        )
    else:
        await bot.send_message(chat_id=target_chat_id, text=html.escape(text or ""))


@router.message(Command("admin"))
async def cmd_admin(message: Message):
    if not _is_admin(message):
        return
    base = (WEBAPP_URL or "").rstrip("/")
    if not base.startswith("https://"):
        await message.answer("⚠️ WEBAPP_URL не задан на сервере — не могу открыть веб-админку.")
        return
    kb = InlineKeyboardMarkup(inline_keyboard=[[
        InlineKeyboardButton(text="🛠️ Открыть веб-админку", web_app=WebAppInfo(url=f"{base}/admin"))
    ]])
    await message.answer(
        "👑 <b>Облачная веб-админка «Драг на районе»</b>\n"
        "Работает 24/7 с телефона и ПК · доступ закрыт по подписи Telegram строго для тебя 👇",
        reply_markup=kb,
    )


@router.message(Command("adminhelp"))
async def cmd_adminhelp(message: Message):
    if not _is_admin(message):
        return
    await message.answer(
        "👑 <b>Админ-команды бота (только для тебя):</b>\n\n"
        "• <code>/admin</code> — открыть веб-админку прямо в Telegram (24/7)\n"
        "• <code>/players</code> — список игроков с ID и @username\n"
        "• <code>/send ID текст</code> — написать конкретному игроку\n"
        "• <code>/send @username текст</code> — написать по юзернейму\n"
        "• <code>/sendall текст</code> — рассылка ВСЕМ реальным игрокам\n\n"
        "💡 <i>Фишки:</i>\n"
        "— Можно прикрепить фото и написать команду в подписи.\n"
        "— Или ответить (Reply) командой <code>/send ID</code> / <code>/sendall</code> на любое сообщение, фото, кружок, стикер или голос — бот перешлёт его от своего имени!"
    )


@router.message(Command("players"))
async def cmd_players(message: Message):
    if not _is_admin(message):
        return
    async with SessionLocal() as s:
        rows = (await s.scalars(
            select(User)
            .where(User.is_bot.is_(False), User.telegram_id > 10)
            .order_by(User.rating.desc(), User.telegram_id.asc())
            .limit(80)
        )).all()
    if not rows:
        await message.answer("Реальных игроков в базе пока нет.")
        return
    lines = [f"👥 <b>Игроки ({len(rows)}):</b>\n"]
    for u in rows:
        un = f" (@{html.escape(u.username)})" if u.username else ""
        lines.append(f"• <code>{u.telegram_id}</code> · <b>{html.escape(u.first_name or '—')}</b>{un} · {u.rating} 🏆")
    lines.append("\nНажми на ID, чтобы скопировать, затем: <code>/send ID текст</code>")
    await message.answer("\n".join(lines))


@router.message(Command("send"))
async def cmd_admin_send(message: Message, command: CommandObject):
    if not _is_admin(message):
        return
    raw = (command.args or "").strip()
    if not raw:
        await message.answer(
            "Формат: <code>/send ID текст</code> или <code>/send @username текст</code>\n"
            "Либо ответь (Reply) на сообщение/фото командой <code>/send ID</code>."
        )
        return
    parts = raw.split(maxsplit=1)
    target_tok = parts[0].strip()
    body_text = parts[1].strip() if len(parts) > 1 else ""
    if not body_text and not message.reply_to_message and not message.photo:
        await message.answer("❌ Укажи текст сообщения (или ответь командой на сообщение/фото).")
        return

    target_id: int | None = None
    target_label = target_tok
    async with SessionLocal() as s:
        if target_tok.lstrip("-").isdigit():
            target_id = int(target_tok)
            u = await s.get(User, target_id)
            if u:
                target_label = f"{html.escape(u.first_name or str(target_id))} (<code>{target_id}</code>)"
        else:
            uname = target_tok.lstrip("@").lower()
            u = await s.scalar(
                select(User).where(User.is_bot.is_(False), func.lower(User.username) == uname)
            )
            if not u:
                await message.answer(f"❌ Игрок <code>@{html.escape(uname)}</code> не найден в базе. Посмотри <code>/players</code>.")
                return
            target_id = u.telegram_id
            target_label = f"{html.escape(u.first_name or uname)} (@{html.escape(u.username or uname)}, <code>{target_id}</code>)"

    try:
        await _deliver_admin_msg(message.bot, target_id, message, body_text)
        await message.answer(f"✅ Отправлено игроку <b>{target_label}</b>!")
    except Exception as e:
        await message.answer(f"❌ Не удалось отправить игроку {target_label}:\n<code>{html.escape(str(e))}</code>")


@router.message(Command("sendall", "broadcast"))
async def cmd_admin_sendall(message: Message, command: CommandObject):
    if not _is_admin(message):
        return
    body_text = (command.args or "").strip()
    if not body_text and not message.reply_to_message and not message.photo:
        await message.answer(
            "Формат: <code>/sendall Текст для всех игроков</code>\n"
            "Либо ответь (Reply) на сообщение/фото командой <code>/sendall</code>."
        )
        return
    async with SessionLocal() as s:
        uids = (await s.scalars(
            select(User.telegram_id).where(User.is_bot.is_(False), User.telegram_id > 10)
        )).all()
    if not uids:
        await message.answer("В базе нет реальных игроков для рассылки.")
        return

    status = await message.answer(f"📢 Запускаю рассылку на <b>{len(uids)}</b> игроков…")
    sent, failed = 0, 0
    for uid in uids:
        try:
            await _deliver_admin_msg(message.bot, uid, message, body_text)
            sent += 1
        except Exception:
            failed += 1
        await asyncio.sleep(0.05)
    try:
        await status.edit_text(
            f"📢 <b>Рассылка завершена!</b>\n"
            f"✅ Доставлено: <b>{sent}</b> из {len(uids)}\n"
            f"❌ Не доставлено (бот заблокирован / ошибка): <b>{failed}</b>"
        )
    except Exception:
        await message.answer(f"📢 Готово! Доставлено: {sent}/{len(uids)}, ошибок: {failed}.")


@router.pre_checkout_query()
async def on_pre_checkout(query: PreCheckoutQuery):
    await query.answer(ok=True)


@router.message(F.successful_payment)
async def on_successful_payment(message: Message):
    sp = message.successful_payment
    payload = sp.invoice_payload or ""
    charge_id = sp.telegram_payment_charge_id

    # Бустер ×2 XP навсегда за 50 звёзд
    if payload.startswith("xp_boost:"):
        async with SessionLocal() as s:
            if await s.scalar(select(StarPayment).where(StarPayment.charge_id == charge_id)):
                return
            user = await upsert_user(s, _tg_user(message))
            user.xp_boost_x2 = True
            s.add(StarPayment(charge_id=charge_id, user_id=user.telegram_id,
                              stars=sp.total_amount, crystals=0))
            await s.commit()
        await message.answer(
            "⚡ <b>Бустер ×2 XP активирован навсегда!</b>\n"
            "Теперь ты получаешь <b>в 2 раза больше опыта</b> за каждый заезд в драге и бездорожье!",
            reply_markup=play_keyboard(),
        )
        return

    # Расширение хранилища номеров (10 / 50 слотов за 100 / 200 звёзд)
    if payload.startswith("plate_storage:"):
        parts = payload.split(":")
        if len(parts) < 3:
            return
        up = next((x for x in PLATE_STORAGE_UPGRADES if x["id"] == parts[2]), None)
        if not up:
            return
        async with SessionLocal() as s:
            if await s.scalar(select(StarPayment).where(StarPayment.charge_id == charge_id)):
                return
            user = await upsert_user(s, _tg_user(message))
            user.max_plates = max(int(getattr(user, "max_plates", None) or 3), int(up["slots"]))
            s.add(StarPayment(charge_id=charge_id, user_id=user.telegram_id,
                              stars=sp.total_amount, crystals=0))
            await s.commit()
        await message.answer(
            f"🔢 <b>Хранилище номеров расширено до {up['slots']} слотов навсегда!</b>\n"
            "Теперь ты можешь собирать ещё большую коллекцию крутых номеров РФ!",
            reply_markup=play_keyboard(),
        )
        return

    if not payload.startswith("crystals:"):
        return
    parts = payload.split(":")
    if len(parts) < 3:
        return
    pack = next((p for p in STAR_PACKS if p["id"] == parts[2]), None)
    if not pack:
        return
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
