"""ORM-модели (SQLAlchemy 2.0). Типы совместимы с SQLite и PostgreSQL."""
from datetime import datetime

from sqlalchemy import (JSON, BigInteger, Boolean, DateTime, Float, ForeignKey, Integer,
                        String, UniqueConstraint, func)
from sqlalchemy.orm import Mapped, mapped_column

from .config import START_BALANCE, START_RATING
from .database import Base


class Car(Base):
    __tablename__ = "cars"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    code: Mapped[str] = mapped_column(String(32), unique=True)      # ключ спрайта на фронте
    name: Mapped[str] = mapped_column(String(64))
    car_class: Mapped[str] = mapped_column(String(4))                # D / C / B / S
    power: Mapped[int] = mapped_column(Integer)                      # л.с.
    weight: Mapped[int] = mapped_column(Integer)                     # кг
    max_rpm: Mapped[int] = mapped_column(Integer)
    idle_rpm: Mapped[int] = mapped_column(Integer, default=850)
    gear_ratios: Mapped[list] = mapped_column(JSON)                  # [3.67, 2.10, ...]
    final_drive: Mapped[float] = mapped_column(Float)
    wheel_radius: Mapped[float] = mapped_column(Float)               # м
    grip: Mapped[float] = mapped_column(Float)                       # коэф. сцепления
    drive_factor: Mapped[float] = mapped_column(Float)               # доля веса на ведущих колёсах
    drag_area: Mapped[float] = mapped_column(Float)                  # Cx * S, м²
    price: Mapped[int] = mapped_column(Integer, default=0)
    price_crystals: Mapped[int] = mapped_column(Integer, default=0)
    min_level: Mapped[int] = mapped_column(Integer, default=1)
    min_rating: Mapped[int] = mapped_column(Integer, default=0)
    description: Mapped[str] = mapped_column(String(256), default="")


class User(Base):
    __tablename__ = "users"

    telegram_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    username: Mapped[str | None] = mapped_column(String(64), nullable=True)
    first_name: Mapped[str] = mapped_column(String(128), default="")
    photo_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    balance: Mapped[int] = mapped_column(Integer, default=START_BALANCE)
    crystals: Mapped[int] = mapped_column(Integer, default=0)
    xp: Mapped[int] = mapped_column(Integer, default=0)
    level: Mapped[int] = mapped_column(Integer, default=1)
    rating: Mapped[int] = mapped_column(Integer, default=START_RATING)
    selected_car_id: Mapped[int | None] = mapped_column(ForeignKey("cars.id"), nullable=True)
    races: Mapped[int] = mapped_column(Integer, default=0)
    wins: Mapped[int] = mapped_column(Integer, default=0)
    win_streak: Mapped[int] = mapped_column(Integer, default=0)
    best_streak: Mapped[int] = mapped_column(Integer, default=0)
    plate: Mapped[str | None] = mapped_column(String(24), nullable=True)
    pending_plate: Mapped[str | None] = mapped_column(String(24), nullable=True)
    owned_plates: Mapped[list] = mapped_column(JSON, default=list)
    max_plates: Mapped[int] = mapped_column(Integer, default=3)
    referred_by: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    referrals_count: Mapped[int] = mapped_column(Integer, default=0)
    bosses_defeated: Mapped[list] = mapped_column(JSON, default=list)
    achievements: Mapped[dict] = mapped_column(JSON, default=dict)
    energy: Mapped[int] = mapped_column(Integer, default=100)
    energy_updated_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    best_offroad_m: Mapped[int] = mapped_column(Integer, default=0)
    xp_boost_x2: Mapped[bool] = mapped_column(Boolean, default=False)
    last_wheel_day: Mapped[str | None] = mapped_column(String(10), nullable=True)
    ads_state: Mapped[dict] = mapped_column(JSON, default=dict)
    rub_x2_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    used_promos: Mapped[list] = mapped_column(JSON, default=list)
    is_bot: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class UserCar(Base):
    """Купленные игроком машины."""
    __tablename__ = "user_cars"
    __table_args__ = (UniqueConstraint("user_id", "car_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.telegram_id"), index=True)
    car_id: Mapped[int] = mapped_column(ForeignKey("cars.id"))
    tuning: Mapped[dict] = mapped_column(JSON, default=dict)


class RaceGhost(Base):
    __tablename__ = "races_ghosts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.telegram_id"), index=True)
    car_id: Mapped[int] = mapped_column(ForeignKey("cars.id"), index=True)
    distance: Mapped[int] = mapped_column(Integer, default=402, index=True)
    finish_time: Mapped[float] = mapped_column(Float)               # секунды
    telemetry_data: Mapped[list] = mapped_column(JSON)               # [[time_ms, distance_m], ...]
    tuning: Mapped[dict] = mapped_column(JSON, default=dict)
    rating_snapshot: Mapped[int] = mapped_column(Integer, default=START_RATING)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class Match(Base):
    """Выданный сервером соперник — защищает от подмены призрака клиентом."""
    __tablename__ = "matches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.telegram_id"), index=True)
    car_id: Mapped[int] = mapped_column(ForeignKey("cars.id"))
    tuning: Mapped[dict] = mapped_column(JSON, default=dict)
    distance: Mapped[int] = mapped_column(Integer, default=402)
    weather: Mapped[str] = mapped_column(String(16), default="clear")
    ghost_id: Mapped[int] = mapped_column(ForeignKey("races_ghosts.id"))
    opp_finish_time: Mapped[float | None] = mapped_column(Float, nullable=True)
    boss_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    is_duel: Mapped[bool] = mapped_column(Boolean, default=False)
    is_free: Mapped[bool] = mapped_column(Boolean, default=False)
    win_delta_preview: Mapped[int] = mapped_column(Integer, default=0)
    loss_delta_preview: Mapped[int] = mapped_column(Integer, default=0)
    streak_bonus_preview: Mapped[int] = mapped_column(Integer, default=0)
    rating_delta: Mapped[int] = mapped_column(Integer, default=0)
    trophy_saved: Mapped[bool] = mapped_column(Boolean, default=False)
    finished: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class PlateListing(Base):
    """Лот на торговой площадке номеров РФ."""
    __tablename__ = "plate_listings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    seller_id: Mapped[int] = mapped_column(ForeignKey("users.telegram_id"), index=True)
    plate: Mapped[str] = mapped_column(String(24), unique=True, index=True)
    rarity: Mapped[str] = mapped_column(String(16), default="common")
    currency: Mapped[str] = mapped_column(String(12), default="rub")  # "rub" | "crystals"
    price: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class DailyQuests(Base):
    """Ежедневные задания игрока (3 штуки на день: 1, 2, 3 кристалла)."""
    __tablename__ = "daily_quests"
    __table_args__ = (UniqueConstraint("user_id", "day"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.telegram_id"), index=True)
    day: Mapped[str] = mapped_column(String(10), index=True)          # YYYY-MM-DD
    quests: Mapped[list] = mapped_column(JSON, default=list)


class StarPayment(Base):
    """Учёт оплат Telegram Stars против повторного начисления."""
    __tablename__ = "star_payments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    charge_id: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.telegram_id"), index=True)
    stars: Mapped[int] = mapped_column(Integer)
    crystals: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class ChaseSession(Base):
    """Сессия бесконечной погони от ДПС со ставкой."""
    __tablename__ = "chase_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.telegram_id"), index=True)
    car_id: Mapped[int] = mapped_column(ForeignKey("cars.id"))
    bet: Mapped[int] = mapped_column(Integer, default=0)
    env: Mapped[str] = mapped_column(String(24), default="city")
    tod: Mapped[str] = mapped_column(String(16), default="night")
    finished: Mapped[bool] = mapped_column(Boolean, default=False)
    escaped: Mapped[bool] = mapped_column(Boolean, default=False)
    stars: Mapped[int] = mapped_column(Integer, default=1)
    distance: Mapped[int] = mapped_column(Integer, default=0)
    payout: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class OffroadSession(Base):
    """Сессия заезда по бездорожью (Hill Climb) с процедурным сидом и расходом энергии."""
    __tablename__ = "offroad_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.telegram_id"), index=True)
    car_id: Mapped[int] = mapped_column(ForeignKey("cars.id"))
    seed: Mapped[int] = mapped_column(Integer)
    biome: Mapped[str] = mapped_column(String(24), default="forest")
    tuning: Mapped[dict] = mapped_column(JSON, default=dict)
    with_reward: Mapped[bool] = mapped_column(Boolean, default=True)
    revived: Mapped[bool] = mapped_column(Boolean, default=False)
    finished: Mapped[bool] = mapped_column(Boolean, default=False)
    distance: Mapped[int] = mapped_column(Integer, default=0)
    payout: Mapped[int] = mapped_column(Integer, default=0)
    reason: Mapped[str] = mapped_column(String(32), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


class DuelRoom(Base):
    """Одноразовая онлайн-комната дуэли 1×1 в реальном времени (10 💎 платит создатель)."""
    __tablename__ = "duel_rooms"

    token: Mapped[str] = mapped_column(String(24), primary_key=True)
    host_id: Mapped[int] = mapped_column(ForeignKey("users.telegram_id"), index=True)
    guest_id: Mapped[int | None] = mapped_column(ForeignKey("users.telegram_id"), nullable=True, index=True)
    distance: Mapped[int] = mapped_column(Integer, default=402)
    env: Mapped[str] = mapped_column(String(24), default="city")
    weather: Mapped[str] = mapped_column(String(16), default="clear")
    tod: Mapped[str] = mapped_column(String(16), default="day")
    cost_crystals: Mapped[int] = mapped_column(Integer, default=10)
    refunded: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(16), default="waiting", index=True)
    winner_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    host_time: Mapped[float | None] = mapped_column(Float, nullable=True)
    guest_time: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
