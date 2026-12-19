"""Онлайн-дуэли 1×1 в реальном времени через WebSocket (одноразовые комнаты за 10 💎).

Архитектура рассчитана на десятки одновременных заездов в одном async-процессе:
- Во время самой гонки НЕТ обращений к БД — вся телеметрия идёт в памяти (RAM).
- У каждой комнаты свой asyncio.Lock (комнаты не блокируют друг друга).
- Античит-валидация телеметрии (CPU) вынесена в asyncio.to_thread.
- Отправка в WebSocket защищена коротким таймаутом, чтобы «зависший» мобильный клиент не тормозил других.
- При выходе из ожидания, таймауте или рестарте сервера 10 💎 гарантированно возвращаются создателю,
  а одноразовая ссылка немедленно отключается.
"""
import asyncio
import json
import logging
import random
import secrets
import time
from dataclasses import dataclass, field

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .auth import InitDataError, get_current_user, parse_unverified, upsert_user, validate_init_data
from .config import BOT_TOKEN, DEV_MODE, DEV_USER_ID, DUEL_ROOM_CRYSTALS, DUEL_ROOM_TTL_SEC
from .database import SessionLocal, get_session
from .game_logic import apply_tuning, normalize_tuning, validate_telemetry
from .models import Car, DuelRoom, User, UserCar
from .seed import car_dict

log = logging.getLogger("duels")
router = APIRouter()

VALID_DISTANCES = (402, 800, 4000)
VALID_ENVS = ("city", "industrial", "highway", "bridge", "airport", "village", "moscow")
VALID_WEATHERS = ("clear", "rain", "snow")
VALID_TODS = ("day", "sunset", "night")

DC_GRACE_SEC = 8.0


class CreateDuelRoomIn(BaseModel):
    distance: int = 402
    env: str = "city"
    weather: str = "random"   # random | clear | rain | snow
    tod: str = "random"       # random | day | sunset | night
    pay_with: str = "crystals"  # crystals | ad


@dataclass
class PlayerSlot:
    user_id: int
    name: str
    username: str | None
    photo_url: str | None
    rating: int
    plate: str | None
    car: dict
    ready: bool = False
    ws: WebSocket | None = None
    connected: bool = False
    finished_payload: dict | None = None

    def public_dict(self) -> dict:
        return {
            "id": self.user_id,
            "name": self.name,
            "username": self.username,
            "photo_url": self.photo_url,
            "rating": self.rating,
            "plate": self.plate,
            "car": self.car,
            "ready": self.ready,
            "connected": self.connected,
        }


@dataclass
class LiveRoom:
    token: str
    host_id: int
    distance: int
    env: str
    weather: str
    tod: str
    cost_crystals: int
    host: PlayerSlot
    guest_id: int | None = None
    guest: PlayerSlot | None = None
    status: str = "waiting"  # waiting | racing | finished | cancelled
    created_mono: float = field(default_factory=time.monotonic)
    started_mono: float | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    race_watchdog: asyncio.Task | None = None
    finish_wait_task: asyncio.Task | None = None
    dc_tasks: dict[int, asyncio.Task] = field(default_factory=dict)

    def slot_for(self, uid: int) -> PlayerSlot | None:
        if self.host and self.host.user_id == uid:
            return self.host
        if self.guest and self.guest.user_id == uid:
            return self.guest
        return None

    def other_slot(self, uid: int) -> PlayerSlot | None:
        if self.host and self.host.user_id == uid:
            return self.guest
        if self.guest and self.guest.user_id == uid:
            return self.host
        return None

    def lobby_payload(self) -> dict:
        return {
            "token": self.token,
            "status": self.status,
            "distance": self.distance,
            "env": self.env,
            "weather": self.weather,
            "tod": self.tod,
            "cost_crystals": self.cost_crystals,
            "host": self.host.public_dict(),
            "guest": self.guest.public_dict() if self.guest else None,
        }


async def _load_tuned_car(s: AsyncSession, user: User) -> dict:
    car = await s.get(Car, user.selected_car_id) if user.selected_car_id else None
    if not car:
        raise HTTPException(400, "Сначала выбери машину в гараже")
    uc = await s.scalar(select(UserCar).where(UserCar.user_id == user.telegram_id, UserCar.car_id == car.id))
    t = normalize_tuning(uc.tuning if uc else None)
    eng_car = None
    ecid = t.get("engine_car_id")
    if ecid and ecid != car.id:
        c_obj = await s.get(Car, ecid)
        if c_obj:
            eng_car = car_dict(c_obj)
    return apply_tuning(car_dict(car), t, engine_car=eng_car)


async def _make_slot(s: AsyncSession, user: User) -> PlayerSlot:
    tuned = await _load_tuned_car(s, user)
    return PlayerSlot(
        user_id=user.telegram_id,
        name=user.first_name or user.username or "Гонщик",
        username=user.username,
        photo_url=user.photo_url,
        rating=int(user.rating or 0),
        plate=user.plate,
        car=tuned,
    )


async def _safe_send(ws: WebSocket | None, data: dict | str) -> bool:
    if ws is None:
        return False
    try:
        raw = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        await asyncio.wait_for(ws.send_text(raw), timeout=1.5)
        return True
    except Exception:
        return False


async def _safe_close(ws: WebSocket | None, code: int = 1000, reason: str = "") -> None:
    if ws is None:
        return
    try:
        await asyncio.wait_for(ws.close(code=code, reason=reason), timeout=1.0)
    except Exception:
        pass


class DuelHub:
    def __init__(self) -> None:
        self.rooms: dict[str, LiveRoom] = {}
        self._sweep_task: asyncio.Task | None = None

    def start_background(self) -> None:
        if self._sweep_task is None or self._sweep_task.done():
            self._sweep_task = asyncio.create_task(self._sweep_loop())

    async def stop_background(self) -> None:
        if self._sweep_task:
            self._sweep_task.cancel()
            try:
                await self._sweep_task
            except asyncio.CancelledError:
                pass
            self._sweep_task = None
        for room in list(self.rooms.values()):
            self._cancel_timers(room)

    def _cancel_timers(self, room: LiveRoom) -> None:
        if room.race_watchdog and not room.race_watchdog.done():
            room.race_watchdog.cancel()
        if room.finish_wait_task and not room.finish_wait_task.done():
            room.finish_wait_task.cancel()
        for t in list(room.dc_tasks.values()):
            if not t.done():
                t.cancel()
        room.dc_tasks.clear()

    async def recover_stale_rooms(self) -> int:
        """При запуске сервера возвращает 10 💎 создателям всех незапущенных комнат от прошлой сессии."""
        refunded_cnt = 0
        async with SessionLocal() as s:
            rows = (await s.scalars(select(DuelRoom).where(DuelRoom.status == "waiting"))).all()
            for r in rows:
                r.status = "cancelled"
                if not r.refunded and r.cost_crystals > 0:
                    host = await s.get(User, r.host_id)
                    if host:
                        host.crystals = (host.crystals or 0) + r.cost_crystals
                    r.refunded = True
                    refunded_cnt += 1
            if rows:
                await s.commit()
        if refunded_cnt:
            log.info("DuelHub startup recovery: refunded %d stale waiting rooms", refunded_cnt)
        return refunded_cnt

    async def _sweep_loop(self) -> None:
        while True:
            await asyncio.sleep(15)
            now = time.monotonic()
            expired = [
                tok for tok, r in list(self.rooms.items())
                if r.status == "waiting" and (now - r.created_mono) > DUEL_ROOM_TTL_SEC
            ]
            for tok in expired:
                try:
                    await self.cancel_room(tok, by_uid=None, reason="timeout")
                except Exception as e:
                    log.warning("Sweep cancel failed for %s: %s", tok, e)

    async def cancel_host_waiting_rooms(self, host_id: int) -> int:
        """Если создатель уже держал открытую комнату ожидания — закрываем её и возвращаем 10 💎."""
        total = 0
        for tok, r in list(self.rooms.items()):
            if r.host_id == host_id and r.status == "waiting":
                res = await self.cancel_room(tok, by_uid=host_id, reason="replaced")
                total += res.get("crystals_refunded", 0)
        return total

    async def create_room(
        self, s: AsyncSession, user: User, distance: int, env: str, weather: str, tod: str, pay_with: str = "crystals"
    ) -> LiveRoom:
        mode = "ad" if pay_with == "ad" else "crystals"
        allow_dev_bypass = bool(DEV_MODE and not BOT_TOKEN)

        if mode == "ad":
            from .api import _norm_ads_state
            await s.refresh(user)
            st_check = _norm_ads_state(user)
            if st_check["credits"] < 1 and not allow_dev_bypass:
                raise HTTPException(409, "Ожидаем подтверждение просмотра от Adsgram…")

        # Авто-возврат за предыдущую незапущенную комнату этого создателя (если была)
        await self.cancel_host_waiting_rooms(user.telegram_id)
        await s.refresh(user)

        if mode == "ad":
            from .api import _norm_ads_state
            st = _norm_ads_state(user)
            if st["credits"] < 1 and not allow_dev_bypass:
                raise HTTPException(409, "Ожидаем подтверждение просмотра от Adsgram…")
            if st["credits"] >= 1:
                st["credits"] = max(0, st["credits"] - 1)
            st["counts"]["duel_create"] = int(st["counts"].get("duel_create", 0)) + 1
            user.ads_state = dict(st)
            room_cost = 0
        else:
            if (user.crystals or 0) < DUEL_ROOM_CRYSTALS:
                raise HTTPException(
                    400,
                    f"Не хватает {DUEL_ROOM_CRYSTALS - (user.crystals or 0)} 💎 (создание дуэли стоит {DUEL_ROOM_CRYSTALS} 💎)",
                )
            user.crystals = (user.crystals or 0) - DUEL_ROOM_CRYSTALS
            room_cost = DUEL_ROOM_CRYSTALS

        host_slot = await _make_slot(s, user)
        dist = distance if distance in VALID_DISTANCES else 402
        env_clean = env if env in VALID_ENVS else "city"
        w_clean = weather if weather in VALID_WEATHERS else (
            "clear" if (r := random.random()) < 0.55 else ("rain" if r < 0.80 else "snow")
        )
        t_clean = tod if tod in VALID_TODS else random.choice(VALID_TODS)

        token = secrets.token_urlsafe(9).replace("-", "a").replace("_", "b")[:12]
        db_room = DuelRoom(
            token=token,
            host_id=user.telegram_id,
            distance=dist,
            env=env_clean,
            weather=w_clean,
            tod=t_clean,
            cost_crystals=room_cost,
            refunded=(room_cost == 0),
            status="waiting",
        )
        s.add(db_room)
        await s.commit()

        live = LiveRoom(
            token=token,
            host_id=user.telegram_id,
            distance=dist,
            env=env_clean,
            weather=w_clean,
            tod=t_clean,
            cost_crystals=room_cost,
            host=host_slot,
        )
        self.rooms[token] = live
        return live

    async def cancel_room(self, token: str, by_uid: int | None, reason: str = "host_left") -> dict:
        room = self.rooms.get(token)
        refunded = 0
        if room is not None:
            async with room.lock:
                if room.status != "waiting":
                    return {"ok": False, "refunded": False, "crystals_refunded": 0, "status": room.status}
                room.status = "cancelled"
                self._cancel_timers(room)
                host_ws = room.host.ws if room.host else None
                guest_ws = room.guest.ws if room.guest else None
                self.rooms.pop(token, None)
        else:
            host_ws = guest_ws = None

        async with SessionLocal() as s:
            db_room = await s.get(DuelRoom, token)
            if db_room and db_room.status == "waiting":
                db_room.status = "cancelled"
                if not db_room.refunded and db_room.cost_crystals > 0:
                    host_u = await s.get(User, db_room.host_id)
                    if host_u:
                        host_u.crystals = (host_u.crystals or 0) + db_room.cost_crystals
                    db_room.refunded = True
                    refunded = db_room.cost_crystals
                await s.commit()

        msg_host = (
            f"Комната закрыта. {refunded} 💎 возвращены на твой счёт, ссылка отключена."
            if refunded else "Комната закрыта, ссылка отключена."
        )
        if reason == "guest_left":
            msg_host = (
                f"Соперник вышел из комнаты. Ссылка отключена, {refunded} 💎 возвращены на твой счёт!"
                if refunded else "Соперник вышел из комнаты. Ссылка отключена."
            )
        elif reason == "timeout":
            msg_host = (
                f"Время ожидания истекло. Ссылка отключена, {refunded} 💎 возвращены на счёт."
                if refunded else "Время ожидания истекло."
            )
        msg_guest = (
            "Создатель закрыл комнату. Ссылка больше не действует."
            if reason != "timeout" else "Время ожидания комнаты истекло."
        )

        await asyncio.gather(
            _safe_send(host_ws, {"type": "cancelled", "reason": reason, "refunded": refunded, "message": msg_host}),
            _safe_send(guest_ws, {"type": "cancelled", "reason": reason, "refunded": 0, "message": msg_guest}),
            return_exceptions=True,
        )
        await asyncio.gather(_safe_close(host_ws, 1000), _safe_close(guest_ws, 1000), return_exceptions=True)
        return {"ok": True, "refunded": refunded > 0, "crystals_refunded": refunded, "reason": reason}

    async def broadcast_lobby(self, room: LiveRoom) -> None:
        payload = {"type": "lobby", "room": room.lobby_payload()}
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        await asyncio.gather(
            _safe_send(room.host.ws if room.host else None, raw),
            _safe_send(room.guest.ws if room.guest else None, raw),
            return_exceptions=True,
        )

    async def _start_race_locked(self, room: LiveRoom) -> None:
        room.status = "racing"
        room.started_mono = time.monotonic()
        async with SessionLocal() as s:
            db_room = await s.get(DuelRoom, room.token)
            if db_room:
                db_room.status = "racing"
                await s.commit()

        start_msg = {
            "type": "start",
            "countdown_ms": 3600,
            "distance": room.distance,
            "env": room.env,
            "weather": room.weather,
            "tod": room.tod,
            "host": room.host.public_dict(),
            "guest": room.guest.public_dict() if room.guest else None,
        }
        raw = json.dumps(start_msg, ensure_ascii=False, separators=(",", ":"))
        await asyncio.gather(
            _safe_send(room.host.ws, raw),
            _safe_send(room.guest.ws if room.guest else None, raw),
            return_exceptions=True,
        )

        # Страховочный таймер на всю гонку (на случай если оба клиента молча исчезли)
        max_sec = 640.0 if room.distance >= 4000 else (120.0 if room.distance >= 800 else 80.0)
        room.race_watchdog = asyncio.create_task(self._race_watchdog(room.token, max_sec))

    async def _race_watchdog(self, token: str, delay_sec: float) -> None:
        try:
            await asyncio.sleep(delay_sec)
        except asyncio.CancelledError:
            return
        room = self.rooms.get(token)
        if not room:
            return
        async with room.lock:
            if room.status != "racing":
                return
            for sl in (room.host, room.guest):
                if sl and sl.finished_payload is None:
                    sl.finished_payload = {
                        "finished": False, "finish_time": None, "valid": False,
                        "error": "время заезда истекло", "trap_kmh": 0.0,
                        "perfect_shifts": 0, "launch": None,
                    }
            await self._finalize_race_locked(room)

    async def _finish_wait_timeout(self, token: str, delay_sec: float) -> None:
        try:
            await asyncio.sleep(delay_sec)
        except asyncio.CancelledError:
            return
        room = self.rooms.get(token)
        if not room:
            return
        async with room.lock:
            if room.status != "racing":
                return
            for sl in (room.host, room.guest):
                if sl and sl.finished_payload is None:
                    sl.finished_payload = {
                        "finished": False, "finish_time": None, "valid": False,
                        "error": "не уложился в лимит после финиша соперника", "trap_kmh": 0.0,
                        "perfect_shifts": 0, "launch": None,
                    }
            await self._finalize_race_locked(room)

    async def _dc_grace_timeout(self, token: str, uid: int) -> None:
        try:
            await asyncio.sleep(DC_GRACE_SEC)
        except asyncio.CancelledError:
            return
        room = self.rooms.get(token)
        if not room:
            return
        async with room.lock:
            room.dc_tasks.pop(uid, None)
            if room.status != "racing":
                return
            sl = room.slot_for(uid)
            other = room.other_slot(uid)
            if not sl or sl.connected or sl.finished_payload is not None:
                return
            sl.finished_payload = {
                "finished": False, "finish_time": None, "valid": False,
                "error": "разрыв связи", "trap_kmh": 0.0,
                "perfect_shifts": 0, "launch": None,
            }
            # Если соперник ещё едет — объявляем ему техпобеду сразу (не заставляем доезжать в пустоту)
            if other and other.finished_payload is None:
                other.finished_payload = {
                    "finished": True, "finish_time": None, "valid": True,
                    "error": None, "trap_kmh": 0.0,
                    "perfect_shifts": 0, "launch": None, "tech_win": True,
                }
            await self._finalize_race_locked(room)

    async def handle_finish(self, room: LiveRoom, uid: int, msg: dict) -> None:
        sl = room.slot_for(uid)
        if not sl:
            return
        finished = bool(msg.get("finished"))
        ft_raw = msg.get("finish_time")
        tel = msg.get("telemetry")
        trap_kmh = float(msg.get("trap_kmh") or 0.0)
        perfect_shifts = int(msg.get("perfect_shifts") or 0)
        launch = msg.get("launch")

        valid = False
        err = None
        ft = None
        if finished and isinstance(ft_raw, (int, float)) and tel:
            # Античит-проверка выполняется в threadpool, не блокируя event loop остальных дуэлей!
            err = await asyncio.to_thread(
                validate_telemetry, sl.car, float(ft_raw), tel,
                distance=room.distance, weather=room.weather,
            )
            if err is None:
                valid = True
                ft = round(float(ft_raw), 3)
        else:
            err = "сход с дистанции"

        async with room.lock:
            if room.status != "racing":
                return
            if sl.finished_payload is not None:
                return
            sl.finished_payload = {
                "finished": finished,
                "finish_time": ft,
                "valid": valid,
                "error": err,
                "trap_kmh": round(trap_kmh, 1),
                "perfect_shifts": perfect_shifts,
                "launch": launch,
            }
            other = room.other_slot(uid)
            if other:
                await _safe_send(other.ws, {
                    "type": "opp_finished",
                    "finish_time": ft,
                    "finished": finished,
                    "valid": valid,
                })
            if room.host.finished_payload is not None and room.guest and room.guest.finished_payload is not None:
                await self._finalize_race_locked(room)
            elif room.finish_wait_task is None:
                wait_s = 180.0 if room.distance >= 4000 else 45.0
                room.finish_wait_task = asyncio.create_task(self._finish_wait_timeout(room.token, wait_s))

    async def _finalize_race_locked(self, room: LiveRoom) -> None:
        if room.status == "finished":
            return
        room.status = "finished"
        self._cancel_timers(room)

        hf = room.host.finished_payload or {"finished": False, "finish_time": None, "valid": False, "error": "сход"}
        gf = (room.guest.finished_payload if room.guest else None) or {"finished": False, "finish_time": None, "valid": False, "error": "сход"}

        winner_id: int | None = None
        h_ok = bool(hf.get("valid"))
        g_ok = bool(gf.get("valid"))
        if h_ok and not g_ok:
            winner_id = room.host.user_id
        elif g_ok and not h_ok and room.guest:
            winner_id = room.guest.user_id
        elif h_ok and g_ok and room.guest:
            ht = hf.get("finish_time")
            gt = gf.get("finish_time")
            if ht is not None and gt is not None:
                if ht < gt:
                    winner_id = room.host.user_id
                elif gt < ht:
                    winner_id = room.guest.user_id
            elif hf.get("tech_win"):
                winner_id = room.host.user_id
            elif gf.get("tech_win"):
                winner_id = room.guest.user_id

        # Без износа, без кубков, без ставок — фиксируем только итог самой комнаты в БД
        async with SessionLocal() as s:
            db_room = await s.get(DuelRoom, room.token)
            if db_room:
                db_room.status = "finished"
                db_room.winner_id = winner_id
                db_room.host_time = hf.get("finish_time")
                db_room.guest_time = gf.get("finish_time")
                await s.commit()

        result_payload = {
            "type": "result",
            "token": room.token,
            "distance": room.distance,
            "env": room.env,
            "weather": room.weather,
            "tod": room.tod,
            "winner_id": winner_id,
            "host": {
                "id": room.host.user_id,
                "name": room.host.name,
                "car_name": room.host.car.get("name", ""),
                **hf,
            },
            "guest": {
                "id": room.guest.user_id if room.guest else None,
                "name": room.guest.name if room.guest else "Соперник",
                "car_name": room.guest.car.get("name", "") if room.guest else "",
                **gf,
            },
        }
        raw = json.dumps(result_payload, ensure_ascii=False, separators=(",", ":"))
        await asyncio.gather(
            _safe_send(room.host.ws, raw),
            _safe_send(room.guest.ws if room.guest else None, raw),
            return_exceptions=True,
        )
        self.rooms.pop(room.token, None)


hub = DuelHub()


# ---------- REST эндпоинты управления комнатой ----------
@router.post("/api/duel/create")
async def api_duel_create(
    body: CreateDuelRoomIn,
    user: User = Depends(get_current_user),
    s: AsyncSession = Depends(get_session),
):
    from .api import user_payload
    live = await hub.create_room(s, user, body.distance, body.env, body.weather, body.tod, body.pay_with)
    return {
        "ok": True,
        "token": live.token,
        "room": live.lobby_payload(),
        "user": await user_payload(s, user),
    }


@router.post("/api/duel/{token}/cancel")
async def api_duel_cancel(
    token: str,
    user: User = Depends(get_current_user),
    s: AsyncSession = Depends(get_session),
):
    from .api import user_payload
    db_room = await s.get(DuelRoom, token)
    if not db_room:
        raise HTTPException(404, "Комната не найдена")
    if user.telegram_id not in (db_room.host_id, db_room.guest_id):
        raise HTTPException(403, "Нет доступа к этой комнате")
    reason = "host_left" if user.telegram_id == db_room.host_id else "guest_left"
    res = await hub.cancel_room(token, by_uid=user.telegram_id, reason=reason)
    await s.refresh(user)
    return {**res, "user": await user_payload(s, user)}


@router.get("/api/duel/{token}")
async def api_duel_info(token: str, user: User = Depends(get_current_user), s: AsyncSession = Depends(get_session)):
    live = hub.rooms.get(token)
    if live:
        return {"exists": True, "room": live.lobby_payload()}
    db_room = await s.get(DuelRoom, token)
    if not db_room:
        return {"exists": False, "status": "not_found"}
    return {"exists": True, "status": db_room.status}


# ---------- WebSocket для лобби и заезда в реальном времени ----------
async def _auth_ws_user(init_data: str | None, dev_uid: int | None = None) -> User:
    if init_data:
        if BOT_TOKEN:
            tg_user = validate_init_data(init_data, BOT_TOKEN)
        elif DEV_MODE:
            tg_user = parse_unverified(init_data)
        else:
            raise InitDataError("BOT_TOKEN не задан")
    elif DEV_MODE:
        uid = int(dev_uid) if dev_uid else DEV_USER_ID
        tg_user = {"id": uid, "first_name": f"Dev Racer {uid}", "username": f"dev_{uid}"}
    else:
        raise InitDataError("Откройте игру через Telegram")
    async with SessionLocal() as s:
        return await upsert_user(s, tg_user)


@router.websocket("/ws/duel/{token}")
async def ws_duel(ws: WebSocket, token: str):
    await ws.accept()
    uid: int | None = None
    room: LiveRoom | None = None

    try:
        # 1) Первое сообщение — авторизация
        try:
            raw = await asyncio.wait_for(ws.receive_text(), timeout=8.0)
            auth_msg = json.loads(raw)
        except Exception:
            await _safe_send(ws, {"type": "error", "code": "auth_timeout", "message": "Таймаут авторизации"})
            await _safe_close(ws, 4001)
            return

        if auth_msg.get("type") != "auth":
            await _safe_send(ws, {"type": "error", "code": "auth_required", "message": "Требуется авторизация"})
            await _safe_close(ws, 4001)
            return

        try:
            user = await _auth_ws_user(auth_msg.get("init_data"), auth_msg.get("dev_uid"))
        except Exception as e:
            await _safe_send(ws, {"type": "error", "code": "auth_failed", "message": f"Авторизация не пройдена: {e}"})
            await _safe_close(ws, 4001)
            return

        uid = user.telegram_id
        room = hub.rooms.get(token)
        if room is None:
            await _safe_send(ws, {
                "type": "error", "code": "closed",
                "message": "Эта ссылка на дуэль уже использована или комната закрыта.",
            })
            await _safe_close(ws, 4004)
            return

        # 2) Вход в комнату (одноразовая привязка гостя!)
        async with room.lock:
            if room.status in ("cancelled", "finished"):
                await _safe_send(ws, {
                    "type": "error", "code": "closed",
                    "message": "Эта ссылка на дуэль уже использована или комната закрыта.",
                })
                await _safe_close(ws, 4004)
                return

            if uid == room.host_id:
                async with SessionLocal() as s:
                    u_fresh = await s.get(User, uid)
                    if u_fresh:
                        fresh_slot = await _make_slot(s, u_fresh)
                        if room.status == "waiting":
                            fresh_slot.ready = room.host.ready
                            room.host = fresh_slot
                old_ws = room.host.ws
                room.host.ws = ws
                room.host.connected = True
                if old_ws and old_ws is not ws:
                    await _safe_close(old_ws, 4000, "replaced")
            elif room.guest_id is None and room.status == "waiting":
                # Первый зашедший друг занимает единственный гостевой слот навсегда!
                async with SessionLocal() as s:
                    u_fresh = await s.get(User, uid)
                    guest_slot = await _make_slot(s, u_fresh)
                    db_room = await s.get(DuelRoom, token)
                    if not db_room or db_room.status != "waiting" or (db_room.guest_id is not None and db_room.guest_id != uid):
                        await _safe_send(ws, {
                            "type": "error", "code": "taken",
                            "message": "В эту дуэль уже зашёл другой игрок! Ссылка работает ровно 1 раз.",
                        })
                        await _safe_close(ws, 4003)
                        return
                    db_room.guest_id = uid
                    await s.commit()
                room.guest_id = uid
                room.guest = guest_slot
                room.guest.ws = ws
                room.guest.connected = True
            elif room.guest_id == uid and room.guest is not None:
                if room.status == "waiting":
                    async with SessionLocal() as s:
                        u_fresh = await s.get(User, uid)
                        if u_fresh:
                            fresh_slot = await _make_slot(s, u_fresh)
                            fresh_slot.ready = room.guest.ready
                            room.guest = fresh_slot
                old_ws = room.guest.ws
                room.guest.ws = ws
                room.guest.connected = True
                if old_ws and old_ws is not ws:
                    await _safe_close(old_ws, 4000, "replaced")
            else:
                await _safe_send(ws, {
                    "type": "error", "code": "taken",
                    "message": "В эту дуэль уже зашёл другой игрок! Ссылка работает ровно 1 раз.",
                })
                await _safe_close(ws, 4003)
                return

            # Отменяем таймер обрыва, если игрок успел переподключиться во время гонки
            dc_t = room.dc_tasks.pop(uid, None)
            if dc_t and not dc_t.done():
                dc_t.cancel()
                other = room.other_slot(uid)
                if other:
                    await _safe_send(other.ws, {"type": "opp_reconnected"})

            role = "host" if uid == room.host_id else "guest"
            await _safe_send(ws, {"type": "joined", "role": role, "uid": uid, "room": room.lobby_payload()})
            if room.status == "waiting":
                await hub.broadcast_lobby(room)

        # 3) Основной цикл приёма сообщений
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            mtype = msg.get("type")

            if mtype == "ping":
                await _safe_send(ws, {"type": "pong", "ts": msg.get("ts")})
                continue

            if mtype == "state":
                # Быстрый путь без lock и без БД: пересылаем живую телеметрию сопернику напрямую!
                if room.status == "racing":
                    other = room.other_slot(uid)
                    if other and other.ws:
                        relay = {
                            "type": "opp_state",
                            "t": round(float(msg.get("t") or 0.0), 3),
                            "d": round(float(msg.get("d") or 0.0), 2),
                            "v": round(float(msg.get("v") or 0.0), 2),
                            "rpm": int(msg.get("rpm") or 0),
                            "nitro": bool(msg.get("nitro")),
                            "spin": bool(msg.get("spin")),
                            "fin": bool(msg.get("fin")),
                        }
                        await _safe_send(other.ws, relay)
                continue

            if mtype == "sgu":
                if room.status == "racing":
                    other = room.other_slot(uid)
                    if other and other.ws:
                        await _safe_send(other.ws, {"type": "opp_sgu"})
                continue

            if mtype == "ready":
                async with room.lock:
                    if room.status != "waiting":
                        continue
                    sl = room.slot_for(uid)
                    if not sl:
                        continue
                    sl.ready = bool(msg.get("ready"))
                    await hub.broadcast_lobby(room)
                    if (
                        room.host and room.guest
                        and room.host.ready and room.guest.ready
                        and room.host.connected and room.guest.connected
                        and room.host.ws and room.guest.ws
                    ):
                        await hub._start_race_locked(room)
                continue

            if mtype == "leave":
                if room.status == "waiting":
                    reason = "host_left" if uid == room.host_id else "guest_left"
                    await hub.cancel_room(token, by_uid=uid, reason=reason)
                    return
                elif room.status == "racing":
                    await hub.handle_finish(room, uid, {"finished": False})
                    return
                continue

            if mtype == "finish":
                if room.status == "racing":
                    await hub.handle_finish(room, uid, msg)
                continue

    except WebSocketDisconnect:
        pass
    except Exception as e:
        log.warning("ws_duel error (token=%s, uid=%s): %s", token, uid, e)
    finally:
        if room is not None and uid is not None:
            async with room.lock:
                sl = room.slot_for(uid)
                if sl and sl.ws is ws:
                    sl.ws = None
                    sl.connected = False
                    if room.status == "waiting":
                        # Не отменяем комнату сразу при моргании сети / переключении в Telegram Share!
                        # Просто сбрасываем ready и обновляем статус в лобби.
                        sl.ready = False
                        await hub.broadcast_lobby(room)
                    elif room.status == "racing" and sl.finished_payload is None:
                        other = room.other_slot(uid)
                        if other:
                            await _safe_send(other.ws, {"type": "opp_dc", "grace_sec": int(DC_GRACE_SEC)})
                        old_t = room.dc_tasks.pop(uid, None)
                        if old_t and not old_t.done():
                            old_t.cancel()
                        room.dc_tasks[uid] = asyncio.create_task(hub._dc_grace_timeout(room.token, uid))
