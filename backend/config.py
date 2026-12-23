"""Конфигурация приложения (читается из .env)."""
import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
LOCAL_OFFLINE: bool = os.getenv("LOCAL_OFFLINE", "0").lower() in ("1", "true", "yes")
if not LOCAL_OFFLINE:
    load_dotenv(BASE_DIR / ".env")

BOT_TOKEN: str = "" if LOCAL_OFFLINE else os.getenv("BOT_TOKEN", "").strip()
BOT_USERNAME: str = os.getenv("BOT_USERNAME", "ColodkaProductionRacebot").strip().lstrip("@")
WEBAPP_URL: str = "" if LOCAL_OFFLINE else os.getenv("WEBAPP_URL", "").strip()          # https://xxxx.ngrok-free.app
DATABASE_URL: str = (
    f"sqlite+aiosqlite:///{BASE_DIR / 'drag_local_dev.db'}"
    if LOCAL_OFFLINE
    else os.getenv("DATABASE_URL", f"sqlite+aiosqlite:///{BASE_DIR / 'drag.db'}")
)
DEV_MODE: bool = True if LOCAL_OFFLINE else (os.getenv("DEV_MODE", "true").lower() in ("1", "true", "yes"))
RUN_BOT: bool = False if LOCAL_OFFLINE else (os.getenv("RUN_BOT", "true").lower() in ("1", "true", "yes"))
DEV_SECRET_CODE: str = os.getenv("DEV_SECRET_CODE", "колодка777").strip()
_admin_ids_raw: str = os.getenv("ADMIN_TELEGRAM_IDS", "1323655629")
ADMIN_TELEGRAM_IDS: frozenset[int] = frozenset(
    int(x.strip()) for x in _admin_ids_raw.split(",") if x.strip().isdigit()
)
INITDATA_MAX_AGE: int = int(os.getenv("INITDATA_MAX_AGE", "86400"))  # сек
HOST: str = os.getenv("HOST", "0.0.0.0")
PORT: int = int(os.getenv("PORT", "8000"))

FRONTEND_DIR = BASE_DIR / "frontend"

# Игровой баланс
START_BALANCE = 3000
START_RATING = 1000
PLATE_BOX_PRICE = 1
PLATE_SELL_PRICE = 80
MAX_OWNED_PLATES = 3
MAX_LEVEL = 30
REF_BONUS_CRYSTALS = 20
DEV_USER_ID = 1  # пользователь для теста в обычном браузере (DEV_MODE)
MATCH_TTL_SEC = 900
DUEL_ROOM_CRYSTALS = 10
DUEL_ROOM_TTL_SEC = 600
ADSGRAM_BLOCK_ID: str = os.getenv("ADSGRAM_BLOCK_ID", "66500").strip()
ADSGRAM_SECRET: str = os.getenv("ADSGRAM_SECRET", "cp9f4k2m8x").strip()
