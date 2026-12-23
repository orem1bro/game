"""Инициализация БД + стартовый автопарк + призраки-боты.
Запуск вручную:  python -m backend.seed          (создать/обновить)
                 python -m backend.seed --reset  (снести и пересоздать)"""
import asyncio
import random
import sys

from sqlalchemy import func, inspect, select, text

from .database import Base, SessionLocal, engine
from .game_logic import ADMIN_ONLY_CAR_CODES, bot_run
from .models import Car, DuelRoom, RaceGhost, User, UserCar

CARS = [
    # --- Класс D (Уровни 1–7) ---
    dict(code="vaz2101", name="ВАЗ-2101 «Копейка»", car_class="D", power=64, weight=955,
         max_rpm=6200, idle_rpm=850, gear_ratios=[3.753, 2.303, 1.493, 1.0], final_drive=4.3,
         wheel_radius=0.28, grip=0.72, drive_factor=0.55, drag_area=0.84, price=0, min_level=1, min_rating=0,
         description="Легенда. Заднеприводная, лёгкая, бесплатная."),
    dict(code="volga21", name="ГАЗ-21 «Волга»", car_class="D", power=75, weight=1360,
         max_rpm=4800, idle_rpm=700, gear_ratios=[3.115, 1.772, 1.0], final_drive=4.55,
         wheel_radius=0.33, grip=0.70, drive_factor=0.55, drag_area=0.96, price=9000, min_level=2, min_rating=0,
         description="Советская классика с хромом и оленем на капоте."),
    dict(code="vaz2104", name="ВАЗ-2104 «Универсал»", car_class="D", power=72, weight=1020,
         max_rpm=6200, idle_rpm=850, gear_ratios=[3.667, 2.1, 1.361, 1.0, 0.82], final_drive=4.1,
         wheel_radius=0.28, grip=0.74, drive_factor=0.55, drag_area=0.92, price=14000, min_level=2, min_rating=0,
         description="Классика-универсал. Вместительный багажник и бодрая тяга."),
    dict(code="vaz2107", name="ВАЗ-2107 «Семёрка»", car_class="D", power=77, weight=1030,
         max_rpm=6400, idle_rpm=850, gear_ratios=[3.667, 2.1, 1.361, 1.0, 0.82], final_drive=4.1,
         wheel_radius=0.28, grip=0.75, drive_factor=0.55, drag_area=0.86, price=25000, min_level=3, min_rating=0,
         description="Пять передач и квадратные фары. Мечта района."),
    dict(code="niva", name="ВАЗ-2121 «Нива»", car_class="D", power=80, weight=1150,
         max_rpm=5800, idle_rpm=800, gear_ratios=[3.242, 1.989, 1.289, 1.0], final_drive=5.16,
         wheel_radius=0.36, grip=0.82, drive_factor=1.0, drag_area=1.30, price=42000, min_level=4, min_rating=0,
         description="Полный привод — лучший старт, но кирпич на скорости."),
    dict(code="vaz2113", name="ВАЗ-2113 «Тринашка»", car_class="D", power=81, weight=960,
         max_rpm=6400, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.7,
         wheel_radius=0.28, grip=0.78, drive_factor=0.58, drag_area=0.78, price=55000, min_level=5, min_rating=0,
         description="Трёхдверный лёгкий хэтчбек. Шустрая и дерзкая."),
    dict(code="buhanka", name="УАЗ-452 «Буханка»", car_class="D", power=112, weight=1850,
         max_rpm=4800, idle_rpm=750, gear_ratios=[3.78, 2.60, 1.55, 1.0], final_drive=4.62,
         wheel_radius=0.39, grip=0.84, drive_factor=1.0, drag_area=1.95, price=58000, min_level=5, min_rating=0,
         description="Легенда тайги 4×4! Неубиваемый фургон — идеальный старт для бездорожья."),
    dict(code="volga24", name="ГАЗ-24 «Волга»", car_class="D", power=95, weight=1420,
         max_rpm=5200, idle_rpm=700, gear_ratios=[3.5, 2.26, 1.45, 1.0], final_drive=4.1,
         wheel_radius=0.33, grip=0.72, drive_factor=0.55, drag_area=0.95, price=65000, min_level=6, min_rating=0,
         description="Чёрная, тяжёлая, с оленем. Тянет как директорская."),
    dict(code="vaz2114", name="ВАЗ-2114 «Четырка»", car_class="D", power=82, weight=985,
         max_rpm=6400, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.7,
         wheel_radius=0.28, grip=0.79, drive_factor=0.58, drag_area=0.79, price=68000, min_level=6, min_rating=0,
         description="Классика дворов. Идеально ложится на асфальт."),
    dict(code="volga_wagon", name="ГАЗ-24-02 «Волга Универсал»", car_class="D", power=98, weight=1510,
         max_rpm=5200, idle_rpm=700, gear_ratios=[3.5, 2.26, 1.45, 1.0], final_drive=4.1,
         wheel_radius=0.33, grip=0.74, drive_factor=0.55, drag_area=1.02, price=78000, min_level=7, min_rating=0,
         description="Редкий универсал Волга. Длинный кузов и барский ход."),
    dict(code="vaz2115", name="ВАЗ-2115 «Пятнашка»", car_class="D", power=84, weight=1005,
         max_rpm=6400, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.7,
         wheel_radius=0.28, grip=0.79, drive_factor=0.58, drag_area=0.77, price=90000, min_level=7, min_rating=0,
         description="Обтекаемый седан Самара-2. Хорошо идёт на 800м."),

    # --- Класс C (Уровни 8–12) ---
    dict(code="vaz2110", name="ВАЗ-2110 «Десятка»", car_class="C", power=92, weight=1020,
         max_rpm=6500, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.7,
         wheel_radius=0.29, grip=0.80, drive_factor=0.58, drag_area=0.74, price=135000, min_level=8, min_rating=0,
         description="Аэродинамичная «матрёшка». Уверенный шаг в класс C."),
    dict(code="granta", name="Lada Granta", car_class="C", power=98, weight=1080,
         max_rpm=6400, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.7,
         wheel_radius=0.29, grip=0.82, drive_factor=0.58, drag_area=0.76, price=175000, min_level=9, min_rating=0,
         description="Народный седан. Лёгкая, бодрая, надёжная."),
    dict(code="volga3110", name="ГАЗ-3110 «Волга» 406", car_class="C", power=131, weight=1400,
         max_rpm=6000, idle_rpm=800, gear_ratios=[3.618, 2.188, 1.304, 1.0, 0.794], final_drive=3.9,
         wheel_radius=0.33, grip=0.80, drive_factor=0.55, drag_area=0.90, price=210000, min_level=10, min_rating=0,
         description="Инжекторный ЗМЗ-406, 16 клапанов, 131 сила."),
    dict(code="vaz2112", name="ВАЗ-2112 «Двенашка» 16V", car_class="C", power=100, weight=1040,
         max_rpm=6600, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.7,
         wheel_radius=0.29, grip=0.83, drive_factor=0.58, drag_area=0.73, price=245000, min_level=10, min_rating=0,
         description="Шестнадцатиклапанный хэтчбек. Любимица уличных гонок."),
    dict(code="gazelle", name="ГАЗель Тент", car_class="C", power=150, weight=2150,
         max_rpm=5200, idle_rpm=800, gear_ratios=[4.05, 2.34, 1.395, 1.0, 0.849], final_drive=4.3,
         wheel_radius=0.37, grip=0.78, drive_factor=0.55, drag_area=2.85, price=260000, min_level=11, min_rating=0,
         description="Работяга с тентом. Высокий кузов и бодрый мотор."),
    dict(code="iskra", name="Lada Iskra", car_class="C", power=106, weight=1120,
         max_rpm=6500, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.9,
         wheel_radius=0.30, grip=0.85, drive_factor=0.58, drag_area=0.74, price=295000, min_level=11, min_rating=0,
         description="Новинка АвтоВАЗа. Свежий дизайн и бодрый 1.6 л."),
    dict(code="shishiga", name="ГАЗ-66 «Шишига»", car_class="C", power=125, weight=3470,
         max_rpm=3600, idle_rpm=650, gear_ratios=[6.55, 3.09, 1.71, 1.0], final_drive=6.83,
         wheel_radius=0.52, grip=0.86, drive_factor=1.0, drag_area=3.20, price=340000, min_level=12, min_rating=0,
         description="Армейский вездеход 4×4 с V8 и огромным клиренсом. Берёт любую грязь!"),
    dict(code="priora", name="Lada Priora 16V", car_class="C", power=108, weight=1088,
         max_rpm=6600, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.7,
         wheel_radius=0.29, grip=0.86, drive_factor=0.58, drag_area=0.73, price=390000, min_level=12, min_rating=0,
         description="Королева занижения. 16 клапанов, огромный потенциал под турбо."),

    # --- Класс B (Уровни 14–19) ---
    dict(code="vesta", name="Lada Vesta 1.8", car_class="B", power=122, weight=1230,
         max_rpm=6600, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.9,
         wheel_radius=0.31, grip=0.89, drive_factor=0.58, drag_area=0.74, price=520000, min_level=14, min_rating=0,
         description="Уверенный зацеп, 1.8 л и фирменные X-штамповки."),
    dict(code="chaika", name="ГАЗ-13 «Чайка» V8", car_class="B", power=195, weight=2100,
         max_rpm=5000, idle_rpm=650, gear_ratios=[2.84, 1.62, 1.0], final_drive=3.38,
         wheel_radius=0.36, grip=0.86, drive_factor=0.58, drag_area=1.08, price=650000, min_level=15, min_rating=0,
         description="Правительственный лимузин V8 5.5 л. Роскошь и хром."),
    dict(code="azimut", name="Lada Azimut", car_class="B", power=150, weight=1380,
         max_rpm=6500, idle_rpm=850, gear_ratios=[3.72, 2.08, 1.38, 0.98, 0.78, 0.65], final_drive=4.0,
         wheel_radius=0.34, grip=0.92, drive_factor=0.80, drag_area=0.88, price=780000, min_level=16, min_rating=0,
         description="Новейший кроссовер АвтоВАЗа. Турбо 1.5, 6 передач."),
    dict(code="vesta_sport", name="Lada Vesta Sport", car_class="B", power=155, weight=1260,
         max_rpm=7000, idle_rpm=900, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.9,
         wheel_radius=0.31, grip=0.96, drive_factor=0.58, drag_area=0.71, price=980000, min_level=18, min_rating=0,
         description="Заводской спорт-седан. 17-дюймовые диски и острый мотор."),
    dict(code="karakat", name="Каракат «Болотоход»", car_class="B", power=85, weight=890,
         max_rpm=5400, idle_rpm=800, gear_ratios=[4.2, 2.5, 1.6, 1.0], final_drive=4.9,
         wheel_radius=0.62, grip=0.92, drive_factor=1.0, drag_area=1.85, price=1150000, min_level=19, min_rating=0,
         description="Самодельный монстр на гигантских шинах низкого давления! Переплывает брёвна и болота."),

    # --- Класс S (Уровни 21–26) ---
    dict(code="kamaz_old", name="КАМАЗ-5410 Тягач", car_class="S", power=360, weight=6400,
         max_rpm=2800, idle_rpm=600, gear_ratios=[6.2, 4.0, 2.6, 1.75, 1.25, 1.0], final_drive=3.8,
         wheel_radius=0.54, grip=0.80, drive_factor=0.85, drag_area=4.2, price=1300000, min_level=21, min_rating=0,
         description="Легендарный советский седельный тягач с оранжевой кабиной."),
    dict(code="ural", name="Урал-4320 «Тайга» 6×6", car_class="S", power=310, weight=8200,
         max_rpm=2800, idle_rpm=600, gear_ratios=[6.3, 4.1, 2.65, 1.75, 1.22, 1.0], final_drive=5.4,
         wheel_radius=0.58, grip=0.90, drive_factor=1.0, drag_area=4.1, price=1650000, min_level=22, min_rating=0,
         description="Трёхосный армейский гигант 6×6! Шесть огромных колёс — король бездорожья."),
    dict(code="kamaz_new", name="КАМАЗ-54901 K5 Тягач", car_class="S", power=550, weight=7400,
         max_rpm=2600, idle_rpm=600, gear_ratios=[6.0, 3.8, 2.5, 1.7, 1.25, 1.0], final_drive=3.5,
         wheel_radius=0.56, grip=0.86, drive_factor=0.90, drag_area=4.4, price=2100000, min_level=24, min_rating=0,
         description="Современный флагманский тягач поколения K5 с LED-оптикой."),
    dict(code="freightliner", name="Freightliner Century", car_class="S", power=720, weight=7600,
         max_rpm=2500, idle_rpm=600, gear_ratios=[5.6, 3.6, 2.38, 1.60, 1.18, 0.94], final_drive=3.35,
         wheel_radius=0.56, grip=0.90, drive_factor=0.92, drag_area=4.1, price=2550000, min_level=25, min_rating=0,
         description="Белоснежный американский капотный тягач со спальником, хромом и вертикальными трубами!"),
    dict(code="kamaz", name="КАМАЗ-43509 «Мастер»", car_class="S", power=980, weight=9500,
         max_rpm=2600, idle_rpm=600, gear_ratios=[6.0, 3.8, 2.5, 1.7, 1.25, 1.0], final_drive=3.6,
         wheel_radius=0.62, grip=0.88, drive_factor=1.0, drag_area=5.2, price=3200000, min_level=26, min_rating=0,
         description="Дакаровский монстр. 980 сил, 9.5 тонн, полный привод."),

    # --- 🏆 ЭКСКЛЮЗИВЫ ЗА КУБКИ (10 легендарных иномарок: 3 000 .. 15 000 🏆; при получении кубки откатываются в начало) ---
    dict(code="bmw_e34", name="BMW M5 E34", car_class="B", power=315, weight=1670,
         max_rpm=7200, idle_rpm=850, gear_ratios=[3.51, 2.08, 1.35, 1.0, 0.81], final_drive=3.91,
         wheel_radius=0.32, grip=0.96, drive_factor=0.60, drag_area=0.68, price=0, min_level=1, min_rating=3000,
         description="🏆 Эксклюзив за 3 000 кубков! Чёрный бумер 90-х. При получении кубки откатываются в начало."),
    dict(code="merc_w140", name="Mercedes S600 «Кабан»", car_class="B", power=394, weight=2180,
         max_rpm=6200, idle_rpm=700, gear_ratios=[3.59, 2.19, 1.41, 1.0, 0.83], final_drive=3.06,
         wheel_radius=0.34, grip=0.94, drive_factor=0.60, drag_area=0.76, price=0, min_level=1, min_rating=4000,
         description="🏆 Эксклюзив за 4 000 кубков! Шестисотый W140 V12. При получении кубки откатываются в начало."),
    dict(code="mark2", name="Toyota Mark II JZX100", car_class="A", power=280, weight=1450,
         max_rpm=7200, idle_rpm=850, gear_ratios=[3.25, 1.95, 1.31, 1.0, 0.75], final_drive=3.9,
         wheel_radius=0.31, grip=0.98, drive_factor=0.62, drag_area=0.66, price=0, min_level=1, min_rating=5000,
         description="🏆 Эксклюзив за 5 000 кубков! 1JZ-GTE, самурай. При получении кубки откатываются в начало."),
    dict(code="subaru_sti", name="Subaru Impreza WRX STI", car_class="A", power=305, weight=1470,
         max_rpm=7500, idle_rpm=900, gear_ratios=[3.63, 2.37, 1.76, 1.34, 0.97, 0.75], final_drive=3.9,
         wheel_radius=0.31, grip=1.05, drive_factor=1.0, drag_area=0.71, price=0, min_level=1, min_rating=6000,
         description="🏆 Эксклюзив за 6 000 кубков! Полный привод и золотые диски. Кубки откатятся в начало."),
    dict(code="skyline_r34", name="Nissan Skyline GT-R R34", car_class="A", power=340, weight=1560,
         max_rpm=8000, idle_rpm=900, gear_ratios=[3.82, 2.36, 1.68, 1.31, 1.0, 0.79], final_drive=3.54,
         wheel_radius=0.32, grip=1.08, drive_factor=1.0, drag_area=0.67, price=0, min_level=1, min_rating=7200,
         description="🏆 Эксклюзив за 7 200 кубков! RB26DETT и полный привод ATTESA. Кубки откатятся в начало."),
    dict(code="supra_mk4", name="Toyota Supra MK4", car_class="A", power=380, weight=1510,
         max_rpm=7600, idle_rpm=900, gear_ratios=[3.82, 2.36, 1.68, 1.31, 1.0, 0.79], final_drive=3.26,
         wheel_radius=0.32, grip=1.06, drive_factor=0.65, drag_area=0.61, price=0, min_level=1, min_rating=8500,
         description="🏆 Эксклюзив за 8 500 кубков! Легендарный 2JZ-GTE. При получении кубки откатятся в начало."),
    dict(code="bmw_m5f90", name="BMW M5 F90 Competition", car_class="S", power=625, weight=1865,
         max_rpm=7200, idle_rpm=850, gear_ratios=[4.0, 2.6, 1.8, 1.3, 1.0, 0.78], final_drive=3.15,
         wheel_radius=0.34, grip=1.12, drive_factor=1.0, drag_area=0.69, price=0, min_level=1, min_rating=9800,
         description="🏆 Эксклюзив за 9 800 кубков! V8 битурбо и M xDrive. При получении кубки откатятся в начало."),
    dict(code="g63_amg", name="Mercedes-AMG G63 «Гелик»", car_class="S", power=585, weight=2485,
         max_rpm=6800, idle_rpm=800, gear_ratios=[4.3, 2.8, 1.9, 1.35, 1.0, 0.8], final_drive=3.45,
         wheel_radius=0.39, grip=1.08, drive_factor=1.0, drag_area=1.55, price=0, min_level=1, min_rating=11200,
         description="🏆 Эксклюзив за 11 200 кубков! Квадратный зверь V8 Biturbo. Кубки откатятся в начало."),
    dict(code="gtr_r35", name="Nissan GT-R R35 Nismo", car_class="S", power=600, weight=1725,
         max_rpm=7400, idle_rpm=900, gear_ratios=[4.05, 2.30, 1.59, 1.25, 1.0, 0.79], final_drive=3.7,
         wheel_radius=0.33, grip=1.20, drive_factor=1.0, drag_area=0.62, price=0, min_level=1, min_rating=12800,
         description="🏆 Эксклюзив за 12 800 кубков! Годзилла 4×4. При получении кубки откатятся в начало."),
    dict(code="bugatti", name="Bugatti Chiron", car_class="X", power=1500, weight=1995,
         max_rpm=7200, idle_rpm=900, gear_ratios=[3.6, 2.35, 1.72, 1.30, 1.02, 0.80], final_drive=3.0,
         wheel_radius=0.35, grip=1.35, drive_factor=1.0, drag_area=0.68, price=0, min_level=1, min_rating=15000,
         description="🏆 Главный эксклюзив за 15 000 кубков! W16 1500 л.с. Кубки откатятся в начало."),

    # --- 👑🤡 РОФЛ-МАШИНЫ (ТОЛЬКО через админ-панель! Нельзя купить в игре) ---
    dict(code="potato", name="🥔 Картошкомобиль", car_class="M", power=1, weight=140,
         max_rpm=3200, idle_rpm=600, gear_ratios=[4.5, 2.8, 1.8, 1.25], final_drive=5.5,
         wheel_radius=0.22, grip=0.65, drive_factor=0.55, drag_area=0.45, price=0, min_level=999, min_rating=0,
         description="👑 Админ-эксклюзив! Свежая картошка на колёсах. Ровно 1 л.с. чистого крахмала."),
    dict(code="chariot_bull", name="🐂 Колесница с быком", car_class="M", power=1, weight=140,
         max_rpm=3200, idle_rpm=600, gear_ratios=[4.5, 2.8, 1.8, 1.25], final_drive=5.5,
         wheel_radius=0.22, grip=0.65, drive_factor=0.55, drag_area=0.45, price=0, min_level=999, min_rating=0,
         description="👑 Админ-эксклюзив! Древняя колесница на 1 бычьей силе. Полный копытный привод!"),
    dict(code="ufo", name="🛸 НЛО «Тарелка»", car_class="B", power=140, weight=1220,
         max_rpm=6800, idle_rpm=850, gear_ratios=[3.636, 1.95, 1.357, 0.941, 0.784], final_drive=3.9,
         wheel_radius=0.31, grip=0.93, drive_factor=0.80, drag_area=0.72, price=0, min_level=999, min_rating=0,
         description="👑 Админ-эксклюзив! Летающая тарелка пришельцев (уровень Lada Vesta)."),
    dict(code="delorean", name="⚡ DeLorean DMC-12", car_class="X", power=1480, weight=1940,
         max_rpm=7400, idle_rpm=900, gear_ratios=[3.6, 2.35, 1.72, 1.30, 1.02, 0.80], final_drive=3.05,
         wheel_radius=0.34, grip=1.36, drive_factor=1.0, drag_area=0.64, price=0, min_level=999, min_rating=0,
         description="👑 Админ-эксклюзив! Машина времени с потоковым накопителем. Скорость уровня Bugatti!"),

    # --- 💎 УНИКАЛЬНЫЕ МАШИНЫ ЗА КРИСТАЛЛЫ (30 / 500 / 1000 / 2000 💎) ---
    dict(code="stels_pilot", name="🚲 Лайба", car_class="M", power=1, weight=35,
         max_rpm=2800, idle_rpm=600, gear_ratios=[4.2, 2.9, 2.1, 1.55, 1.2, 0.95], final_drive=5.2,
         wheel_radius=0.30, grip=0.72, drive_factor=0.65, drag_area=0.38,
         price=0, price_crystals=30, min_level=1, min_rating=0,
         description="💎🚲 Рофл-велосипед за 30 💎! Легендарная городская лайба на 1 педальной силе с корзинкой и багажником."),
    dict(code="pyramid", name="🔺 Египетская Пирамида", car_class="B", power=260, weight=1480,
         max_rpm=6800, idle_rpm=800, gear_ratios=[3.6, 2.2, 1.48, 1.04, 0.80], final_drive=3.85,
         wheel_radius=0.32, grip=0.98, drive_factor=0.80, drag_area=0.88,
         price=0, price_crystals=500, min_level=7, min_rating=0,
         description="💎 Кристальный эксклюзив (500 💎, с 7 ур.)! Древняя пирамида Гизы с золотой вершиной и глазом Ра."),
    dict(code="unicorn", name="🦄 Боевой Единорог", car_class="S", power=720, weight=1420,
         max_rpm=8200, idle_rpm=900, gear_ratios=[3.8, 2.45, 1.75, 1.30, 1.0, 0.78], final_drive=3.45,
         wheel_radius=0.33, grip=1.24, drive_factor=1.0, drag_area=0.62,
         price=0, price_crystals=1000, min_level=10, min_rating=0,
         description="💎 Кристальный эксклюзив (1 000 💎, с 10 ур.)! Легендарный радужный единорог с турбо-копытами."),
    dict(code="pazik", name="🚌 ПАЗ-3205 «ПАЗик» Турбо", car_class="X", power=1750, weight=2350,
         max_rpm=7000, idle_rpm=750, gear_ratios=[3.65, 2.38, 1.72, 1.30, 1.02, 0.80], final_drive=3.05,
         wheel_radius=0.42, grip=1.38, drive_factor=1.0, drag_area=0.95,
         price=0, price_crystals=2000, min_level=15, min_rating=0,
         description="💎 Главный кристальный эксклюзив (2 000 💎, с 15 ур.)! Безумный турбо-ПАЗик «Маршрут 777» на 1750 сил!"),
]

BOT_NAMES = [
    ("Валера Турбо", "valera_turbo"), ("Санёк с района", "sanek_rayon"), ("Дед на Волге", "ded_volga"),
    ("Гоша Карбюратор", "gosha_karb"), ("Лёха Дрифт", "leha_drift"), ("Михалыч", "mihalych"),
    ("Серёга Боком", "serega_bokom"), ("Тёма Выхлоп", "tema_vyhlop"), ("Ильдар", "ildar_kzn"),
    ("Жека Пружина", "zheka_spring"), ("Петрович", "petrovich"), ("Рустам 777", "rustam777"),
]
SKILLS = [0.15, 0.4, 0.65, 0.9]


def car_dict(c: Car) -> dict:
    return {k: getattr(c, k) for k in (
        "id", "code", "name", "car_class", "power", "weight", "max_rpm", "idle_rpm", "gear_ratios",
        "final_drive", "wheel_radius", "grip", "drive_factor", "drag_area", "price", "price_crystals",
        "min_level", "min_rating", "description")}


async def init_db(reset: bool = False) -> None:
    async with engine.begin() as conn:
        if reset:
            await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
        MIGRATIONS = {
            "cars": [
                ("min_level", "INTEGER DEFAULT 1"),
                ("min_rating", "INTEGER DEFAULT 0"),
                ("price_crystals", "INTEGER DEFAULT 0"),
            ],
            "user_cars": [("tuning", "JSON DEFAULT '{}'")],
            "races_ghosts": [("tuning", "JSON DEFAULT '{}'"), ("distance", "INTEGER DEFAULT 402")],
            "matches": [
                ("tuning", "JSON DEFAULT '{}'"),
                ("distance", "INTEGER DEFAULT 402"),
                ("weather", "VARCHAR(16) DEFAULT 'clear'"),
                ("opp_finish_time", "FLOAT"),
                ("boss_id", "INTEGER"),
                ("is_duel", "BOOLEAN DEFAULT FALSE"),
                ("is_free", "BOOLEAN DEFAULT FALSE"),
                ("win_delta_preview", "INTEGER DEFAULT 0"),
                ("loss_delta_preview", "INTEGER DEFAULT 0"),
                ("streak_bonus_preview", "INTEGER DEFAULT 0"),
                ("rating_delta", "INTEGER DEFAULT 0"),
                ("trophy_saved", "BOOLEAN DEFAULT FALSE"),
            ],
            "users": [
                ("crystals", "INTEGER DEFAULT 0"),
                ("xp", "INTEGER DEFAULT 0"),
                ("level", "INTEGER DEFAULT 1"),
                ("win_streak", "INTEGER DEFAULT 0"),
                ("best_streak", "INTEGER DEFAULT 0"),
                ("plate", "VARCHAR(24)"),
                ("pending_plate", "VARCHAR(24)"),
                ("owned_plates", "JSON DEFAULT '[]'"),
                ("max_plates", "INTEGER DEFAULT 3"),
                ("referred_by", "BIGINT"),
                ("referrals_count", "INTEGER DEFAULT 0"),
                ("bosses_defeated", "JSON DEFAULT '[]'"),
                ("achievements", "JSON DEFAULT '{}'"),
                ("energy", "INTEGER DEFAULT 100"),
                ("energy_updated_at", "TIMESTAMP"),
                ("best_offroad_m", "INTEGER DEFAULT 0"),
                ("xp_boost_x2", "BOOLEAN DEFAULT FALSE"),
                ("last_wheel_day", "VARCHAR(10)"),
                ("ads_state", "JSON DEFAULT '{}'"),
                ("rub_x2_until", "TIMESTAMP"),
                ("used_promos", "JSON DEFAULT '[]'"),
            ],
            "offroad_sessions": [
                ("with_reward", "BOOLEAN DEFAULT TRUE"),
                ("revived", "BOOLEAN DEFAULT FALSE"),
            ],
        }
        is_pg = conn.dialect.name == "postgresql"
        for tbl, additions in MIGRATIONS.items():
            cols = await conn.run_sync(lambda c, t=tbl: [col["name"] for col in inspect(c).get_columns(t)])
            for col_name, col_sql in additions:
                if col_name not in cols:
                    sql_def = col_sql
                    if is_pg:
                        sql_def = sql_def.replace("JSON DEFAULT '{}'", "JSON DEFAULT '{}'::json")
                        sql_def = sql_def.replace("JSON DEFAULT '[]'", "JSON DEFAULT '[]'::json")
                    await conn.execute(text(f"ALTER TABLE {tbl} ADD COLUMN {col_name} {sql_def}"))

    async with SessionLocal() as s:
        # 1) Автопарк (upsert по code — правки характеристик применяются при рестарте)
        for data in CARS:
            car = await s.scalar(select(Car).where(Car.code == data["code"]))
            if car is None:
                s.add(Car(**data))
            else:
                for k, v in data.items():
                    setattr(car, k, v)
        await s.commit()

        # 2) Призраки-боты для каждой машины и всех дистанций (402м, 800м, 4000м)
        rng = random.Random(42)
        cars = (await s.scalars(select(Car).order_by(Car.id))).all()
        min_bot = await s.scalar(select(func.min(User.telegram_id)).where(User.is_bot.is_(True)))
        bot_id = min(-1000, min_bot or -1000)
        for car in cars:
            if car.code in ADMIN_ONLY_CAR_CODES or (car.price_crystals or 0) > 0:
                continue  # админские и кристальные эксклюзивы не выдаём обычным ботам
            for dist in (402, 800, 4000):
                exists = await s.scalar(
                    select(func.count()).select_from(RaceGhost)
                    .where(RaceGhost.car_id == car.id, RaceGhost.distance == dist)
                )
                if exists:
                    continue
                for skill in SKILLS:
                    bot_id -= 1
                    name, uname = BOT_NAMES[(-bot_id) % len(BOT_NAMES)]
                    rating = int(800 + 600 * skill + rng.randint(-40, 40))
                    s.add(User(telegram_id=bot_id, first_name=name, username=uname, rating=rating,
                               selected_car_id=car.id, is_bot=True, balance=0))
                    await s.flush()
                    s.add(UserCar(user_id=bot_id, car_id=car.id))
                    ft, tel = bot_run(car_dict(car), skill, rng, distance=dist)
                    if ft:
                        s.add(RaceGhost(user_id=bot_id, car_id=car.id, distance=dist, finish_time=ft,
                                        telemetry_data=tel, rating_snapshot=rating))
        await s.commit()


if __name__ == "__main__":
    asyncio.run(init_db(reset="--reset" in sys.argv))
    print("БД готова.")
