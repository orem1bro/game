"""Точка входа: FastAPI (API + раздача фронтенда) и бот в одном процессе.
Запуск:  python -m backend.main"""
import asyncio
import logging
from contextlib import asynccontextmanager, suppress

import uvicorn
from fastapi import FastAPI, Request
from fastapi.staticfiles import StaticFiles

from .admin_web import router as admin_router
from .api import router as api_router
from .bot import run_bot
from .config import BOT_TOKEN, FRONTEND_DIR, HOST, PORT, RUN_BOT
from .duels import hub as duel_hub
from .duels import router as duel_router
from .seed import init_db

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    await duel_hub.recover_stale_rooms()
    duel_hub.start_background()
    bot_task = asyncio.create_task(run_bot()) if (BOT_TOKEN and RUN_BOT) else None
    yield
    await duel_hub.stop_background()
    if bot_task:
        bot_task.cancel()
        with suppress(asyncio.CancelledError):
            await bot_task


app = FastAPI(title="Drag na Rayone TMA", lifespan=lifespan)
app.include_router(admin_router)
app.include_router(api_router)
app.include_router(duel_router)


@app.get("/health")
async def health():
    return {"ok": True}


@app.middleware("http")
async def cache_control_static(request: Request, call_next):
    response = await call_next(request)
    p = request.url.path
    if p.startswith("/js/") or p.startswith("/css/"):
        # Файлы версионированы через ?v=N — можно смело кэшировать, игра грузится мгновенно!
        response.headers["Cache-Control"] = "public, max-age=86400"
    elif not p.startswith("/api") and p != "/health":
        response.headers["Cache-Control"] = "no-store"
    return response


app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")

if __name__ == "__main__":
    uvicorn.run("backend.main:app", host=HOST, port=PORT, reload=False)
