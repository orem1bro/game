/* Физическая модель драга. Фиксированный шаг DT = 1/120 c.
 * ВАЖНО: backend/game_logic.py содержит идентичный порт (боты + античит). Меняете тут — меняйте там. */
'use strict';
const PHYS = {
  G: 9.81, RHO: 1.225, DRIVER: 80, EFF: 0.85, ROLL: 0.012,
  TRACK: 402.336, TRACKS: { 402: 402.336, 800: 804.672, 4000: 4000.0 },
  WEATHER_GRIP: { clear: 1.0, rain: 0.92, snow: 0.85 },
  NITRO: { 0: [0, 1], 1: [1.8, 1.32], 2: [2.6, 1.44], 3: [3.6, 1.56] },
  DT: 1 / 120, SAMPLE: 0.05,
  GREEN_LO: 0.85, GREEN_HI: 0.97,     // базовая зона переключения (доля от max_rpm)
  LAUNCH_LO: 0.45, LAUNCH_HI: 0.65,   // зона идеального старта
  greenZone(car) {
    if (car && car.green_lo != null && car.green_hi != null) {
      return [car.green_lo, car.green_hi, car.shift_diff || 'Средняя'];
    }
    const cls = String((car && car.car_class) || 'D').toUpperCase();
    const code = String((car && car.code) || '');
    const minR = Number((car && car.min_rating) || 0);
    if (cls === 'M') return [0.76, 0.97, 'Рофл'];
    if (cls === 'X' || minR >= 14000) return [0.925, 0.97, 'Хардкор'];
    if (cls === 'S') return code.startsWith('kamaz') ? [0.855, 0.97, 'Средняя'] : [0.91, 0.97, 'Эксперт'];
    if (cls === 'A') return [0.895, 0.97, 'Сложная'];
    if (cls === 'B') return minR > 0 ? [0.88, 0.97, 'Сложная'] : [0.865, 0.97, 'Усложнённая'];
    if (cls === 'C') return [0.84, 0.97, 'Средняя'];
    return [0.80, 0.97, 'Лёгкая'];
  },
};

class CarPhysics {
  static curve(x) { return Math.max(0.3, 1 - 1.56 * (x - 0.6) * (x - 0.6)); }

  constructor(car, distance = 402, weather = 'clear') {
    this.car = car;
    this.distance = distance;
    this.track = PHYS.TRACKS[distance] || PHYS.TRACK;
    this.weather = weather;
    this.wGrip = PHYS.WEATHER_GRIP[weather] || 1.0;
    this.mass = car.weight + PHYS.DRIVER;
    this.maxRpm = car.max_rpm;
    this.idleRpm = car.idle_rpm;
    this.gears = car.gear_ratios;
    this.final = car.final_drive;
    this.R = car.wheel_radius;
    this.shiftMult = car.shift_mult != null ? car.shift_mult : 1;
    this.eff = PHYS.EFF + (car.eff_bonus || 0);
    this.rollMult = car.roll_mult != null ? car.roll_mult : 1.0;
    const nLvl = car.nitro_lvl != null ? car.nitro_lvl : ((car.tuning && car.tuning.nitro) || 0);
    const [nMax, nMul] = PHYS.NITRO[nLvl] || [0, 1];
    this.nitroMax = nMax; this.nitroMul = nMul;
    const [gLo, gHi, gDiff] = PHYS.greenZone(car);
    this.greenLo = gLo; this.greenHi = gHi; this.shiftDiff = gDiff;
    let best = 0;
    for (let i = 10; i <= 100; i++) { const x = i / 100; best = Math.max(best, CarPhysics.curve(x) * x); }
    // пиковый момент подбирается так, чтобы максимум мощности = паспортные л.с.
    this.tPeak = car.power * 735.5 / (best * this.maxRpm * Math.PI / 30);
    this.reset();
  }

  reset() {
    Object.assign(this, {
      t: 0, v: 0, d: 0, a: 0, rpm: this.idleRpm, gear: 0, started: false,
      shiftTimer: 0, pendingGear: 0, boostTimer: 0, boostMul: 1, gripPenalty: 0,
      clutchRpm: 0, limiterTime: 0, onLimiter: false, spinning: false, perfectShifts: 0,
      nitroLeft: this.nitroMax, nitroActive: false,
      launch: null, finished: false, finishTime: null, maxSpeed: 0,
    });
  }

  torque(rpm) { return this.tPeak * CarPhysics.curve(rpm / this.maxRpm); }
  ratio(g) { return this.gears[g - 1] * this.final; }
  wheelRpm(g) { return this.v / this.R * this.ratio(g) * 30 / Math.PI; }
  get rpmX() { return this.rpm / this.maxRpm; }
  get kmh() { return this.v * 3.6; }
  get shifting() { return this.shiftTimer > 0; }

  /** Свободная перегазовка на нейтрали (до старта) */
  rev(dt, gas) {
    const m = this.maxRpm;
    this.rpm += (gas ? m * 0.6 : -m * 0.45) * dt;
    this.onLimiter = false;
    if (this.rpm >= m) { this.rpm = m - 250; this.onLimiter = true; }
    if (this.rpm < this.idleRpm) this.rpm = this.idleRpm;
  }

  /** Сигнал GO: включаем 1-ю, оцениваем старт по оборотам */
  launchNow() {
    const x = this.rpmX;
    let q;
    if (x >= PHYS.LAUNCH_LO && x <= PHYS.LAUNCH_HI) { q = 'perfect'; this.boostTimer = 1.0; this.boostMul = 1.10; }
    else if (x > 0.8) { q = 'spin'; this.gripPenalty = 1.5; }
    else if (x < 0.3) q = 'bog';
    else q = 'ok';
    this.gear = 1;
    this.started = true;
    this.clutchRpm = Math.max(this.rpm, this.idleRpm * 1.1);
    this.launch = q;
    return q;
  }

  shiftUp() {
    if (!this.started || this.shiftTimer > 0 || this.gear >= this.gears.length) return null;
    const x = this.rpmX;
    let q, dur;
    if (x >= this.greenLo && x <= this.greenHi) {
      q = 'perfect'; dur = 0.12; this.boostTimer = 0.9; this.boostMul = 1.12; this.perfectShifts++;
    } else if (x > this.greenHi) { q = 'late'; dur = 0.25; }
    else if (x >= 0.7) { q = 'good'; dur = 0.2; }
    else { q = 'early'; dur = 0.3; }
    this.pendingGear = this.gear + 1;
    this.shiftTimer = dur * this.shiftMult;
    return q;
  }

  shiftDown() {
    if (!this.started || this.shiftTimer > 0 || this.gear <= 1) return null;
    if (this.wheelRpm(this.gear - 1) > this.maxRpm * 0.98) return 'denied';
    this.pendingGear = this.gear - 1;
    this.shiftTimer = 0.2;
    return 'down';
  }

  step(dt, gas, nitro = false) {
    if (!this.started) { this.rev(dt, gas); return; }
    let F = 0;
    let thr = gas ? 1 : 0;
    this.spinning = false;
    this.onLimiter = false;
    this.nitroActive = false;

    if (this.shiftTimer > 0) {
      // выжато сцепление: тяги нет, обороты падают к оборотам следующей передачи
      this.shiftTimer -= dt;
      const target = this.wheelRpm(this.pendingGear);
      this.rpm += (target - this.rpm) * Math.min(1, dt * 12);
      if (this.shiftTimer <= 0) { this.gear = this.pendingGear; this.shiftTimer = 0; this.clutchRpm = 0; }
    } else {
      const wr = this.wheelRpm(this.gear);
      const floor = this.idleRpm * 1.1;
      if (this.clutchRpm > wr || wr < floor) {
        // пробуксовка сцепления на старте
        this.clutchRpm = Math.max(floor, this.clutchRpm - (gas ? 1800 : 4000) * dt);
        this.rpm = Math.max(this.clutchRpm, wr);
      } else {
        this.clutchRpm = 0;
        this.rpm = wr;
      }
      if (this.rpm >= this.maxRpm) {
        // жёсткая отсечка: зажигание и подача топлива отрубаются — скорость на текущей передаче больше не растёт!
        this.rpm = this.maxRpm;
        this.onLimiter = true;
        this.limiterTime += dt;
        thr = 0;
      }
      F = this.torque(this.rpm) * thr * this.ratio(this.gear) * this.eff / this.R;
      if (this.boostTimer > 0) F *= this.boostMul;
      if (nitro && gas && this.nitroLeft > 0) {
        F *= this.nitroMul;
        this.nitroLeft = Math.max(0, this.nitroLeft - dt);
        this.nitroActive = true;
      }
      const fMax = this.car.grip * this.wGrip * (this.gripPenalty > 0 ? 0.7 : 1) * this.mass * PHYS.G * this.car.drive_factor;
      if (F > fMax) { F = fMax * 0.9; this.spinning = true; }
    }

    const v = this.v;
    const drag = 0.5 * PHYS.RHO * this.car.drag_area * v * v + (v > 0.1 ? PHYS.ROLL * this.rollMult * this.mass * PHYS.G : 0);
    this.a = (F - drag) / this.mass;
    const prevD = this.d, prevT = this.t;
    this.v = Math.max(0, v + this.a * dt);
    if (this.shiftTimer <= 0 && this.gear > 0) {
      const vMaxGear = this.maxRpm * Math.PI / 30 * this.R / this.ratio(this.gear);
      if (this.v > vMaxGear) {
        this.v = vMaxGear;
        this.a = Math.min(0, this.a);
      }
    }
    this.d += this.v * dt;
    this.t += dt;
    if (this.boostTimer > 0) this.boostTimer -= dt;
    if (this.gripPenalty > 0) this.gripPenalty -= dt;
    if (this.v > this.maxSpeed) this.maxSpeed = this.v;
    if (!this.finished && this.d >= this.track) {
      const frac = (this.track - prevD) / (this.d - prevD);
      this.finishTime = prevT + frac * dt;
      this.finished = true;
    }
  }
}

/** Воспроизведение призрака по телеметрии [[time_ms, distance_m], ...] */
class GhostPlayer {
  constructor(telemetry, finishTime) {
    this.tel = telemetry && telemetry.length ? telemetry : [[0, 0]];
    this.finishTime = finishTime;
    this.i = 0;
  }
  distAt(tSec) {
    const tm = tSec * 1000, tel = this.tel, n = tel.length;
    if (tm <= tel[0][0]) return tel[0][1];
    const last = tel[n - 1];
    if (tm >= last[0]) {
      const prev = tel[Math.max(0, n - 3)];
      const sp = (last[1] - prev[1]) / Math.max(1, last[0] - prev[0]);
      return last[1] + sp * Math.min(tm - last[0], 3000);
    }
    while (this.i < n - 2 && tel[this.i + 1][0] < tm) this.i++;
    while (this.i > 0 && tel[this.i][0] > tm) this.i--;
    const a = tel[this.i], b = tel[this.i + 1];
    const k = (tm - a[0]) / Math.max(1, b[0] - a[0]);
    return a[1] + (b[1] - a[1]) * k;
  }
  speedAt(tSec) { return (this.distAt(tSec + 0.05) - this.distAt(Math.max(0, tSec - 0.05))) / 0.1; }
}

/** Запись телеметрии игрока */
class TelemetryRecorder {
  constructor(track = PHYS.TRACK) { this.track = track; this.points = [[0, 0]]; this.next = PHYS.SAMPLE; }
  sample(phys) {
    if (phys.finished) return;
    if (phys.t >= this.next - 1e-9) {
      this.points.push([Math.round(phys.t * 1000), Math.round(phys.d * 100) / 100]);
      this.next += PHYS.SAMPLE;
    }
  }
  finish(finishTime) {
    const ms = Math.round(finishTime * 1000);
    if (this.points[this.points.length - 1][0] >= ms) this.points.pop();
    this.points.push([ms, Math.round(this.track * 100) / 100]);
  }
}
