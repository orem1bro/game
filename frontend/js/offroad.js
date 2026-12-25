/* Режим «🏔️ Бездорожье» (2D Hill-Climb физика подвески, процедурный ландшафт, бензин, трюки). */
'use strict';
class OffroadGame {
  constructor(canvas, opts, onFinish) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.car = opts.car;
    this.plate = opts.plate || '';
    this.seed = Number(opts.seed) || 123456;
    this.biome = opts.biome || 'forest';
    this.tod = opts.tod || 'day';
    this.isNight = Boolean(opts.isNight || this.tod === 'night');
    this._darkCv = null;
    this._darkCtx = null;
    this.withReward = opts.withReward !== false;
    this.bestRecordM = Number(opts.bestRecordM) || 0;
    this.playerLevel = Math.max(1, Math.min(30, Number(opts.level) || 1));
    // Базовый номинал монеты зависит от уровня игрока (3 ₽ на 1 ур. .. 160 ₽ на 30 ур.)
    const rawCoin = 2.5 * Math.pow(1.155, this.playerLevel - 1);
    this.coinBase = rawCoin < 20
      ? Math.max(2, Math.round(rawCoin))
      : (rawCoin < 100 ? Math.round(rawCoin / 5) * 5 : Math.round(rawCoin / 10) * 10);
    this.onFinish = onFinish;
    this.onOfferRevive = opts.onOfferRevive || null;
    this.reviveUsed = false;
    this.paused = false;
    this.pendingReason = null;

    const sp = CarArt.spec(this.car.code);
    this.sp = sp;
    this.carLen = sp.length;
    this.carH = CarArt.height(this.car.code);
    this.wheelR = Math.max(0.24, sp.wheelR || 0.30);
    const wArr = (sp.wheels && sp.wheels.length >= 2)
      ? [sp.wheels[0], sp.wheels[sp.wheels.length - 1]]
      : [this.carLen * 0.24, this.carLen * 0.76];
    this.wxRear = wArr[0] - this.carLen * 0.5;
    this.wxFront = wArr[1] - this.carLen * 0.5;

    const off = this.car.offroad || {};
    this.mudGrip = off.mud_grip != null ? off.mud_grip : 0.75;
    this.climbMult = off.climb_mult != null ? off.climb_mult : 1.0;
    this.clearance = off.clearance != null ? off.clearance : 0.35;
    this.suspTravel = off.susp_travel != null ? off.susp_travel : 1.0;
    this.fuelCap = off.fuel_cap != null ? off.fuel_cap : 1.0;
    this.fuelBurn = off.fuel_burn != null ? off.fuel_burn : 1.0;
    this.waterResist = off.water_resist != null ? off.water_resist : 0.25;
    this.armor = off.armor != null ? off.armor : 1.0;

    // Пригодность машины к бездорожью: внедорожники и оффроуд-тюнинг прут уверенно,
    // а стоковые, слабые, низкие и шоссейные/спорткары ощутимо вязнут в грязи и тормозятся о камни/брёвна!
    const t = this.car.tuning || {};
    const OFFROAD_NATIVE = new Set([
      'niva', 'buhanka', 'shishiga', 'karakat', 'ural',
      'kamaz', 'kamaz_old', 'kamaz_new', 'g63_amg', 'azimut', 'gazelle', 'pazik', 'unicorn', 'pyramid',
    ]);
    const STREET_LOW = new Set([
      'bugatti', 'chiron', 'aventador', 'gt3rs', 'm5_cs', 'rs6', 'r35_gtr', 'supra_mk4',
      'huracan', 'amg_gt', 'm4_csl', 'corvette_c8', 'ferrari_f8', 'delorean', 'chayka', 'potato', 'chariot_bull',
    ]);
    let suit = 0.38;
    const isNativeOff = OFFROAD_NATIVE.has(this.car.code);
    const isStreetLow = STREET_LOW.has(this.car.code);
    if (isNativeOff) suit += 0.42;
    if (isStreetLow) suit -= 0.24;
    if ((this.car.drive_factor || 0) >= 0.85) suit += isStreetLow ? 0.06 : 0.22;
    if (this.wheelR >= 0.34) suit += 0.14;
    else if (this.wheelR <= 0.28) suit -= 0.08;
    suit += (t.off_tires || 0) * 0.16;
    suit += (t.off_susp || 0) * 0.14;
    suit += (t.off_gearbox || 0) * 0.10;
    suit += (t.off_bumper || 0) * 0.08;
    suit += (t.off_snorkel || 0) * 0.06;
    if (t.suspension === 'low2') suit -= 0.30;
    else if (t.suspension === 'low1') suit -= 0.18;
    else if (t.suspension === 'high1') suit += 0.08;
    if ((t.tires || 0) >= 2 && !(t.off_tires || 0)) suit -= 0.14; // драг-слики на оффроуде
    const totalStages = (t.engine || 0) + (t.turbo || 0) + (t.ecu || 0) + (t.gearbox || 0)
      + (t.off_tires || 0) + (t.off_gearbox || 0) + (t.off_susp || 0) + (t.off_bumper || 0) + (t.off_snorkel || 0);
    if (totalStages === 0) suit -= 0.12;
    if ((this.car.power || 70) < 110) suit -= 0.10;
    this.offSuit = Math.max(0.08, Math.min(1.35, suit));
    // 0.08 (прокачанный танк) .. 1.12 (слабый/сток/БПАН/спорткар)
    this.offPenalty = Math.max(0.08, Math.min(1.15, 1.15 - this.offSuit));

    // Нормализованная тяга: сток требует разгона и баланса, а оффроуд-тюнинг ощутимо тащит в горы
    const pwRatio = Math.max(0.015, (this.car.power || 80) / Math.max(300, this.car.weight || 1100));
    this.driveAcc = (9.6 + 15.2 * Math.pow(Math.min(1.2, pwRatio), 0.38)) * this.climbMult;
    this.maxSpeed = 16.0 + 11.5 * Math.pow(Math.min(1.2, pwRatio), 0.35);

    this.rng = this._mulberry32(this.seed);
    this.STEP = 0.8;
    this.heights = [0];
    this.zones = [];       // { x1, x2, type: 'mud'|'puddle'|'bridge', ySurf }
    this.logs = [];        // { x, r }
    this.rocks = [];       // { x, r, h }
    this.fuels = [];       // { x, y, taken }
    this.coins = [];       // { x, y, val, taken }
    this.trees = [];       // фоновые деревья/декор
    this.nextFuelX = 166;
    this.nextCoinX = 74;
    this.genX = 0;

    // Состояние машины (центр масс)
    this.startX = 6;
    this.cx = this.startX;
    this.cy = this.wheelR + 0.48;
    this.vx = 0;
    this.vy = 0;
    this.theta = 0;        // + нос вверх (против часовой в мировых коорд.)
    this.omega = 0;
    this.wheelRot = 0;
    this.wDeflect = [0, 0];

    this.gas = false;
    this.brake = false;
    this.fuel = 100;       // 0..100 %
    this.maxDist = 0;
    this.coinsRub = 0;
    this.flips = 0;
    this.nextCp = 250;
    this.passedRecord = this.bestRecordM <= 0;

    this.airTime = 0;
    this.airRot = 0;
    this.roofTimer = 0;
    this.emptyTimer = 0;
    this.particles = [];
    this.popups = [];

    this.running = false;
    this.ended = false;
    this.raf = null;
    this.lastT = 0;
    this.acc = 0;
    this.time = 0;

    this._generateUpTo(320);
    this.resize = this.resize.bind(this);
    this.loop = this.loop.bind(this);
  }

  _mulberry32(a) {
    return function () {
      let t = (a += 0x6D2B79F5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  start() {
    this.resize();
    window.addEventListener('resize', this.resize);
    this.running = true;
    this.lastT = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  stop() {
    this.running = false;
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = null; }
    window.removeEventListener('resize', this.resize);
    if (typeof EngineAudio !== 'undefined') EngineAudio.stop();
  }

  finishRun(reason) {
    if (this.ended) return;
    if ((reason === 'fuel' || reason === 'flip') && !this.reviveUsed && typeof this.onOfferRevive === 'function') {
      this.paused = true;
      this.pendingReason = reason;
      this.gas = false;
      this.brake = false;
      this.running = false;
      if (this.raf) { cancelAnimationFrame(this.raf); this.raf = null; }
      if (typeof EngineAudio !== 'undefined') EngineAudio.stop();
      this.onOfferRevive(reason, {
        distance: Math.max(0, Math.floor(this.maxDist)),
        coins_rub: Math.round(this.coinsRub),
        flips: this.flips,
      });
      return;
    }
    this.ended = true;
    this.stop();
    if (this.onFinish) {
      this.onFinish({
        distance: Math.max(0, Math.floor(this.maxDist)),
        coins_rub: Math.round(this.coinsRub),
        flips: this.flips,
        reason,
      });
    }
  }

  revive() {
    if (this.ended || !this.paused) return;
    this.reviveUsed = true;
    this.paused = false;
    this.pendingReason = null;
    this.fuel = 100;
    this.emptyTimer = 0;
    this.roofTimer = 0;
    this.vx = 0;
    this.vy = 0;
    this.theta = 0;
    this.omega = 0;
    this.gas = false;
    this.brake = false;
    this.cy = this.surfaceY(this.cx) + this.wheelR + 0.65;
    this._popup(this.cx, this.cy + 1.5, '⛽ ПОЛНЫЙ БАК! ЕДЕМ!', '#2ee07a');
    if (typeof EngineAudio !== 'undefined' && EngineAudio.enabled) {
      EngineAudio.ensure();
      const cyl = (this.car.power || 80) > 450 ? 8 : ((this.car.weight || 1100) > 2200 ? 6 : 4);
      EngineAudio.start(cyl);
    }
    this.running = true;
    this.lastT = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  declineRevive() {
    if (this.ended) return;
    const r = this.pendingReason || 'fuel';
    this.reviveUsed = true;
    this.paused = false;
    this.pendingReason = null;
    this.finishRun(r);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = this.cv.getBoundingClientRect();
    this.W = Math.max(300, r.width);
    this.H = Math.max(400, r.height);
    this.cv.width = Math.round(this.W * dpr);
    this.cv.height = Math.round(this.H * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ---------- Процедурная генерация ландшафта ----------
  _pushPoint(y) {
    this.heights.push(y);
    this.genX = (this.heights.length - 1) * this.STEP;
  }

  _generateUpTo(targetX) {
    const r = this.rng;
    while (this.genX < targetX) {
      const x0 = this.genX;
      const y0 = this.heights[this.heights.length - 1];

      // Декор фона (ёлки, берёзы, столбы, кусты)
      if (x0 > 5 && r() < 0.55) {
        this.trees.push({
          x: x0 + r() * 14,
          scale: 0.75 + r() * 0.75,
          kind: r() < 0.55 ? 'pine' : (r() < 0.8 ? 'birch' : 'bush'),
        });
      }

      if (x0 < 30) {
        for (let i = 0; i < 12; i++) this._pushPoint(0);
        continue;
      }

      const diff = Math.min(1.0, (x0 - 25) / 680);
      const roll = r();

      const mudChance = this.biome === 'mud_village' ? 0.56 : 0.48;
      if (roll < 0.28) {
        // Крутой холм + резкий спуск (если зажать газ на гребне — улетишь и можешь лечь на крышу!)
        const upLen = 11 + r() * 13;
        const dnLen = 10 + r() * 13;
        const maxSlope = 0.36 + 0.30 * diff;
        const hGain = Math.min(upLen * maxSlope, (2.8 + r() * (4.2 + 5.2 * diff)));
        const hDrop = (2.4 + r() * (3.8 + 4.4 * diff));
        const nUp = Math.max(6, Math.round(upLen / this.STEP));
        for (let i = 1; i <= nUp; i++) {
          const k = 0.5 - 0.5 * Math.cos((Math.PI * i) / nUp);
          this._pushPoint(y0 + hGain * k);
        }
        const peakY = this.heights[this.heights.length - 1];
        const peakX = this.genX;
        if (peakX >= this.nextCoinX) {
          const hillCoin = Math.max(2, Math.round(this.coinBase * (1.25 + diff * 0.35)));
          this._spawnCoinArc(peakX - 4, 5, hillCoin, 1.35);
          this.nextCoinX = peakX + 96 + r() * 54;
        }
        const nDn = Math.max(6, Math.round(dnLen / this.STEP));
        for (let i = 1; i <= nDn; i++) {
          const k = 0.5 - 0.5 * Math.cos((Math.PI * i) / nDn);
          this._pushPoint(peakY - hDrop * k);
        }
      } else if (roll < mudChance) {
        // Вязкая грязевая яма: от компактной лужицы грязи до огромного болота!
        const mTier = r();
        let len, depth;
        if (mTier < 0.28) {
          len = 8 + r() * 5;
          depth = 0.55 + r() * 0.30;
        } else if (mTier < 0.72) {
          len = 15 + r() * (11 + 5 * diff);
          depth = 0.85 + r() * (0.45 + 0.20 * diff);
        } else {
          // Огромное болото-трясина
          len = 28 + r() * (18 + 8 * diff);
          depth = 1.15 + r() * (0.45 + 0.25 * diff);
        }
        const n = Math.max(8, Math.round(len / this.STEP));
        const zStart = this.genX + 0.4;
        for (let i = 1; i <= n; i++) {
          const u = i / n;
          const dip = Math.sin(Math.PI * u) * depth;
          this._pushPoint(y0 - dip);
        }
        this.zones.push({ x1: zStart, x2: this.genX - 0.4, type: 'mud', ySurf: y0 - depth * 0.14 });
      } else if (roll < 0.66) {
        // Бревенчатая переправа (гать): плотный ряд брёвен поверх грязной канавы!
        const count = 9 + Math.floor(r() * (4 + Math.round(diff * 4)));
        const logR = 0.21 + r() * 0.04;
        const spacing = logR * 1.92;
        const deckLen = count * spacing;
        const segLen = deckLen + 5.2;
        const n = Math.max(8, Math.round(segLen / this.STEP));
        const startLogX = this.genX + 2.6;
        const dipDepth = 0.28 + r() * 0.14;
        for (let i = 1; i <= n; i++) {
          const u = i / n;
          const dip = Math.sin(Math.PI * u) * dipDepth;
          this._pushPoint(y0 - dip);
        }
        const endLogX = startLogX + deckLen;
        this.zones.push({ x1: startLogX - 0.5, x2: endLogX + 0.5, type: 'log_crossing', ySurf: y0 - dipDepth * 0.35 });
        for (let k = 0; k < count; k++) {
          const lr = logR * (0.92 + r() * 0.16);
          const lx = startLogX + k * spacing;
          this.logs.push({ x: lx, r: lr, seed: Math.floor(r() * 1000) });
        }
      } else if (roll < 0.78) {
        // Крутой трамплин (нужно выравнивать машину в воздухе педалями, иначе приземлишься на крышу!)
        const rLen = 8.5 + r() * 5;
        const rH = 2.4 + r() * (2.0 + 1.8 * diff);
        const nR = Math.max(6, Math.round(rLen / this.STEP));
        for (let i = 1; i <= nR; i++) {
          const u = i / nR;
          this._pushPoint(y0 + rH * (u * u));
        }
        const launchX = this.genX, launchY = this.heights[this.heights.length - 1];
        if (launchX >= this.nextCoinX - 18) {
          this._spawnCoinArc(launchX + 3.5, 6, this.coinBase * 2, 2.5);
          this.nextCoinX = launchX + 104 + r() * 48;
        }
        const gLen = 13 + r() * 7;
        const nG = Math.max(8, Math.round(gLen / this.STEP));
        for (let i = 1; i <= nG; i++) {
          const u = i / nG;
          this._pushPoint(launchY - rH * 0.92 * (0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, u * 1.35))));
        }
      } else if (roll < 0.90) {
        // Разнообразные лужи (от маленькой до ооочень большой затопленной низины!) или валуны
        if (r() < 0.56 && this.biome !== 'winter') {
          const pTier = r();
          let len, depth;
          if (pTier < 0.25) {
            // Маленькая лужа
            len = 5.5 + r() * 4.0;
            depth = 0.40 + r() * 0.25;
          } else if (pTier < 0.60) {
            // Средняя лужа
            len = 11.5 + r() * 7.5;
            depth = 0.72 + r() * 0.36;
          } else if (pTier < 0.84) {
            // Большой брод
            len = 22 + r() * (12 + 4 * diff);
            depth = 1.02 + r() * 0.42;
          } else {
            // ОООЧЕНЬ большая лужа / затопленная низина (настоящее испытание для шноркеля!)
            len = 42 + r() * (24 + 10 * diff);
            depth = 1.28 + r() * 0.48;
          }
          const n = Math.max(6, Math.round(len / this.STEP));
          const zStart = this.genX + 0.8;
          for (let i = 1; i <= n; i++) {
            const u = i / n;
            // У очень больших луж плоское дно посередине (как настоящая затопленная дорога!)
            const shape = len > 28 ? Math.sin(Math.PI * Math.min(1, Math.max(0, u))) ** 0.55 : Math.sin(Math.PI * u);
            this._pushPoint(y0 - shape * depth);
          }
          this.zones.push({ x1: zStart, x2: this.genX - 0.8, type: 'puddle', ySurf: y0 - depth * 0.16 });
        } else {
          // Жёсткие ухабы + валуны
          const len = 14 + r() * 10;
          const n = Math.max(8, Math.round(len / this.STEP));
          const sx = this.genX + 1.8;
          for (let i = 1; i <= n; i++) {
            this._pushPoint(y0 + Math.sin(i * 1.15) * (0.32 + 0.25 * diff));
          }
          const cnt = 4 + Math.floor(r() * 4);
          for (let k = 0; k < cnt; k++) {
            this.rocks.push({ x: sx + k * (1.9 + r() * 0.9), r: 0.28 + r() * 0.18, h: 0.22 + r() * (0.14 + 0.08 * diff) });
          }
        }
      } else {
        // Деревянный мостик + подброс на выезде
        const bLen = 11 + r() * 7;
        const n = Math.max(7, Math.round(bLen / this.STEP));
        const zStart = this.genX + 0.8;
        for (let i = 1; i <= n; i++) {
          const sag = Math.sin((Math.PI * i) / n) * (0.20 + 0.12 * diff);
          this._pushPoint(y0 - sag);
        }
        this.zones.push({ x1: zStart, x2: this.genX - 0.8, type: 'bridge', ySurf: y0 });
      }

      // Канистры с бензином: расстояние плавно растёт от ~160 м на старте до ~400 м к отметке 5 000 м (5 км)!
      while (this.genX >= this.nextFuelX + 4) {
        const fx = this.nextFuelX;
        const fy = this.surfaceY(fx) + 0.52;
        this.fuels.push({ x: fx, y: fy, taken: false });
        const prog5k = Math.min(1.0, Math.max(0, fx - 160) / 4840);
        const gap = 160 + 236 * Math.pow(prog5k, 0.92) + r() * 14;
        this.nextFuelX += gap;
      }

      // Обычные монетки на волнах рельефа (номинал зависит от уровня игрока)
      if (this.genX >= this.nextCoinX + 10) {
        this._spawnCoinArc(this.nextCoinX, 4, this.coinBase, 0.55);
        this.nextCoinX += 92 + r() * 52;
      }
    }
  }

  _spawnCoinArc(xStart, count, val, arcH) {
    for (let i = 0; i < count; i++) {
      const cx = xStart + i * 1.65;
      const u = count > 1 ? i / (count - 1) : 0.5;
      const arch = Math.sin(Math.PI * u) * arcH;
      this.coins.push({ x: cx, y: this.baseGroundY(cx) + 0.58 + arch, val, taken: false });
    }
  }

  baseGroundY(x) {
    if (x <= 0) return this.heights[0];
    const f = x / this.STEP;
    const i = Math.min(this.heights.length - 2, Math.max(0, Math.floor(f)));
    const t = Math.max(0, Math.min(1, f - i));
    return this.heights[i] * (1 - t) + this.heights[i + 1] * t;
  }

  surfaceY(x) {
    let y = this.baseGroundY(x);
    // Круглые брёвна добавляют реальный физический рельеф под колёса
    for (let i = 0; i < this.logs.length; i++) {
      const lg = this.logs[i];
      const dx = x - lg.x;
      if (Math.abs(dx) < lg.r * 1.15) {
        const rr = lg.r * 1.08;
        const bump = Math.sqrt(Math.max(0, rr * rr - dx * dx)) * 0.85;
        y = Math.max(y, this.baseGroundY(lg.x) + bump);
      }
    }
    for (let i = 0; i < this.rocks.length; i++) {
      const rk = this.rocks[i];
      const dx = x - rk.x;
      if (Math.abs(dx) < rk.r) {
        const u = 1 - (dx * dx) / (rk.r * rk.r);
        y = Math.max(y, this.baseGroundY(rk.x) + rk.h * u);
      }
    }
    return y;
  }

  zoneAt(x) {
    for (let i = this.zones.length - 1; i >= 0; i--) {
      const z = this.zones[i];
      if (x >= z.x1 && x <= z.x2) return z;
    }
    return null;
  }

  _obstacleAt(x) {
    let best = null;
    for (let i = 0; i < this.logs.length; i++) {
      const lg = this.logs[i];
      const dx = x - lg.x;
      if (Math.abs(dx) < lg.r * 1.25) {
        const sev = Math.min(1.4, (lg.r / 0.24) * (1 - Math.abs(dx) / (lg.r * 1.4)));
        if (!best || sev > best.sev) best = { kind: 'log', sev, frontHit: dx < 0 };
      }
    }
    for (let i = 0; i < this.rocks.length; i++) {
      const rk = this.rocks[i];
      const dx = x - rk.x;
      if (Math.abs(dx) < rk.r * 1.1) {
        const sev = Math.min(1.6, ((rk.h + rk.r * 0.5) / 0.36) * (1 - Math.abs(dx) / (rk.r * 1.25)));
        if (!best || sev > best.sev) best = { kind: 'rock', sev, frontHit: dx < 0 };
      }
    }
    return best;
  }

  // ---------- Физика шага DT = 1/120 ----------
  step(dt) {
    this.time += dt;
    this._generateUpTo(this.cx + 180);

    // Расход топлива: тратится ТОЛЬКО при газе или езде назад (при чистом прохождении хватает до следующей канистры)
    if (this.fuel > 0 && (this.gas || this.brake)) {
      const slopeNow = this.surfaceY(this.cx + 0.5) - this.surfaceY(this.cx - 0.5);
      const zNow = this.zoneAt(this.cx);
      const hardZone = zNow && (zNow.type === 'mud' || zNow.type === 'puddle' || zNow.type === 'log_crossing');
      const loadExtra = (this.gas && (slopeNow > 0.18 || hardZone)) ? 1.15 : 0.0;
      const stallExtra = (this.gas && this.vx < 3.2) ? 0.95 : 0.0;
      const baseRate = this.gas ? 3.60 : 2.65;
      const rate = ((baseRate + loadExtra + stallExtra) * this.fuelBurn) / this.fuelCap;
      this.fuel = Math.max(0, this.fuel - rate * dt);
    }
    const hasFuel = this.fuel > 0;
    const gasOn = this.gas && hasFuel;
    const brakeOn = this.brake && hasFuel;

    const cosT = Math.cos(this.theta), sinT = Math.sin(this.theta);
    // Мировые координаты ступиц заднего и переднего колеса
    const restDrop = -0.34;
    const wLocal = [this.wxRear, this.wxFront];
    let grounded = 0;
    let sumFy = 0, sumFx = 0, sumTau = 0;
    const kSpring = 46 * (0.9 + 0.15 * this.suspTravel);
    const cDamp = 9.2 * (0.9 + 0.12 * this.suspTravel);
    let inZone = null;

    for (let i = 0; i < 2; i++) {
      const lx = wLocal[i], ly = restDrop;
      const wx = this.cx + lx * cosT - ly * sinT;
      const wy = this.cy + lx * sinT + ly * cosT;
      const gy = this.surfaceY(wx);
      const bottomY = wy - this.wheelR;
      const pen = gy - bottomY; // глубина сжатия пружины

      const z = this.zoneAt(wx);
      if (z) inZone = z;

      if (pen > 0) {
        grounded++;
        const comp = Math.min(0.45 * this.suspTravel, pen);
        this.wDeflect[i] = -Math.min(0.18, comp * 0.52);
        // Вертикальная скорость этой точки кузова
        const vwy = this.vy + this.omega * (lx * cosT - ly * sinT);
        let fn = Math.max(0, kSpring * comp - cDamp * vwy);
        // Жёсткий упор от пробоя подвески
        if (pen > 0.34 * this.suspTravel) {
          fn += (pen - 0.34 * this.suspTravel) * 140;
        }
        // Нормаль склона
        const slope = (this.surfaceY(wx + 0.28) - this.surfaceY(wx - 0.28)) / 0.56;
        const invLen = 1 / Math.hypot(1, slope);
        const nx = -slope * invLen, ny = invLen;
        sumFx += fn * nx;
        sumFy += fn * ny;
        // Крутящий момент вокруг центра масс
        const rx = wx - this.cx, ry = wy - this.cy;
        sumTau += rx * (fn * ny) - ry * (fn * nx);

        // Жёсткое торможение о камни и брёвна на слабых, стоковых и не-оффроуд машинах
        const obs = this._obstacleAt(wx);
        if (obs && Math.abs(this.vx) > 0.55) {
          const hitMult = obs.kind === 'rock' ? 1.28 : 1.0;
          const frontMult = (obs.frontHit && this.vx > 0) ? 1.45 : 0.72;
          const slowK = obs.sev * hitMult * frontMult * (0.28 + 3.65 * this.offPenalty);
          sumFx -= this.vx * slowK;
          // Дополнительный ударный импульс торможения на переднем крае камня/бревна для неподходящих авто
          if (obs.frontHit && this.vx > 1.8 && this.offPenalty > 0.35) {
            this.vx *= Math.max(0.84, 1 - obs.sev * this.offPenalty * 1.45 * dt * 10);
          }
          if (Math.random() < 0.35) {
            const oCol = obs.kind === 'rock' ? '#9ba4b5' : '#8c5a32';
            this._emit(wx, gy + 0.08, -this.vx * 0.45 + (Math.random() - 0.5) * 3.5, 1.8 + Math.random() * 2.8, oCol, 0.38);
          }
          if (typeof EngineAudio !== 'undefined' && Math.abs(this.vx) > 2.2) {
            EngineAudio.offBump(Math.min(1.2, obs.sev * (0.45 + 0.7 * this.offPenalty)));
          }
        }

        // Брызги грязи/воды/снега
        if (Math.abs(this.vx) > 2.2 && Math.random() < 0.42) {
          const pCol = z && z.type === 'mud' ? '#5c3a1e'
            : (z && z.type === 'puddle' ? '#5cc8ff'
              : (this.biome === 'winter' ? '#e8f4ff' : '#7b5836'));
          this._emit(wx, gy + 0.05, -this.vx * 0.35 + (Math.random() - 0.5) * 3, 1.5 + Math.random() * 3.2, pCol, 0.45);
          if (typeof EngineAudio !== 'undefined' && z && (z.type === 'mud' || z.type === 'puddle')) {
            EngineAudio.mudSquelch(Math.min(1.2, Math.abs(this.vx) / 7));
          }
        }
      } else {
        this.wDeflect[i] *= 0.85;
      }
    }

    // Проверка зацепа днищем (клиренс! БПАН и спорткары цепляют острые кочки, камни и брёвна с искрами)
    const bellyWorldY = this.cy - (0.34 + this.wheelR - Math.min(0.26, this.clearance * 0.42)) * Math.max(0.2, cosT);
    const midGroundY = this.surfaceY(this.cx);
    if (cosT > 0.2 && midGroundY > bellyWorldY) {
      const scrape = midGroundY - bellyWorldY;
      sumFy += scrape * 65;
      const scrapeBrake = 2.4 * (0.70 + 0.85 * this.offPenalty);
      this.vx *= Math.max(0.80, 1 - scrape * scrapeBrake * dt * 12);
      if (Math.abs(this.vx) > 1.8 && Math.random() < 0.6) {
        this._emit(this.cx, midGroundY + 0.06, -this.vx * 0.4 + (Math.random() - 0.5) * 4, 2 + Math.random() * 3, '#ffb703', 0.32);
        if (typeof EngineAudio !== 'undefined') EngineAudio.offBump(Math.min(1.0, scrape * 3));
      }
    }

    // Тяга двигателя и торможение на земле / управление наклоном в воздухе
    const biomeGrip = this.biome === 'winter' ? 0.80 : (this.biome === 'mud_village' ? 0.90 : 1.0);
    if (grounded > 0) {
      // Проверка завершения трюков после полёта
      if (this.airTime > 0.45 && cosT > 0.45) {
        const fullFlips = Math.floor((Math.abs(this.airRot) + 0.65) / (Math.PI * 2));
        if (fullFlips >= 1) {
          this.flips += fullFlips;
          this._popup(this.cx, this.cy + 1.4, `🔥 САЛЬТО ×${fullFlips}! +${fullFlips * 450} ₽`, '#ffd54a');
          if (typeof EngineAudio !== 'undefined') EngineAudio.flipFanfare();
          if (typeof TG !== 'undefined') TG.haptic('notify', 'success');
        } else if (this.airTime >= 1.15) {
          this.coinsRub += 120;
          this._popup(this.cx, this.cy + 1.3, '✈️ ПОЛЁТ +120 ₽', '#5ce1ff');
          if (typeof EngineAudio !== 'undefined') EngineAudio.coinPickup();
        }
      }
      this.airTime = 0;
      this.airRot = 0;

      const slopeMid = (this.surfaceY(this.cx + 0.5) - this.surfaceY(this.cx - 0.5));
      const tx = 1 / Math.hypot(1, slopeMid), ty = slopeMid * tx;
      let surfGrip = biomeGrip * (grounded === 2 ? 1.0 : 0.68);
      let dragVisc = 0.22;
      if (inZone && inZone.type === 'mud') {
        const mudHard = this.offPenalty;
        surfGrip *= Math.max(0.18, Math.min(1.18, (0.28 + 0.48 * this.mudGrip) * (1.12 - 0.52 * mudHard)));
        dragVisc = Math.max(0.45, (2.95 - 1.35 * Math.min(1.5, this.mudGrip)) + 2.65 * mudHard);
      } else if (inZone && inZone.type === 'puddle') {
        const watHard = this.offPenalty;
        surfGrip *= Math.max(0.24, (0.36 + 0.64 * this.waterResist) * (1.08 - 0.36 * watHard));
        dragVisc = Math.max(0.38, (2.15 - 1.45 * this.waterResist) + 1.45 * watHard);
      }

      if (gasOn) {
        const spdFactor = Math.max(0.15, 1 - this.vx / this.maxSpeed);
        const acc = this.driveAcc * surfGrip * spdFactor;
        sumFx += tx * acc;
        sumFy += ty * acc;
        // Реалистичное задирание носа при зажатом газе (особенно в крутую горку — нельзя просто жать газ в пол!)
        sumTau += (3.8 + Math.max(0, slopeMid) * 5.2) * surfGrip;
      } else if (brakeOn) {
        if (this.vx > 0.6) {
          // Торможение (клюёт носом вперёд)
          sumFx -= this.vx * 3.8 * surfGrip;
          sumTau -= 3.2;
        } else {
          // Задний ход (чтобы можно было откатиться и взять разгон перед крутой горкой!)
          const revFactor = Math.max(0, 1 - Math.abs(Math.min(0, this.vx)) / 7.5);
          const racc = this.driveAcc * 0.58 * surfGrip * revFactor;
          sumFx -= tx * racc;
          sumFy -= ty * racc;
        }
      } else {
        // Плавное сопротивление качению
        sumFx -= this.vx * 0.38;
      }
      sumFx -= this.vx * dragVisc;
      // Умеренное демпфирование на земле — чувствуются кочки и задирание носа
      this.omega *= Math.pow(0.18, dt);
    } else {
      // В воздухе: педали активно крутят кузов — нужно ловить баланс приземления!
      this.airTime += dt;
      if (gasOn) sumTau += 12.6;       // нос вверх / бекфлип
      if (brakeOn) sumTau -= 12.6;     // нос вниз / фронтфлип
      this.omega *= Math.pow(0.72, dt);
    }

    // Гравитация и интегрирование
    const G = 13.2; // чуть плотнее земной для сочной аркадной динамики
    this.vx += sumFx * dt;
    this.vy += (sumFy - G) * dt;
    // Не даём уехать далеко назад за старт
    if (this.cx < 2.2 && this.vx < 0) { this.vx = 0; this.cx = 2.2; }

    this.cx += this.vx * dt;
    this.cy += this.vy * dt;

    const prevTheta = this.theta;
    this.omega = Math.max(-7.5, Math.min(7.5, this.omega + sumTau * dt));
    this.theta += this.omega * dt;
    if (grounded === 0) this.airRot += (this.theta - prevTheta);

    // Не даём провалиться центром корпуса сквозь землю при перевороте
    const minCenterY = this.surfaceY(this.cx) + 0.28;
    if (this.cy < minCenterY) {
      this.cy = minCenterY;
      if (this.vy < 0) this.vy = -this.vy * 0.15;
      this.vx *= 0.90;
    }

    this.wheelRot += (this.vx / this.wheelR) * dt;
    if (typeof EngineAudio !== 'undefined' && EngineAudio.enabled) {
      if (!hasFuel) {
        if (EngineAudio.nodes) EngineAudio.stop();
      } else {
        if (!EngineAudio.nodes) {
          const cyl = (this.car.power || 80) > 450 ? 8 : ((this.car.weight || 1100) > 2200 ? 6 : 4);
          EngineAudio.start(cyl);
        }
        const loadBoost = grounded > 0 ? (gasOn ? 0.34 : 0) : (gasOn ? 0.55 : 0);
        const rpmFake = 950 + Math.min(1, Math.abs(this.vx) / this.maxSpeed + loadBoost) * 5100;
        EngineAudio.update(rpmFake, gasOn || brakeOn, false);
      }
    }

    // Дистанция, чекпоинты и рекорд
    const curDist = Math.max(0, this.cx - this.startX);
    if (curDist > this.maxDist) this.maxDist = curDist;
    if (this.maxDist >= this.nextCp) {
      this._popup(this.cx, this.cy + 1.5, `🏁 ${this.nextCp} м!`, '#2ee07a');
      this.nextCp += 250;
      if (typeof EngineAudio !== 'undefined') EngineAudio.flipFanfare();
      if (typeof TG !== 'undefined') TG.haptic('impact', 'medium');
    }
    if (!this.passedRecord && this.bestRecordM > 0 && this.maxDist > this.bestRecordM) {
      this.passedRecord = true;
      this._popup(this.cx, this.cy + 1.7, '🏆 НОВЫЙ РЕКОРД!', '#ffd54a');
      if (typeof EngineAudio !== 'undefined') EngineAudio.flipFanfare();
      if (typeof TG !== 'undefined') TG.haptic('notify', 'success');
    }

    // Подбор канистр и монет
    const pickR = this.carLen * 0.58 + 0.55;
    for (let i = 0; i < this.fuels.length; i++) {
      const f = this.fuels[i];
      if (!f.taken && Math.abs(f.x - this.cx) < pickR && Math.abs(f.y - this.cy) < 1.8) {
        f.taken = true;
        this.fuel = 100;
        this.emptyTimer = 0;
        this._popup(f.x, f.y + 0.7, '⛽ ПОЛНЫЙ БАК!', '#2ee07a');
        if (typeof EngineAudio !== 'undefined') EngineAudio.fuelPickup();
        if (typeof TG !== 'undefined') TG.haptic('notify', 'success');
      }
    }
    for (let i = 0; i < this.coins.length; i++) {
      const c = this.coins[i];
      if (!c.taken && Math.abs(c.x - this.cx) < pickR && Math.abs(c.y - this.cy) < 1.65) {
        c.taken = true;
        this.coinsRub += c.val;
        this._popup(c.x, c.y + 0.5, `+${c.val} ₽`, '#ffcf40');
        if (typeof EngineAudio !== 'undefined') EngineAudio.coinPickup();
        if (typeof TG !== 'undefined') TG.haptic('select');
      }
    }

    // Проверка переворота на крышу («Уши!»)
    const roofWorldX = this.cx - sinT * (this.carH * 0.62);
    const roofWorldY = this.cy + cosT * (this.carH * 0.62);
    if (cosT < -0.25 && roofWorldY <= this.surfaceY(roofWorldX) + 0.28) {
      this.roofTimer += dt;
      if (this.roofTimer > 0.32 * this.armor) {
        if (typeof EngineAudio !== 'undefined') EngineAudio.offCrash();
        if (typeof TG !== 'undefined') TG.haptic('notify', 'error');
        this.finishRun('flip');
        return;
      }
    } else {
      this.roofTimer = Math.max(0, this.roofTimer - dt * 2);
    }

    // Проверка окончания бензина (даём докатиться по инерции до канистры!)
    if (this.fuel <= 0 && Math.abs(this.vx) < 0.85) {
      this.emptyTimer += dt;
      if (this.emptyTimer > 1.25) {
        this.finishRun('fuel');
        return;
      }
    } else {
      this.emptyTimer = 0;
    }

    // Обновление частиц и всплывающих текстов
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy -= 9.5 * dt; p.life -= dt;
      if (p.life <= 0) this.particles.splice(i, 1);
    }
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const pp = this.popups[i];
      pp.y += 1.1 * dt; pp.life -= dt;
      if (pp.life <= 0) this.popups.splice(i, 1);
    }
  }

  _emit(x, y, vx, vy, col, life) {
    if (this.particles.length > 90) return;
    this.particles.push({ x, y, vx, vy, col, life, maxLife: life });
  }

  _popup(x, y, txt, col) {
    this.popups.push({ x, y, txt, col, life: 1.15 });
  }

  // ---------- Отрисовка ----------
  loop(now) {
    if (!this.running) return;
    const dtRaw = Math.min(0.05, (now - this.lastT) / 1000);
    this.lastT = now;
    this.acc += dtRaw;
    const FIXED = 1 / 120;
    while (this.acc >= FIXED && this.running) {
      this.step(FIXED);
      this.acc -= FIXED;
    }
    if (this.running) {
      this.render();
      this.raf = requestAnimationFrame(this.loop);
    }
  }

  render() {
    const ctx = this.ctx, W = this.W, H = this.H;
    // Масштаб: чтобы было видно холмы далеко впереди!
    const S = Math.max(22, Math.min(34, W / 14.5));
    const camX = this.cx + 2.8;
    const camY = this.cy + 0.55;
    const sx = (wx) => W * 0.30 + (wx - camX) * S;
    const sy = (wy) => H * 0.58 - (wy - camY) * S;

    // 1) Небо и далёкие горы по биому + времени суток
    const pal = this._palette();
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, pal.skyTop);
    sky.addColorStop(0.65, pal.skyBot);
    sky.addColorStop(1, pal.earthDeep);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Параллакс-горы/лес вдалеке
    ctx.fillStyle = pal.farHills;
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let px = 0; px <= W + 24; px += 24) {
      const wx = px / S + camX * 0.22;
      const hy = H * 0.46 - (Math.sin(wx * 0.22) * 26 + Math.cos(wx * 0.09) * 34);
      ctx.lineTo(px, hy);
    }
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();

    const xMin = camX - (W * 0.4) / S - 3;
    const xMax = camX + (W * 0.8) / S + 4;

    // 2) Деревья и кусты на заднем плане вдоль рельефа
    for (let i = 0; i < this.trees.length; i++) {
      const tr = this.trees[i];
      if (tr.x < xMin - 3 || tr.x > xMax + 3) continue;
      const tx = sx(tr.x), ty = sy(this.baseGroundY(tr.x));
      const ts = S * tr.scale;
      if (tr.kind === 'pine') {
        ctx.fillStyle = '#4a321f';
        ctx.fillRect(tx - ts * 0.08, ty - ts * 0.5, ts * 0.16, ts * 0.55);
        ctx.fillStyle = pal.tree;
        for (let l = 0; l < 3; l++) {
          const w = ts * (0.75 - l * 0.16), yB = ty - ts * (0.35 + l * 0.45);
          ctx.beginPath();
          ctx.moveTo(tx - w, yB); ctx.lineTo(tx, yB - ts * 0.65); ctx.lineTo(tx + w, yB);
          ctx.closePath(); ctx.fill();
        }
      } else if (tr.kind === 'birch') {
        ctx.fillStyle = '#e8ecf2';
        ctx.fillRect(tx - ts * 0.06, ty - ts * 1.35, ts * 0.12, ts * 1.4);
        ctx.fillStyle = '#222';
        ctx.fillRect(tx - ts * 0.06, ty - ts * 0.5, ts * 0.08, ts * 0.06);
        ctx.fillRect(tx, ty - ts * 0.9, ts * 0.06, ts * 0.05);
        ctx.fillStyle = pal.birchLeaf;
        ctx.beginPath(); ctx.arc(tx, ty - ts * 1.4, ts * 0.52, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = pal.tree;
        ctx.beginPath(); ctx.arc(tx, ty - ts * 0.15, ts * 0.36, 0, Math.PI * 2); ctx.fill();
      }
    }

    // 3) Основной массив земли
    ctx.fillStyle = pal.earth;
    ctx.beginPath();
    const startI = Math.max(0, Math.floor(xMin / this.STEP));
    const endI = Math.min(this.heights.length - 1, Math.ceil(xMax / this.STEP));
    ctx.moveTo(sx(startI * this.STEP), H + 40);
    for (let i = startI; i <= endI; i++) {
      ctx.lineTo(sx(i * this.STEP), sy(this.heights[i]));
    }
    ctx.lineTo(sx(endI * this.STEP), H + 40);
    ctx.closePath();
    ctx.fill();

    // 4) Грязевые ямы и лужи воды ПОВЕРХ земли (чтобы их было отлично видно!)
    const isBareDirtAt = (wx) => {
      for (let k = 0; k < this.zones.length; k++) {
        const z = this.zones[k];
        if ((z.type === 'mud' || z.type === 'puddle' || z.type === 'bridge' || z.type === 'log_crossing') && wx >= z.x1 - 0.7 && wx <= z.x2 + 0.7) {
          return true;
        }
      }
      return false;
    };

    for (let i = 0; i < this.zones.length; i++) {
      const z = this.zones[i];
      if (z.x2 < xMin || z.x1 > xMax) continue;
      if (z.type === 'mud') {
        // Жирная тёмно-коричневая жижа в низине + комья грязи по краям и мокрый блеск
        const yTop = sy(z.ySurf);
        const mg = ctx.createLinearGradient(0, yTop - 6, 0, yTop + S * 1.1);
        mg.addColorStop(0, '#6e3f19');
        mg.addColorStop(0.35, '#4a270d');
        mg.addColorStop(1, '#291405');
        ctx.fillStyle = mg;
        ctx.beginPath();
        let started = false;
        const pts = [];
        for (let wx = z.x1 - 0.4; wx <= z.x2 + 0.4; wx += this.STEP * 0.5) {
          const gy = this.baseGroundY(wx);
          const surf = Math.max(gy + 0.04, z.ySurf + Math.sin(wx * 2.3 + this.time * 2.2) * 0.025);
          pts.push([wx, gy, surf]);
          if (!started) { ctx.moveTo(sx(wx), sy(surf)); started = true; }
          else ctx.lineTo(sx(wx), sy(surf));
        }
        for (let k = pts.length - 1; k >= 0; k--) {
          ctx.lineTo(sx(pts[k][0]), sy(pts[k][1] - 0.24));
        }
        ctx.closePath();
        ctx.fill();

        // Размешанная грязная кромка дна и берегов (вместо травы!)
        ctx.strokeStyle = '#3b1f0a';
        ctx.lineWidth = Math.max(5, S * 0.26);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let k = 0; k < pts.length; k++) {
          const px = sx(pts[k][0]), py = sy(pts[k][1]);
          if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();

        // Глянцевая мокрая плёнка и комки грязи на поверхности лужи
        ctx.strokeStyle = 'rgba(186, 124, 72, 0.65)';
        ctx.lineWidth = Math.max(2.5, S * 0.10);
        ctx.beginPath();
        ctx.moveTo(sx(z.x1 + 0.6), sy(z.ySurf));
        ctx.lineTo(sx(z.x2 - 0.6), sy(z.ySurf));
        ctx.stroke();

        ctx.fillStyle = '#593112';
        for (let wx = z.x1 + 0.3; wx <= z.x2 - 0.2; wx += 1.35) {
          const bub = Math.sin(this.time * 3.2 + wx * 2.7) * 0.03;
          const by = Math.max(this.baseGroundY(wx), z.ySurf) + bub;
          ctx.beginPath();
          ctx.ellipse(sx(wx), sy(by), S * 0.24, S * 0.09, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (z.type === 'puddle') {
        // Грязное мокрое дно без травы + прозрачная голубая вода сверху
        ctx.strokeStyle = '#4a321c';
        ctx.lineWidth = Math.max(5, S * 0.24);
        ctx.beginPath();
        let st0 = false;
        for (let wx = z.x1 - 0.5; wx <= z.x2 + 0.5; wx += this.STEP * 0.5) {
          const px = sx(wx), py = sy(this.baseGroundY(wx));
          if (!st0) { ctx.moveTo(px, py); st0 = true; } else ctx.lineTo(px, py);
        }
        ctx.stroke();

        ctx.fillStyle = 'rgba(38, 166, 245, 0.72)';
        ctx.beginPath();
        ctx.moveTo(sx(z.x1), sy(z.ySurf));
        ctx.lineTo(sx(z.x2), sy(z.ySurf));
        for (let wx = z.x2; wx >= z.x1; wx -= this.STEP * 0.5) {
          ctx.lineTo(sx(wx), sy(Math.min(z.ySurf, this.baseGroundY(wx)) - 0.14));
        }
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = 'rgba(205, 243, 255, 0.78)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(sx(z.x1 + 0.5), sy(z.ySurf));
        ctx.lineTo(sx(z.x2 - 0.5), sy(z.ySurf));
        ctx.stroke();
      }
    }

    // 4.5) Полоска травы / снега ТОЛЬКО там, где НЕТ грязи, воды и мостиков!
    ctx.strokeStyle = pal.grass;
    ctx.lineWidth = Math.max(4, S * 0.22);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    let penDown = false;
    for (let i = startI; i <= endI; i++) {
      const wx = i * this.STEP;
      if (isBareDirtAt(wx)) {
        penDown = false;
        continue;
      }
      const px = sx(wx), py = sy(this.heights[i]);
      if (!penDown) { ctx.moveTo(px, py); penDown = true; }
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 5) Деревянные мостики, брёвна и валуны
    for (let i = 0; i < this.zones.length; i++) {
      const z = this.zones[i];
      if (z.type !== 'bridge' || z.x2 < xMin || z.x1 > xMax) continue;
      // Опоры моста
      ctx.fillStyle = '#4e3019';
      for (const px of [z.x1 + 0.5, (z.x1 + z.x2) * 0.5, z.x2 - 0.5]) {
        const bx = sx(px), by = sy(this.baseGroundY(px));
        ctx.fillRect(bx - S * 0.10, by, S * 0.20, S * 1.8);
      }
      // Доски настила
      ctx.fillStyle = '#8b5a2b';
      ctx.strokeStyle = '#3b2310'; ctx.lineWidth = 1.3;
      for (let wx = z.x1; wx <= z.x2; wx += 0.65) {
        const bx = sx(wx), by = sy(this.baseGroundY(wx));
        ctx.fillRect(bx - S * 0.26, by - S * 0.12, S * 0.52, S * 0.16);
        ctx.strokeRect(bx - S * 0.26, by - S * 0.12, S * 0.52, S * 0.16);
      }
    }
    // Подложка бревенчатой переправы (грязная колея + продольные лаги под брёвнами)
    for (let i = 0; i < this.zones.length; i++) {
      const z = this.zones[i];
      if (z.type !== 'log_crossing' || z.x2 < xMin || z.x1 > xMax) continue;
      ctx.strokeStyle = '#361f0e';
      ctx.lineWidth = Math.max(6, S * 0.30);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let wx = z.x1; wx <= z.x2; wx += 0.5) {
        const px = sx(wx), py = sy(this.baseGroundY(wx) - 0.04);
        if (wx === z.x1) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
      // продольные лаги-опоры под настилом брёвен
      ctx.strokeStyle = '#4c2c14';
      ctx.lineWidth = Math.max(4, S * 0.14);
      ctx.beginPath();
      ctx.moveTo(sx(z.x1 + 0.1), sy(this.baseGroundY(z.x1 + 0.1) + 0.05));
      ctx.lineTo(sx(z.x2 - 0.1), sy(this.baseGroundY(z.x2 - 0.1) + 0.05));
      ctx.stroke();
    }
    for (let i = 0; i < this.logs.length; i++) {
      const lg = this.logs[i];
      if (lg.x < xMin - 1 || lg.x > xMax + 1) continue;
      const lx = sx(lg.x), ly = sy(this.baseGroundY(lg.x) + lg.r * 0.58), lr = lg.r * S;
      // тень под бревном
      ctx.fillStyle = 'rgba(0,0,0,0.38)';
      ctx.beginPath(); ctx.ellipse(lx, ly + lr * 0.78, lr * 1.05, lr * 0.36, 0, 0, Math.PI * 2); ctx.fill();
      // кора бревна
      const bg = ctx.createRadialGradient(lx - lr * 0.25, ly - lr * 0.25, lr * 0.1, lx, ly, lr);
      bg.addColorStop(0, '#8c552b'); bg.addColorStop(0.75, '#593317'); bg.addColorStop(1, '#311a0a');
      ctx.fillStyle = bg;
      ctx.beginPath(); ctx.arc(lx, ly, lr, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#241207'; ctx.lineWidth = 1.6; ctx.stroke();
      // светлый торец древесины + годовые кольца + трещинка
      ctx.fillStyle = '#cf9e68';
      ctx.beginPath(); ctx.arc(lx, ly, lr * 0.72, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(105,60,26,0.65)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(lx, ly, lr * 0.48, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(lx, ly, lr * 0.24, 0, Math.PI * 2); ctx.stroke();
      const ang = ((lg.seed || i * 37) % 360) * Math.PI / 180;
      ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + Math.cos(ang) * lr * 0.65, ly + Math.sin(ang) * lr * 0.65); ctx.stroke();
      // блик сверху на коре
      ctx.strokeStyle = 'rgba(255,225,180,0.28)'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(lx, ly, lr * 0.9, -Math.PI * 0.85, -Math.PI * 0.2); ctx.stroke();
    }
    for (let i = 0; i < this.rocks.length; i++) {
      const rk = this.rocks[i];
      if (rk.x < xMin - 1 || rk.x > xMax + 1) continue;
      const rx = sx(rk.x), ry = sy(this.baseGroundY(rk.x));
      ctx.fillStyle = '#6c7582';
      ctx.beginPath();
      ctx.ellipse(rx, ry - rk.h * S * 0.35, rk.r * S, rk.h * S, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#2b3038'; ctx.lineWidth = 1.5; ctx.stroke();
    }

    // 6) Указатели чекпоинтов (каждые 250м) и Флажок личного рекорда
    const firstSign = Math.max(250, Math.floor((xMin - this.startX) / 250) * 250);
    for (let m = firstSign; m <= xMax - this.startX + 10; m += 250) {
      if (m <= 0) continue;
      const wx = this.startX + m;
      const px = sx(wx), py = sy(this.baseGroundY(wx));
      ctx.fillStyle = '#5c3a1d'; ctx.fillRect(px - 2, py - S * 1.35, 4, S * 1.35);
      ctx.fillStyle = '#1e293b'; ctx.strokeStyle = '#ffd54a'; ctx.lineWidth = 1.5;
      ctx.fillRect(px - 24, py - S * 1.55, 48, 20);
      ctx.strokeRect(px - 24, py - S * 1.55, 48, 20);
      ctx.fillStyle = '#ffd54a'; ctx.font = '900 11px Arial'; ctx.textAlign = 'center';
      ctx.fillText(`${m} м`, px, py - S * 1.55 + 14);
    }
    if (this.bestRecordM > 0) {
      const rx = this.startX + this.bestRecordM;
      if (rx >= xMin - 2 && rx <= xMax + 2) {
        const px = sx(rx), py = sy(this.baseGroundY(rx));
        ctx.fillStyle = '#e2e8f0'; ctx.fillRect(px - 1.5, py - S * 1.75, 3, S * 1.75);
        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.moveTo(px + 1.5, py - S * 1.75);
        ctx.lineTo(px + 32, py - S * 1.52);
        ctx.lineTo(px + 1.5, py - S * 1.30);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#ffd54a'; ctx.font = '900 11px Arial'; ctx.textAlign = 'center';
        ctx.fillText(`🚩 РЕКОРД ${this.bestRecordM}м`, px + 8, py - S * 1.85);
      }
    }

    // 7) Монеты и Канистры бензина
    const bob = Math.sin(this.time * 4.5) * 4;
    for (let i = 0; i < this.coins.length; i++) {
      const c = this.coins[i];
      if (c.taken || c.x < xMin - 1 || c.x > xMax + 1) continue;
      const px = sx(c.x), py = sy(c.y) + bob * 0.6;
      const cr = Math.max(8, S * 0.30);
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath(); ctx.arc(px, py, cr, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#92400e'; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = '#78350f'; ctx.font = `900 ${Math.round(cr * 1.1)}px Arial`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('₽', px, py + 0.5);
    }
    for (let i = 0; i < this.fuels.length; i++) {
      const f = this.fuels[i];
      if (f.taken || f.x < xMin - 2 || f.x > xMax + 2) continue;
      const px = sx(f.x), py = sy(f.y) + bob;
      const w = Math.max(18, S * 0.68), h = Math.max(22, S * 0.82);
      ctx.save();
      ctx.shadowColor = '#ef4444'; ctx.shadowBlur = 12;
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(px - w * 0.5, py - h * 0.5, w, h);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.8;
      ctx.strokeRect(px - w * 0.5, py - h * 0.5, w, h);
      ctx.fillStyle = '#fde047';
      ctx.font = `900 ${Math.round(w * 0.58)}px Arial`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('⛽', px, py + 1);
      ctx.restore();
    }

    // 8) Свет фар (обрезан строго по рельефу земли — НЕ светит сквозь холмы и почву!)
    const offLights = this.tod === 'night' ? 1.0 : (this.tod === 'sunset' ? 0.65 : 0);
    const localGroundY = (0.34 + this.wheelR) * S;
    const localBackX = -this.carLen * 0.5 * S;
    if (offLights > 0.05 && this.sp.headlight) {
      const t = this.car.tuning || {};
      const suspY = CarArt.suspOffset ? CarArt.suspOffset(this.car.code, t, this.time) : 0;
      const hlRgb = CarArt.headlightRgb ? CarArt.headlightRgb(t.headlights) : '255,244,200';
      ctx.save();
      // Клиппинг: только область неба/воздуха НАД поверхностью земли!
      ctx.beginPath();
      ctx.moveTo(sx(startI * this.STEP) - 40, -60);
      ctx.lineTo(sx(endI * this.STEP) + 40, -60);
      for (let i = endI; i >= startI; i--) {
        ctx.lineTo(sx(i * this.STEP), sy(this.heights[i]) + 2);
      }
      ctx.closePath();
      ctx.clip();

      ctx.translate(sx(this.cx), sy(this.cy));
      ctx.rotate(-this.theta);
      ctx.translate(localBackX, localGroundY);
      const hx = this.sp.headlight[0] * S, hy = -(this.sp.headlight[1] + suspY) * S;
      const pitchDeg = (Number(this.sp.beamPitch) || 0) + (Number(t.hl_pitch) || 0);
      const spreadK = Math.max(0.5, (Number(this.sp.beamSpread) || 1.0) * (Number(t.hl_spread) || 1.0));
      const downK = this.sp.beamDown != null ? Number(this.sp.beamDown) : 0.55;
      const beamLen = (6.8 + offLights * 3.2) * S;
      const spread = (1.1 + offLights * 0.4) * spreadK * S;
      ctx.globalCompositeOperation = 'lighter';
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate(-pitchDeg * Math.PI / 180);
      const bg = ctx.createLinearGradient(0, 0, beamLen, 0);
      bg.addColorStop(0, `rgba(${hlRgb}, ${0.58 * offLights})`);
      bg.addColorStop(0.45, `rgba(${hlRgb}, ${0.24 * offLights})`);
      bg.addColorStop(1, `rgba(${hlRgb}, 0)`);
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.moveTo(0, -S * 0.06);
      ctx.lineTo(beamLen, -spread * 0.42);
      ctx.lineTo(beamLen, spread * 0.65);
      ctx.lineTo(0, S * 0.08);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      const effDown = Math.max(0, downK * (0.55 + 0.55 * spreadK));
      if (effDown > 0.05) {
        const nearLen = (2.8 + spreadK * 1.7) * S;
        const dg = ctx.createRadialGradient(hx + nearLen * 0.28, S * 0.05, S * 0.08, hx + nearLen * 0.35, S * 0.08, nearLen * 0.8);
        dg.addColorStop(0, `rgba(${hlRgb}, ${Math.min(0.42, 0.24 * offLights * effDown)})`);
        dg.addColorStop(1, `rgba(${hlRgb}, 0)`);
        ctx.fillStyle = dg;
        ctx.beginPath();
        ctx.moveTo(hx - S * 0.06, hy + S * 0.04);
        ctx.lineTo(hx + nearLen, hy + spread * 0.45);
        ctx.lineTo(hx + nearLen * 0.85, S * 0.25);
        ctx.lineTo(hx - S * 0.14, S * 0.20);
        ctx.closePath();
        ctx.fill();
      }
      // Дополнительный верхний LED-луч от Балки света на крыше (со своей регулировкой lb_pitch / lb_spread)
      const lbKey = t.lightbar === 'rack' ? 'lightbar_rack' : (t.lightbar === 'led' ? 'lightbar_led' : null);
      if (lbKey && CarArt.lightbarBeamOrigin) {
        const orig = CarArt.lightbarBeamOrigin(this.sp, lbKey);
        if (orig) {
          const lx = orig.x * S, ly = -(orig.y + suspY) * S;
          const isRack = t.lightbar === 'rack';
          const lbSpreadK = Math.max(0.55, Number(t.lb_spread) || 1.0);
          const lbLen = ((isRack ? 9.2 : 7.2) + offLights * 3.6) * S;
          const lbSp = ((isRack ? 1.55 : 1.12) + offLights * 0.45) * lbSpreadK * S;
          const lbPitch = orig.angDeg + (Number(t.lb_pitch) || 0) - 7;
          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(-lbPitch * Math.PI / 180);
          const lg = ctx.createLinearGradient(0, 0, lbLen, 0);
          lg.addColorStop(0, `rgba(225,246,255, ${0.62 * offLights})`);
          lg.addColorStop(0.45, `rgba(215,242,255, ${0.26 * offLights})`);
          lg.addColorStop(1, 'rgba(215,242,255, 0)');
          ctx.fillStyle = lg;
          ctx.beginPath();
          ctx.moveTo(0, -S * 0.05);
          ctx.lineTo(lbLen, -lbSp * 0.36);
          ctx.lineTo(lbLen, lbSp * 0.72);
          ctx.lineTo(0, S * 0.07);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.restore();
    }

    // 8.5) Машина игрока (с вращением кузова theta и ходом подвески колёс!)
    ctx.save();
    ctx.translate(sx(this.cx), sy(this.cy));
    ctx.rotate(-this.theta);
    CarArt.draw(ctx, this.car.code, localBackX, localGroundY, S, {
      rot: this.wheelRot,
      tuning: this.car.tuning || {},
      lights: offLights,
      noBeam: true,
      shadow: false,
      time: this.time,
      wheelOff: this.wDeflect,
    });
    if (this.plate) {
      ctx.fillStyle = 'rgba(248,250,252,0.92)';
      ctx.strokeStyle = '#111'; ctx.lineWidth = 1.4;
      const pw = 66, ph = 15, py = -this.carH * S - 12;
      ctx.fillRect(-pw / 2, py, pw, ph);
      ctx.strokeRect(-pw / 2, py, pw, ph);
      ctx.fillStyle = '#111'; ctx.font = '900 10px Arial';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(this.plate, 0, py + ph / 2 + 0.5);
    }
    ctx.restore();

    // 9) Частицы (грязь, брызги, искры днища) и всплывающие бонусы
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.col;
      ctx.beginPath(); ctx.arc(sx(p.x), sy(p.y), 3.2, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (let i = 0; i < this.popups.length; i++) {
      const pp = this.popups[i];
      ctx.save();
      ctx.globalAlpha = Math.min(1, pp.life * 1.4);
      ctx.font = '900 15px Arial';
      ctx.textAlign = 'center';
      ctx.strokeStyle = '#000'; ctx.lineWidth = 3.5;
      ctx.strokeText(pp.txt, sx(pp.x), sy(pp.y));
      ctx.fillStyle = pp.col;
      ctx.fillText(pp.txt, sx(pp.x), sy(pp.y));
      ctx.restore();
    }

    // 9.5) Режим «Ночной рейд»: кромешная темнота за пределами света фар, балки и еле заметного контура машины
    if (this.isNight) {
      this._drawNightDarkness(ctx, W, H, sx, sy, S, startI, endI, localBackX, localGroundY);
    }

    // 10) HUD сверху: Дистанция, Бензин ⛽, Собранные ₽, Скорость + индикатор следующей канистры
    this._drawHud(ctx, W);
  }

  _drawNightDarkness(ctx, W, H, sx, sy, S, startI, endI, localBackX, localGroundY) {
    const scale = 0.5;
    const dw = Math.max(160, Math.round(W * scale));
    const dh = Math.max(120, Math.round(H * scale));
    if (!this._darkCv) {
      this._darkCv = document.createElement('canvas');
      this._darkCtx = this._darkCv.getContext('2d');
    }
    if (this._darkCv.width !== dw || this._darkCv.height !== dh) {
      this._darkCv.width = dw;
      this._darkCv.height = dh;
    }
    const dctx = this._darkCtx;
    const t = this.car.tuning || {};
    const suspY = CarArt.suspOffset ? CarArt.suspOffset(this.car.code, t, this.time) : 0;

    dctx.save();
    dctx.setTransform(scale, 0, 0, scale, 0, 0);
    // Глухая ночная темнота (100% непрозрачная) — рельеф вне света фар и балки вообще не видно!
    dctx.globalCompositeOperation = 'source-over';
    dctx.clearRect(0, 0, W, H);
    dctx.fillStyle = '#010206';
    dctx.fillRect(0, 0, W, H);

    // Вырезаем зоны света из темноты
    dctx.globalCompositeOperation = 'destination-out';

    const carScrX = sx(this.cx), carScrY = sy(this.cy);

    // 1) Еле заметный тёмный силуэт самой машины (не чёрное пятно, но темновато; не высвечивает рельеф вокруг)
    const selfRx = Math.max(this.carLen * 0.56, 1.8) * S;
    const selfRy = Math.max(this.carH * 0.62, 1.1) * S;
    const carMidY = carScrY - this.carH * 0.14 * S;
    dctx.save();
    dctx.translate(carScrX, carMidY);
    dctx.rotate(-this.theta);
    dctx.scale(1, selfRy / selfRx);
    const sg = dctx.createRadialGradient(0, 0, selfRx * 0.12, 0, 0, selfRx);
    sg.addColorStop(0, 'rgba(0,0,0,0.34)');
    sg.addColorStop(0.62, 'rgba(0,0,0,0.18)');
    sg.addColorStop(1, 'rgba(0,0,0,0)');
    dctx.fillStyle = sg;
    dctx.beginPath(); dctx.arc(0, 0, selfRx, 0, Math.PI * 2); dctx.fill();
    dctx.restore();

    // Подсветка под днищем от неона (если установлен)
    if (t.neon && t.neon !== 'none') {
      const nr = this.carLen * 0.65 * S;
      const ng = dctx.createRadialGradient(carScrX, carScrY + this.wheelR * 0.9 * S, 4, carScrX, carScrY + this.wheelR * 0.9 * S, nr);
      ng.addColorStop(0, 'rgba(0,0,0,0.52)');
      ng.addColorStop(1, 'rgba(0,0,0,0)');
      dctx.fillStyle = ng;
      dctx.beginPath(); dctx.ellipse(carScrX, carScrY + this.wheelR * 0.9 * S, nr, nr * 0.45, -this.theta, 0, Math.PI * 2); dctx.fill();
    }

    // Вспышки от мигалки (если установлена) чуть освещают вокруг крыши
    if ((t.siren && t.siren !== 'none') || t.admin_roof === 'vip_siren') {
      const pulse = 0.28 + 0.22 * Math.abs(Math.sin(this.time * 12));
      const mr = 2.6 * S;
      const mg = dctx.createRadialGradient(carScrX, carScrY - this.carH * 0.55 * S, 4, carScrX, carScrY - this.carH * 0.55 * S, mr);
      mg.addColorStop(0, `rgba(0,0,0,${pulse})`);
      mg.addColorStop(1, 'rgba(0,0,0,0)');
      dctx.fillStyle = mg;
      dctx.beginPath(); dctx.arc(carScrX, carScrY - this.carH * 0.55 * S, mr, 0, Math.PI * 2); dctx.fill();
    }

    // 2) Конусы света фар и балки (обрезаны с небольшим захватом поверхности грунта 0.55м, чтобы видеть рельеф и брёвна)
    dctx.save();
    dctx.beginPath();
    dctx.moveTo(sx(startI * this.STEP) - 60, -80);
    dctx.lineTo(sx(endI * this.STEP) + 60, -80);
    for (let i = endI; i >= startI; i--) {
      dctx.lineTo(sx(i * this.STEP), sy(this.heights[i] - 0.55));
    }
    dctx.closePath();
    dctx.clip();

    dctx.translate(carScrX, carScrY);
    dctx.rotate(-this.theta);
    dctx.translate(localBackX, localGroundY);

    // 2a) Основные фары (учитывают hl_pitch, hl_spread и нижнюю засветку beamDown)
    if (this.sp.headlight) {
      const hx = this.sp.headlight[0] * S, hy = -(this.sp.headlight[1] + suspY) * S;
      const pitchDeg = (Number(this.sp.beamPitch) || 0) + (Number(t.hl_pitch) || 0);
      const spreadK = Math.max(0.5, (Number(this.sp.beamSpread) || 1.0) * (Number(t.hl_spread) || 1.0));
      const downK = this.sp.beamDown != null ? Number(this.sp.beamDown) : 0.55;
      const beamLen = 10.6 * S;
      const spread = 1.65 * spreadK * S;

      // Яркое пятно у самой фары
      const fg = dctx.createRadialGradient(hx, hy, 2, hx, hy, 1.35 * S);
      fg.addColorStop(0, 'rgba(0,0,0,0.92)');
      fg.addColorStop(1, 'rgba(0,0,0,0)');
      dctx.fillStyle = fg;
      dctx.beginPath(); dctx.arc(hx, hy, 1.35 * S, 0, Math.PI * 2); dctx.fill();

      // Основной дальний конус
      dctx.save();
      dctx.translate(hx, hy);
      dctx.rotate(-pitchDeg * Math.PI / 180);
      const bg = dctx.createLinearGradient(0, 0, beamLen, 0);
      bg.addColorStop(0, 'rgba(0,0,0,0.98)');
      bg.addColorStop(0.55, 'rgba(0,0,0,0.82)');
      bg.addColorStop(0.85, 'rgba(0,0,0,0.34)');
      bg.addColorStop(1, 'rgba(0,0,0,0)');
      dctx.fillStyle = bg;
      dctx.beginPath();
      dctx.moveTo(-S * 0.12, -S * 0.12);
      dctx.lineTo(beamLen, -spread * 0.46);
      dctx.lineTo(beamLen, spread * 0.72);
      dctx.lineTo(-S * 0.12, S * 0.14);
      dctx.closePath();
      dctx.fill();
      dctx.restore();

      // Нижняя засветка дороги прямо перед передними колёсами
      const effDown = Math.max(0, downK * (0.55 + 0.55 * spreadK));
      if (effDown > 0.05) {
        const nearLen = (3.4 + spreadK * 1.9) * S;
        const dg = dctx.createRadialGradient(hx + nearLen * 0.32, S * 0.05, S * 0.1, hx + nearLen * 0.35, S * 0.08, nearLen * 0.85);
        dg.addColorStop(0, `rgba(0,0,0,${Math.min(0.94, 0.72 * effDown)})`);
        dg.addColorStop(0.65, `rgba(0,0,0,${Math.min(0.60, 0.36 * effDown)})`);
        dg.addColorStop(1, 'rgba(0,0,0,0)');
        dctx.fillStyle = dg;
        dctx.beginPath();
        dctx.moveTo(hx - S * 0.2, hy);
        dctx.lineTo(hx + nearLen, hy + spread * 0.50);
        dctx.lineTo(hx + nearLen * 0.9, S * 0.65);
        dctx.lineTo(hx - S * 0.35, S * 0.55);
        dctx.closePath();
        dctx.fill();
      }
    }

    // 2b) Дополнительная балка света / экспедиционная люстра (своя регулировка lb_pitch / lb_spread!)
    const lbKey = t.lightbar === 'rack' ? 'lightbar_rack' : (t.lightbar === 'led' ? 'lightbar_led' : null);
    if (lbKey && CarArt.lightbarBeamOrigin) {
      const orig = CarArt.lightbarBeamOrigin(this.sp, lbKey);
      if (orig) {
        const lx = orig.x * S, ly = -(orig.y + suspY) * S;
        const isRack = t.lightbar === 'rack';
        const lbSpreadK = Math.max(0.55, Number(t.lb_spread) || 1.0);
        const lbLen = (isRack ? 15.2 : 11.8) * S;
        const lbSp = (isRack ? 2.25 : 1.65) * lbSpreadK * S;
        const lbPitch = orig.angDeg + (Number(t.lb_pitch) || 0) - 7;

        dctx.save();
        dctx.translate(lx, ly);
        dctx.rotate(-lbPitch * Math.PI / 180);
        const lg = dctx.createLinearGradient(0, 0, lbLen, 0);
        lg.addColorStop(0, 'rgba(0,0,0,1.0)');
        lg.addColorStop(0.60, 'rgba(0,0,0,0.88)');
        lg.addColorStop(0.88, 'rgba(0,0,0,0.42)');
        lg.addColorStop(1, 'rgba(0,0,0,0)');
        dctx.fillStyle = lg;
        dctx.beginPath();
        dctx.moveTo(-S * 0.10, -S * 0.12);
        dctx.lineTo(lbLen, -lbSp * 0.42);
        dctx.lineTo(lbLen, lbSp * 0.78);
        dctx.lineTo(-S * 0.10, S * 0.14);
        dctx.closePath();
        dctx.fill();
        dctx.restore();
      }
    }

    // 2c) Задний габарит
    if (this.sp.taillight) {
      const tx = this.sp.taillight[0] * S, ty = -(this.sp.taillight[1] + suspY) * S;
      const tg = dctx.createRadialGradient(tx, ty, 2, tx, ty, 1.0 * S);
      tg.addColorStop(0, 'rgba(0,0,0,0.52)');
      tg.addColorStop(1, 'rgba(0,0,0,0)');
      dctx.fillStyle = tg;
      dctx.beginPath(); dctx.arc(tx, ty, 1.0 * S, 0, Math.PI * 2); dctx.fill();
    }

    dctx.restore();
    dctx.restore();

    // Накладываем маску ночной тьмы поверх всего игрового мира
    ctx.save();
    ctx.drawImage(this._darkCv, 0, 0, W, H);
    ctx.restore();
  }

  _drawHud(ctx, W) {
    const padTop = 10;
    // Верхняя стеклянная плашка
    ctx.fillStyle = 'rgba(12, 15, 28, 0.76)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    const bx = 10, bw = W - 20, bh = 58;
    ctx.beginPath(); ctx.roundRect(bx, padTop, bw, bh, 14); ctx.fill(); ctx.stroke();

    // Дистанция
    const distInt = Math.floor(this.maxDist);
    ctx.fillStyle = '#fff'; ctx.font = '900 20px Arial'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(`🏔️ ${distInt} м`, bx + 12, padTop + 8);
    ctx.fillStyle = '#94a3b8'; ctx.font = '700 11px Arial';
    const kmh = Math.round(Math.abs(this.vx) * 3.6);
    ctx.fillText(`${kmh} км/ч` + (this.bestRecordM > 0 ? ` · рек. ${this.bestRecordM} м` : ''), bx + 14, padTop + 34);

    // Полоска бензина по центру-справа
    const fw = Math.min(148, bw * 0.40);
    const fx = bx + bw - fw - 12, fy = padTop + 11;
    const lowFuel = this.fuel < 25;
    const fCol = this.fuel > 50 ? '#22c55e' : (this.fuel > 25 ? '#f59e0b' : '#ef4444');
    ctx.fillStyle = lowFuel && Math.floor(this.time * 6) % 2 === 0 ? '#ff4d4d' : '#e2e8f0';
    ctx.font = '900 11px Arial'; ctx.textAlign = 'left';
    // Дистанция до ближайшей канистры впереди
    const nextF = this.fuels.find((f) => !f.taken && f.x > this.cx - 2);
    const toFuel = nextF ? Math.max(0, Math.round(nextF.x - this.cx)) : 0;
    ctx.fillText(`⛽ ${Math.ceil(this.fuel)}%` + (nextF ? ` (до ⛽ ${toFuel}м)` : ''), fx, fy - 2);

    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath(); ctx.roundRect(fx, fy + 13, fw, 10, 5); ctx.fill();
    ctx.fillStyle = fCol;
    ctx.beginPath(); ctx.roundRect(fx, fy + 13, Math.max(0, (fw * this.fuel) / 100), 10, 5); ctx.fill();

    // Монеты + сальто (или плашка тренировки без энергии)
    ctx.fillStyle = this.withReward ? '#fbbf24' : '#94a3b8'; ctx.font = '800 12px Arial'; ctx.textAlign = 'right';
    ctx.fillText(
      this.withReward
        ? (`💰 +${Math.round(this.coinsRub)} ₽` + (this.flips > 0 ? ` · 🔥×${this.flips}` : ''))
        : '🆓 Без энергии (без ₽)',
      bx + bw - 12, fy + 27,
    );

    // Бейдж ночного рейда (+20% к награде) — в правой части под HUD
    if (this.isNight) {
      ctx.fillStyle = 'rgba(30, 27, 75, 0.88)';
      ctx.strokeStyle = 'rgba(167, 139, 250, 0.65)';
      ctx.lineWidth = 1;
      const nw = 176, nx = bx + bw - nw - 2, ny = padTop + bh + 6;
      ctx.beginPath(); ctx.roundRect(nx, ny, nw, 22, 8); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fde68a'; ctx.font = '800 11px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('🌙 НОЧНОЙ РЕЙД · +20% ₽', nx + nw * 0.5, ny + 11.5);
    }

    // Тревога «МАЛО БЕНЗИНА!»
    if (lowFuel && this.fuel > 0 && Math.floor(this.time * 5) % 2 === 0) {
      const warnY = padTop + bh + (this.isNight ? 34 : 8);
      ctx.fillStyle = 'rgba(220, 38, 38, 0.88)';
      ctx.beginPath(); ctx.roundRect(W / 2 - 84, warnY, 168, 24, 8); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = '900 12px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(`⚠️ МАЛО БЕНЗИНА! ⛽ ${toFuel} м`, W / 2, warnY + 12);
    }
  }

  _palette() {
    if (this.biome === 'winter') {
      return this.tod === 'night'
        ? { skyTop: '#081024', skyBot: '#182b49', farHills: '#1c3150', earth: '#475569', earthDeep: '#1e293b', grass: '#f1f5f9', tree: '#1e3a3a', birchLeaf: '#cbd5e1' }
        : { skyTop: '#38bdf8', skyBot: '#e0f2fe', farHills: '#94a3b8', earth: '#64748b', earthDeep: '#334155', grass: '#ffffff', tree: '#1e4d3b', birchLeaf: '#e2e8f0' };
    }
    if (this.biome === 'mud_village') {
      return this.tod === 'night'
        ? { skyTop: '#120d1d', skyBot: '#2d1f3d', farHills: '#231c2e', earth: '#3f2718', earthDeep: '#1f120a', grass: '#7c5826', tree: '#3b2f1e', birchLeaf: '#9a6b24' }
        : { skyTop: '#c26d38', skyBot: '#f3c68f', farHills: '#7c5c43', earth: '#4e301b', earthDeep: '#28170c', grass: '#9c7a2e', tree: '#6b4f1d', birchLeaf: '#d97706' };
    }
    // forest
    if (this.tod === 'night') {
      return { skyTop: '#060b19', skyBot: '#14213d', farHills: '#11221c', earth: '#3b2616', earthDeep: '#1c1109', grass: '#1e6b38', tree: '#123824', birchLeaf: '#1f5c35' };
    }
    if (this.tod === 'sunset') {
      return { skyTop: '#3b185f', skyBot: '#e06d53', farHills: '#3a2444', earth: '#472c18', earthDeep: '#23140a', grass: '#3a8c40', tree: '#1f472a', birchLeaf: '#528a35' };
    }
    return { skyTop: '#2589e6', skyBot: '#bae6fd', farHills: '#4d7c6f', earth: '#59371e', earthDeep: '#2b190c', grass: '#34a843', tree: '#1e5e32', birchLeaf: '#4ade80' };
  }
}
