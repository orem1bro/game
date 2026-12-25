"""Визуальный редактор точек крепления (фары/пучок света, габариты, мигалки, спойлер, выхлоп, колёса)
с прямым сохранением в frontend/js/cars.js.

Запуск: python car_editor.py  (или двойной клик по Открыть_Редактор_Точек.bat)
Адрес:  http://127.0.0.1:8089
"""
from __future__ import annotations

import base64
import json
import mimetypes
import os
import re
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
FRONTEND_DIR = ROOT / "frontend"
CARS_JS = FRONTEND_DIR / "js" / "cars.js"
TUNE_STAGE_JS = FRONTEND_DIR / "js" / "tune_stage.js"
INDEX_HTML = FRONTEND_DIR / "index.html"
MASKS_DIR = FRONTEND_DIR / "img" / "masks"
PORT = int(os.environ.get("CAR_EDITOR_PORT", "8089"))


def check_js_brackets(src: str) -> tuple[bool, str]:
    i, n = 0, len(src)
    counts = {"{": 0, "(": 0, "[": 0}
    pairs = {"}": "{", ")": "(", "]": "["}
    state = "code"
    while i < n:
        c = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if state == "code":
            if c == "/" and nxt == "/":
                state = "line_comment"
                i += 2
                continue
            elif c == "/" and nxt == "*":
                state = "block_comment"
                i += 2
                continue
            elif c in ("'", '"', "`"):
                state = c
                i += 1
                continue
            elif c in counts:
                counts[c] += 1
            elif c in pairs:
                counts[pairs[c]] -= 1
        elif state == "line_comment":
            if c == "\n":
                state = "code"
        elif state == "block_comment":
            if c == "*" and nxt == "/":
                state = "code"
                i += 2
                continue
        else:
            if c == "\\":
                i += 2
                continue
            if c == state:
                state = "code"
        i += 1
    ok = all(v == 0 for v in counts.values()) and state == "code"
    return ok, f"brackets={counts}, end={state}"


def fmt_num(val: float, digits: int = 2) -> str:
    v = round(float(val), digits)
    if abs(v) < 1e-9:
        v = 0.0
    s = f"{v:.{digits}f}"
    if digits > 2:
        s = s.rstrip("0").rstrip(".")
    return s


def fmt_pair(arr: list) -> str:
    return f"[{fmt_num(arr[0], 2)}, {fmt_num(arr[1], 2)}]"


def patch_car_in_cars_js(code: str, payload: dict, bump_cache: bool = True) -> dict:
    if not re.fullmatch(r"[a-z0-9_]+", code):
        raise ValueError(f"Некорректный код машины: {code}")

    src = CARS_JS.read_text(encoding="utf-8")
    specs_start = src.index("const SPECS = {")
    specs_end = src.index("\n  };\n", specs_start)
    body = src[specs_start:specs_end]

    # Ищем блок конкретной машины в SPECS
    m = re.search(
        rf"(^    {re.escape(code)}:\s*\{{)(.*?)(?=^    [a-z0-9_]+:\s*\{{|\Z)",
        body,
        re.M | re.S,
    )
    if not m:
        raise ValueError(f"Машина '{code}' не найдена в SPECS ({CARS_JS.name})")

    car_head, car_blk = m.group(1), m.group(2)
    updated_fields: list[str] = []

    def replace_pair(blk: str, field: str, val: list | None) -> str:
        if not isinstance(val, list) or len(val) != 2:
            return blk
        pat = re.compile(rf"(\b{field}:\s*)\[\s*[-0-9.]+\s*,\s*[-0-9.]+\s*\]")
        new_val = fmt_pair(val)
        if pat.search(blk):
            updated_fields.append(field)
            return pat.sub(rf"\g<1>{new_val}", blk, count=1)
        # Если поля не было — вставляем после spoilerPt (или roof)
        anchor = re.search(r"(\bspoilerPt:\s*\[\s*[-0-9.]+\s*,\s*[-0-9.]+\s*\])", blk) or re.search(
            r"(\broof:\s*\[\s*[-0-9.]+\s*,\s*[-0-9.]+\s*\])", blk
        )
        if anchor:
            updated_fields.append(field)
            return blk[: anchor.end()] + f", {field}: {new_val}" + blk[anchor.end() :]
        return blk

    def replace_scalar(blk: str, field: str, val: float, digits: int = 2, default_val: float | None = None) -> str:
        pat = re.compile(rf"(\b{field}:\s*)[-0-9.]+")
        if pat.search(blk):
            updated_fields.append(field)
            return pat.sub(rf"\g<1>{fmt_num(val, digits)}", blk, count=1)
        if default_val is not None and abs(float(val) - default_val) < 1e-6:
            return blk
        anchor = re.search(r"(\bspoilerPt:\s*\[\s*[-0-9.]+\s*,\s*[-0-9.]+\s*\])", blk) or re.search(
            r"(\broof:\s*\[\s*[-0-9.]+\s*,\s*[-0-9.]+\s*\])", blk
        )
        if anchor:
            updated_fields.append(field)
            return blk[: anchor.end()] + f", {field}: {fmt_num(val, digits)}" + blk[anchor.end() :]
        return blk

    for pair_field in ("headlight", "taillight", "roof", "spoilerPt"):
        if pair_field in payload:
            car_blk = replace_pair(car_blk, pair_field, payload[pair_field])

    for opt_pair in ("bullbarPt", "hoodPt", "dragPt", "roofRackPt"):
        if opt_pair in payload and isinstance(payload[opt_pair], list) and len(payload[opt_pair]) == 2:
            car_blk = replace_pair(car_blk, opt_pair, payload[opt_pair])

    if "beamPitch" in payload and payload["beamPitch"] is not None:
        car_blk = replace_scalar(car_blk, "beamPitch", float(payload["beamPitch"]), 1, default_val=0.0)
    if "beamSpread" in payload and payload["beamSpread"] is not None:
        car_blk = replace_scalar(car_blk, "beamSpread", float(payload["beamSpread"]), 2, default_val=1.0)
    if "beamDown" in payload and payload["beamDown"] is not None:
        car_blk = replace_scalar(car_blk, "beamDown", float(payload["beamDown"]), 2, default_val=0.55)

    for ang_field in ("spoilerAng", "roofAng", "roofRackAng"):
        if ang_field in payload and payload[ang_field] is not None:
            car_blk = replace_scalar(car_blk, ang_field, float(payload[ang_field]), 1, default_val=0.0)
    for sc_field in ("spoilerScale", "roofScale", "roofRackScale"):
        if sc_field in payload and payload[sc_field] is not None:
            car_blk = replace_scalar(car_blk, sc_field, float(payload[sc_field]), 2, default_val=1.0)
    for lift_field in ("liftOffX", "liftOffY"):
        if lift_field in payload and payload[lift_field] is not None:
            car_blk = replace_scalar(car_blk, lift_field, float(payload[lift_field]), 2, default_val=0.0)

    if "noSpoiler" in payload and payload["noSpoiler"] is not None:
        val_b = "true" if bool(payload["noSpoiler"]) else "false"
        pat_b = re.compile(r"(\bnoSpoiler:\s*)(?:true|false)")
        if pat_b.search(car_blk):
            car_blk = pat_b.sub(rf"\g<1>{val_b}", car_blk, count=1)
            updated_fields.append("noSpoiler")
        elif bool(payload["noSpoiler"]):
            anchor = re.search(r"(\bspoilerPt:\s*\[\s*[-0-9.]+\s*,\s*[-0-9.]+\s*\])", car_blk) or re.search(
                r"(\broof:\s*\[\s*[-0-9.]+\s*,\s*[-0-9.]+\s*\])", car_blk
            )
            if anchor:
                car_blk = car_blk[: anchor.end()] + ", noSpoiler: true" + car_blk[anchor.end() :]
                updated_fields.append("noSpoiler")

    if "exhaustY" in payload and payload["exhaustY"] is not None:
        pat = re.compile(r"(\bexhaustY:\s*)[-0-9.]+")
        if pat.search(car_blk):
            car_blk = pat.sub(rf"\g<1>{fmt_num(payload['exhaustY'], 2)}", car_blk, count=1)
            updated_fields.append("exhaustY")

    if "wheelR" in payload and payload["wheelR"] is not None:
        pat = re.compile(r"(\bwheelR:\s*)[-0-9.]+")
        if pat.search(car_blk):
            car_blk = pat.sub(rf"\g<1>{fmt_num(payload['wheelR'], 3)}", car_blk, count=1)
            updated_fields.append("wheelR")

    if "wheels" in payload and isinstance(payload["wheels"], list) and len(payload["wheels"]) >= 1:
        pat = re.compile(r"(\bwheels:\s*)\[[^\]]*\]")
        if pat.search(car_blk):
            w_str = "[" + ", ".join(fmt_num(w, 2) for w in payload["wheels"]) + "]"
            car_blk = pat.sub(rf"\g<1>{w_str}", car_blk, count=1)
            updated_fields.append("wheels")

    if "spriteBox" in payload and isinstance(payload["spriteBox"], dict):
        sb = payload["spriteBox"]
        pat = re.compile(
            r"(\bspriteBox:\s*\{\s*x:\s*)[-0-9.]+(\s*,\s*y:\s*)[-0-9.]+(\s*,\s*w:\s*)[-0-9.]+(\s*\})"
        )
        if pat.search(car_blk) and all(k in sb for k in ("x", "y", "w")):
            car_blk = pat.sub(
                rf"\g<1>{fmt_num(sb['x'], 2)}\g<2>{fmt_num(sb['y'], 2)}\g<3>{fmt_num(sb['w'], 2)}\g<4>",
                car_blk,
                count=1,
            )
            updated_fields.append("spriteBox")

    new_body = body[: m.start()] + car_head + car_blk + body[m.end() :]
    new_src = src[:specs_start] + new_body + src[specs_end:]

    ok, diag = check_js_brackets(new_src)
    if not ok:
        raise RuntimeError(f"Отмена сохранения — нарушен баланс скобок JS ({diag})")

    CARS_JS.write_text(new_src, encoding="utf-8", newline="\n")

    new_ver = None
    if bump_cache and INDEX_HTML.exists():
        html = INDEX_HTML.read_text(encoding="utf-8")
        vm = re.search(r"(js/cars\.js\?v=)(\d+)", html)
        if vm:
            new_ver = int(vm.group(2)) + 1
            html = html[: vm.start(2)] + str(new_ver) + html[vm.end(2) :]
            INDEX_HTML.write_text(html, encoding="utf-8", newline="\n")

    return {"ok": True, "code": code, "updated": updated_fields, "cars_js_v": new_ver}


def save_tune_stage_cfg(cfg: dict, bump_cache: bool = True) -> dict:
    if not TUNE_STAGE_JS.exists():
        raise FileNotFoundError(f"Файл не найден: {TUNE_STAGE_JS}")
    keys = ("bgScale", "bgX", "bgY", "liftY", "carX", "carScale", "postAlpha", "armsAlpha", "shadowY", "shadowAlpha")
    parts = [f"{k}: {fmt_num(float(cfg[k]), 2)}" for k in keys if k in cfg]
    if not parts:
        raise ValueError("Пустой конфиг подъёмника")
    new_line = "  const CFG = { " + ", ".join(parts) + " };"
    src = TUNE_STAGE_JS.read_text(encoding="utf-8")
    pat = re.compile(r"^  const CFG = \{[^\n]*\};", re.M)
    if not pat.search(src):
        raise RuntimeError("Не найдена строка 'const CFG = {...};' в tune_stage.js")
    new_src = pat.sub(new_line, src, count=1)
    ok, diag = check_js_brackets(new_src)
    if not ok:
        raise RuntimeError(f"Отмена сохранения — нарушен баланс скобок JS ({diag})")
    TUNE_STAGE_JS.write_text(new_src, encoding="utf-8", newline="\n")

    new_ver = None
    if bump_cache and INDEX_HTML.exists():
        html = INDEX_HTML.read_text(encoding="utf-8")
        vm = re.search(r"(js/tune_stage\.js\?v=)(\d+)", html)
        if vm:
            new_ver = int(vm.group(2)) + 1
            html = html[: vm.start(2)] + str(new_ver) + html[vm.end(2) :]
            INDEX_HTML.write_text(html, encoding="utf-8", newline="\n")
    return {"ok": True, "tune_stage_v": new_ver}


def save_car_mask(code: str, png_b64: str = "", empty: bool = False, bump_cache: bool = True) -> dict:
    if not re.fullmatch(r"[a-z0-9_]+", code):
        raise ValueError(f"Некорректный код машины: {code}")

    MASKS_DIR.mkdir(parents=True, exist_ok=True)
    mask_file = MASKS_DIR / f"{code}.png"

    if empty or not png_b64:
        if mask_file.exists():
            mask_file.unlink()
        mask_rel = None
    else:
        b64_data = png_b64.split(",", 1)[1] if "," in png_b64 else png_b64
        raw = base64.b64decode(b64_data)
        if len(raw) < 24 or raw[:8] != b"\x89PNG\r\n\x1a\n":
            raise ValueError("Некорректные PNG-данные маски")
        mask_file.write_bytes(raw)
        mask_rel = f"img/masks/{code}.png"

    src = CARS_JS.read_text(encoding="utf-8")
    specs_start = src.index("const SPECS = {")
    specs_end = src.index("\n  };\n", specs_start)
    body = src[specs_start:specs_end]

    m = re.search(
        rf"(^    {re.escape(code)}:\s*\{{)(.*?)(?=^    [a-z0-9_]+:\s*\{{|\Z)",
        body,
        re.M | re.S,
    )
    if not m:
        raise ValueError(f"Машина '{code}' не найдена в SPECS ({CARS_JS.name})")

    car_head, car_blk = m.group(1), m.group(2)
    mask_line_pat = re.compile(r"\n[ \t]*mask:\s*'([^']*)',?")
    mask_inline_pat = re.compile(r",\s*mask:\s*'([^']*)'")
    final_mask_url = None

    if mask_rel is None:
        car_blk = mask_line_pat.sub("", car_blk, count=1)
        car_blk = mask_inline_pat.sub("", car_blk, count=1)
    else:
        existing_m = re.search(r"\bmask:\s*'[^']*\?v=(\d+)'", car_blk)
        mv = int(existing_m.group(1)) + 1 if existing_m else 1
        final_mask_url = f"{mask_rel}?v={mv}"
        if re.search(r"\bmask:\s*'[^']*'", car_blk):
            car_blk = re.sub(r"(\bmask:\s*')[^']*(')", rf"\g<1>{final_mask_url}\g<2>", car_blk, count=1)
        else:
            sp_anchor = re.search(r"([ \t]*sprite:\s*'[^']*',)", car_blk)
            if sp_anchor:
                car_blk = (
                    car_blk[: sp_anchor.end()]
                    + f"\n      mask: '{final_mask_url}',"
                    + car_blk[sp_anchor.end() :]
                )
            else:
                car_blk = f"\n      mask: '{final_mask_url}'," + car_blk

    new_body = body[: m.start()] + car_head + car_blk + body[m.end() :]
    new_src = src[:specs_start] + new_body + src[specs_end:]

    ok, diag = check_js_brackets(new_src)
    if not ok:
        raise RuntimeError(f"Отмена сохранения маски — нарушен баланс скобок JS ({diag})")

    CARS_JS.write_text(new_src, encoding="utf-8", newline="\n")

    new_ver = None
    if bump_cache and INDEX_HTML.exists():
        html = INDEX_HTML.read_text(encoding="utf-8")
        vm = re.search(r"(js/cars\.js\?v=)(\d+)", html)
        if vm:
            new_ver = int(vm.group(2)) + 1
            html = html[: vm.start(2)] + str(new_ver) + html[vm.end(2) :]
            INDEX_HTML.write_text(html, encoding="utf-8", newline="\n")

    return {"ok": True, "code": code, "mask": final_mask_url, "cars_js_v": new_ver}


EDITOR_HTML = r"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Редактор точек машин — Драг на районе</title>
<style>
  :root {
    --bg: #11131b; --panel: #191c28; --panel2: #222638; --border: #2f354d;
    --text: #eef1f8; --muted: #8f96b0; --accent: #ff5b36; --green: #2ee07a;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: var(--bg); color: var(--text); font-family: system-ui, -apple-system, Segoe UI, Arial, sans-serif; height: 100vh; overflow: hidden; display: flex; flex-direction: column; }
  header { height: 50px; background: var(--panel); border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; padding: 0 14px; gap: 12px; flex-shrink: 0; }
  header h1 { font-size: 15px; font-weight: 800; display: flex; align-items: center; gap: 8px; }
  .top-actions { display: flex; align-items: center; gap: 8px; }
  .btn { border: 1px solid var(--border); background: var(--panel2); color: var(--text); border-radius: 9px; padding: 6px 12px; font-size: 12.5px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; }
  .btn:hover { border-color: #56608a; }
  .btn.primary { background: linear-gradient(180deg, #ff6b3d, #e43b1d); border-color: #ff784d; color: #fff; }
  .btn.save-ok { background: linear-gradient(180deg, #2ee07a, #1ca657); border-color: #4bf292; color: #091c11; }
  .btn.sm { padding: 4px 9px; font-size: 12px; }
  .btn.active { border-color: var(--accent); background: #332029; color: #fff; }
  .layout { flex: 1; display: grid; grid-template-columns: 230px 1fr 290px; min-height: 0; }
  .sidebar { background: var(--panel); border-right: 1px solid var(--border); display: flex; flex-direction: column; min-height: 0; }
  .search-wrap { padding: 10px; border-bottom: 1px solid var(--border); }
  .search-wrap input { width: 100%; background: var(--bg); border: 1px solid var(--border); color: var(--text); border-radius: 8px; padding: 7px 10px; font-size: 13px; outline: none; }
  .car-list { flex: 1; overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 3px; }
  .car-item { display: flex; align-items: center; justify-content: space-between; padding: 7px 9px; border-radius: 8px; cursor: pointer; font-size: 13px; border: 1px solid transparent; }
  .car-item:hover { background: var(--panel2); }
  .car-item.active { background: #2d1e28; border-color: var(--accent); font-weight: 700; }
  .car-item .tag { font-size: 10px; padding: 1px 5px; border-radius: 5px; background: #262c42; color: var(--muted); }
  .car-item .dot { width: 7px; height: 7px; border-radius: 50%; background: #ffb400; display: inline-block; margin-right: 5px; }
  .center { display: flex; flex-direction: column; min-height: 0; background: #0c0e14; position: relative; }
  .toolbar { background: var(--panel); border-bottom: 1px solid var(--border); padding: 7px 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 12px; }
  .tb-group { display: inline-flex; align-items: center; gap: 4px; background: var(--bg); padding: 3px 6px; border-radius: 8px; border: 1px solid #262b3f; }
  .tb-group label { color: var(--muted); font-size: 11px; margin-right: 2px; }
  .tb-group select, .tb-group input[type="color"] { background: var(--panel2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 2px 5px; font-size: 12px; }
  .canvas-wrap { flex: 1; position: relative; overflow: hidden; }
  #cv { width: 100%; height: 100%; display: block; cursor: crosshair; }
  .hint-bar { position: absolute; left: 12px; bottom: 10px; background: rgba(15, 18, 28, 0.86); border: 1px solid var(--border); border-radius: 9px; padding: 6px 10px; font-size: 11.5px; color: var(--muted); pointer-events: none; }
  .hint-bar b { color: var(--text); }
  .inspector { background: var(--panel); border-left: 1px solid var(--border); padding: 10px 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
  .card { background: var(--panel2); border: 1px solid var(--border); border-radius: 10px; padding: 9px 10px; display: flex; flex-direction: column; gap: 6px; }
  .card.selected { border-color: var(--accent); box-shadow: 0 0 0 1px rgba(255, 91, 54, 0.3); }
  .card-head { display: flex; align-items: center; justify-content: space-between; font-size: 12.5px; font-weight: 800; cursor: pointer; }
  .swatch { width: 10px; height: 10px; border-radius: 50%; display: inline-block; margin-right: 6px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .grid3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 5px; }
  .field { display: flex; flex-direction: column; gap: 2px; }
  .field span { font-size: 10.5px; color: var(--muted); }
  .field input { width: 100%; background: var(--bg); border: 1px solid var(--border); color: var(--text); border-radius: 6px; padding: 4px 6px; font-size: 12.5px; font-family: Consolas, monospace; }
  .field input:focus { outline: none; border-color: var(--accent); }
  .chk-row { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); cursor: pointer; user-select: none; }
  #toast { position: fixed; right: 16px; bottom: 16px; background: #182a20; border: 1px solid var(--green); color: #dfffe9; padding: 10px 14px; border-radius: 10px; font-size: 13px; font-weight: 700; box-shadow: 0 8px 26px rgba(0,0,0,0.45); opacity: 0; transform: translateY(8px); transition: .2s; pointer-events: none; z-index: 99; }
  #toast.show { opacity: 1; transform: translateY(0); }
  #toast.err { background: #33161b; border-color: #ff4455; color: #ffd9de; }
</style>
</head>
<body>
<header>
  <div style="display:flex;align-items:center;gap:10px">
    <h1>🛠️ Редактор <span id="cur-car-badge" style="color:#ff9468;font-weight:700"></span></h1>
    <div style="display:inline-flex;gap:4px">
      <button class="btn sm active" id="mode-points">📍 Точки авто</button>
      <button class="btn sm" id="mode-lift">🏗️ Подъёмник тюнинга</button>
      <button class="btn sm" id="mode-paint">🖌️ Покраска и Тонер</button>
    </div>
  </div>
  <div class="top-actions">
    <button class="btn sm" id="btn-prev">◀ Пред</button>
    <button class="btn sm" id="btn-next">След ▶</button>
    <button class="btn sm" id="btn-reset">↩️ Сбросить</button>
    <label class="chk-row" title="Автоматически поднимает ?v=N в index.html"><input type="checkbox" id="chk-bump" checked> Обновить ?v=</label>
    <button class="btn primary" id="btn-save">💾 Сохранить в cars.js (Ctrl+S)</button>
  </div>
</header>

<div class="layout">
  <aside class="sidebar">
    <div class="search-wrap"><input id="search" type="text" placeholder="Поиск машины (pazik, vesta...)"></div>
    <div class="car-list" id="car-list"></div>
  </aside>

  <main class="center">
    <div class="toolbar">
      <div class="tb-group">
        <label>Свет:</label>
        <select id="opt-tod">
          <option value="night" selected>🌙 Ночь (видно пучок)</option>
          <option value="sunset">🌇 Закат</option>
          <option value="day">☀️ День</option>
        </select>
      </div>
      <div class="tb-group">
        <label>Подвеска:</label>
        <select id="opt-susp">
          <option value="stock">Сток</option>
          <option value="low1">⬇️ Занижение</option>
          <option value="low2">⬇️ БПАН (в пол)</option>
          <option value="high2">⬆️ Лифт</option>
        </select>
      </div>
      <div class="tb-group">
        <label>Мигалка:</label>
        <select id="opt-siren">
          <option value="police" selected>🚓 Балка ДПС</option>
          <option value="police_dome">🔵 Синий маяк</option>
          <option value="amber">🟠 Жёлтая балка</option>
          <option value="amber_dome">🟡 Жёлтый маяк</option>
          <option value="vip">👑 VIP ФСО</option>
          <option value="none">Выкл</option>
        </select>
      </div>
      <div class="tb-group">
        <label>Балка света:</label>
        <select id="opt-lightbar">
          <option value="none" selected>Выкл</option>
          <option value="led">🔦 LED-фара</option>
          <option value="rack">🏔️ Люстра / балка</option>
        </select>
      </div>
      <div class="tb-group">
        <label>Спойлер:</label>
        <select id="opt-spoiler">
          <option value="gt_tall" selected>GT-скамейка</option>
          <option value="gt">GT средний</option>
          <option value="sport">Спорт STI</option>
          <option value="lip">Лип</option>
          <option value="ducktail">Дактейл</option>
          <option value="none">Выкл</option>
        </select>
      </div>
      <div class="tb-group">
        <label>Цвет:</label>
        <input type="color" id="opt-color" value="#e8ecf2">
        <select id="opt-tint">
          <option value="none">Без тонера</option>
          <option value="dark">Тёмная</option>
          <option value="bunker" selected>Бункер</option>
        </select>
      </div>
      <div class="tb-group">
        <label>Зум:</label>
        <input type="range" id="opt-zoom" min="0.8" max="2.6" step="0.1" value="1.25" style="width:78px">
        <span id="zoom-lbl">1.25×</span>
      </div>
      <label class="chk-row" title="Кенгурятник, ковш на капот, вилли-бар/парашют, багажник/люстра"><input type="checkbox" id="chk-future"> 📦 Будущий тюнинг</label>
      <label class="chk-row"><input type="checkbox" id="chk-wheels" checked> Колёса</label>
      <label class="chk-row"><input type="checkbox" id="chk-grid" checked> Сетка</label>
    </div>

    <div class="canvas-wrap">
      <canvas id="cv"></canvas>
      <div class="hint-bar" id="hint-bar">
        <b>Мышью</b> тяни точки · <b>↑↓←→</b> сдвиг 0.01 м · <b>Q / E</b> наклон выбранного предмета (±1°, с <b>Shift</b> ±5°) · <b>Ctrl+S</b> сохранить
      </div>
    </div>
  </main>

  <aside class="inspector" id="inspector"></aside>
</div>

<div id="toast"></div>

<script src="/js/car_windows.js"></script>
<script src="/js/cars.js"></script>
<script src="/js/tune_stage.js"></script>
<script>
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const CODES = Object.keys(CarArt.SPECS);
  const originals = {};
  const dirty = new Set();

  const FUTURE_KEYS = [
    { id: 'bullbarPt',  title: 'Кенгурятник (перед)',   short: 'Кенгур.',   color: '#fb7185', def: (sp) => [round2(sp.length - 0.02), round2(Math.max(0.45, sp.headlight[1] - 0.10))] },
    { id: 'hoodPt',     title: 'Ковш / нагнетатель',    short: 'Капот',     color: '#e2e8f0', def: (sp) => [round2(sp.length - 0.72), round2(sp.headlight[1] + 0.24)] },
    { id: 'dragPt',     title: 'Вилли-бар / парашют',   short: 'Драг-хвост',color: '#f472b6', def: (sp) => [0.02, round2(Math.max(0.32, (sp.exhaustY || 0.25) + 0.12))] },
    { id: 'roofRackPt', title: 'Багажник / люстра',     short: 'Багажник',  color: '#22d3ee', def: (sp) => [round2(sp.roof[0] - 0.25), round2(sp.roof[1] + 0.02)] },
  ];

  function cloneSpecData(sp) {
    const out = {
      headlight: sp.headlight ? [...sp.headlight] : [sp.length - 0.1, 0.75],
      taillight: sp.taillight ? [...sp.taillight] : [0.05, 0.75],
      roof: sp.roof ? [...sp.roof] : [sp.length * 0.45, 1.5],
      spoilerPt: sp.spoilerPt ? [...sp.spoilerPt] : [0.22, 0.95],
      beamPitch: sp.beamPitch != null ? Number(sp.beamPitch) : 0,
      beamSpread: sp.beamSpread != null ? Number(sp.beamSpread) : 1.0,
      beamDown: sp.beamDown != null ? Number(sp.beamDown) : 0.55,
      spoilerAng: sp.spoilerAng != null ? Number(sp.spoilerAng) : 0,
      spoilerScale: sp.spoilerScale != null ? Number(sp.spoilerScale) : 1.0,
      noSpoiler: Boolean(sp.noSpoiler),
      roofAng: sp.roofAng != null ? Number(sp.roofAng) : 0,
      roofScale: sp.roofScale != null ? Number(sp.roofScale) : 1.0,
      roofRackAng: sp.roofRackAng != null ? Number(sp.roofRackAng) : 0,
      roofRackScale: sp.roofRackScale != null ? Number(sp.roofRackScale) : 1.0,
      liftOffX: sp.liftOffX != null ? Number(sp.liftOffX) : 0.0,
      liftOffY: sp.liftOffY != null ? Number(sp.liftOffY) : 0.0,
      exhaustY: sp.exhaustY != null ? Number(sp.exhaustY) : 0.25,
      wheelR: Number(sp.wheelR),
      wheels: [...sp.wheels],
      spriteBox: sp.spriteBox ? { ...sp.spriteBox } : null,
    };
    FUTURE_KEYS.forEach((fk) => {
      if (Array.isArray(sp[fk.id]) && sp[fk.id].length === 2) out[fk.id] = [...sp[fk.id]];
    });
    return out;
  }
  CODES.forEach((c) => { originals[c] = cloneSpecData(CarArt.SPECS[c]); });

  const liftCfg = { ...TuneStage.CFG };
  const liftOrig = { ...TuneStage.CFG };
  let editorMode = 'points'; // 'points' | 'lift' | 'paint'
  let liftBox = { vx: 0, vy: 0, vw: 420, vh: 205, s: 50 };
  let dragLift = null;

  const PAINT_BRUSHES = [
    { id: 'paint_add',   key: '1', label: '🖌️ +Красить кузов',  desc: 'Докрашивает пропущенные линии и пятна', color: '#ff3b5c' },
    { id: 'paint_block', key: '2', label: '🛡️ −Не красить',      desc: 'Защищает хром, фары и детали от покраски', color: '#38bdf8' },
    { id: 'tint_add',    key: '3', label: '🕶️ +Тонировать окно', desc: 'Добавляет тонировку на пропущенные участки стёкол', color: '#22c55e' },
    { id: 'tint_block',  key: '4', label: '🪟 −Убрать тонер',    desc: 'Снимает лишнюю тонировку со стоек, зеркал и рамок', color: '#facc15' },
    { id: 'erase',       key: '5', label: '🧽 Ластик (авто)',    desc: 'Стирает ручную правку (возвращает авто-режим)', color: '#94a3b8' },
  ];
  const PAINT_SWATCHES = ['#e53935', '#1e88e5', '#43a047', '#fdd835', '#8e24aa', '#fb8c00', '#e8ecf2', '#1b1d24'];
  const paintState = {
    code: null,
    brush: 'paint_add',
    size: 12,
    zoom: 1.15,
    panX: 0,
    panY: 0,
    showOverlay: true,
    overlayAlpha: 0.46,
    testColor: '#e53935',
    testTint: 'bunker',
    maskCv: null,
    maskCtx: null,
    overlayCv: null,
    overlayCtx: null,
    previewCv: null,
    srcAlpha: null,
    dirtyPreview: true,
    dirtyOverlay: true,
    dirtyMask: false,
    undoStack: [],
    drawing: false,
    panning: false,
    spaceDown: false,
    lastImgPt: null,
    panStart: null,
    cursorScr: null,
    view: { x: 0, y: 0, w: 0, h: 0, scale: 1, iw: 0, ih: 0 },
  };

  let curCode = CODES.includes('vaz2101') ? 'vaz2101' : CODES[0];
  let selectedHandle = 'headlight';
  let dragHandle = null;
  let lastView = { x: 0, groundY: 0, s: 100, suspY: 0 };

  const HANDLES_META = [
    { id: 'headlight', label: '🟡 Фара / пучок света', color: '#ffd54a' },
    { id: 'taillight', label: '🔴 Задний габарит', color: '#ff4757' },
    { id: 'roof',      label: '🔵 Мигалка (крыша)', color: '#38bdf8' },
    { id: 'spoilerPt', label: '🟢 Спойлер', color: '#2ee07a' },
    { id: 'exhaust',   label: '🟣 Выхлоп (Y)', color: '#c084fc' },
  ];

  function toast(msg, isErr = false) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.toggle('err', isErr);
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function renderCarList() {
    const q = ($('search').value || '').trim().toLowerCase();
    const box = $('car-list');
    box.innerHTML = '';
    CODES.filter((c) => !q || c.toLowerCase().includes(q)).forEach((c) => {
      const sp = CarArt.SPECS[c];
      const div = document.createElement('div');
      div.className = 'car-item' + (c === curCode ? ' active' : '');
      const dot = dirty.has(c) ? '<span class="dot" title="Есть несохранённые правки"></span>' : '';
      const mBadge = sp.mask ? '<span class="tag" style="color:#4bf292;margin-right:3px" title="Есть маска покраски/тонера">🎨</span>' : '';
      div.innerHTML = `<span>${dot}${c}</span><span>${mBadge}<span class="tag">${sp.sprite ? '2D' : 'VEC'}</span></span>`;
      div.onclick = () => selectCar(c);
      box.appendChild(div);
    });
  }

  function selectCar(code) {
    curCode = code;
    const sp = CarArt.SPECS[code];
    if (!sp.spoilerPt) sp.spoilerPt = [...originals[code].spoilerPt];
    $('cur-car-badge').textContent = `· ${code} (${sp.length.toFixed(2)} м)`;
    if (editorMode === 'paint') loadPaintMaskForCar(code);
    renderCarList();
    renderInspector();
  }

  function markDirty() {
    dirty.add(curCode);
    renderCarList();
  }

  function round2(v) { return Math.round(v * 100) / 100; }
  function round3(v) { return Math.round(v * 1000) / 1000; }

  function renderLiftInspector() {
    const sp = CarArt.SPECS[curCode];
    const box = $('inspector');
    box.innerHTML = '';

    const makeRange = (parent, label, val, min, max, step, fmt, onChg, defVal = null) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:6px';
      row.innerHTML = `<label class="field" style="flex:1"><span>${label}: <b>${fmt(val)}</b></span>
        <input type="range" min="${min}" max="${max}" step="${step}" value="${val}"></label>`
        + (defVal != null ? `<button type="button" class="btn sm" style="padding:2px 6px;margin-top:12px" title="Сброс">↺</button>` : '');
      const inp = row.querySelector('input');
      const b = row.querySelector('b');
      inp.oninput = () => { const v = round2(parseFloat(inp.value)); b.textContent = fmt(v); onChg(v); };
      if (defVal != null) {
        row.querySelector('button').onclick = () => { inp.value = String(defVal); b.textContent = fmt(defVal); onChg(defVal); };
      }
      parent.appendChild(row);
    };

    // Карточка 1: Общая сцена подъёмника (для всех машин)
    const c1 = document.createElement('div');
    c1.className = 'card selected';
    c1.innerHTML = `<div class="card-head"><span><i class="swatch" style="background:#38bdf8"></i>Подъёмник (общий для всех авто)</span></div>`;
    makeRange(c1, 'Зум фона', liftCfg.bgScale, 0.80, 1.80, 0.02, (v) => `×${v.toFixed(2)}`, (v) => { liftCfg.bgScale = v; }, 1.15);
    makeRange(c1, 'Сдвиг фона X', liftCfg.bgX, -0.35, 0.35, 0.01, (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`, (v) => { liftCfg.bgX = v; }, 0);
    makeRange(c1, 'Сдвиг фона Y', liftCfg.bgY, -0.45, 0.45, 0.01, (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`, (v) => { liftCfg.bgY = v; }, 0);
    makeRange(c1, 'Высота подъёма авто', liftCfg.liftY, -0.35, 0.35, 0.01, (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`, (v) => { liftCfg.liftY = v; }, 0);
    makeRange(c1, 'Сдвиг авто X', liftCfg.carX, -0.30, 0.30, 0.01, (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`, (v) => { liftCfg.carX = v; }, 0);
    makeRange(c1, 'Размер авто', liftCfg.carScale, 0.60, 1.50, 0.02, (v) => `×${v.toFixed(2)}`, (v) => { liftCfg.carScale = v; }, 1.0);
    makeRange(c1, 'Жёлтые лапы поверх', liftCfg.armsAlpha, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => { liftCfg.armsAlpha = v; }, 0.95);
    makeRange(c1, 'Передняя стойка поверх', liftCfg.postAlpha, 0, 1, 0.02, (v) => `${Math.round(v * 100)}%`, (v) => { liftCfg.postAlpha = v; }, 0.26);
    makeRange(c1, 'Тень на полу Y', liftCfg.shadowY, -0.25, 0.25, 0.01, (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`, (v) => { liftCfg.shadowY = v; }, 0);
    makeRange(c1, 'Яркость тени', liftCfg.shadowAlpha, 0, 0.85, 0.02, (v) => `${Math.round(v * 100)}%`, (v) => { liftCfg.shadowAlpha = v; }, 0.44);

    const saveLiftBtn = document.createElement('button');
    saveLiftBtn.className = 'btn primary';
    saveLiftBtn.style.marginTop = '4px';
    saveLiftBtn.textContent = '💾 Сохранить подъёмник в tune_stage.js';
    saveLiftBtn.onclick = saveLiftConfig;
    c1.appendChild(saveLiftBtn);
    box.appendChild(c1);

    // Карточка 2: Индивидуальная поправка текущей машины
    const c2 = document.createElement('div');
    c2.className = 'card';
    c2.innerHTML = `<div class="card-head"><span><i class="swatch" style="background:#ffd54a"></i>Поправка для ${curCode} (в cars.js)</span></div>`;
    makeRange(c2, 'Поправка высоты (liftOffY)', sp.liftOffY || 0, -0.80, 0.80, 0.02, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} м`, (v) => { sp.liftOffY = v; markDirty(); }, 0);
    makeRange(c2, 'Поправка по X (liftOffX)', sp.liftOffX || 0, -1.50, 1.50, 0.02, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} м`, (v) => { sp.liftOffX = v; markDirty(); }, 0);
    box.appendChild(c2);
  }

  function initPaintBuffersFromImage(code, im, sp) {
    if (paintState.code !== code) return;
    const iw = im.naturalWidth, ih = im.naturalHeight;
    if (!iw || !ih) return;
    const mcv = document.createElement('canvas');
    mcv.width = iw; mcv.height = ih;
    const mctx = mcv.getContext('2d', { willReadFrequently: true });
    mctx.clearRect(0, 0, iw, ih);

    const ocv = document.createElement('canvas');
    ocv.width = iw; ocv.height = ih;
    const octx = ocv.getContext('2d', { willReadFrequently: true });

    // Сохраняем альфу исходного спрайта, чтобы кисти не вылезали за силуэт машины
    let srcAlpha = null;
    try {
      const scv = document.createElement('canvas');
      scv.width = iw; scv.height = ih;
      const sctx = scv.getContext('2d', { willReadFrequently: true });
      sctx.drawImage(im, 0, 0);
      const sd = sctx.getImageData(0, 0, iw, ih).data;
      srcAlpha = new Uint8Array(iw * ih);
      for (let i = 0, len = iw * ih; i < len; i++) srcAlpha[i] = sd[i * 4 + 3];
    } catch (_) { srcAlpha = null; }

    paintState.maskCv = mcv;
    paintState.maskCtx = mctx;
    paintState.overlayCv = ocv;
    paintState.overlayCtx = octx;
    paintState.srcAlpha = srcAlpha;
    paintState.previewCv = null;
    paintState.undoStack = [];
    paintState.dirtyMask = false;
    paintState.dirtyPreview = true;
    paintState.dirtyOverlay = true;
    paintState.panX = 0;
    paintState.panY = 0;
    paintState.zoom = 1.15;

    if (sp.mask) {
      const mim = new Image();
      mim.onload = () => {
        if (paintState.code !== code || !paintState.maskCtx) return;
        paintState.maskCtx.clearRect(0, 0, iw, ih);
        paintState.maskCtx.imageSmoothingEnabled = false;
        paintState.maskCtx.drawImage(mim, 0, 0, iw, ih);
        paintState.dirtyPreview = true;
        paintState.dirtyOverlay = true;
      };
      const sep = sp.mask.includes('?') ? '&' : '?';
      mim.src = '/' + sp.mask + sep + '_ed=' + Date.now();
    }
  }

  function loadPaintMaskForCar(code) {
    paintState.code = code;
    paintState.maskCv = null;
    paintState.maskCtx = null;
    paintState.overlayCv = null;
    paintState.overlayCtx = null;
    paintState.previewCv = null;
    paintState.srcAlpha = null;
    paintState.undoStack = [];
    paintState.dirtyMask = false;
    paintState.dirtyPreview = true;
    paintState.dirtyOverlay = true;

    const sp = CarArt.SPECS[code];
    if (!sp || !sp.sprite) return;
    const im = CarArt.loadSprite(sp.sprite);
    if (!im) return;
    if (im.complete && im.naturalWidth > 0) {
      initPaintBuffersFromImage(code, im, sp);
    } else {
      im.addEventListener('load', () => initPaintBuffersFromImage(code, im, sp), { once: true });
    }
  }

  function pushPaintUndo() {
    if (!paintState.maskCtx || !paintState.maskCv) return;
    const snap = paintState.maskCtx.getImageData(0, 0, paintState.maskCv.width, paintState.maskCv.height);
    paintState.undoStack.push(snap);
    if (paintState.undoStack.length > 25) paintState.undoStack.shift();
  }

  function undoPaint() {
    if (!paintState.maskCtx || !paintState.undoStack.length) {
      toast('Нечего отменять', true);
      return;
    }
    const snap = paintState.undoStack.pop();
    paintState.maskCtx.putImageData(snap, 0, 0);
    paintState.dirtyPreview = true;
    paintState.dirtyOverlay = true;
    paintState.dirtyMask = true;
    toast('↩️ Действие отменено');
  }

  function stampMaskLine(x0, y0, x1, y1) {
    const mcv = paintState.maskCv, mctx = paintState.maskCtx;
    if (!mcv || !mctx) return;
    const iw = mcv.width, ih = mcv.height;
    const rad = Math.max(1, paintState.size);
    const r2 = rad * rad;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - rad - 1));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - rad - 1));
    const maxX = Math.min(iw - 1, Math.ceil(Math.max(x0, x1) + rad + 1));
    const maxY = Math.min(ih - 1, Math.ceil(Math.max(y0, y1) + rad + 1));
    const bw = maxX - minX + 1, bh = maxY - minY + 1;
    if (bw <= 0 || bh <= 0) return;

    const imgData = mctx.getImageData(minX, minY, bw, bh);
    const d = imgData.data;
    const srcA = paintState.srcAlpha;
    const brush = paintState.brush;

    const dx = x1 - x0, dy = y1 - y0;
    const segLen2 = dx * dx + dy * dy;

    for (let ly = 0; ly < bh; ly++) {
      const py = minY + ly;
      const rowOff = ly * bw;
      const srcRow = py * iw;
      for (let lx = 0; lx < bw; lx++) {
        const px = minX + lx;
        // Расстояние до отрезка (x0,y0)-(x1,y1)
        let t = 0;
        if (segLen2 > 1e-6) {
          t = ((px - x0) * dx + (py - y0) * dy) / segLen2;
          if (t < 0) t = 0; else if (t > 1) t = 1;
        }
        const cx = x0 + dx * t, cy = y0 + dy * t;
        const ddx = px - cx, ddy = py - cy;
        if (ddx * ddx + ddy * ddy > r2) continue;

        if (brush !== 'erase' && srcA && srcA[srcRow + px] < 12) continue;

        const idx = (rowOff + lx) * 4;
        if (brush === 'erase') {
          d[idx] = 0; d[idx + 1] = 0; d[idx + 2] = 0; d[idx + 3] = 0;
        } else if (brush === 'paint_add') {
          if (d[idx + 3] <= 40) d[idx + 1] = 0;
          d[idx] = 255; d[idx + 2] = 0; d[idx + 3] = 255;
        } else if (brush === 'paint_block') {
          if (d[idx + 3] <= 40) d[idx + 1] = 0;
          d[idx] = 100; d[idx + 2] = 0; d[idx + 3] = 255;
        } else if (brush === 'tint_add') {
          if (d[idx + 3] <= 40) d[idx] = 0;
          d[idx + 1] = 255; d[idx + 2] = 0; d[idx + 3] = 255;
        } else if (brush === 'tint_block') {
          if (d[idx + 3] <= 40) d[idx] = 0;
          d[idx + 1] = 100; d[idx + 2] = 0; d[idx + 3] = 255;
        }
      }
    }
    mctx.putImageData(imgData, minX, minY);
    paintState.dirtyPreview = true;
    paintState.dirtyOverlay = true;
    paintState.dirtyMask = true;
  }

  function rebuildPaintOverlay() {
    if (!paintState.maskCv || !paintState.overlayCtx) return;
    const iw = paintState.maskCv.width, ih = paintState.maskCv.height;
    const md = paintState.maskCtx.getImageData(0, 0, iw, ih).data;
    const out = paintState.overlayCtx.createImageData(iw, ih);
    const od = out.data;
    for (let i = 0, n = iw * ih * 4; i < n; i += 4) {
      if (md[i + 3] <= 40) continue;
      const mR = md[i], mG = md[i + 1];
      let rr = 0, gg = 0, bb = 0, cnt = 0;
      if (mR >= 180) { rr += 255; gg += 59; bb += 92; cnt++; }
      else if (mR >= 60) { rr += 56; gg += 189; bb += 248; cnt++; }
      if (mG >= 180) { rr += 34; gg += 197; bb += 94; cnt++; }
      else if (mG >= 60) { rr += 250; gg += 204; bb += 21; cnt++; }
      if (cnt > 0) {
        od[i] = Math.round(rr / cnt);
        od[i + 1] = Math.round(gg / cnt);
        od[i + 2] = Math.round(bb / cnt);
        od[i + 3] = 255;
      }
    }
    paintState.overlayCtx.putImageData(out, 0, 0);
    paintState.dirtyOverlay = false;
  }

  function clearPaintMaskChannel(channel) {
    if (!paintState.maskCv || !paintState.maskCtx) return;
    pushPaintUndo();
    const iw = paintState.maskCv.width, ih = paintState.maskCv.height;
    if (channel === 'all') {
      paintState.maskCtx.clearRect(0, 0, iw, ih);
    } else {
      const id = paintState.maskCtx.getImageData(0, 0, iw, ih);
      const d = id.data;
      for (let i = 0, n = d.length; i < n; i += 4) {
        if (d[i + 3] <= 40) continue;
        if (channel === 'paint') d[i] = 0;
        if (channel === 'tint') d[i + 1] = 0;
        if (d[i] < 60 && d[i + 1] < 60) d[i + 3] = 0;
      }
      paintState.maskCtx.putImageData(id, 0, 0);
    }
    paintState.dirtyPreview = true;
    paintState.dirtyOverlay = true;
    paintState.dirtyMask = true;
  }

  async function savePaintMask() {
    const sp = CarArt.SPECS[curCode];
    if (!sp || !sp.sprite || !paintState.maskCv || !paintState.maskCtx) {
      toast('У этой машины нет 2D-спрайта для маски', true);
      return;
    }
    const iw = paintState.maskCv.width, ih = paintState.maskCv.height;
    const md = paintState.maskCtx.getImageData(0, 0, iw, ih).data;
    let hasPixels = false;
    for (let i = 0, n = md.length; i < n; i += 4) {
      if (md[i + 3] > 40 && (md[i] >= 60 || md[i + 1] >= 60)) { hasPixels = true; break; }
    }
    const btn = $('btn-save');
    btn.disabled = true;
    try {
      const payload = {
        code: curCode,
        empty: !hasPixels,
        png_b64: hasPixels ? paintState.maskCv.toDataURL('image/png') : '',
        bump_cache: $('chk-bump').checked,
      };
      const res = await fetch('/api/save_mask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.error || 'Ошибка сохранения маски');
      if (j.mask) {
        sp.mask = j.mask;
        CarArt.loadSprite(sp.mask);
      } else {
        delete sp.mask;
      }
      CarArt.clearTintCache();
      paintState.dirtyMask = false;
      renderCarList();
      btn.classList.add('save-ok');
      setTimeout(() => btn.classList.remove('save-ok'), 900);
      toast(
        (j.mask ? `✅ Маска ${curCode} сохранена (${j.mask})` : `🧹 Пустая маска ${curCode} удалена`)
        + (j.cars_js_v ? ` · ?v=${j.cars_js_v}` : '')
      );
    } catch (err) {
      toast('❌ ' + err.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  function renderPaintInspector() {
    const sp = CarArt.SPECS[curCode];
    const box = $('inspector');
    box.innerHTML = '';

    if (!sp || !sp.sprite) {
      const c = document.createElement('div');
      c.className = 'card';
      c.innerHTML = `<div class="card-head">Нет 2D-спрайта</div><p style="font-size:12px;color:var(--muted)">Выберите в списке слева машину с тегом <b>2D</b>.</p>`;
      box.appendChild(c);
      return;
    }

    // Карточка 1: Кисти (покраска и тонировка раздельно)
    const cBrush = document.createElement('div');
    cBrush.className = 'card selected';
    cBrush.innerHTML = `<div class="card-head"><span>🖌️ Кисть (клавиши 1–5)</span></div>`;
    const bList = document.createElement('div');
    bList.style.cssText = 'display:flex;flex-direction:column;gap:5px';
    PAINT_BRUSHES.forEach((b) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn sm' + (paintState.brush === b.id ? ' active' : '');
      btn.style.cssText = 'justify-content:flex-start;text-align:left;padding:6px 8px;width:100%';
      btn.title = b.desc;
      btn.innerHTML = `<span class="swatch" style="background:${b.color};flex-shrink:0;margin-right:4px"></span><span style="flex:1">${b.label}</span><span style="color:var(--muted);font-size:10.5px">[${b.key}]</span>`;
      btn.onclick = () => { paintState.brush = b.id; renderPaintInspector(); };
      bList.appendChild(btn);
    });
    const curB = PAINT_BRUSHES.find((x) => x.id === paintState.brush);
    const bDesc = document.createElement('div');
    bDesc.style.cssText = 'font-size:11px;color:var(--muted);margin-top:2px;line-height:1.35';
    bDesc.textContent = curB ? curB.desc : '';
    cBrush.appendChild(bList);
    cBrush.appendChild(bDesc);
    box.appendChild(cBrush);

    // Карточка 2: Размер кисти и зум
    const cSize = document.createElement('div');
    cSize.className = 'card';
    cSize.innerHTML = `
      <div class="card-head"><span>⚙️ Параметры кисти и вида</span></div>
      <label class="field"><span>Размер кисти ([ / ]): <b id="lbl-bsz">${paintState.size} px</b></span>
        <input type="range" id="rng-bsz" min="1" max="45" step="1" value="${paintState.size}">
      </label>
      <label class="field"><span>Зум (колёсико мыши): <b id="lbl-pzm">${paintState.zoom.toFixed(2)}×</b></span>
        <input type="range" id="rng-pzm" min="0.7" max="8" step="0.1" value="${paintState.zoom}">
      </label>
      <label class="chk-row" style="margin-top:2px"><input type="checkbox" id="chk-pov" ${paintState.showOverlay ? 'checked' : ''}> Показывать цветную маску (O)</label>
      <label class="field"><span>Прозрачность маски: <b id="lbl-poa">${Math.round(paintState.overlayAlpha * 100)}%</b></span>
        <input type="range" id="rng-poa" min="0.1" max="0.9" step="0.05" value="${paintState.overlayAlpha}">
      </label>`;
    cSize.querySelector('#rng-bsz').oninput = (e) => {
      paintState.size = parseInt(e.target.value, 10) || 1;
      cSize.querySelector('#lbl-bsz').textContent = `${paintState.size} px`;
    };
    cSize.querySelector('#rng-pzm').oninput = (e) => {
      paintState.zoom = parseFloat(e.target.value) || 1;
      cSize.querySelector('#lbl-pzm').textContent = `${paintState.zoom.toFixed(2)}×`;
    };
    cSize.querySelector('#chk-pov').onchange = (e) => { paintState.showOverlay = e.target.checked; };
    cSize.querySelector('#rng-poa').oninput = (e) => {
      paintState.overlayAlpha = parseFloat(e.target.value) || 0.45;
      cSize.querySelector('#lbl-poa').textContent = `${Math.round(paintState.overlayAlpha * 100)}%`;
    };
    box.appendChild(cSize);

    // Карточка 3: Тест покраски и тонировки
    const cTest = document.createElement('div');
    cTest.className = 'card';
    cTest.innerHTML = `<div class="card-head"><span>🎨 Проверка цвета и тонера</span></div>`;
    const swRow = document.createElement('div');
    swRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;align-items:center';
    PAINT_SWATCHES.forEach((hex) => {
      const sBtn = document.createElement('button');
      sBtn.type = 'button';
      sBtn.style.cssText = `width:24px;height:24px;border-radius:6px;background:${hex};border:2px solid ${paintState.testColor.toLowerCase() === hex ? '#fff' : '#3a415a'};cursor:pointer`;
      sBtn.title = hex;
      sBtn.onclick = () => {
        paintState.testColor = hex;
        paintState.dirtyPreview = true;
        renderPaintInspector();
      };
      swRow.appendChild(sBtn);
    });
    const colPick = document.createElement('input');
    colPick.type = 'color';
    colPick.value = paintState.testColor;
    colPick.style.cssText = 'width:28px;height:24px;border:none;background:none;cursor:pointer';
    colPick.oninput = () => { paintState.testColor = colPick.value; paintState.dirtyPreview = true; };
    swRow.appendChild(colPick);
    cTest.appendChild(swRow);

    const tintRow = document.createElement('div');
    tintRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;margin-top:4px';
    [['bunker', 'Бункер'], ['dark', 'Тёмная'], ['none', 'Без']].forEach(([val, lbl]) => {
      const tBtn = document.createElement('button');
      tBtn.type = 'button';
      tBtn.className = 'btn sm' + (paintState.testTint === val ? ' active' : '');
      tBtn.style.justifyContent = 'center';
      tBtn.textContent = lbl;
      tBtn.onclick = () => { paintState.testTint = val; paintState.dirtyPreview = true; renderPaintInspector(); };
      tintRow.appendChild(tBtn);
    });
    cTest.appendChild(tintRow);
    box.appendChild(cTest);

    // Карточка 4: Действия и сохранение
    const cAct = document.createElement('div');
    cAct.className = 'card';
    cAct.innerHTML = `<div class="card-head"><span>💾 Маска ${curCode}</span></div>
      <div class="grid2">
        <button type="button" class="btn sm" id="btn-p-undo">↩️ Отмена</button>
        <button type="button" class="btn sm" id="btn-p-center">🎯 Центр</button>
      </div>
      <div class="grid2">
        <button type="button" class="btn sm" id="btn-p-clr-paint" title="Очистить только правки кузова">🧹 Кузов</button>
        <button type="button" class="btn sm" id="btn-p-clr-tint" title="Очистить только правки тонера">🧹 Тонер</button>
      </div>
      <button type="button" class="btn sm" id="btn-p-clr-all" style="color:#fca5a5">🗑️ Очистить всю маску</button>
      <button type="button" class="btn primary" id="btn-p-save" style="margin-top:2px">💾 Сохранить маску (Ctrl+S)</button>`;
    cAct.querySelector('#btn-p-undo').onclick = undoPaint;
    cAct.querySelector('#btn-p-center').onclick = () => { paintState.panX = 0; paintState.panY = 0; paintState.zoom = 1.15; renderPaintInspector(); };
    cAct.querySelector('#btn-p-clr-paint').onclick = () => { clearPaintMaskChannel('paint'); toast('🧹 Маска покраски очищена'); };
    cAct.querySelector('#btn-p-clr-tint').onclick = () => { clearPaintMaskChannel('tint'); toast('🧹 Маска тонировки очищена'); };
    cAct.querySelector('#btn-p-clr-all').onclick = () => { clearPaintMaskChannel('all'); toast('🗑️ Вся маска очищена (нажми Сохранить)'); };
    cAct.querySelector('#btn-p-save').onclick = savePaintMask;
    box.appendChild(cAct);
  }

  function renderInspector() {
    if (editorMode === 'lift') { renderLiftInspector(); return; }
    if (editorMode === 'paint') { renderPaintInspector(); return; }
    const sp = CarArt.SPECS[curCode];
    const box = $('inspector');
    box.innerHTML = '';

    const makePairCard = (id, title, color, arr, onChange, opts = null) => {
      const card = document.createElement('div');
      card.className = 'card' + (selectedHandle === id ? ' selected' : '');
      let extraHtml = '';
      if (opts && opts.angKey) {
        const angV = sp[opts.angKey] != null ? Number(sp[opts.angKey]) : 0;
        const scV = sp[opts.scaleKey] != null ? Number(sp[opts.scaleKey]) : 1.0;
        extraHtml += `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:2px">
            <label class="field" style="flex:1"><span>Наклон: <b class="lbl-ang">${angV > 0 ? '+' : ''}${angV.toFixed(0)}°</b></span>
              <input type="range" class="rng-ang" min="-60" max="60" step="1" value="${angV}">
            </label>
            <button type="button" class="btn sm btn-ang0" style="padding:2px 6px;margin-top:12px" title="Сбросить наклон">0°</button>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
            <label class="field" style="flex:1"><span>Размер: <b class="lbl-sc">×${scV.toFixed(2)}</b></span>
              <input type="range" class="rng-sc" min="0.50" max="1.80" step="0.05" value="${scV}">
            </label>
            <button type="button" class="btn sm btn-sc1" style="padding:2px 6px;margin-top:12px" title="Сбросить размер">×1</button>
          </div>`;
      }
      if (opts && opts.noSpoilerToggle) {
        extraHtml += `<label class="chk-row" style="margin-top:3px;color:#fca5a5"><input type="checkbox" class="chk-nosp" ${sp.noSpoiler ? 'checked' : ''}> 🚫 Спойлер уже есть на картинке</label>`;
      }
      card.innerHTML = `
        <div class="card-head"><span><i class="swatch" style="background:${color}"></i>${title}</span></div>
        <div class="grid2">
          <label class="field"><span>X (вперёд, м)</span><input type="number" step="0.01" value="${arr[0].toFixed(2)}" data-ax="0"></label>
          <label class="field"><span>Y (вверх, м)</span><input type="number" step="0.01" value="${arr[1].toFixed(2)}" data-ax="1"></label>
        </div>${extraHtml}`;
      card.querySelector('.card-head').onclick = () => { selectedHandle = id; renderInspector(); };
      card.querySelectorAll('input[data-ax]').forEach((inp) => {
        inp.onfocus = () => { selectedHandle = id; };
        inp.oninput = () => {
          const v = parseFloat(inp.value);
          if (Number.isFinite(v)) { onChange(Number(inp.dataset.ax), round2(v)); markDirty(); }
        };
      });
      if (opts && opts.angKey) {
        const rngA = card.querySelector('.rng-ang');
        const lblA = card.querySelector('.lbl-ang');
        rngA.oninput = () => {
          selectedHandle = id;
          const v = parseFloat(rngA.value);
          sp[opts.angKey] = v; lblA.textContent = `${v > 0 ? '+' : ''}${v.toFixed(0)}°`; markDirty();
        };
        card.querySelector('.btn-ang0').onclick = () => {
          sp[opts.angKey] = 0; rngA.value = '0'; lblA.textContent = '0°'; markDirty();
        };
        const rngS = card.querySelector('.rng-sc');
        const lblS = card.querySelector('.lbl-sc');
        rngS.oninput = () => {
          selectedHandle = id;
          const v = round2(parseFloat(rngS.value));
          sp[opts.scaleKey] = v; lblS.textContent = `×${v.toFixed(2)}`; markDirty();
        };
        card.querySelector('.btn-sc1').onclick = () => {
          sp[opts.scaleKey] = 1.0; rngS.value = '1'; lblS.textContent = '×1.00'; markDirty();
        };
      }
      if (opts && opts.noSpoilerToggle) {
        card.querySelector('.chk-nosp').onchange = (e) => {
          sp.noSpoiler = e.target.checked; markDirty();
        };
      }
      box.appendChild(card);
    };

    makePairCard('headlight', 'Фара / пучок света', '#ffd54a', sp.headlight, (ax, v) => { sp.headlight[ax] = v; });

    // Настройки самого пучка света (наклон вверх/вниз, ширина, нижняя засветка)
    const bmCard = document.createElement('div');
    bmCard.className = 'card';
    const bp = sp.beamPitch != null ? Number(sp.beamPitch) : 0;
    const bs = sp.beamSpread != null ? Number(sp.beamSpread) : 1.0;
    const bd = sp.beamDown != null ? Number(sp.beamDown) : 0.55;
    bmCard.innerHTML = `
      <div class="card-head"><span><i class="swatch" style="background:#fde047"></i>Пучок света (база авто)</span></div>
      <label class="field"><span>Наклон вверх/вниз: <b id="lbl-bp">${bp > 0 ? '+' : ''}${bp.toFixed(0)}°</b></span>
        <input type="range" id="rng-bp" min="-25" max="25" step="1" value="${bp}">
      </label>
      <label class="field"><span>Ширина пучка: <b id="lbl-bs">×${bs.toFixed(2)}</b></span>
        <input type="range" id="rng-bs" min="0.5" max="2.4" step="0.05" value="${bs}">
      </label>
      <label class="field"><span>Нижняя засветка дороги: <b id="lbl-bd">${Math.round(bd * 100)}%</b></span>
        <input type="range" id="rng-bd" min="0" max="1.5" step="0.05" value="${bd}">
      </label>`;
    bmCard.querySelector('#rng-bp').oninput = (e) => {
      const v = parseFloat(e.target.value);
      sp.beamPitch = v; bmCard.querySelector('#lbl-bp').textContent = `${v > 0 ? '+' : ''}${v.toFixed(0)}°`; markDirty();
    };
    bmCard.querySelector('#rng-bs').oninput = (e) => {
      const v = round2(parseFloat(e.target.value));
      sp.beamSpread = v; bmCard.querySelector('#lbl-bs').textContent = `×${v.toFixed(2)}`; markDirty();
    };
    bmCard.querySelector('#rng-bd').oninput = (e) => {
      const v = round2(parseFloat(e.target.value));
      sp.beamDown = v; bmCard.querySelector('#lbl-bd').textContent = `${Math.round(v * 100)}%`; markDirty();
    };
    box.appendChild(bmCard);

    makePairCard('taillight', 'Задний фонарь', '#ff4757', sp.taillight, (ax, v) => { sp.taillight[ax] = v; });
    makePairCard('roof', 'Мигалка (крыша)', '#38bdf8', sp.roof, (ax, v) => { sp.roof[ax] = v; }, { angKey: 'roofAng', scaleKey: 'roofScale' });
    makePairCard('spoilerPt', 'Спойлер (багажник)', '#2ee07a', sp.spoilerPt, (ax, v) => { sp.spoilerPt[ax] = v; }, { angKey: 'spoilerAng', scaleKey: 'spoilerScale', noSpoilerToggle: true });

    const showRack = $('chk-future').checked || $('opt-lightbar').value !== 'none';
    if (showRack) {
      const fk = FUTURE_KEYS.find((x) => x.id === 'roofRackPt');
      if (!Array.isArray(sp.roofRackPt) || sp.roofRackPt.length !== 2) sp.roofRackPt = fk.def(sp);
      makePairCard('roofRackPt', 'Балка света / люстра', fk.color, sp.roofRackPt, (ax, v) => { sp.roofRackPt[ax] = v; }, { angKey: 'roofRackAng', scaleKey: 'roofRackScale' });
    }
    if ($('chk-future').checked) {
      FUTURE_KEYS.filter((fk) => fk.id !== 'roofRackPt').forEach((fk) => {
        if (!Array.isArray(sp[fk.id]) || sp[fk.id].length !== 2) sp[fk.id] = fk.def(sp);
        makePairCard(fk.id, fk.title, fk.color, sp[fk.id], (ax, v) => { sp[fk.id][ax] = v; });
      });
    }

    // Выхлоп
    const exCard = document.createElement('div');
    exCard.className = 'card' + (selectedHandle === 'exhaust' ? ' selected' : '');
    exCard.innerHTML = `
      <div class="card-head"><span><i class="swatch" style="background:#c084fc"></i>Выхлоп (пламя)</span></div>
      <label class="field"><span>exhaustY (высота от земли, м)</span><input type="number" step="0.01" value="${(sp.exhaustY || 0.25).toFixed(2)}"></label>`;
    exCard.querySelector('.card-head').onclick = () => { selectedHandle = 'exhaust'; renderInspector(); };
    exCard.querySelector('input').oninput = (e) => {
      const v = parseFloat(e.target.value);
      if (Number.isFinite(v)) { sp.exhaustY = round2(v); markDirty(); }
    };
    box.appendChild(exCard);

    // Колёса
    const wCard = document.createElement('div');
    wCard.className = 'card';
    const wInputs = sp.wheels.map((wx, i) =>
      `<label class="field"><span>Колесо ${i + 1} X</span><input type="number" step="0.01" data-wi="${i}" value="${wx.toFixed(2)}"></label>`
    ).join('');
    wCard.innerHTML = `
      <div class="card-head"><span><i class="swatch" style="background:#fb923c"></i>Колёса и радиус</span></div>
      <div class="grid2">${wInputs}</div>
      <label class="field"><span>wheelR (радиус, м)</span><input type="number" step="0.005" id="inp-wr" value="${sp.wheelR.toFixed(3)}"></label>`;
    wCard.querySelectorAll('input[data-wi]').forEach((inp) => {
      inp.oninput = () => {
        const v = parseFloat(inp.value);
        if (Number.isFinite(v)) { sp.wheels[Number(inp.dataset.wi)] = round2(v); markDirty(); }
      };
    });
    wCard.querySelector('#inp-wr').oninput = (e) => {
      const v = parseFloat(e.target.value);
      if (Number.isFinite(v) && v > 0.1) { sp.wheelR = round3(v); markDirty(); }
    };
    box.appendChild(wCard);

    // spriteBox (если спрайтовая)
    if (sp.spriteBox) {
      const sbCard = document.createElement('div');
      sbCard.className = 'card';
      sbCard.innerHTML = `
        <div class="card-head"><span><i class="swatch" style="background:#94a3b8"></i>Позиция спрайта (spriteBox)</span></div>
        <div class="grid3">
          <label class="field"><span>x</span><input type="number" step="0.01" data-sb="x" value="${sp.spriteBox.x.toFixed(2)}"></label>
          <label class="field"><span>y</span><input type="number" step="0.01" data-sb="y" value="${sp.spriteBox.y.toFixed(2)}"></label>
          <label class="field"><span>w</span><input type="number" step="0.01" data-sb="w" value="${sp.spriteBox.w.toFixed(2)}"></label>
        </div>`;
      sbCard.querySelectorAll('input').forEach((inp) => {
        inp.oninput = () => {
          const v = parseFloat(inp.value);
          if (Number.isFinite(v)) { sp.spriteBox[inp.dataset.sb] = round2(v); markDirty(); }
        };
      });
      box.appendChild(sbCard);
    }
  }

  function currentTuning() {
    const sirenSel = $('opt-siren').value;
    const isSiren = ['police', 'police_dome', 'amber', 'amber_dome'].includes(sirenSel);
    return {
      color: $('opt-color').value,
      tint: $('opt-tint').value,
      suspension: $('opt-susp').value,
      siren: isSiren ? sirenSel : 'none',
      lightbar: $('opt-lightbar').value || 'none',
      spoiler: $('opt-spoiler').value || 'none',
      admin_roof: sirenSel === 'vip' ? 'vip_siren' : 'none',
      headlights: 'stock',
    };
  }

  function bodyToScreen(mx, my) {
    return [lastView.x + mx * lastView.s, lastView.groundY - (my + lastView.suspY) * lastView.s];
  }
  function screenToBody(sx, sy) {
    return [(sx - lastView.x) / lastView.s, (lastView.groundY - sy) / lastView.s - lastView.suspY];
  }
  function wheelToScreen(wx, wy) {
    return [lastView.x + wx * lastView.s, lastView.groundY - wy * lastView.s];
  }

  function getActiveHandles() {
    const sp = CarArt.SPECS[curCode];
    const exX = sp.exhaustX != null ? sp.exhaustX : -0.10;
    const list = [
      { id: 'headlight', color: '#ffd54a', label: 'Фара', ...toPt(bodyToScreen(sp.headlight[0], sp.headlight[1])) },
      { id: 'taillight', color: '#ff4757', label: 'Стоп', ...toPt(bodyToScreen(sp.taillight[0], sp.taillight[1])) },
      { id: 'roof',      color: '#38bdf8', label: 'Мигалка', ...toPt(bodyToScreen(sp.roof[0], sp.roof[1])) },
      { id: 'spoilerPt', color: '#2ee07a', label: 'Спойлер', ...toPt(bodyToScreen(sp.spoilerPt[0], sp.spoilerPt[1])) },
      { id: 'exhaust',   color: '#c084fc', label: 'Выхлоп', ...toPt(bodyToScreen(exX, sp.exhaustY || 0.25)) },
    ];
    const showRackH = $('chk-future').checked || $('opt-lightbar').value !== 'none';
    if (showRackH) {
      const fk = FUTURE_KEYS.find((x) => x.id === 'roofRackPt');
      if (!Array.isArray(sp.roofRackPt) || sp.roofRackPt.length !== 2) sp.roofRackPt = fk.def(sp);
      list.push({ id: 'roofRackPt', color: fk.color, label: 'Балка', ...toPt(bodyToScreen(sp.roofRackPt[0], sp.roofRackPt[1])) });
    }
    if ($('chk-future').checked) {
      FUTURE_KEYS.filter((fk) => fk.id !== 'roofRackPt').forEach((fk) => {
        if (!Array.isArray(sp[fk.id]) || sp[fk.id].length !== 2) sp[fk.id] = fk.def(sp);
        list.push({ id: fk.id, color: fk.color, label: fk.short, ...toPt(bodyToScreen(sp[fk.id][0], sp[fk.id][1])) });
      });
    }
    if ($('chk-wheels').checked) {
      sp.wheels.forEach((wx, idx) => {
        list.push({ id: `wheel_${idx}`, color: '#fb923c', label: `W${idx + 1}`, ...toPt(wheelToScreen(wx, sp.wheelR)) });
      });
    }
    return list;
  }
  function toPt(a) { return { sx: a[0], sy: a[1] }; }

  function drawFuturePreviews(ctx, sp, s, suspY) {
    if (!$('chk-future').checked) return;
    const toP = (mx, my) => [lastView.x + mx * s, lastView.groundY - (my + suspY) * s];
    ctx.save();
    // 1) Кенгурятник (силовая дуга спереди)
    if (sp.bullbarPt) {
      const [bx, by] = sp.bullbarPt;
      const [p1x, p1y] = toP(bx - 0.08, by - 0.22);
      const [p2x, p2y] = toP(bx + 0.18, by - 0.16);
      const [p3x, p3y] = toP(bx + 0.20, by + 0.24);
      const [p4x, p4y] = toP(bx - 0.04, by + 0.26);
      ctx.strokeStyle = '#252a36'; ctx.lineWidth = Math.max(4, s * 0.08);
      ctx.beginPath(); ctx.moveTo(p1x, p1y); ctx.lineTo(p2x, p2y); ctx.lineTo(p3x, p3y); ctx.lineTo(p4x, p4y); ctx.stroke();
      ctx.strokeStyle = '#fb7185'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    // 2) Ковш на капоте
    if (sp.hoodPt) {
      const [hx, hy] = sp.hoodPt;
      const [x0, y0] = toP(hx, hy);
      ctx.fillStyle = 'rgba(28,32,44,0.92)'; ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x0 - 0.28 * s, y0); ctx.lineTo(x0 + 0.22 * s, y0);
      ctx.lineTo(x0 + 0.18 * s, y0 - 0.13 * s); ctx.lineTo(x0 - 0.20 * s, y0 - 0.11 * s);
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    // 3) Драг-хвост (вилли-бар + контейнер парашюта)
    if (sp.dragPt) {
      const [dx, dy] = sp.dragPt;
      const [x0, y0] = toP(dx, dy);
      const [x1, y1] = toP(dx - 0.92, Math.max(0.08, dy - 0.20));
      ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = Math.max(2.5, s * 0.045);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.moveTo(x0, y0 - 0.18 * s); ctx.lineTo(x1, y1); ctx.stroke();
      ctx.fillStyle = '#222'; ctx.beginPath(); ctx.arc(x1, y1, 0.07 * s, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#242733'; ctx.strokeStyle = '#f472b6'; ctx.lineWidth = 1.5;
      ctx.fillRect(x0 - 0.24 * s, y0 - 0.26 * s, 0.22 * s, 0.24 * s);
      ctx.strokeRect(x0 - 0.24 * s, y0 - 0.26 * s, 0.22 * s, 0.24 * s);
    }
    ctx.restore();
  }

  function renderFrame() {
    const cv = $('cv');
    const r = cv.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
      cv.width = Math.round(r.width * dpr);
      cv.height = Math.round(r.height * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = r.width, H = r.height;
    const t = currentTuning();
    const now = performance.now() / 1000;

    if (editorMode === 'paint') {
      // Шахматный фон, чтобы чётко видеть границы 2D-спрайта
      ctx.fillStyle = '#151923';
      ctx.fillRect(0, 0, W, H);
      const cell = 18;
      ctx.fillStyle = '#1c2130';
      for (let yy = 0; yy < H; yy += cell) {
        for (let xx = ((yy / cell) & 1) ? cell : 0; xx < W; xx += cell * 2) {
          ctx.fillRect(xx, yy, cell, cell);
        }
      }
      const sp = CarArt.SPECS[curCode];
      const im = sp && sp.sprite ? CarArt.loadSprite(sp.sprite) : null;
      if (!im || !im.complete || !im.naturalWidth) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '700 15px system-ui, Arial';
        ctx.textAlign = 'center';
        ctx.fillText(sp && sp.sprite ? 'Загрузка спрайта...' : 'У этой машины нет 2D-спрайта — выбери 2D-машину слева', W * 0.5, H * 0.5);
        ctx.textAlign = 'left';
        requestAnimationFrame(renderFrame);
        return;
      }
      if (paintState.code !== curCode || !paintState.maskCv) {
        initPaintBuffersFromImage(curCode, im, sp);
      }
      if (paintState.dirtyPreview && paintState.maskCv) {
        paintState.previewCv = CarArt.getTintedSprite(im, sp, paintState.testColor, 'none', paintState.testTint, 0, paintState.maskCv);
        paintState.dirtyPreview = false;
      }
      if (paintState.dirtyOverlay && paintState.maskCv) {
        rebuildPaintOverlay();
      }
      const iw = im.naturalWidth, ih = im.naturalHeight;
      const fitScale = Math.min((W - 48) / iw, (H - 64) / ih);
      const sc = fitScale * paintState.zoom;
      const dw = iw * sc, dh = ih * sc;
      const dx = (W - dw) * 0.5 + paintState.panX;
      const dy = (H - dh) * 0.5 + paintState.panY;
      paintState.view = { x: dx, y: dy, w: dw, h: dh, scale: sc, iw, ih };

      ctx.save();
      ctx.imageSmoothingEnabled = paintState.zoom < 3.5;
      ctx.drawImage(paintState.previewCv || im, dx, dy, dw, dh);
      if (paintState.showOverlay && paintState.overlayCv) {
        ctx.globalAlpha = paintState.overlayAlpha;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(paintState.overlayCv, dx, dy, dw, dh);
      }
      ctx.restore();

      // Рамка спрайта
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.strokeRect(dx, dy, dw, dh);

      // Кружок курсора кисти
      if (paintState.cursorScr && !paintState.panning) {
        const [cx, cy] = paintState.cursorScr;
        const bMeta = PAINT_BRUSHES.find((b) => b.id === paintState.brush);
        const rScr = Math.max(2, paintState.size * sc);
        ctx.save();
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(cx, cy, rScr, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = bMeta ? bMeta.color : '#fff';
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(cx, cy, rScr, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
      requestAnimationFrame(renderFrame);
      return;
    }

    if (editorMode === 'lift') {
      ctx.fillStyle = '#0c0e14';
      ctx.fillRect(0, 0, W, H);
      // Точная рамка экрана тюнинга (крупный план ~1.75:1, как .tune-preview)
      const asp = 1.75;
      let vw = Math.min(W - 44, (H - 64) * asp);
      let vh = vw / asp;
      if (vh > H - 64) { vh = H - 64; vw = vh * asp; }
      const vx = Math.round((W - vw) * 0.5);
      const vy = Math.round((H - vh) * 0.5);
      ctx.save();
      ctx.beginPath(); ctx.rect(vx, vy, vw, vh); ctx.clip();
      ctx.translate(vx, vy);
      const L = TuneStage.draw(ctx, vw, vh, curCode, { tuning: t, lights: 0.48, time: now }, liftCfg);
      if ($('chk-grid').checked) {
        ctx.strokeStyle = 'rgba(255,213,74,0.45)'; ctx.setLineDash([5, 4]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, L.padY); ctx.lineTo(vw, L.padY); ctx.stroke();
        ctx.strokeStyle = 'rgba(56,189,248,0.35)';
        ctx.beginPath(); ctx.moveTo(vw * 0.5, 0); ctx.lineTo(vw * 0.5, vh); ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = '#ff6b3d'; ctx.lineWidth = 2;
      ctx.strokeRect(vx, vy, vw, vh);
      ctx.fillStyle = '#ff9468'; ctx.font = '700 12px system-ui, Arial';
      ctx.fillText(`Превью меню тюнинга (${Math.round(vw)}×${Math.round(vh)}) · тяни машину мышью (Shift — для всех авто)`, vx, vy - 8);
      liftBox = { vx, vy, vw, vh, s: L.s };
      requestAnimationFrame(renderFrame);
      return;
    }

    const tod = $('opt-tod').value;
    const lights = tod === 'night' ? 1.0 : (tod === 'sunset' ? 0.65 : 0);
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    if (tod === 'night') { bg.addColorStop(0, '#070b18'); bg.addColorStop(0.72, '#111930'); bg.addColorStop(0.72, '#1b1f2c'); bg.addColorStop(1, '#10131b'); }
    else if (tod === 'sunset') { bg.addColorStop(0, '#271346'); bg.addColorStop(0.72, '#99477c'); bg.addColorStop(0.72, '#2b2036'); bg.addColorStop(1, '#181320'); }
    else { bg.addColorStop(0, '#4f86ba'); bg.addColorStop(0.72, '#a7cde8'); bg.addColorStop(0.72, '#474a54'); bg.addColorStop(1, '#2b2d34'); }
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    const sp = CarArt.SPECS[curCode];
    const ht = CarArt.height(curCode);
    const zoom = parseFloat($('opt-zoom').value) || 1.25;
    const baseS = Math.min((W * 0.56) / Math.max(4.0, sp.length), (H * 0.46) / Math.max(1.5, ht));
    const s = baseS * zoom;
    const groundY = H * 0.72;
    const x = W * 0.42 - sp.length * s * 0.5;
    const suspY = CarArt.suspOffset(curCode, t, now);
    lastView = { x, groundY, s, suspY };

    // Сетка 0.5 м + линия земли
    if ($('chk-grid').checked) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = 1;
      for (let m = -2; m <= sp.length + 5; m += 0.5) {
        const gx = x + m * s;
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke();
      }
      for (let m = -1; m <= 5; m += 0.5) {
        const gy = groundY - m * s;
        ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(255,213,74,0.35)';
      ctx.beginPath(); ctx.moveTo(0, groundY); ctx.lineTo(W, groundY); ctx.stroke();
      ctx.restore();
    }

    // Реальный рендер машины и 2D-тюнинга из cars.js!
    CarArt.draw(ctx, curCode, x, groundY, s, { tuning: t, lights, time: now });
    drawFuturePreviews(ctx, sp, s, suspY);

    // Рисуем интерактивные ручки
    const handles = getActiveHandles();
    for (const h of handles) {
      const isSel = selectedHandle === h.id || dragHandle === h.id;
      ctx.save();
      ctx.strokeStyle = h.color;
      ctx.lineWidth = isSel ? 2.4 : 1.6;
      // прицел-крест
      ctx.beginPath();
      ctx.moveTo(h.sx - 12, h.sy); ctx.lineTo(h.sx + 12, h.sy);
      ctx.moveTo(h.sx, h.sy - 12); ctx.lineTo(h.sx, h.sy + 12);
      ctx.stroke();
      // кружок
      ctx.fillStyle = isSel ? h.color : 'rgba(15,18,28,0.82)';
      ctx.beginPath(); ctx.arc(h.sx, h.sy, isSel ? 7.5 : 6, 0, Math.PI * 2); ctx.fill();
      ctx.stroke();
      // подпись
      ctx.font = '700 11px system-ui, Arial';
      ctx.fillStyle = 'rgba(12,14,22,0.84)';
      const tw = ctx.measureText(h.label).width + 10;
      ctx.fillRect(h.sx + 10, h.sy - 18, tw, 16);
      ctx.fillStyle = h.color;
      ctx.fillText(h.label, h.sx + 15, h.sy - 6);
      ctx.restore();
    }

    requestAnimationFrame(renderFrame);
  }

  // Перетаскивание точек мышью / рисование кистью покраски и тонера
  const cv = $('cv');
  function canvasXY(e) {
    const r = cv.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  function screenToPaintImg(mx, my) {
    const v = paintState.view;
    if (!v.scale) return [0, 0];
    return [(mx - v.x) / v.scale, (my - v.y) / v.scale];
  }
  cv.addEventListener('contextmenu', (e) => {
    if (editorMode === 'paint') e.preventDefault();
  });
  cv.addEventListener('wheel', (e) => {
    if (editorMode !== 'paint') return;
    e.preventDefault();
    const [mx, my] = canvasXY(e);
    const oldZ = paintState.zoom;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const newZ = Math.max(0.7, Math.min(8.0, Math.round(oldZ * factor * 100) / 100));
    if (newZ === oldZ) return;
    // Зумим относительно положения курсора
    const r = cv.getBoundingClientRect();
    const cx = r.width * 0.5 + paintState.panX;
    const cy = r.height * 0.5 + paintState.panY;
    const ratio = newZ / oldZ;
    paintState.panX = mx - (mx - cx) * ratio - r.width * 0.5;
    paintState.panY = my - (my - cy) * ratio - r.height * 0.5;
    paintState.zoom = newZ;
    const zInp = $('rng-pzm'), zLbl = $('lbl-pzm');
    if (zInp) zInp.value = String(newZ);
    if (zLbl) zLbl.textContent = `${newZ.toFixed(2)}×`;
  }, { passive: false });

  cv.addEventListener('pointerdown', (e) => {
    const [mx, my] = canvasXY(e);
    if (editorMode === 'paint') {
      paintState.cursorScr = [mx, my];
      if (e.button === 1 || e.button === 2 || paintState.spaceDown) {
        paintState.panning = true;
        paintState.panStart = { mx, my, panX: paintState.panX, panY: paintState.panY };
        cv.setPointerCapture(e.pointerId);
        return;
      }
      if (e.button === 0 && paintState.maskCv) {
        pushPaintUndo();
        const pt = screenToPaintImg(mx, my);
        paintState.drawing = true;
        paintState.lastImgPt = pt;
        stampMaskLine(pt[0], pt[1], pt[0], pt[1]);
        cv.setPointerCapture(e.pointerId);
      }
      return;
    }
    if (editorMode === 'lift') {
      const sp = CarArt.SPECS[curCode];
      dragLift = {
        sx: mx, sy: my, global: e.shiftKey,
        carX0: liftCfg.carX, liftY0: liftCfg.liftY,
        offX0: sp.liftOffX || 0, offY0: sp.liftOffY || 0,
      };
      cv.setPointerCapture(e.pointerId);
      return;
    }
    const handles = getActiveHandles();
    let best = null, bestD = 22;
    for (const h of handles) {
      const d = Math.hypot(h.sx - mx, h.sy - my);
      if (d < bestD) { bestD = d; best = h; }
    }
    if (best) {
      dragHandle = best.id;
      selectedHandle = best.id;
      cv.setPointerCapture(e.pointerId);
      renderInspector();
    }
  });
  cv.addEventListener('pointermove', (e) => {
    if (editorMode === 'paint') {
      const [mx, my] = canvasXY(e);
      paintState.cursorScr = [mx, my];
      if (paintState.panning && paintState.panStart) {
        paintState.panX = paintState.panStart.panX + (mx - paintState.panStart.mx);
        paintState.panY = paintState.panStart.panY + (my - paintState.panStart.my);
        return;
      }
      if (paintState.drawing && paintState.lastImgPt) {
        const pt = screenToPaintImg(mx, my);
        stampMaskLine(paintState.lastImgPt[0], paintState.lastImgPt[1], pt[0], pt[1]);
        paintState.lastImgPt = pt;
      }
      return;
    }
    if (editorMode === 'lift' && dragLift) {
      const [mx, my] = canvasXY(e);
      const dx = mx - dragLift.sx, dy = my - dragLift.sy;
      if (dragLift.global) {
        liftCfg.carX = round2(Math.max(-0.30, Math.min(0.30, dragLift.carX0 + dx / liftBox.vw)));
        liftCfg.liftY = round2(Math.max(-0.35, Math.min(0.35, dragLift.liftY0 - dy / liftBox.vh)));
      } else {
        const sp = CarArt.SPECS[curCode];
        sp.liftOffX = round2(Math.max(-1.5, Math.min(1.5, dragLift.offX0 + dx / Math.max(10, liftBox.s))));
        sp.liftOffY = round2(Math.max(-0.8, Math.min(0.8, dragLift.offY0 - dy / Math.max(10, liftBox.s))));
        markDirty();
      }
      renderInspector();
      return;
    }
    if (!dragHandle) return;
    const [mx, my] = canvasXY(e);
    const sp = CarArt.SPECS[curCode];
    if (dragHandle.startsWith('wheel_')) {
      const wi = Number(dragHandle.split('_')[1]);
      sp.wheels[wi] = round2((mx - lastView.x) / lastView.s);
    } else {
      const [bx, by] = screenToBody(mx, my);
      if (dragHandle === 'exhaust') sp.exhaustY = round2(by);
      else if (sp[dragHandle]) { sp[dragHandle][0] = round2(bx); sp[dragHandle][1] = round2(by); }
    }
    markDirty();
    renderInspector();
  });
  cv.addEventListener('pointerup', () => {
    dragHandle = null; dragLift = null;
    paintState.drawing = false; paintState.panning = false; paintState.lastImgPt = null;
  });
  cv.addEventListener('pointercancel', () => {
    dragHandle = null; dragLift = null;
    paintState.drawing = false; paintState.panning = false; paintState.lastImgPt = null;
  });
  cv.addEventListener('pointerleave', () => { paintState.cursorScr = null; });

  // Стрелки клавиатуры (сдвиг 0.01 м) + Q/E (наклон выбранного предмета) + Ctrl+S / кисти 1-5
  const ANG_FOR_HANDLE = { spoilerPt: 'spoilerAng', roof: 'roofAng', roofRackPt: 'roofRackAng' };
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') paintState.spaceDown = false;
  });
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
      e.preventDefault();
      if (editorMode === 'paint') savePaintMask();
      else saveCurrentCar();
      return;
    }
    if (document.activeElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    if (editorMode === 'paint') {
      if (e.code === 'Space') { e.preventDefault(); paintState.spaceDown = true; return; }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); undoPaint(); return; }
      const digitMap = { Digit1: 'paint_add', Digit2: 'paint_block', Digit3: 'tint_add', Digit4: 'tint_block', Digit5: 'erase' };
      if (digitMap[e.code]) {
        paintState.brush = digitMap[e.code];
        renderPaintInspector();
        return;
      }
      if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        e.preventDefault();
        const delta = (e.code === 'BracketRight' ? 1 : -1) * (e.shiftKey ? 5 : 2);
        paintState.size = Math.max(1, Math.min(45, paintState.size + delta));
        const szInp = $('rng-bsz'), szLbl = $('lbl-bsz');
        if (szInp) szInp.value = String(paintState.size);
        if (szLbl) szLbl.textContent = `${paintState.size} px`;
        return;
      }
      if (e.code === 'KeyO') {
        paintState.showOverlay = !paintState.showOverlay;
        const chk = $('chk-pov');
        if (chk) chk.checked = paintState.showOverlay;
        return;
      }
      return;
    }
    const sp = CarArt.SPECS[curCode];
    if (['KeyQ', 'KeyE', 'BracketLeft', 'BracketRight'].includes(e.code)) {
      const aKey = ANG_FOR_HANDLE[selectedHandle];
      if (!aKey) return;
      e.preventDefault();
      const dAng = (e.code === 'KeyQ' || e.code === 'BracketLeft' ? 1 : -1) * (e.shiftKey ? 5 : 1);
      sp[aKey] = Math.max(-60, Math.min(60, Math.round(((sp[aKey] || 0) + dAng) * 10) / 10));
      markDirty();
      renderInspector();
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.05 : 0.01;
    const dx = e.code === 'ArrowRight' ? step : (e.code === 'ArrowLeft' ? -step : 0);
    const dy = e.code === 'ArrowUp' ? step : (e.code === 'ArrowDown' ? -step : 0);
    if (selectedHandle === 'exhaust') {
      sp.exhaustY = round2((sp.exhaustY || 0.25) + dy);
    } else if (selectedHandle.startsWith('wheel_')) {
      const wi = Number(selectedHandle.split('_')[1]);
      sp.wheels[wi] = round2(sp.wheels[wi] + dx);
    } else if (sp[selectedHandle]) {
      sp[selectedHandle][0] = round2(sp[selectedHandle][0] + dx);
      sp[selectedHandle][1] = round2(sp[selectedHandle][1] + dy);
    }
    markDirty();
    renderInspector();
  });

  async function saveCurrentCar() {
    const sp = CarArt.SPECS[curCode];
    const btn = $('btn-save');
    btn.disabled = true;
    try {
      const res = await fetch('/api/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: curCode,
          bump_cache: $('chk-bump').checked,
          data: cloneSpecData(sp),
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.error || 'Ошибка сохранения');
      originals[curCode] = cloneSpecData(sp);
      dirty.delete(curCode);
      renderCarList();
      btn.classList.add('save-ok');
      setTimeout(() => btn.classList.remove('save-ok'), 900);
      toast(`✅ ${curCode} сохранён в cars.js (${j.updated.join(', ')})` + (j.cars_js_v ? ` · ?v=${j.cars_js_v}` : ''));
    } catch (err) {
      toast('❌ ' + err.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  async function saveLiftConfig() {
    try {
      const res = await fetch('/api/save_lift', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bump_cache: $('chk-bump').checked, cfg: liftCfg }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.error || 'Ошибка сохранения подъёмника');
      Object.assign(liftOrig, liftCfg);
      Object.assign(TuneStage.CFG, liftCfg);
      toast('✅ Подъёмник сохранён в tune_stage.js' + (j.tune_stage_v ? ` · ?v=${j.tune_stage_v}` : ''));
    } catch (err) {
      toast('❌ ' + err.message, true);
    }
  }

  function setMode(m) {
    editorMode = m;
    $('mode-points').classList.toggle('active', m === 'points');
    $('mode-lift').classList.toggle('active', m === 'lift');
    $('mode-paint').classList.toggle('active', m === 'paint');
    const tb = document.querySelector('.toolbar');
    if (tb) tb.style.display = m === 'paint' ? 'none' : '';
    $('btn-save').textContent = m === 'paint'
      ? '💾 Сохранить маску (Ctrl+S)'
      : '💾 Сохранить в cars.js (Ctrl+S)';
    if (m === 'paint') {
      loadPaintMaskForCar(curCode);
      $('hint-bar').innerHTML = '<b>ЛКМ</b> рисовать · <b>ПКМ / Пробел+ЛКМ</b> двигать · <b>Колёсико</b> зум · <b>1–5</b> кисти · <b>[ / ]</b> размер · <b>O</b> маска · <b>Ctrl+Z</b> отмена · <b>Ctrl+S</b> сохранить';
    } else if (m === 'lift') {
      $('hint-bar').innerHTML = '<b>Мышью</b> тяни машину на подъёмнике (<b>Shift</b> — общий сдвиг для всех авто) · ползунки справа настраивают фон, высоту, лапы и стойку';
    } else {
      $('hint-bar').innerHTML = '<b>Мышью</b> тяни точки · <b>↑↓←→</b> сдвиг 0.01 м · <b>Q / E</b> наклон выбранного предмета (±1°, с <b>Shift</b> ±5°) · <b>Ctrl+S</b> сохранить';
    }
    renderInspector();
  }
  $('mode-points').onclick = () => setMode('points');
  $('mode-lift').onclick = () => setMode('lift');
  $('mode-paint').onclick = () => setMode('paint');

  $('btn-save').onclick = () => {
    if (editorMode === 'paint') savePaintMask();
    else saveCurrentCar();
  };
  $('btn-reset').onclick = () => {
    if (editorMode === 'paint') {
      loadPaintMaskForCar(curCode);
      toast(`↩️ Несохранённые правки маски ${curCode} сброшены`);
      return;
    }
    if (editorMode === 'lift') {
      Object.assign(liftCfg, liftOrig);
      const sp = CarArt.SPECS[curCode];
      sp.liftOffX = originals[curCode].liftOffX;
      sp.liftOffY = originals[curCode].liftOffY;
      renderInspector();
      toast('↩️ Настройки подъёмника сброшены');
      return;
    }
    const orig = originals[curCode];
    const sp = CarArt.SPECS[curCode];
    sp.headlight = [...orig.headlight];
    sp.taillight = [...orig.taillight];
    sp.roof = [...orig.roof];
    sp.spoilerPt = [...orig.spoilerPt];
    sp.beamPitch = orig.beamPitch;
    sp.beamSpread = orig.beamSpread;
    sp.beamDown = orig.beamDown;
    sp.spoilerAng = orig.spoilerAng;
    sp.spoilerScale = orig.spoilerScale;
    sp.noSpoiler = orig.noSpoiler;
    sp.roofAng = orig.roofAng;
    sp.roofScale = orig.roofScale;
    sp.roofRackAng = orig.roofRackAng;
    sp.roofRackScale = orig.roofRackScale;
    sp.liftOffX = orig.liftOffX;
    sp.liftOffY = orig.liftOffY;
    sp.exhaustY = orig.exhaustY;
    sp.wheelR = orig.wheelR;
    sp.wheels = [...orig.wheels];
    FUTURE_KEYS.forEach((fk) => {
      if (orig[fk.id]) sp[fk.id] = [...orig[fk.id]];
      else delete sp[fk.id];
    });
    if (orig.spriteBox && sp.spriteBox) Object.assign(sp.spriteBox, orig.spriteBox);
    dirty.delete(curCode);
    renderCarList();
    renderInspector();
    toast(`↩️ Правки для ${curCode} сброшены`);
  };
  $('btn-prev').onclick = () => selectCar(CODES[(CODES.indexOf(curCode) - 1 + CODES.length) % CODES.length]);
  $('btn-next').onclick = () => selectCar(CODES[(CODES.indexOf(curCode) + 1) % CODES.length]);
  $('search').oninput = renderCarList;
  const savePrefs = () => {
    try {
      localStorage.setItem('car_editor_prefs', JSON.stringify({
        wheels: $('chk-wheels').checked,
        future: $('chk-future').checked,
        grid: $('chk-grid').checked,
      }));
    } catch (_) {}
  };
  try {
    const saved = JSON.parse(localStorage.getItem('car_editor_prefs') || 'null');
    if (saved) {
      if (typeof saved.wheels === 'boolean') $('chk-wheels').checked = saved.wheels;
      if (typeof saved.future === 'boolean') $('chk-future').checked = saved.future;
      if (typeof saved.grid === 'boolean') $('chk-grid').checked = saved.grid;
    }
  } catch (_) {}
  $('chk-future').onchange = () => { savePrefs(); renderInspector(); };
  $('chk-wheels').onchange = savePrefs;
  $('chk-grid').onchange = savePrefs;
  $('opt-lightbar').onchange = renderInspector;
  $('opt-zoom').oninput = (e) => { $('zoom-lbl').textContent = `${Number(e.target.value).toFixed(2)}×`; };

  selectCar(curCode);
  requestAnimationFrame(renderFrame);
})();
</script>
</body>
</html>
"""


class EditorHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # чистая консоль без спама по каждой картинке

    def _send_bytes(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/", "/index.html"):
            self._send_bytes(200, EDITOR_HTML.encode("utf-8"), "text/html; charset=utf-8")
            return
        # Отдаём статику напрямую из frontend/ (js/cars.js, img/cars/*.webp и т.д.)
        rel = path.lstrip("/")
        target = (FRONTEND_DIR / rel).resolve()
        if not str(target).startswith(str(FRONTEND_DIR.resolve())) or not target.is_file():
            self._send_bytes(404, b"Not found", "text/plain; charset=utf-8")
            return
        ctype, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".webp":
            ctype = "image/webp"
        elif target.suffix == ".png":
            ctype = "image/png"
        elif target.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        self._send_bytes(200, target.read_bytes(), ctype or "application/octet-stream")

    def do_POST(self):
        path = urlparse(self.path).path
        if path not in ("/api/save", "/api/save_lift", "/api/save_mask"):
            self._send_bytes(404, b'{"ok":false,"error":"Not found"}', "application/json")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            body = json.loads(raw.decode("utf-8"))
            if path == "/api/save_lift":
                res = save_tune_stage_cfg(
                    body.get("cfg") or {},
                    bump_cache=bool(body.get("bump_cache", True)),
                )
            elif path == "/api/save_mask":
                res = save_car_mask(
                    str(body.get("code", "")),
                    str(body.get("png_b64", "")),
                    empty=bool(body.get("empty", False)),
                    bump_cache=bool(body.get("bump_cache", True)),
                )
            else:
                res = patch_car_in_cars_js(
                    str(body.get("code", "")),
                    body.get("data") or {},
                    bump_cache=bool(body.get("bump_cache", True)),
                )
            self._send_bytes(200, json.dumps(res, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")
        except Exception as e:
            err = json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False).encode("utf-8")
            self._send_bytes(400, err, "application/json; charset=utf-8")


def main():
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), EditorHandler)
    url = f"http://127.0.0.1:{PORT}/"
    print(f"====================================================")
    print(f"  Редактор точек машин запущен: {url}")
    print(f"  Сохраняет правки напрямую в: {CARS_JS}")
    print(f"====================================================")
    if not os.environ.get("NO_OPEN_BROWSER"):
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
