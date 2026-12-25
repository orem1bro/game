"""Серверная игровая логика:
- порт физической модели фронтенда (frontend/js/physics.js) 1-в-1 — для генерации
  призраков-ботов и расчёта «теоретически лучшего» времени (античит);
- валидация телеметрии, рейтинг Эло, награды.
ВАЖНО: при изменении physics.js синхронизируйте этот файл."""
import math
import random
import re
from functools import lru_cache

HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def is_valid_hex_color(v: str | None) -> bool:
    return bool(isinstance(v, str) and HEX_COLOR_RE.match(v.strip()))


PROMO_CODES = {
    "START": {
        "coins": 500_000,
        "crystals": 30,
        "energy": 0,
        "max_level": 6,
        "label": "Стартовый бонус",
    },
}

G = 9.81
RHO = 1.225
DRIVER = 80
EFF = 0.85
ROLL = 0.012
TRACK = 402.336          # 1/4 мили
TRACKS = {402: 402.336, 800: 804.672, 4000: 4000.0}
WEATHER_GRIP = {"clear": 1.0, "rain": 0.92, "snow": 0.85}
NITRO_SPECS = {
    0: (0.0, 1.0),
    1: (1.8, 1.32),
    2: (2.6, 1.44),
    3: (3.6, 1.56),
}
DT = 1 / 120
SAMPLE = 0.05            # шаг записи телеметрии, сек
GREEN_LO, GREEN_HI = 0.85, 0.97
LAUNCH_LO, LAUNCH_HI = 0.45, 0.65


ADMIN_ONLY_CAR_CODES = frozenset({"potato", "chariot_bull", "ufo", "delorean"})

# Виртуальная цена для расчёта стоимости тюнинга и бонуса монет у админ-машин (в игре купить нельзя!)
ADMIN_CAR_VIRTUAL_PRICE = {
    "potato": 5_000,
    "chariot_bull": 5_000,
    "ufo": 650_000,
    "delorean": 4_200_000,
}


def shift_zone_for_car(car: dict) -> tuple[float, float, str]:
    """Разная сложность зелёной зоны переключения в зависимости от класса/машины.
    Возвращает (green_lo, green_hi, difficulty_label)."""
    cls = str(car.get("car_class") or "D").upper()
    code = str(car.get("code") or "")
    min_r = int(car.get("min_rating") or 0)
    if cls == "M":
        return 0.76, 0.97, "Рофл"
    if cls == "X" or min_r >= 14000:
        return 0.925, 0.97, "Хардкор"
    if cls == "S":
        if code.startswith("kamaz"):
            return 0.855, 0.97, "Средняя"
        return 0.91, 0.97, "Эксперт"
    if cls == "A":
        return 0.895, 0.97, "Сложная"
    if cls == "B":
        return (0.88, 0.97, "Сложная") if min_r > 0 else (0.865, 0.97, "Усложнённая")
    if cls == "C":
        return 0.84, 0.97, "Средняя"
    return 0.80, 0.97, "Лёгкая"


def curve(x: float) -> float:
    return max(0.3, 1 - 1.56 * (x - 0.6) ** 2)


CURVE_BEST = max(curve(i / 100) * (i / 100) for i in range(10, 101))


class CarSim:
    def __init__(self, car: dict, distance: int = 402, weather: str = "clear"):
        self.c = car
        self.track = TRACKS.get(distance, TRACK)
        self.w_grip = WEATHER_GRIP.get(weather, 1.0)
        self.mass = car["weight"] + DRIVER
        self.inv_mass = 1.0 / self.mass
        self.max_rpm = car["max_rpm"]
        self.inv_max_rpm = 1.0 / self.max_rpm
        self.idle = car["idle_rpm"]
        self.floor_rpm = self.idle * 1.1
        self.gears = car["gear_ratios"]
        self.final = car["final_drive"]
        self.ratios = [g * self.final for g in self.gears]
        self.R = car["wheel_radius"]
        self.v_to_rpm = 30.0 / (math.pi * self.R)
        rpm_to_v = math.pi * self.R / 30.0
        self.v_max_gears = [self.max_rpm * rpm_to_v / r for r in self.ratios]
        self.shift_mult = float(car.get("shift_mult", 1.0))
        self.eff = EFF + float(car.get("eff_bonus", 0.0))
        self.eff_over_R = self.eff / self.R
        self.roll_mult = float(car.get("roll_mult", 1.0))
        self.roll_f = ROLL * self.roll_mult * self.mass * G
        self.drag_k = 0.5 * RHO * float(car["drag_area"])
        self.f_max_base = float(car["grip"]) * self.w_grip * self.mass * G * float(car["drive_factor"])
        n_lvl = int(car.get("nitro_lvl", 0))
        self.nitro_left, self.nitro_mul = NITRO_SPECS.get(n_lvl, (0.0, 1.0))
        glo, ghi, _ = shift_zone_for_car(car)
        self.green_lo = float(car.get("green_lo", glo))
        self.green_hi = float(car.get("green_hi", ghi))
        self.t_peak = car["power"] * 735.5 / (CURVE_BEST * self.max_rpm * math.pi / 30)
        self.t = self.v = self.d = 0.0
        self.rpm = float(self.idle)
        self.gear = 0
        self.shift_timer = 0.0
        self.pending = 0
        self.boost_timer = 0.0
        self.boost_mul = 1.0
        self.grip_penalty = 0.0
        self.clutch_rpm = 0.0
        self.finished = False
        self.finish_time: float | None = None

    def torque(self, rpm):
        xn = rpm * self.inv_max_rpm - 0.6
        c_val = 1.0 - 1.56 * xn * xn
        return self.t_peak * (c_val if c_val > 0.3 else 0.3)

    def ratio(self, g):
        return self.ratios[g - 1]

    def wheel_rpm(self, g):
        return self.v * self.v_to_rpm * self.ratios[g - 1]

    def launch_now(self):
        x = self.rpm * self.inv_max_rpm
        if LAUNCH_LO <= x <= LAUNCH_HI:
            self.boost_timer, self.boost_mul = 1.0, 1.10
        elif x > 0.8:
            self.grip_penalty = 1.5
        self.gear = 1
        self.clutch_rpm = max(self.rpm, self.floor_rpm)

    def shift_up(self):
        if self.shift_timer > 0 or self.gear >= len(self.gears):
            return
        x = self.rpm * self.inv_max_rpm
        if self.green_lo <= x <= self.green_hi:
            dur = 0.12
            self.boost_timer, self.boost_mul = 0.9, 1.12
        elif x > self.green_hi:
            dur = 0.25
        elif x >= 0.7:
            dur = 0.2
        else:
            dur = 0.3
        self.pending = self.gear + 1
        self.shift_timer = dur * self.shift_mult

    def step(self, dt, gas: bool, nitro: bool = False):
        F = 0.0
        thr = 1.0 if gas else 0.0
        if self.shift_timer > 0:
            self.shift_timer -= dt
            target = self.v * self.v_to_rpm * self.ratios[self.pending - 1]
            self.rpm += (target - self.rpm) * (dt * 12.0 if dt * 12.0 < 1.0 else 1.0)
            if self.shift_timer <= 0:
                self.gear = self.pending
                self.shift_timer = 0.0
                self.clutch_rpm = 0.0
        else:
            rat = self.ratios[self.gear - 1]
            wr = self.v * self.v_to_rpm * rat
            floor = self.floor_rpm
            if self.clutch_rpm > wr or wr < floor:
                self.clutch_rpm = max(floor, self.clutch_rpm - (1800 if gas else 4000) * dt)
                self.rpm = self.clutch_rpm if self.clutch_rpm > wr else wr
            else:
                self.clutch_rpm = 0.0
                self.rpm = wr
            if self.rpm >= self.max_rpm:
                self.rpm = float(self.max_rpm)
                thr = 0.0  # жёсткая отсечка: скорость на текущей передаче больше не растёт
            if thr > 0.0:
                xn = self.rpm * self.inv_max_rpm - 0.6
                c_val = 1.0 - 1.56 * xn * xn
                F = self.t_peak * (c_val if c_val > 0.3 else 0.3) * thr * rat * self.eff_over_R
                if self.boost_timer > 0:
                    F *= self.boost_mul
                if nitro and self.nitro_left > 0:
                    F *= self.nitro_mul
                    self.nitro_left = max(0.0, self.nitro_left - dt)
                f_max = self.f_max_base * (0.7 if self.grip_penalty > 0 else 1.0)
                if F > f_max:
                    F = f_max * 0.9

        v = self.v
        drag = self.drag_k * v * v + (self.roll_f if v > 0.1 else 0.0)
        prev_d, prev_t = self.d, self.t
        nv = v + (F - drag) * self.inv_mass * dt
        self.v = nv if nv > 0.0 else 0.0
        if self.shift_timer <= 0 and self.gear > 0:
            v_max_gear = self.v_max_gears[self.gear - 1]
            if self.v > v_max_gear:
                self.v = v_max_gear
        self.d += self.v * dt
        self.t += dt
        if self.boost_timer > 0:
            self.boost_timer -= dt
        if self.grip_penalty > 0:
            self.grip_penalty -= dt
        if not self.finished and self.d >= self.track:
            frac = (self.track - prev_d) / (self.d - prev_d)
            self.finish_time = prev_t + frac * dt
            self.finished = True


def simulate(car: dict, launch_x: float, shift_x: float, noise: float = 0.0,
             rng: random.Random | None = None, max_time: float | None = None,
             distance: int = 402, weather: str = "clear", use_nitro: bool = False):
    """Заезд бота/симуляция. Возвращает (finish_time, telemetry)."""
    rng = rng or random.Random()
    if max_time is None:
        max_time = 650.0 if distance >= 4000 else 110.0
    s = CarSim(car, distance=distance, weather=weather)
    s.rpm = max(s.idle, min(1.0, launch_x) * s.max_rpm)
    s.launch_now()
    tel = [[0, 0.0]]
    next_sample = SAMPLE
    target = min(1.0, shift_x + rng.uniform(-noise, noise))
    while not s.finished and s.t < max_time:
        if s.shift_timer <= 0 and s.gear < len(s.gears) and s.rpm >= target * s.max_rpm:
            s.shift_up()
            target = min(1.0, shift_x + rng.uniform(-noise, noise))
        s.step(DT, True, nitro=use_nitro and s.gear >= 2)
        if not s.finished and s.t >= next_sample - 1e-9:
            tel.append([round(s.t * 1000), round(s.d, 2)])
            next_sample += SAMPLE
    if not s.finished:
        return None, tel
    ft_ms = round(s.finish_time * 1000)
    if tel[-1][0] >= ft_ms:
        tel.pop()
    tel.append([ft_ms, round(s.track, 2)])
    return round(s.finish_time, 3), tel


def _scale_tel(tel: list, scale: float):
    new_tel = [[round(pt[0] * scale), pt[1]] for pt in tel]
    for i in range(1, len(new_tel)):
        if new_tel[i][0] <= new_tel[i - 1][0]:
            new_tel[i][0] = new_tel[i - 1][0] + 1
    return round(new_tel[-1][0] / 1000.0, 3), new_tel


def bot_run(car: dict, skill: float, rng: random.Random, distance: int = 402, weather: str = "clear",
            use_nitro: bool = False):
    """skill 0..1 — чем выше, тем точнее старт и переключения."""
    launch = 0.55 + rng.gauss(0, 0.20 * (1 - skill))
    launch = max(0.2, min(0.95, launch))
    glo, ghi, _ = shift_zone_for_car(car)
    glo = float(car.get("green_lo", glo))
    ghi = float(car.get("green_hi", ghi))
    shift = (glo - 0.05) + (ghi - glo + 0.04) * skill
    return simulate(car, launch, shift, noise=0.06 * (1 - skill) + 0.008, rng=rng,
                    distance=distance, weather=weather, use_nitro=use_nitro)


def adaptive_bot_run(opp_car: dict, my_car: dict, distance: int = 402, weather: str = "clear",
                     rng: random.Random | None = None):
    """Честный баланс по реальным характеристикам машин (best_time):
    - Слабая машина едет в меру своих сил без накрутки.
    - Равные и более сильные соперники едут бодро и не поддаются сильным билдам (например, заряженной Копейке)."""
    rng = rng or random.Random()
    my_bt = best_time(my_car, distance=distance, weather=weather)
    opp_bt = best_time(opp_car, distance=distance, weather=weather)
    has_opp_nitro = int(opp_car.get("nitro_lvl", 0)) > 0
    ratio = opp_bt / max(0.1, my_bt)

    # 1) Соперник слабее по характеристикам — едет честно на хорошем скилле (без накрутки быстрее своей физики)
    if ratio > 1.03:
        ft, tel = bot_run(opp_car, rng.uniform(0.55, 0.82), rng, distance=distance,
                          weather=weather, use_nitro=has_opp_nitro and rng.random() < 0.85)
        return ft, tel

    # 2) Небольшой (~12%) шанс помарки только у равного/близкого соперника (чтобы не дарить лёгкие победы над топами)
    if ratio >= 0.92 and rng.random() < 0.12:
        ft, tel = bot_run(opp_car, rng.uniform(0.45, 0.68), rng, distance=distance,
                          weather=weather, use_nitro=has_opp_nitro and rng.random() < 0.45)
        if not ft or not tel:
            return ft, tel
        target = max(opp_bt * 1.015, my_bt * rng.uniform(1.005, 1.028))
        if ft < target:
            ft, tel = _scale_tel(tel, target / ft)
        return ft, tel

    # 3) Равные или соперник слегка быстрее (0.94..1.03) — честное окно для скилла:
    # при идеальном старте + зелёных переключениях + нитро игрок может обогнать машину на 3–5% быстрее!
    if ratio >= 0.94:
        ft, tel = bot_run(opp_car, rng.uniform(0.54, 0.80), rng, distance=distance,
                          weather=weather, use_nitro=has_opp_nitro and rng.random() < 0.82)
        if not ft or not tel:
            return ft, tel
        min_human = opp_bt * rng.uniform(1.018, 1.055)
        if ft < min_human:
            ft, tel = _scale_tel(tel, min_human / ft)
        return ft, tel

    # 4) Соперник заметно мощнее (ratio < 0.94 — например, слабая машина в высокой лиге) — едет уверенно без поддавков
    ft, tel = bot_run(opp_car, rng.uniform(0.65, 0.88), rng, distance=distance,
                      weather=weather, use_nitro=has_opp_nitro and rng.random() < 0.88)
    if not ft or not tel:
        return ft, tel
    min_human = opp_bt * rng.uniform(1.008, 1.028)
    if ft < min_human:
        ft, tel = _scale_tel(tel, min_human / ft)
    return ft, tel


def _fast_sim_time(car: dict, launch_x: float, shift_x: float,
                   distance: int = 402, weather: str = "clear", use_nitro: bool = False) -> float | None:
    """Быстрая симуляция без записи телеметрии для best_time() и матчмейкинга.
    На старте/переключениях/нитро шаг ровно DT (1/120), на крейсерской высшей передаче — 0.05с."""
    track = TRACKS.get(distance, TRACK)
    max_time = 650.0 if distance >= 4000 else 110.0
    w_grip = WEATHER_GRIP.get(weather, 1.0)
    mass = car["weight"] + DRIVER
    inv_mass = 1.0 / mass
    max_rpm = float(car["max_rpm"])
    inv_max_rpm = 1.0 / max_rpm
    idle = float(car["idle_rpm"])
    floor_rpm = idle * 1.1
    gears = car["gear_ratios"]
    n_gears = len(gears)
    final = float(car["final_drive"])
    R = float(car["wheel_radius"])
    ratios = [g * final for g in gears]
    eff_over_R = (EFF + float(car.get("eff_bonus", 0.0))) / R
    shift_mult = float(car.get("shift_mult", 1.0))
    roll_f = ROLL * float(car.get("roll_mult", 1.0)) * mass * G
    drag_k = 0.5 * RHO * float(car["drag_area"])
    f_max_base = float(car["grip"]) * w_grip * mass * G * float(car["drive_factor"])
    rpm_to_v = math.pi * R / 30.0
    v_to_rpm = 30.0 / (math.pi * R)
    v_max_gears = [max_rpm * rpm_to_v / r for r in ratios]

    n_lvl = int(car.get("nitro_lvl", 0))
    nitro_left, nitro_mul = NITRO_SPECS.get(n_lvl, (0.0, 1.0))
    glo, ghi, _ = shift_zone_for_car(car)
    green_lo = float(car.get("green_lo", glo))
    green_hi = float(car.get("green_hi", ghi))
    t_peak = car["power"] * 735.5 / (CURVE_BEST * max_rpm * math.pi / 30.0)

    t = v = d = 0.0
    rpm = max(idle, min(1.0, launch_x) * max_rpm)
    x0 = rpm * inv_max_rpm
    boost_timer = 1.0 if LAUNCH_LO <= x0 <= LAUNCH_HI else 0.0
    boost_mul = 1.10 if boost_timer > 0.0 else 1.0
    grip_penalty = 1.5 if x0 > 0.8 else 0.0
    gear = 1
    clutch_rpm = rpm if rpm > floor_rpm else floor_rpm
    shift_timer = 0.0
    pending = 0
    shift_rpm_target = shift_x * max_rpm

    while t < max_time:
        # Когда вышли на высшую передачу без переключений, бустов и нитро — ускоряем шаг до 20 Гц
        if (gear == n_gears and shift_timer <= 0.0 and boost_timer <= 0.0
                and grip_penalty <= 0.0 and clutch_rpm <= 0.0
                and (not use_nitro or nitro_left <= 0.0)):
            dt = 0.05
        else:
            dt = DT

        if shift_timer <= 0.0 and gear < n_gears and rpm >= shift_rpm_target:
            xr = rpm * inv_max_rpm
            if green_lo <= xr <= green_hi:
                dur = 0.12
                boost_timer = 0.9
                boost_mul = 1.12
            elif xr > green_hi:
                dur = 0.25
            elif xr >= 0.7:
                dur = 0.2
            else:
                dur = 0.3
            pending = gear + 1
            shift_timer = dur * shift_mult

        if shift_timer > 0.0:
            shift_timer -= dt
            target_r = v * v_to_rpm * ratios[pending - 1]
            k = dt * 12.0
            rpm += (target_r - rpm) * (k if k < 1.0 else 1.0)
            if shift_timer <= 0.0:
                gear = pending
                shift_timer = 0.0
                clutch_rpm = 0.0
            F = 0.0
        else:
            rat = ratios[gear - 1]
            wr = v * v_to_rpm * rat
            if clutch_rpm > wr or wr < floor_rpm:
                clutch_rpm -= 1800.0 * dt
                if clutch_rpm < floor_rpm:
                    clutch_rpm = floor_rpm
                rpm = clutch_rpm if clutch_rpm > wr else wr
            else:
                clutch_rpm = 0.0
                rpm = wr
            if rpm >= max_rpm:
                rpm = max_rpm
                F = 0.0
            else:
                xn = rpm * inv_max_rpm - 0.6
                c_val = 1.0 - 1.56 * xn * xn
                if c_val < 0.3:
                    c_val = 0.3
                F = t_peak * c_val * rat * eff_over_R
                if boost_timer > 0.0:
                    F *= boost_mul
                if use_nitro and gear >= 2 and nitro_left > 0.0:
                    F *= nitro_mul
                    nitro_left -= dt
                    if nitro_left < 0.0:
                        nitro_left = 0.0
                f_max = f_max_base * (0.7 if grip_penalty > 0.0 else 1.0)
                if F > f_max:
                    F = f_max * 0.9

        drag = drag_k * v * v + (roll_f if v > 0.1 else 0.0)
        v += (F - drag) * inv_mass * dt
        if v < 0.0:
            v = 0.0
        if shift_timer <= 0.0 and gear > 0:
            vm = v_max_gears[gear - 1]
            if v > vm:
                v = vm
        prev_d = d
        prev_t = t
        d += v * dt
        t += dt
        if boost_timer > 0.0:
            boost_timer -= dt
        if grip_penalty > 0.0:
            grip_penalty -= dt
        if d >= track:
            frac = (track - prev_d) / (d - prev_d)
            return round(prev_t + frac * dt, 3)
    return None


@lru_cache(maxsize=8192)
def _best_time_cached(key: tuple, distance: int, weather: str) -> float:
    car = dict(key)
    car["gear_ratios"] = list(car["gear_ratios"])
    best = 999.0
    has_nitro = int(car.get("nitro_lvl", 0)) > 0
    glo = float(car.get("green_lo", GREEN_LO))
    ghi = float(car.get("green_hi", GREEN_HI))
    sxs = (round((glo + ghi) * 0.5, 3), round(ghi - 0.005, 3))
    for sx in sxs:
        ft = _fast_sim_time(car, 0.58, sx, distance=distance, weather=weather, use_nitro=has_nitro)
        if ft:
            best = min(best, ft)
    return best


PHYS_FIELDS = ("power", "weight", "max_rpm", "idle_rpm", "gear_ratios", "final_drive",
               "wheel_radius", "grip", "drive_factor", "drag_area", "shift_mult", "eff_bonus",
               "nitro_lvl", "roll_mult", "green_lo", "green_hi")


def best_time(car: dict, distance: int = 402, weather: str = "clear") -> float:
    glo, ghi, _ = shift_zone_for_car(car)
    defaults = {"shift_mult": 1.0, "eff_bonus": 0.0, "nitro_lvl": 0, "roll_mult": 1.0,
                "green_lo": glo, "green_hi": ghi}
    key = tuple((k, tuple(car[k]) if k == "gear_ratios" else car.get(k, defaults.get(k, 0.0)))
                for k in PHYS_FIELDS)
    return _best_time_cached(key, distance, weather)


# ---------- Тюнинг ----------
TUNING_CATALOG = {
    "stages": {
        "engine": {
            "name": "Двигатель", "icon": "🔧", "max": 3,
            "desc": "+12% мощности и +250 об/мин за уровень",
            "prices": [1200, 3500, 9000],
            "labels": ["Сток", "Чип + распредвал", "Расточка + дроссели", "Ковка Stage 3"],
        },
        "turbo": {
            "name": "Турбина", "icon": "🌀", "max": 3,
            "desc": "+16% мощности и пшик блоу-оффа за уровень",
            "prices": [2000, 5500, 14000],
            "labels": ["Атмо", "Турбо 0.6 бар", "Гарретт 1.2 бар", "Би-турбо 2.0 бар"],
        },
        "gearbox": {
            "name": "Коробка и сцепление", "icon": "⚙️", "max": 3,
            "desc": "−16% время переключения, +2% КПД за уровень",
            "conflict": "off_gearbox", "conflict_name": "Понижайка 4×4",
            "prices": [1000, 2800, 7500],
            "labels": ["Сток КПП", "Короткая кулиса", "Керамика + ряд", "Кулачковая КПП"],
        },
        "tires": {
            "name": "Резина (слики)", "icon": "🛞", "max": 3,
            "desc": "+0.08 к зацепу на старте за уровень",
            "conflict": "off_tires", "conflict_name": "Грязевая резина",
            "prices": [900, 2500, 6500],
            "labels": ["Кама Евро", "Полуслики", "Драг-слики", "Липкие Хузьеры"],
        },
        "weight": {
            "name": "Облегчение", "icon": "🪶", "max": 3,
            "desc": "−5% веса кузова за уровень",
            "conflict": "off_bumper", "conflict_name": "Кенгурятник и бак",
            "prices": [800, 2200, 5500],
            "labels": ["Сток салон", "Минус запаска", "Пластик + ковш", "Каркас и карбон"],
        },
        "intake": {
            "name": "Впуск / Нулевик", "icon": "💨", "max": 3,
            "desc": "+6% мощности и +150 об/мин за уровень",
            "conflict": "off_snorkel", "conflict_name": "Шноркель",
            "prices": [700, 1900, 4800],
            "labels": ["Сток фильтр", "Нулевик K&N", "Холодный впуск", "Ресивер + дроссели"],
        },
        "exhaust": {
            "name": "Выхлоп / Прямоток", "icon": "🔊", "max": 3,
            "desc": "+7% мощности и прострелы огнём за уровень",
            "prices": [850, 2400, 6200],
            "labels": ["Сток банка", "Прямоток Stinger", "Паук 4-2-1", "Титан без ката"],
        },
        "ecu": {
            "name": "Чип-тюнинг ЭБУ", "icon": "💻", "max": 3,
            "desc": "+5% мощности и +100 об/мин за уровень",
            "prices": [950, 2700, 6800],
            "labels": ["Заводская прошивка", "Январь 7.2", "Онлайн-откатка", "Спорт ЭБУ + лаунч"],
        },
        "nitro": {
            "name": "Закись азота (NOS)", "icon": "🔥", "max": 3,
            "desc": "Мощнейший рывок кнопкой NITRO в заезде + синее пламя",
            "prices": [4500, 12000, 28000],
            "labels": ["Нет", "NOS 50 л.с. (1.8с)", "NOS 100 л.с. (2.6с)", "NOS 180 л.с. (3.6с)"],
        },
    },
    "offroad": {
        "off_tires": {
            "name": "Грязевая резина", "icon": "🛞", "max": 3,
            "desc": "🏔️ +30% зацепа в грязи/горах · 🏁 Драг: −0.04 зацеп, +18% трение, +25 кг/ур.",
            "conflict": "tires", "conflict_name": "Резина (слики)",
            "prices": [1100, 3200, 8200],
            "labels": ["Нет", "АТ протектор", "Mud-Terrain", "Злые Боггеры"],
        },
        "off_gearbox": {
            "name": "Понижайка и Блокировки", "icon": "⚙️", "max": 3,
            "desc": "🏔️ +24% тяги в крутые горы · 🏁 Драг: +14% время КПП, −2% КПД, +35 кг/ур.",
            "conflict": "gearbox", "conflict_name": "Коробка и сцепление",
            "prices": [1300, 3600, 9200],
            "labels": ["Нет", "Самоблок", "Раздатка 4×4", "Жёсткие блокировки"],
        },
        "off_susp": {
            "name": "Ралли-лифт подвески", "icon": "🔩", "max": 3,
            "desc": "🏔️ Высокий клиренс, гасит брёвна и прыжки · 🏁 Драг: +12% парусность/ур.",
            "conflict": "suspension", "conflict_name": "Занижение БПАН",
            "prices": [950, 2700, 6900],
            "labels": ["Нет", "Пружины +5 см", "Ралли-стойки +10 см", "Трофи-порталы +16 см"],
        },
        "off_snorkel": {
            "name": "Шноркель", "icon": "🤿", "max": 3,
            "desc": "🏔️ Защита в воде/грязи, −11% расход ⛽ · 🏁 Драг: −3% л.с., −100 об/мин/ур.",
            "conflict": "intake", "conflict_name": "Впуск / Нулевик",
            "prices": [800, 2200, 5600],
            "labels": ["Нет", "Вывод под крыло", "Шноркель Safari", "Трофи-шноркель + циклон"],
        },
        "off_bumper": {
            "name": "Кенгурятник и Доп. бак", "icon": "🛡️", "max": 3,
            "desc": "🏔️ +18% бак ⛽, сносит брёвна, защита крыши · 🏁 Драг: +6% веса, +5% парусность/ур.",
            "conflict": "weight", "conflict_name": "Облегчение",
            "prices": [1050, 3000, 7600],
            "labels": ["Нет", "Стальной бампер", "Кенгурятник + канистра", "Экспедиционный обвес"],
        },
    },
    "options": {
        "suspension": {
            "name": "Подвеска", "icon": "⬇️",
            "items": [
                {"id": "low2", "label": "БПАН в пол", "price": 700},
                {"id": "low1", "label": "Занижение", "price": 400},
                {"id": "stock", "label": "Сток", "price": 0},
                {"id": "high1", "label": "Завышение", "price": 400},
                {"id": "high2", "label": "Лифт +12 см", "price": 700},
            ],
        },
        "rims": {
            "name": "Диски", "icon": "⭕",
            "items": [
                {"id": "stock", "label": "Сток", "price": 0},
                {"id": "black_steel", "label": "Чёрные штампы", "price": 500},
                {"id": "arbuz", "label": "Арбузы", "price": 900},
                {"id": "vossen", "label": "Vossen 10 спиц", "price": 1300},
                {"id": "bbs_gold", "label": "BBS Золото", "price": 1500},
                {"id": "te37", "label": "Volk TE37 Бронза", "price": 1700},
                {"id": "sport_red", "label": "Спорт (красный кант)", "price": 1800},
                {"id": "amg_mono", "label": "AMG Monoblock", "price": 2000},
                {"id": "chrome_deep", "label": "Разварки хром", "price": 2200},
                {"id": "white_wall", "label": "Вайтволлы ретро", "price": 2400},
                {"id": "beadlock", "label": "Оффроуд Бедлок", "price": 2600},
                {"id": "neon_rim", "label": "Неоновый обод", "price": 3200},
            ],
        },
        "headlights": {
            "name": "Цвет фар", "icon": "💡",
            "items": [
                {"id": "stock", "label": "Галоген", "price": 0, "hex": "#fff4c2"},
                {"id": "xenon", "label": "Ксенон", "price": 600, "hex": "#d9f2ff"},
                {"id": "yellow", "label": "Жёлтые ПТФ", "price": 700, "hex": "#ffd83d"},
                {"id": "blue", "label": "Синие LED", "price": 900, "hex": "#4da6ff"},
                {"id": "pink", "label": "Розовые", "price": 1100, "hex": "#ff5ec4"},
                {"id": "green", "label": "Зелёные", "price": 1100, "hex": "#38ff7a"},
                {"id": "red", "label": "Красные", "price": 1400, "hex": "#ff2e3d"},
            ],
        },
        "spoiler": {
            "name": "Спойлер (карбон)", "icon": "🪽",
            "items": [
                {"id": "none", "label": "Нет", "price": 0},
                {"id": "ducktail", "label": "Дактейл карбон", "price": 550},
                {"id": "lip", "label": "Лип-спойлер карбон", "price": 750},
                {"id": "sport", "label": "Спорт-крыло карбон", "price": 1200},
                {"id": "gt", "label": "GT-крыло карбон", "price": 1700},
                {"id": "gt_tall", "label": "GT-скамейка карбон", "price": 2400},
            ],
        },
        "siren": {
            "name": "Мигалки", "icon": "🚨",
            "items": [
                {"id": "none", "label": "Нет", "price": 0},
                {"id": "amber_dome", "label": "Жёлтый маяк", "price": 800},
                {"id": "amber", "label": "Жёлтая балка", "price": 1100},
                {"id": "police_dome", "label": "Синий маяк ДПС", "price": 1500},
                {"id": "police", "label": "Балка ДПС (СГУ)", "price": 2000},
            ],
        },
        "lightbar": {
            "name": "Балка света", "icon": "🔦",
            "items": [
                {"id": "none", "label": "Нет", "price": 0},
                {"id": "led", "label": "LED-фара на крышу", "price": 1200},
                {"id": "rack", "label": "Экспедиционная люстра", "price": 2200},
            ],
        },
        "neon": {
            "name": "Неон под днищем", "icon": "✨",
            "items": [
                {"id": "none", "label": "Нет", "price": 0},
                {"id": "pink", "label": "Розовый", "price": 800, "hex": "#ff3eb5"},
                {"id": "cyan", "label": "Бирюза", "price": 800, "hex": "#00f0ff"},
                {"id": "red", "label": "Красный", "price": 800, "hex": "#ff2a2a"},
                {"id": "green", "label": "Зелёный", "price": 800, "hex": "#2ee07a"},
                {"id": "purple", "label": "Фиолет", "price": 800, "hex": "#a855f7"},
            ],
        },
        "tint": {
            "name": "Тонировка", "icon": "🕶️",
            "items": [
                {"id": "none", "label": "Сток", "price": 0},
                {"id": "dark", "label": "Полукруг 15%", "price": 300},
                {"id": "bunker", "label": "Бункер 5%", "price": 600},
            ],
        },
        "color": {
            "name": "Покраска", "icon": "🎨",
            "items": [
                {"id": "stock", "label": "Завод", "price": 0},
                {"id": "#15171b", "label": "Чёрный", "price": 400, "hex": "#15171b"},
                {"id": "#e8ecf2", "label": "Белый", "price": 400, "hex": "#e8ecf2"},
                {"id": "#c82828", "label": "Красный", "price": 400, "hex": "#c82828"},
                {"id": "#1d5fd0", "label": "Синий", "price": 400, "hex": "#1d5fd0"},
                {"id": "#2ecc71", "label": "Кислота", "price": 500, "hex": "#2ecc71"},
                {"id": "#8e44ad", "label": "Баклажан", "price": 500, "hex": "#8e44ad"},
                {"id": "#e6a800", "label": "Золото", "price": 700, "hex": "#e6a800"},
                {"id": "#ff5fa2", "label": "Розовый", "price": 600, "hex": "#ff5fa2"},
            ],
        },
        "tire_smoke": {
            "name": "Цвет дыма шин (💎)", "icon": "💨", "currency": "crystals",
            "items": [
                {"id": "stock", "label": "Белый (сток)", "price": 0, "hex": "#e2e5ea"},
                {"id": "red", "label": "Красный", "price": 5, "hex": "#ff3b3b"},
                {"id": "blue", "label": "Синий", "price": 5, "hex": "#38bdf8"},
                {"id": "green", "label": "Кислотный", "price": 6, "hex": "#2ee07a"},
                {"id": "purple", "label": "Фиолетовый", "price": 6, "hex": "#a855f7"},
                {"id": "pink", "label": "Розовый", "price": 7, "hex": "#ff4da6"},
                {"id": "gold", "label": "Золотой", "price": 8, "hex": "#fbbf24"},
                {"id": "rainbow", "label": "🌈 Радужный", "price": 12, "hex": "#ff6a3d"},
            ],
        },
    },
}

# ---------- Уникальный АДМИН-ТЮНИНГ (НЕ продаётся в игре, выдаётся ТОЛЬКО через admin_panel.py!) ----------
ADMIN_EXCLUSIVE_OPTIONS = {
    "admin_paint": {
        "name": "Эксклюзивная краска", "icon": "🌈",
        "items": [
            {"id": "none", "label": "Нет (обычная)"},
            {"id": "chrome", "label": "🪞 Зеркальный Хром"},
            {"id": "gold", "label": "👑 Жидкое Золото"},
            {"id": "rainbow", "label": "🌈 Хамелеон RGB"},
            {"id": "carbon", "label": "⬛ Кованый Карбон"},
            {"id": "galaxy", "label": "🌌 Космос со звёздами"},
        ],
    },
    "admin_aura": {
        "name": "Аура вокруг машины", "icon": "✨",
        "items": [
            {"id": "none", "label": "Нет"},
            {"id": "fire", "label": "🔥 Огненная аура"},
            {"id": "lightning", "label": "⚡ Электрические молнии"},
            {"id": "matrix", "label": "💚 Кибер-импульс"},
            {"id": "royal", "label": "👑 Золотое сияние VIP"},
        ],
    },
    "admin_roof": {
        "name": "Декор на крыше", "icon": "👑",
        "items": [
            {"id": "none", "label": "Нет"},
            {"id": "crown", "label": "👑 Золотая корона"},
            {"id": "horns", "label": "😈 Дьявольские рога"},
            {"id": "halo", "label": "😇 Золотой нимб"},
            {"id": "vip_siren", "label": "🚨 VIP-балка ФСО + стробоскопы"},
        ],
    },
    "admin_wheels": {
        "name": "Эксклюзивные колёса", "icon": "💫",
        "items": [
            {"id": "none", "label": "Нет (обычные диски)"},
            {"id": "rgb_rim", "label": "🌈 RGB-диски"},
            {"id": "gold_spin", "label": "👑 Золотые диски VIP"},
            {"id": "fire_wheels", "label": "🔥 Огненные колёса"},
        ],
    },
}

STAGE_CONFLICTS = {
    "off_tires": "tires", "tires": "off_tires",
    "off_gearbox": "gearbox", "gearbox": "off_gearbox",
    "off_snorkel": "intake", "intake": "off_snorkel",
    "off_bumper": "weight", "weight": "off_bumper",
}

MAX_CAR_WEAR = 15
REPAIR_CRYSTALS = 1

POWER_LOCKED_PARTS = {"engine", "turbo", "intake", "exhaust", "ecu", "nitro"}

# Машины, на 2D-спрайтах которых спойлер уже нарисован с завода — дополнительный спойлер им недоступен
NO_SPOILER_CARS = {
    "gtr_r35", "mark2", "skyline_r34", "subaru_sti", "supra_mk4",
    "vaz2112", "vaz2113", "vaz2114", "vaz2115", "vesta_sport",
}

DEFAULT_TUNING = {
    "engine": 0, "turbo": 0, "gearbox": 0, "tires": 0, "weight": 0,
    "intake": 0, "exhaust": 0, "ecu": 0, "nitro": 0,
    "off_tires": 0, "off_gearbox": 0, "off_susp": 0, "off_snorkel": 0, "off_bumper": 0,
    "tire_psi": 2.2, "final_mult": 1.0, "hl_pitch": 0.0, "hl_spread": 1.0, "lb_pitch": 0.0, "lb_spread": 1.0, "rim_size": 16,
    "engine_car_id": None,
    "suspension": "stock", "rims": "stock", "bodykit": "none", "headlights": "stock",
    "spoiler": "none", "siren": "none", "lightbar": "none", "neon": "none", "tint": "none", "color": "stock",
    "tire_smoke": "stock",
    "admin_paint": "none", "admin_aura": "none", "admin_roof": "none", "admin_wheels": "none",
    "admin_power": None,
    "admin_power_lock": False,
    "wear": 0,
    "owned": {},
    "max_stages": {},
}


def car_repair_cost(car_price: int, min_rating: int = 0, code: str = "", price_crystals: int = 0) -> int:
    """Стоимость ремонта машины в рублях: 10% от стоимости авто (для бесплатной Копейки — 500 ₽)."""
    if car_price and car_price > 0:
        return max(500, int(round(car_price * 0.10 / 50.0) * 50))
    if code == "vaz2101":
        return 500
    virt = ADMIN_CAR_VIRTUAL_PRICE.get(code, 0) if code else 0
    cryst_val = min(2_800_000, price_crystals * 1400) if price_crystals > 0 else 0
    excl_val = min(2_800_000, max(150_000, (min_rating - 1800) * 350)) if min_rating > 0 else 0
    eff = max(5000, virt, cryst_val, excl_val)
    return max(500, int(round(eff * 0.10 / 50.0) * 50))


def tuning_price_mult(car_price: int, min_rating: int = 0, code: str = "", price_crystals: int = 0) -> float:
    """Множитель цены тюнинга пропорционально стоимости авто (или рейтингу/кристаллам эксклюзива)."""
    if code == "stels_pilot":
        return 1.0
    virt = ADMIN_CAR_VIRTUAL_PRICE.get(code, 0) if code else 0
    cryst_val = min(4_500_000, price_crystals * 2200) if price_crystals > 0 else 0
    excl_val = min(4_500_000, max(450_000, (min_rating - 2000) * 320)) if min_rating > 0 else 0
    eff_price = max(car_price, excl_val, virt, cryst_val)
    if eff_price <= 8000:
        return 1.0
    return round(0.65 + (eff_price / 38000.0) ** 0.68, 2)


def car_coin_bonus(car_price: int, min_rating: int = 0, code: str = "", price_crystals: int = 0) -> float:
    """Небольшой бонус к монетам (₽) для каждой машины по возрастанию стоимости/эксклюзивности."""
    if code == "delorean":
        return 0.55
    if code == "ufo":
        return 0.18
    if code in ("potato", "chariot_bull"):
        return 0.05
    if price_crystals > 0:
        if price_crystals >= 2000:
            return 0.55
        if price_crystals >= 1000:
            return 0.40
        if price_crystals >= 500:
            return 0.25
        return 0.08
    if min_rating > 0:
        if min_rating >= 14000:
            return 0.55  # Bugatti Chiron: +55%
        # Эксклюзивы 3000..12800 🏆: плавно от +24% до +44%
        k = max(0.0, min(1.0, (min_rating - 3000) / 10000.0))
        return round(0.24 + 0.20 * k, 2)
    if car_price <= 0:
        return 0.0
    # Обычные машины 8 000..2 800 000 ₽: плавно от +2% до +32%
    k = math.log1p(car_price / 8000.0) / math.log1p(2_800_000.0 / 8000.0)
    return round(max(0.02, min(0.32, 0.02 + 0.30 * (k ** 1.35))), 2)


def scaled_tune_price(base_price: int, car_price: int, min_rating: int = 0, code: str = "", price_crystals: int = 0) -> int:
    if base_price <= 0:
        return 0
    return max(50, int(round(base_price * tuning_price_mult(car_price, min_rating, code, price_crystals) / 50.0) * 50))


def normalize_tuning(t: dict | None) -> dict:
    res = {**DEFAULT_TUNING, "owned": {}, "max_stages": {}}
    if not isinstance(t, dict):
        return res
    raw_ms = t.get("max_stages") if isinstance(t.get("max_stages"), dict) else {}
    ms: dict[str, int] = {}
    for cat_key in ("stages", "offroad"):
        for k, meta in TUNING_CATALOG[cat_key].items():
            v = t.get(k, 0)
            cur = max(0, min(meta["max"], int(v))) if isinstance(v, (int, float)) else 0
            res[k] = cur
            prev_m = raw_ms.get(k, 0)
            pm = max(0, min(meta["max"], int(prev_m))) if isinstance(prev_m, (int, float)) else 0
            if max(cur, pm) > 0:
                ms[k] = max(cur, pm)
    res["max_stages"] = ms
    for k, meta in TUNING_CATALOG["options"].items():
        valid = {it["id"] for it in meta["items"]}
        v = t.get(k)
        if k == "color" and isinstance(v, str) and is_valid_hex_color(v):
            res[k] = v.strip().lower()
        else:
            res[k] = v if v in valid else DEFAULT_TUNING[k]
    for k, meta in ADMIN_EXCLUSIVE_OPTIONS.items():
        valid = {it["id"] for it in meta["items"]}
        v = t.get(k)
        res[k] = v if v in valid else "none"
    psi = t.get("tire_psi", 2.2)
    res["tire_psi"] = round(max(1.2, min(3.2, float(psi))), 2) if isinstance(psi, (int, float)) else 2.2
    fm = t.get("final_mult", 1.0)
    res["final_mult"] = round(max(0.75, min(1.35, float(fm))), 2) if isinstance(fm, (int, float)) else 1.0
    hlp = t.get("hl_pitch", 0.0)
    res["hl_pitch"] = round(max(-18.0, min(18.0, float(hlp))), 1) if isinstance(hlp, (int, float)) else 0.0
    hls = t.get("hl_spread", 1.0)
    res["hl_spread"] = round(max(0.6, min(2.2, float(hls))), 2) if isinstance(hls, (int, float)) else 1.0
    lbp = t.get("lb_pitch", 0.0)
    res["lb_pitch"] = round(max(-25.0, min(20.0, float(lbp))), 1) if isinstance(lbp, (int, float)) else 0.0
    lbs = t.get("lb_spread", 1.0)
    res["lb_spread"] = round(max(0.6, min(2.2, float(lbs))), 2) if isinstance(lbs, (int, float)) else 1.0
    rsz = t.get("rim_size", 16)
    res["rim_size"] = max(13, min(22, int(round(float(rsz))))) if isinstance(rsz, (int, float)) else 16
    ecid = t.get("engine_car_id")
    res["engine_car_id"] = int(ecid) if isinstance(ecid, (int, float)) and int(ecid) > 0 else None
    apwr = t.get("admin_power")
    res["admin_power"] = max(1, min(50000, int(apwr))) if isinstance(apwr, (int, float)) and int(apwr) > 0 else None
    res["admin_power_lock"] = bool(t.get("admin_power_lock"))
    wr = t.get("wear", 0)
    res["wear"] = max(0, min(MAX_CAR_WEAR, int(wr))) if isinstance(wr, (int, float)) else 0
    owned = t.get("owned")
    if isinstance(owned, dict):
        res["owned"] = {k: list(v) for k, v in owned.items() if isinstance(v, list)}
    return res


def apply_tuning(car: dict, tuning: dict | None, engine_car: dict | None = None) -> dict:
    """Возвращает копию характеристик авто с учётом драгового/внедорожного тюнинга и свапа мотора."""
    t = normalize_tuning(tuning)
    out = dict(car)
    eng_src = engine_car if (engine_car and engine_car.get("id") != car.get("id")) else car
    eng, trb, gbx, tir, wgt = t["engine"], t["turbo"], t["gearbox"], t["tires"], t["weight"]
    intk, exh, ecu = t["intake"], t["exhaust"], t["ecu"]
    ot, og, os_, osn, ob = t["off_tires"], t["off_gearbox"], t["off_susp"], t["off_snorkel"], t["off_bumper"]
    power_locked = bool(t.get("admin_power_lock") and t.get("admin_power"))
    base_pwr = t["admin_power"] if t.get("admin_power") else eng_src["power"]
    out["base_power"] = base_pwr
    out["base_weight"] = car["weight"]
    out["base_grip"] = car["grip"]
    out["base_final_drive"] = car["final_drive"]
    p_mult = (1 + 0.12 * eng) * (1 + 0.16 * trb) * (1 + 0.06 * intk) * (1 + 0.07 * exh) * (1 + 0.05 * ecu) * max(0.75, 1 - 0.03 * osn)
    out["power"] = int(t["admin_power"]) if power_locked else max(1, round(base_pwr * p_mult))
    out["power_locked"] = power_locked
    out["max_rpm"] = max(1500, eng_src["max_rpm"] + 250 * eng + 150 * intk + 100 * ecu - 100 * osn)
    out["idle_rpm"] = eng_src["idle_rpm"]
    out["weight"] = max(100, round(car["weight"] * (1 - 0.05 * wgt + 0.06 * ob) + 25 * ot + 35 * og))
    psi = t["tire_psi"]
    dp = 2.2 - psi
    psi_grip = 0.16 * dp if dp >= 0 else 0.12 * dp
    roll_mult = ((1.0 + 0.85 * dp) if dp >= 0 else max(0.45, 1.0 + 0.50 * dp)) * (1.0 + 0.18 * ot)
    out["grip"] = round(max(0.40, car["grip"] + 0.08 * tir - 0.04 * ot + psi_grip), 3)
    out["roll_mult"] = round(roll_mult, 3)
    out["drag_area"] = round(car["drag_area"] * (1.0 + 0.12 * os_ + 0.05 * ob), 3)
    out["final_drive"] = round(car["final_drive"] * t["final_mult"], 3)
    out["shift_mult"] = round(max(0.45, 1.0 - 0.16 * gbx + 0.14 * og), 3)
    out["eff_bonus"] = round(0.02 * gbx - 0.02 * og, 3)
    out["nitro_lvl"] = 0 if power_locked else t["nitro"]
    # Внедорожные показатели для режима «Бездорожье»
    susp_map = {"low2": -0.28, "low1": -0.14, "stock": 0.0, "high1": 0.14, "high2": 0.28}
    base_clr = 0.35 + max(0.0, (car["wheel_radius"] - 0.28) * 1.4) + susp_map.get(t["suspension"], 0.0)
    out["offroad"] = {
        "mud_grip": round((0.72 + 0.30 * ot - 0.08 * tir) * (1.22 if car["drive_factor"] >= 0.8 else 1.0), 3),
        "climb_mult": round(1.0 + 0.24 * og + 0.10 * ot, 3),
        "clearance": round(max(0.08, base_clr + 0.26 * os_), 3),
        "susp_travel": round(1.0 + 0.32 * os_, 3),
        "fuel_cap": round(1.0 + 0.18 * ob, 3),
        "fuel_burn": round(max(0.55, 1.0 - 0.11 * osn), 3),
        "water_resist": round(min(1.0, 0.25 + 0.25 * osn), 3),
        "armor": round(1.0 + 0.28 * ob, 3),
    }
    glo, ghi, gdiff = shift_zone_for_car(car)
    out["green_lo"] = glo
    out["green_hi"] = ghi
    out["shift_diff"] = gdiff
    out["tuning_mult"] = tuning_price_mult(car.get("price", 0), car.get("min_rating", 0), car.get("code", ""), car.get("price_crystals", 0))
    out["coin_bonus"] = car_coin_bonus(car.get("price", 0), car.get("min_rating", 0), car.get("code", ""), car.get("price_crystals", 0))
    out["engine_car_id"] = eng_src.get("id")
    out["engine_car_code"] = eng_src.get("code", car.get("code", ""))
    out["engine_car_name"] = eng_src.get("name", car.get("name", ""))
    out["engine_swapped"] = bool(engine_car and engine_car.get("id") != car.get("id"))
    out["engine_tuning_mult"] = tuning_price_mult(eng_src.get("price", 0), eng_src.get("min_rating", 0), eng_src.get("code", ""), eng_src.get("price_crystals", 0))
    out["admin_only"] = car.get("code") in ADMIN_ONLY_CAR_CODES
    out["wear"] = t["wear"]
    out["max_wear"] = MAX_CAR_WEAR
    out["broken"] = t["wear"] >= MAX_CAR_WEAR
    out["repair_cost_rub"] = car_repair_cost(car.get("price", 0), car.get("min_rating", 0), car.get("code", ""), car.get("price_crystals", 0))
    out["repair_cost_crystals"] = REPAIR_CRYSTALS
    out["tuning"] = t
    return out


# ---------- Бокс номеров РФ (полный рандом) ----------
PLATE_LETTERS = "АВЕКМНОРСТУХ"
RF_REGIONS = [
    *(f"{i:02d}" for i in range(1, 100)),
    "102", "116", "123", "124", "125", "134", "150", "152", "154",
    "159", "161", "163", "164", "174", "177", "178", "186", "190",
    "196", "197", "198", "199", "716", "750", "761", "777", "797", "799",
]


def classify_plate(l1: str, num: str, l2: str, l3: str, reg: str) -> str:
    """Определяет редкость уже выпавшего случайного номера РФ."""
    same_digits = num[0] == num[1] == num[2]
    same_letters = l1 == l2 == l3
    mirror = num[0] == num[2]
    round_num = num in ("001", "002", "003", "005", "007", "009", "100", "200", "300", "500", "700", "900")
    blat_series = f"{l1}{l2}{l3}" in ("АМР", "ЕКХ", "ВОР", "ХАМ", "ООО", "ААА", "МММ", "ККК", "ССС")

    if (same_digits and same_letters) or (blat_series and (same_digits or round_num)):
        return "legendary"
    if same_digits or same_letters or round_num:
        return "epic"
    if mirror or l2 == l3 or l1 == l2:
        return "rare"
    return "common"


def roll_plate(taken: set[str] | None = None) -> dict:
    """Полный рандом номера РФ (без подкрутки), с проверкой глобальной уникальности."""
    taken_set = set(taken or ())
    L = lambda: random.choice(PLATE_LETTERS)
    for _ in range(500):
        l1, l2, l3 = L(), L(), L()
        num = f"{random.randint(1, 999):03d}"
        reg = random.choice(RF_REGIONS)
        plate = f"{l1}{num}{l2}{l3} {reg}"
        if plate not in taken_set:
            rarity = classify_plate(l1, num, l2, l3, reg)
            bonus_rub = 2000 if rarity == "legendary" else (1000 if rarity == "epic" else 0)
            return {"plate": plate, "rarity": rarity, "bonus_rub": bonus_rub}
    return {"plate": None, "rarity": "common", "bonus_rub": 0}


def plate_rarity_from_str(plate: str) -> str:
    """Определяет редкость существующего номера формата 'А777АА 77'."""
    parts = plate.strip().split()
    if len(parts) < 2 or len(parts[0]) < 6:
        return "common"
    m, reg = parts[0], parts[1]
    return classify_plate(m[0], m[1:4], m[4], m[5], reg)


# ---------- Пакеты Telegram Stars ----------
XP_BOOSTER_STARS = 50
PLATE_STORAGE_UPGRADES = [
    {"id": "s10", "slots": 10, "stars": 100, "title": "Хранилище номеров: 10 слотов"},
    {"id": "s50", "slots": 50, "stars": 200, "title": "Хранилище номеров: 50 слотов"},
]
STAR_PACKS = [
    {"id": "s10", "stars": 10, "crystals": 20, "badge": ""},
    {"id": "s25", "stars": 25, "crystals": 55, "badge": "+10%"},
    {"id": "s50", "stars": 50, "crystals": 120, "badge": "+20%"},
    {"id": "s100", "stars": 100, "crystals": 260, "badge": "+30%"},
    {"id": "s250", "stars": 250, "crystals": 700, "badge": "+40%"},
]

# ---------- Ежедневные задания (1 / 2 / 3 кристалла) ----------
QUEST_POOLS = {
    1: [
        {"type": "wins", "target": 3, "title": "Выиграй 3 заезда"},
        {"type": "perfect_shifts", "target": 8, "title": "Сделай 8 идеальных переключений"},
        {"type": "races_800", "target": 2, "title": "Проедь 2 заезда на 800 м"},
    ],
    2: [
        {"type": "streak", "target": 4, "title": "Выиграй 4 заезда подряд"},
        {"type": "wins_800", "target": 4, "title": "Победи 4 раза на дистанции 800 м"},
        {"type": "perfect_shifts", "target": 18, "title": "Сделай 18 идеальных переключений"},
        {"type": "wins_weather", "target": 2, "title": "Победи 2 раза в дождь или снег"},
    ],
    3: [
        {"type": "wins", "target": 10, "title": "Выиграй 10 заездов за день"},
        {"type": "streak", "target": 7, "title": "Набери серию из 7 побед подряд"},
        {"type": "perfect_shifts", "target": 35, "title": "Сделай 35 идеальных переключений"},
        {"type": "perfect_launch", "target": 5, "title": "Сделай 5 идеальных стартов"},
    ],
}


def generate_daily_quests(user_id: int, day_str: str) -> list[dict]:
    rng = random.Random(f"{user_id}:{day_str}")
    out = []
    for reward in (1, 2, 3):
        tpl = rng.choice(QUEST_POOLS[reward])
        out.append({
            "id": f"q{reward}",
            "type": tpl["type"],
            "title": tpl["title"],
            "target": tpl["target"],
            "progress": 0,
            "reward": reward,
            "claimed": False,
        })
    return out


def update_quests_progress(quests: list[dict], *, win: bool, distance: int, weather: str,
                           perfect_shifts: int, perfect_launch: bool, win_streak: int) -> list[dict]:
    updated = []
    for q in quests:
        q = dict(q)
        if not q.get("claimed"):
            t = q["type"]
            if t == "wins" and win:
                q["progress"] = min(q["target"], q["progress"] + 1)
            elif t == "perfect_shifts" and perfect_shifts > 0:
                q["progress"] = min(q["target"], q["progress"] + perfect_shifts)
            elif t == "races_800" and distance >= 800:
                q["progress"] = min(q["target"], q["progress"] + 1)
            elif t == "wins_800" and win and distance >= 800:
                q["progress"] = min(q["target"], q["progress"] + 1)
            elif t == "wins_weather" and win and weather in ("rain", "snow"):
                q["progress"] = min(q["target"], q["progress"] + 1)
            elif t == "perfect_launch" and perfect_launch:
                q["progress"] = min(q["target"], q["progress"] + 1)
            elif t == "streak":
                q["progress"] = min(q["target"], max(q["progress"], win_streak))
        updated.append(q)
    return updated


def validate_telemetry(car: dict, finish_time: float, telemetry: list,
                       distance: int = 402, weather: str = "clear") -> str | None:
    """Возвращает текст ошибки или None, если заезд правдоподобен."""
    track = TRACKS.get(distance, TRACK)
    max_pts = 15000 if distance >= 4000 else 6000
    if not isinstance(telemetry, list) or not (10 <= len(telemetry) <= max_pts):
        return "некорректная длина телеметрии"
    prev_t, prev_d = -1, -1.0
    for p in telemetry:
        if not (isinstance(p, (list, tuple)) and len(p) >= 2):
            return "некорректная точка"
        t, d = float(p[0]), float(p[1])
        if t <= prev_t or d < prev_d - 1e-6:
            return "телеметрия не монотонна"
        if prev_t >= 0:
            dt = (t - prev_t) / 1000
            if dt > 0.5:
                return "разрыв в телеметрии"
            if (d - prev_d) / dt > 750 / 3.6:  # 750 км/ч (~208.3 м/с)
                return "нереальная скорость"
        prev_t, prev_d = t, d
    if prev_d < track - 0.5:
        return "заезд не завершён"
    if abs(prev_t / 1000 - finish_time) > 0.12:
        return "время финиша не совпадает с телеметрией"
    if finish_time < best_time(car, distance=distance, weather=weather) * 0.93:
        return "время быстрее физически возможного"
    return None


LEAGUES = [
    {"id": 1, "name": "Район", "icon": "🏘️", "min_rating": 0, "max_rating": 1999,
     "target_402": None, "win_base": (25, 35), "streak_cap": 15, "loss_base": None},
    {"id": 2, "name": "Стрит", "icon": "🛣️", "min_rating": 2000, "max_rating": 3499,
     "target_402": (12.0, 14.0), "win_base": (25, 35), "streak_cap": 20, "loss_base": 30},
    {"id": 3, "name": "Профи", "icon": "🔥", "min_rating": 3500, "max_rating": 4999,
     "target_402": (10.5, 12.5), "win_base": (30, 40), "streak_cap": 20, "loss_base": 45},
    {"id": 4, "name": "Элита", "icon": "💎", "min_rating": 5000, "max_rating": 6999,
     "target_402": (9.0, 11.0), "win_base": (30, 45), "streak_cap": 25, "loss_base": 65},
    {"id": 5, "name": "Легенды", "icon": "👑", "min_rating": 7000, "max_rating": 9999,
     "target_402": (0.0, 9.5), "win_base": (35, 50), "streak_cap": 25, "loss_base": 90},
    {"id": 6, "name": "Абсолют", "icon": "⚡", "min_rating": 10000, "max_rating": 999999,
     "target_402": (0.0, 9.5), "win_base": (35, 55), "streak_cap": 30, "loss_base": 120},
]


def league_for_rating(rating: int) -> dict:
    r = max(0, int(rating or 0))
    for lg in reversed(LEAGUES):
        if r >= lg["min_rating"]:
            return lg
    return LEAGUES[0]


def rating_floor(rating: int) -> int:
    """Несгораемый порог кубков: по 1 000 до 3 000 🏆 (не касается сброса до 1 000 при покупке авто за кубки)."""
    r = max(0, int(rating or 0))
    if r >= 3000:
        return 3000
    if r >= 2000:
        return 2000
    if r >= 1000:
        return 1000
    return 0


def distance_trophy_mult(distance: int) -> float:
    if distance >= 4000:
        return 1.30
    if distance >= 800:
        return 1.15
    return 1.0


def streak_trophy_bonus(win_streak: int, cap: int = 20) -> int:
    """Бонус кубков 🏆 за серию побед подряд (лимит зависит от лиги: 15..30 🏆)."""
    if win_streak < 2:
        return 0
    if win_streak <= 5:
        raw = (win_streak - 1) * 3          # 2->3, 3->6, 4->9, 5->12
    else:
        raw = 12 + (win_streak - 5) * 3     # 6->15, 7->18, 8->21, 9->24, 10->27, 11+->30
    return min(cap, raw)


def match_difficulty(my_bt: float, opp_bt: float) -> tuple[str, str, float, float]:
    """Оценка сложности соперника по реальному времени машин (ratio = opp_bt / my_bt).
    Возвращает (code, label, win_mult, loss_mult)."""
    ratio = float(opp_bt or 10.0) / max(0.1, float(my_bt or 10.0))
    if ratio > 1.04:
        return "easy", "🟢 Лёгкий", 0.65, 1.35
    if ratio < 0.96:
        return "hard", "🔴 Опасный", 1.40, 0.65
    return "even", "🟡 Равный", 1.0, 1.0


def match_trophy_stakes(
    my_rating: int,
    opp_rating: int,
    my_bt: float,
    opp_bt: float,
    distance: int = 402,
    next_win_streak: int = 1,
) -> dict:
    """Точный расчёт ставок кубков (+ за победу и − за поражение) для экрана VS и save_race."""
    r = max(0, int(my_rating or 0))
    lg = league_for_rating(r)
    diff_code, diff_label, win_m, loss_m = match_difficulty(my_bt, opp_bt)

    # ELO-фактор 0..1 (выше, если рейтинг соперника >= твоего)
    expected = 1.0 / (1.0 + 10.0 ** ((int(opp_rating or 1000) - r) / 400.0))
    upset = max(0.0, min(1.0, 1.0 - expected))  # 0.5 при равных рейтингах

    w_lo, w_hi = lg["win_base"]
    base_win = w_lo + (w_hi - w_lo) * upset
    dist_m = distance_trophy_mult(distance)
    streak_b = streak_trophy_bonus(next_win_streak, cap=lg["streak_cap"])
    win_core = max(10, round(base_win * win_m * dist_m))
    win_delta = win_core + streak_b

    if lg["loss_base"] is None:
        # Лига I (до 2 000 🏆): мягкие потери -10..-18
        base_loss = 10.0 + 8.0 * expected
    else:
        base_loss = float(lg["loss_base"])
    raw_loss = max(6, round(base_loss * loss_m))
    floor = rating_floor(r)
    actual_loss = max(0, r - max(floor, r - raw_loss))
    loss_delta = -actual_loss

    return {
        "league": {
            "id": lg["id"],
            "name": lg["name"],
            "icon": lg["icon"],
            "floor": floor,
        },
        "difficulty": diff_code,
        "difficulty_label": diff_label,
        "win_delta": win_delta,
        "loss_delta": loss_delta,
        "raw_loss": -raw_loss,
        "streak_bonus": streak_b,
        "dist_mult": dist_m,
        "floor_capped": actual_loss < raw_loss,
    }


def elo_delta(my_rating: int, opp_rating: int, win: bool, k: int = 32, win_streak: int = 0) -> int:
    """Совместимый расчёт кубков (используется для боссов и фолбэков)."""
    stakes = match_trophy_stakes(my_rating, opp_rating, 10.0, 10.0, distance=402, next_win_streak=win_streak if win else 0)
    return stakes["win_delta"] if win else stakes["loss_delta"]


CLASS_MULT = {"M": 1.0, "D": 1.0, "C": 1.3, "B": 1.7, "A": 2.1, "S": 2.5, "X": 3.2}


def streak_multiplier(win_streak: int) -> float:
    if win_streak >= 10:
        return 2.0
    if win_streak >= 5:
        return 1.5
    if win_streak >= 3:
        return 1.3
    if win_streak >= 2:
        return 1.15
    return 1.0


def xp_needed(level: int) -> int:
    """XP для перехода с level на level+1 (экспоненциальная кривая)."""
    return round(120 * (1.28 ** (max(1, level) - 1)))


def level_progress(total_xp: int, max_level: int = 30) -> tuple[int, int, int]:
    """Возвращает (level, xp_in_current_level, xp_needed_for_next)."""
    lvl = 1
    rem = max(0, int(total_xp))
    while lvl < max_level:
        need = xp_needed(lvl)
        if rem < need:
            return lvl, rem, need
        rem -= need
        lvl += 1
    return max_level, xp_needed(max_level), xp_needed(max_level)


def max_level_xp(max_level: int = 30) -> int:
    return sum(xp_needed(l) for l in range(1, max_level))


def level_multiplier(level: int) -> float:
    """Бонус к награде в рублях от уровня: +8% за каждый уровень."""
    return round(1.0 + 0.08 * (max(1, level) - 1), 2)


def race_xp(win: bool, car_class: str, perfect_shifts: int = 0, distance: int = 402) -> int:
    mult = CLASS_MULT.get(car_class, 1.0)
    if not win:
        return int((35 if distance >= 4000 else 20) * mult)
    dist_xp = 75 if distance >= 4000 else (25 if distance >= 800 else 0)
    base = 65 + dist_xp + min(5, perfect_shifts) * 8
    return int(base * mult)


def race_reward(win: bool, car_class: str, my_time: float, opp_time: float,
                win_streak: int = 0, distance: int = 402, level: int = 1, coin_bonus: float = 0.0) -> int:
    dist_mult = 2.25 if distance >= 4000 else (1.35 if distance >= 800 else 1.0)
    mult = CLASS_MULT.get(car_class, 1.0) * dist_mult * level_multiplier(level) * (1.0 + max(0.0, coin_bonus))
    if not win:
        return int(100 * mult)
    margin_bonus = min(300, int(max(0.0, opp_time - my_time) * 100))
    return int((400 + margin_bonus) * mult * streak_multiplier(win_streak))


# ---------- Режим «Погоня от ДПС» (бесконечная, 1★–5★, ставка до 10% / 50к ₽) ----------
CHASE_MAX_BET = 50_000
CHASE_BET_PCT = 0.10
CHASE_STAR_THRESHOLDS = [
    (1, 0),       # 1★: ×1 (0 м+)
    (2, 350),     # 2★: ×2 (350 м+)
    (3, 850),     # 3★: ×3 (850 м+)
    (4, 1500),    # 4★: ×4 (1500 м+)
    (5, 2300),    # 5★: ×5 (2300 м+)
]


def chase_stars_for_distance(distance: int) -> int:
    stars = 1
    for st, req_d in CHASE_STAR_THRESHOLDS:
        if distance >= req_d:
            stars = st
    return stars


def chase_payout(bet: int, stars: int, distance: int, coin_bonus: float = 0.0) -> int:
    """Множитель ставки = уровень звёзд (1★=×1 .. 5★=×5) + небольшой бонус за дистанцию."""
    stars = max(1, min(5, int(stars)))
    dist_bonus = int((max(0, distance) * 0.65) * (1.0 + max(0.0, coin_bonus)))
    if bet > 0:
        return int(bet * stars + dist_bonus)
    # Если игрок поехал без ставки (0 ₽) — всё равно даём приятную награду в рублях за отрыв
    return int((250 * stars + dist_bonus) * (1.0 + max(0.0, coin_bonus)))


# ---------- Режим «Битва с боссами» (10 боссов, 5 💎 за каждого) ----------
BOSSES = [
    {
        "id": 1, "name": "Дядя Коля", "title": "Король двора", "emoji": "🧢",
        "car_code": "vaz2101", "plate": "К001ОЛ 77",
        "env": "city", "tod": "day", "distance": 402, "weather": "clear",
        "skill": 0.42, "use_nitro": False, "reward_crystals": 5, "reward_money": 3000,
        "quote": "Моя Копейка ещё твоего деда обгоняла! Погнали!",
        "tuning": {"engine": 1, "tires": 1, "color": "#c82828", "rims": "black_steel",
                   "suspension": "low1", "tint": "dark"},
    },
    {
        "id": 2, "name": "Санёк БПАН", "title": "Шторм деревни", "emoji": "🕶️",
        "car_code": "vaz2107", "plate": "В777ОР 05",
        "env": "village", "tod": "sunset", "distance": 402, "weather": "clear",
        "skill": 0.50, "use_nitro": False, "reward_crystals": 5, "reward_money": 5000,
        "quote": "Ниже только асфальт! Попробуй догони!",
        "tuning": {"engine": 2, "exhaust": 1, "gearbox": 1, "color": "#15171b",
                   "rims": "arbuz", "suspension": "low2", "tint": "bunker", "headlights": "yellow"},
    },
    {
        "id": 3, "name": "Витя Четырка", "title": "Гроза промзоны", "emoji": "🔥",
        "car_code": "vaz2114", "plate": "У014АА 63",
        "env": "industrial", "tod": "night", "distance": 402, "weather": "clear",
        "skill": 0.56, "use_nitro": False, "reward_crystals": 5, "reward_money": 8000,
        "quote": "Прямоток орёт на всю промзону — держись!",
        "tuning": {"engine": 2, "turbo": 1, "tires": 1, "color": "#e8ecf2",
                   "rims": "vossen", "suspension": "low2", "spoiler": "lip", "neon": "green"},
    },
    {
        "id": 4, "name": "Рашид 16V", "title": "Опер на трассе", "emoji": "🚨",
        "car_code": "priora", "plate": "А095МР 95",
        "env": "highway", "tod": "sunset", "distance": 402, "weather": "clear",
        "skill": 0.62, "use_nitro": False, "reward_crystals": 5, "reward_money": 12000,
        "quote": "Приора в бункере, шеснарь на турбине — без шансов!",
        "tuning": {"engine": 2, "turbo": 2, "gearbox": 1, "tires": 2, "color": "#15171b",
                   "rims": "bbs_gold", "suspension": "low2", "tint": "bunker",
                   "headlights": "xenon", "siren": "police"},
    },
    {
        "id": 5, "name": "Артур Спорт", "title": "Хозяин моста", "emoji": "🏁",
        "car_code": "vesta_sport", "plate": "С555РТ 777",
        "env": "bridge", "tod": "sunset", "distance": 800, "weather": "clear",
        "skill": 0.68, "use_nitro": False, "reward_crystals": 5, "reward_money": 18000,
        "quote": "На 800 метрах твой мотор сдуется, проверяем!",
        "tuning": {"engine": 2, "turbo": 2, "gearbox": 2, "tires": 2, "intake": 2,
                   "color": "#c82828", "rims": "te37", "bodykit": "street",
                   "spoiler": "gt", "headlights": "blue"},
    },
    {
        "id": 6, "name": "Шеф на Кабане", "title": "Авторитет 90-х", "emoji": "💼",
        "car_code": "merc_w140", "plate": "А600МР 77",
        "env": "moscow", "tod": "night", "distance": 402, "weather": "clear",
        "skill": 0.72, "use_nitro": False, "reward_crystals": 5, "reward_money": 26000,
        "quote": "V12 под капотом и мигалка на крыше. Уступи дорогу.",
        "tuning": {"engine": 1, "turbo": 1, "gearbox": 2, "tires": 2, "weight": 1,
                   "color": "#15171b", "rims": "amg_mono", "tint": "bunker",
                   "siren": "police", "headlights": "xenon"},
    },
    {
        "id": 7, "name": "Кэндзи Самурай", "title": "Призрак ВПП", "emoji": "🐉",
        "car_code": "skyline_r34", "plate": "Е034КХ 125",
        "env": "airport", "tod": "night", "distance": 402, "weather": "clear",
        "skill": 0.78, "use_nitro": False, "reward_crystals": 5, "reward_money": 36000,
        "quote": "RB26 на полном приводе — на взлётке мне нет равных!",
        "tuning": {"engine": 2, "turbo": 2, "gearbox": 2, "tires": 2, "exhaust": 2,
                   "color": "#1d5fd0", "rims": "bbs_gold", "bodykit": "widebody",
                   "spoiler": "gt", "neon": "cyan", "headlights": "blue"},
    },
    {
        "id": 8, "name": "Макс Битурбо", "title": "Ночной вихрь", "emoji": "⚡",
        "car_code": "bmw_m5f90", "plate": "М005ММ 777",
        "env": "bridge", "tod": "night", "distance": 800, "weather": "clear",
        "skill": 0.83, "use_nitro": True, "reward_crystals": 5, "reward_money": 50000,
        "quote": "Полный привод, V8 и закись — готовься глотать пыль!",
        "tuning": {"engine": 2, "turbo": 2, "gearbox": 3, "tires": 3, "weight": 2, "nitro": 1,
                   "color": "#8e44ad", "rims": "sport_red", "bodykit": "widebody",
                   "headlights": "red", "neon": "purple", "tint": "bunker"},
    },
    {
        "id": 9, "name": "Годзилла Про", "title": "Повелитель драга", "emoji": "🦖",
        "car_code": "gtr_r35", "plate": "Х999ХХ 99",
        "env": "airport", "tod": "sunset", "distance": 402, "weather": "clear",
        "skill": 0.88, "use_nitro": True, "reward_crystals": 5, "reward_money": 70000,
        "quote": "Драг-слики и парашют сзади — ты точно уверен?",
        "tuning": {"engine": 3, "turbo": 3, "gearbox": 3, "tires": 3, "weight": 2,
                   "ecu": 3, "nitro": 2, "color": "#e8ecf2", "rims": "neon_rim",
                   "bodykit": "drag_pro", "spoiler": "gt", "headlights": "green", "neon": "green"},
    },
    {
        "id": 10, "name": "КОРОЛЬ СИТИ", "title": "Легенда W16", "emoji": "👑",
        "car_code": "bugatti", "plate": "А777АА 777",
        "env": "moscow", "tod": "night", "distance": 800, "weather": "clear",
        "skill": 0.92, "use_nitro": True, "reward_crystals": 5, "reward_money": 120000,
        "quote": "1500 сил, W16 и трон мегаполиса. Докажи, что достоин!",
        "tuning": {"engine": 3, "turbo": 3, "gearbox": 3, "tires": 3, "weight": 3,
                   "intake": 3, "exhaust": 3, "ecu": 3, "nitro": 3,
                   "color": "#e6a800", "rims": "chrome_deep", "bodykit": "drag_pro",
                   "headlights": "pink", "neon": "pink", "tint": "bunker"},
    },
]
BOSSES_BY_ID = {b["id"]: b for b in BOSSES}


def boss_run(boss: dict, base_car: dict):
    """Детерминированный заезд босса (одинаковое время в карточке и в гонке)."""
    tuned = apply_tuning(base_car, boss.get("tuning"))
    rng = random.Random(7000 + boss["id"] * 131)
    sk = boss["skill"]
    launch = max(0.35, min(0.75, 0.55 + rng.gauss(0, 0.12 * (1 - sk))))
    shift = tuned["green_lo"] + (tuned["green_hi"] - tuned["green_lo"]) * (0.25 + 0.6 * sk)
    ft, tel = simulate(
        tuned, launch, shift, noise=0.04 * (1 - sk) + 0.006, rng=rng,
        distance=boss["distance"], weather=boss["weather"], use_nitro=bool(boss.get("use_nitro")),
    )
    return tuned, ft, tel


# ---------- Ачивки (1–2 💎 обычные/редкие, 5 💎 супер-редкие) ----------
ACHIEVEMENTS = [
    {"id": "first_win", "icon": "🏁", "title": "Первая кровь", "desc": "Одержи свою первую победу в заезде", "reward": 1, "tier": "common"},
    {"id": "perfect_5", "icon": "🎯", "title": "Чувство ритма", "desc": "Сделай 5 идеальных переключений за один заезд", "reward": 1, "tier": "common"},
    {"id": "rain_win", "icon": "🌧️", "title": "Властелин дождя", "desc": "Выиграй заезд в дождливую погоду", "reward": 1, "tier": "common"},
    {"id": "snow_win", "icon": "❄️", "title": "Зимний дрифтер", "desc": "Выиграй заезд в снегопад", "reward": 1, "tier": "common"},
    {"id": "swap_master", "icon": "🔁", "title": "Франкенштейн", "desc": "Сделай первый свап двигателя между машинами", "reward": 1, "tier": "common"},
    {"id": "dist_800_win", "icon": "🛣️", "title": "Король полмили", "desc": "Победи в заезде на 800 метров", "reward": 1, "tier": "common"},
    {"id": "dist_4000_win", "icon": "🛤️", "title": "Марафонец 4 км", "desc": "Победи в заезде на 4 000 метров", "reward": 2, "tier": "rare"},
    {"id": "streak_5", "icon": "🔥", "title": "Горячая серия", "desc": "Выиграй 5 заездов подряд", "reward": 2, "tier": "rare"},
    {"id": "photo_finish", "icon": "📸", "title": "Фотофиниш!", "desc": "Выиграй с отрывом меньше 0.05 секунды", "reward": 2, "tier": "rare"},
    {"id": "speed_300", "icon": "💨", "title": "Клуб 300+", "desc": "Пересеки финиш на скорости 300+ км/ч", "reward": 2, "tier": "rare"},
    {"id": "sub_10", "icon": "⚡", "title": "Из 10 секунд", "desc": "Проедь 402 метра быстрее 10.00 секунд", "reward": 2, "tier": "rare"},
    {"id": "boss_5", "icon": "🥊", "title": "Гроза боссов", "desc": "Победи 5 боссов", "reward": 2, "tier": "rare"},
    {"id": "golden_plane", "icon": "✈️", "title": "Золотой борт", "desc": "Заметь ультра-редкий золотой самолёт в небе (<1%)", "reward": 5, "tier": "legendary"},
    {"id": "rare_road", "icon": "🚓", "title": "Свидетель ЧП", "desc": "Встреть ДПС, пожарных или попутку в заезде (<1%)", "reward": 5, "tier": "legendary"},
    {"id": "sub_8", "icon": "🚀", "title": "Гипердраг", "desc": "Проедь 402 метра быстрее 8.00 секунд", "reward": 5, "tier": "legendary"},
    {"id": "streak_15", "icon": "👑", "title": "Непобедимый", "desc": "Выиграй 15 заездов подряд", "reward": 5, "tier": "legendary"},
    {"id": "boss_all", "icon": "🏆", "title": "Король всех боссов", "desc": "Победи всех 10 боссов", "reward": 5, "tier": "legendary"},
    {"id": "chase_3", "icon": "🚓", "title": "Уход на 3★", "desc": "Уйди от ДПС на 3+ звёздах розыска", "reward": 1, "tier": "common"},
    {"id": "chase_4", "icon": "🚁", "title": "Скрылся от вертолёта", "desc": "Уйди от ДПС на 4+ звёздах розыска", "reward": 2, "tier": "rare"},
    {"id": "chase_5", "icon": "⭐", "title": "Неуловимый 5★", "desc": "Уйди от Спецполка на максимальных 5 звёздах!", "reward": 5, "tier": "legendary"},
    {"id": "offroad_500", "icon": "🏔️", "title": "Покоритель просёлка", "desc": "Проедь 500+ метров в режиме Бездорожья", "reward": 1, "tier": "common"},
    {"id": "offroad_1000", "icon": "🌲", "title": "Король тайги", "desc": "Проедь 1 000+ метров в режиме Бездорожья", "reward": 2, "tier": "rare"},
    {"id": "offroad_2000", "icon": "🚜", "title": "Легенда трофи-рейда", "desc": "Проедь 2 000+ метров по бездорожью за один заезд!", "reward": 5, "tier": "legendary"},
]
ACHIEVEMENTS_BY_ID = {a["id"]: a for a in ACHIEVEMENTS}


# ---------- Энергия и режим «Бездорожье» (Hill Climb) ----------
MAX_ENERGY = 100
OFFROAD_ENERGY_COST = 20
CHASE_ENERGY_COST = 30
ENERGY_REGEN_SEC = 90           # +1 ⚡ каждые 90 сек (20 ⚡ за 30 мин, 100 ⚡ за 2.5 часа)
ENERGY_REFILL_CRYSTALS = 30     # пополнение до 100 ⚡ за 30 💎
OFFROAD_BIOMES = ("forest", "mud_village", "winter")
OFFROAD_CLASS_MULT = {"M": 1.05, "D": 1.15, "C": 1.35, "B": 1.60, "A": 1.85, "S": 2.05, "X": 2.35}


def offroad_coin_base(level: int) -> int:
    """Базовый номинал монеты в бездорожье в зависимости от уровня (от 3 ₽ на 1 ур. до 160 ₽ на 30 ур.)."""
    lvl = max(1, min(30, int(level or 1)))
    raw = 2.5 * (1.155 ** (lvl - 1))
    if raw < 20:
        return max(2, int(round(raw)))
    if raw < 100:
        return int(round(raw / 5.0) * 5)
    return int(round(raw / 10.0) * 10)


def offroad_payout(distance: int, coins_rub: int = 0, flips: int = 0,
                   car_class: str = "D", level: int = 1, coin_bonus: float = 0.0) -> dict:
    """Награда за Бездорожье (выше Драга, прогрессивно растёт от пройденной дистанции)."""
    d = max(0, int(distance))
    if d <= 0:
        return {"total": 0, "dist_rub": 0, "cp_rub": 0, "coins_rub": 0, "flips_rub": 0, "xp": 0}
    # Прогрессивная шкала за метры (снижена в 1.5 раза): 0..300м -> 1.6 ₽/м, 300..800м -> 2.4 ₽/м, 800м+ -> 3.5 ₽/м
    b1 = min(d, 300) * 1.6
    b2 = max(0, min(d, 800) - 300) * 2.4
    b3 = max(0, d - 800) * 3.5
    mult = OFFROAD_CLASS_MULT.get(car_class, 1.15) * level_multiplier(level) * (1.0 + max(0.0, coin_bonus))
    dist_rub = int((b1 + b2 + b3) * mult)
    cp_cnt = d // 250
    cp_rub = int(cp_cnt * 160 * mult)
    c_base = offroad_coin_base(level)
    safe_coins = min(max(0, int(coins_rub)), int(d * (c_base * 0.16) + c_base * 10 + 80))
    safe_flips = min(max(0, int(flips)), max(1, d // 55))
    flips_rub = int(safe_flips * 450 * max(1.0, level_multiplier(level) * 0.75))
    coins_scaled = int(safe_coins * max(1.0, (1.0 + max(0.0, coin_bonus))))
    total = dist_rub + cp_rub + coins_scaled + flips_rub
    xp = int((18 + d * 0.22 + cp_cnt * 25 + safe_flips * 15) * CLASS_MULT.get(car_class, 1.0))
    return {
        "total": total,
        "dist_rub": dist_rub,
        "cp_rub": cp_rub,
        "coins_rub": coins_scaled,
        "flips_rub": flips_rub,
        "flips": safe_flips,
        "checkpoints": cp_cnt,
        "xp": xp,
    }


def normalize_ach(raw: dict | None) -> dict:
    if not isinstance(raw, dict):
        return {"unlocked": [], "claimed": []}
    u = [x for x in raw.get("unlocked", []) if x in ACHIEVEMENTS_BY_ID]
    c = [x for x in raw.get("claimed", []) if x in ACHIEVEMENTS_BY_ID]
    return {"unlocked": list(dict.fromkeys(u)), "claimed": list(dict.fromkeys(c))}


def unlock_achievements(raw: dict | None, checks: list[str]) -> tuple[dict, list[dict]]:
    st = normalize_ach(raw)
    newly = []
    for aid in checks:
        if aid in ACHIEVEMENTS_BY_ID and aid not in st["unlocked"]:
            st["unlocked"].append(aid)
            newly.append(ACHIEVEMENTS_BY_ID[aid])
    return st, newly


# ---------- Ежедневное Колесо Удачи ----------
WHEEL_SEGMENTS = [
    {"id": "c1", "kind": "crystals", "amount": 1, "weight": 22, "color": "#0284c7", "short": "1 💎"},
    {"id": "r2", "kind": "rub", "pct": 0.02, "weight": 20, "color": "#d97706", "short": "2% ₽"},
    {"id": "e40", "kind": "energy", "amount": 40, "weight": 16, "color": "#16a34a", "short": "+40 ⚡"},
    {"id": "c2", "kind": "crystals", "amount": 2, "weight": 14, "color": "#2563eb", "short": "2 💎"},
    {"id": "r35", "kind": "rub", "pct": 0.035, "weight": 12, "color": "#ea580c", "short": "3.5% ₽"},
    {"id": "e100", "kind": "energy", "amount": 100, "weight": 7, "color": "#059669", "short": "100 ⚡"},
    {"id": "r5", "kind": "rub", "pct": 0.05, "weight": 6, "color": "#ca8a04", "short": "5% ₽"},
    {"id": "c5", "kind": "crystals", "amount": 5, "weight": 3, "color": "#9333ea", "short": "5 💎"},
]


def build_wheel_segments(max_car_price: int) -> list[dict]:
    base = max(8000, int(max_car_price or 0))
    out = []
    for seg in WHEEL_SEGMENTS:
        item = dict(seg)
        if seg["kind"] == "rub":
            amt = max(300, int(round(base * seg["pct"] / 50.0) * 50))
            item["amount"] = amt
            item["label"] = f"{amt:,} ₽".replace(",", " ")
        elif seg["kind"] == "crystals":
            item["label"] = f"+{seg['amount']} 💎"
        else:
            item["label"] = "100 ⚡ ФУЛЛ" if seg["amount"] >= 100 else f"+{seg['amount']} ⚡"
        out.append(item)
    return out


def spin_wheel(max_car_price: int) -> tuple[int, dict]:
    segs = build_wheel_segments(max_car_price)
    weights = [s["weight"] for s in segs]
    idx = random.choices(range(len(segs)), weights=weights, k=1)[0]
    return idx, segs[idx]
