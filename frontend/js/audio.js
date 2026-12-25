/* Гибридный аудиодвижок моторов: реальные бесшовные лупы (3 диапазона RPM)
 * + живые эффекты от тюнинга (свист турбины, блоу-офф/флаттер, прямоток, прострелы, отсечка). */
'use strict';
const EngineAudio = {
  ctx: null,
  nodes: null,
  cyl: 4,
  enabled: localStorage.getItem('drag_sound') !== 'off',
  _buffers: new Map(),
  _loading: new Map(),
  _startSeq: 0,
  _curMeta: null,

  // 8 реальных архетипов моторов (бесшовные лупы 22 кГц WAV в frontend/audio/engines/)
  PROFILES: {
    i4: {
      rpms: [2000, 4000, 7000],
      files: ['audio/engines/i4_1.wav', 'audio/engines/i4_2.wav', 'audio/engines/i4_3.wav'],
      gain: 0.34, bassHz: 95,
    },
    boxer: {
      rpms: [2000, 4000, 7000],
      files: ['audio/engines/boxer_1.wav', 'audio/engines/boxer_2.wav', 'audio/engines/boxer_3.wav'],
      gain: 0.36, bassHz: 85,
    },
    i6: {
      rpms: [2000, 4000, 7000],
      files: ['audio/engines/i6_1.wav', 'audio/engines/i6_2.wav', 'audio/engines/i6_3.wav'],
      gain: 0.34, bassHz: 100,
    },
    v8: {
      rpms: [1100, 4000, 7000],
      files: ['audio/engines/v8_1.wav', 'audio/engines/v8_2.wav', 'audio/engines/v8_3.wav'],
      gain: 0.38, bassHz: 75,
    },
    v8h: {
      rpms: [2000, 5000, 9000],
      files: ['audio/engines/v8h_1.wav', 'audio/engines/v8h_2.wav', 'audio/engines/v8h_3.wav'],
      gain: 0.34, bassHz: 95,
    },
    v12: {
      rpms: [2000, 5000, 9000],
      files: ['audio/engines/v12_1.wav', 'audio/engines/v12_2.wav', 'audio/engines/v12_3.wav'],
      gain: 0.34, bassHz: 110,
    },
    diesel: {
      rpms: [630, 1500, 2350],
      files: ['audio/engines/diesel_1.wav', 'audio/engines/diesel_2.wav', 'audio/engines/diesel_3.wav'],
      gain: 0.36, bassHz: 68, rpmScale: 0.42,
    },
    scifi: {
      rpms: [1750, 3500, 7000],
      files: ['audio/engines/scifi_1.wav', 'audio/engines/scifi_2.wav', 'audio/engines/scifi_3.wav'],
      gain: 0.28, bassHz: 120,
    },
  },

  FX_URLS: {
    turbo_whine: 'audio/fx/turbo_whine.wav',
    turbo_bov: 'audio/fx/turbo_bov.wav',
    backfire: 'audio/fx/backfire.wav',
    gear_shift: 'audio/fx/gear_shift.wav',
  },

  /** Определяет голосовой профиль мотора по коду машины (или свапнутого двигателя-донора!) */
  resolveProfile(carOrCyl) {
    if (typeof carOrCyl === 'number' || !carOrCyl) {
      const c = Number(carOrCyl) || 4;
      if (c >= 8) return { profile: 'v8', pitchBias: 1.0, maxRpm: 7000, tuning: {}, isBike: false };
      if (c >= 6) return { profile: 'i6', pitchBias: 1.0, maxRpm: 7500, tuning: {}, isBike: false };
      return { profile: 'i4', pitchBias: 1.0, maxRpm: 7000, tuning: {}, isBike: false };
    }
    const car = carOrCyl;
    const code = String(car.engine_car_code || car.code || '').toLowerCase();
    const t = car.tuning || {};
    const maxRpm = Number(car.max_rpm) || 7000;

    if (code === 'stels_pilot') {
      return { profile: 'bike', pitchBias: 1.0, maxRpm, tuning: t, isBike: true };
    }

    const DIESEL = new Set([
      'kamaz', 'kamaz_old', 'kamaz_new', 'ural', 'pazik', 'shishiga',
      'freightliner', 'gazelle', 'buhanka', 'karakat',
    ]);
    const V8 = new Set(['g63_amg', 'bmw_m5f90', 'merc_w140', 'chaika']);
    const V8H = new Set(['gtr_r35']);
    const V12 = new Set(['bugatti']);
    const BOXER = new Set(['subaru_sti']);
    const I6 = new Set(['mark2', 'skyline_r34', 'supra_mk4', 'bmw_e34']);
    const SCIFI = new Set(['ufo', 'delorean', 'unicorn']);
    const VOLGA = new Set(['volga21', 'volga24', 'volga_wagon', 'volga3110']);
    const CLASSIC = new Set(['vaz2101', 'vaz2104', 'vaz2107', 'niva', 'potato', 'chariot_bull', 'pyramid']);

    let profile = 'i4';
    let pitchBias = 1.02;
    if (DIESEL.has(code)) {
      profile = 'diesel';
      pitchBias = (code === 'freightliner' || code === 'kamaz' || code === 'ural') ? 0.90 : 1.04;
    } else if (V12.has(code)) {
      profile = 'v12';
      pitchBias = 1.08; // высокий визжащий гиперкар
    } else if (V8H.has(code)) {
      profile = 'v8h';
      pitchBias = 1.02;
    } else if (V8.has(code)) {
      profile = 'v8';
      pitchBias = code === 'g63_amg' || code === 'chaika' ? 0.92 : 1.02;
    } else if (BOXER.has(code)) {
      profile = 'boxer';
      pitchBias = 0.98;
    } else if (I6.has(code)) {
      profile = 'i6';
      pitchBias = code === 'supra_mk4' ? 1.05 : 0.98;
    } else if (SCIFI.has(code)) {
      profile = 'scifi';
      pitchBias = 1.0;
    } else if (VOLGA.has(code)) {
      profile = 'i4';
      pitchBias = 0.86;
    } else if (CLASSIC.has(code)) {
      profile = 'i4';
      pitchBias = 0.94;
    } else {
      // Современные ВАЗ/Лада (2110..2115, Приора, Гранта, Веста, Искра, Азимут)
      profile = 'i4';
      pitchBias = code === 'vesta_sport' ? 1.08 : 1.03;
    }

    // Небольшой сдвиг тембра вверх от прокачки двигателя / ЭБУ (более «крутильный» мотор)
    const engLvl = Number(t.engine) || 0;
    const ecuLvl = Number(t.ecu) || 0;
    pitchBias *= (1 + engLvl * 0.015 + ecuLvl * 0.01);

    return { profile, pitchBias, maxRpm, tuning: t, isBike: false };
  },

  ensure() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },

  _loadBuffer(url) {
    if (this._buffers.has(url)) return Promise.resolve(this._buffers.get(url));
    if (this._loading.has(url)) return this._loading.get(url);
    const c = this.ctx || this.ensure();
    if (!c) return Promise.resolve(null);
    const p = fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((ab) => (ab ? c.decodeAudioData(ab.slice(0)) : null))
      .then((buf) => {
        if (buf) this._buffers.set(url, buf);
        this._loading.delete(url);
        return buf;
      })
      .catch(() => {
        this._loading.delete(url);
        return null;
      });
    this._loading.set(url, p);
    return p;
  },

  /** Предзагружает сэмплы конкретной машины + FX (вызывается в гараже/VS до старта) */
  preload(car) {
    if (!this.enabled) return;
    const c = this.ctx;
    if (!c) return; // AudioContext создаём только после жеста пользователя
    const meta = this.resolveProfile(car);
    const prof = this.PROFILES[meta.profile];
    if (prof) prof.files.forEach((u) => this._loadBuffer(u));
    Object.values(this.FX_URLS).forEach((u) => this._loadBuffer(u));
  },

  _makeDistCurve(amount) {
    const k = Math.max(0, amount);
    const n = 256;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = k <= 0.01 ? x : ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
    }
    return curve;
  },

  start(carOrCyl = 4) {
    const c = this.ensure();
    if (!c) return;
    this.stop();
    const seq = ++this._startSeq;
    const meta = this.resolveProfile(carOrCyl);
    this._curMeta = meta;
    const t = meta.tuning || {};
    const turboLvl = Number(t.turbo) || 0;
    const exhLvl = Number(t.exhaust) || 0;
    const intkLvl = Number(t.intake) || 0;
    const ecuLvl = Number(t.ecu) || 0;
    const engLvl = Number(t.engine) || 0;

    // Общий мастер-канал с мягким компрессором (плотный звук без перегруза динамиков)
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 14;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.08;
    comp.connect(c.destination);

    const masterG = c.createGain();
    masterG.gain.value = 0.0001;
    masterG.connect(comp);

    // Цепочка окраски выхлопа/впуска/баса
    const bassEQ = c.createBiquadFilter();
    bassEQ.type = 'lowshelf';
    bassEQ.frequency.value = (this.PROFILES[meta.profile] && this.PROFILES[meta.profile].bassHz) || 95;
    bassEQ.gain.value = exhLvl * 2.2 + (meta.profile === 'v8' || meta.profile === 'diesel' ? 3.5 : 0);

    const intakeEQ = c.createBiquadFilter();
    intakeEQ.type = 'peaking';
    intakeEQ.frequency.value = 1750;
    intakeEQ.Q.value = 1.4;
    intakeEQ.gain.value = 0;

    const shaper = c.createWaveShaper();
    shaper.curve = this._makeDistCurve(exhLvl * 7.5 + engLvl * 1.5);
    shaper.oversample = '2x';

    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600 + exhLvl * 950;
    lp.Q.value = 0.9 + exhLvl * 0.35;

    bassEQ.connect(intakeEQ);
    intakeEQ.connect(shaper);
    shaper.connect(lp);
    lp.connect(masterG);

    // Режим велосипеда (трещётка цепи без мотора!)
    if (meta.isBike) {
      this.nodes = {
        mode: 'bike', meta, comp, masterG, bassEQ, intakeEQ, shaper, lp,
        lastClickMs: 0, lastThrottle: false, boost: 0,
      };
      return;
    }

    // Мгновенный мягкий fallback-синт, пока сэмплы ещё грузятся (обычно 0 мс если уже в кэше)
    const fbOsc = c.createOscillator();
    fbOsc.type = 'sawtooth';
    fbOsc.frequency.value = 60;
    const fbGain = c.createGain();
    fbGain.gain.value = 0.0;
    fbOsc.connect(fbGain);
    fbGain.connect(bassEQ);
    fbOsc.start();

    const stateObj = {
      mode: 'hybrid',
      meta,
      prof: this.PROFILES[meta.profile] || this.PROFILES.i4,
      comp, masterG, bassEQ, intakeEQ, shaper, lp,
      fbOsc, fbGain,
      layers: null, // 3 зацикленных AudioBufferSourceNode + GainNode
      turboSrc: null, turboFilter: null, turboGain: null,
      turboLvl, exhLvl, intkLvl, ecuLvl, engLvl,
      boost: 0,
      lastThrottle: false,
      lastPopMs: 0,
      lastRpm: 1000,
    };
    this.nodes = stateObj;

    // Запускаем загрузку/декодирование 3 лупов мотора + турбосвиста + FX
    const prof = stateObj.prof;
    const urls = [...prof.files];
    if (turboLvl > 0) urls.push(this.FX_URLS.turbo_whine);
    // Параллельно прогреваем одноразовые FX
    this._loadBuffer(this.FX_URLS.turbo_bov);
    this._loadBuffer(this.FX_URLS.backfire);
    this._loadBuffer(this.FX_URLS.gear_shift);

    const allReady = urls.every((u) => this._buffers.has(u));
    const attachSamples = () => {
      if (this._startSeq !== seq || this.nodes !== stateObj || !this.ctx) return;
      const bufs = prof.files.map((u) => this._buffers.get(u));
      if (bufs.some((b) => !b)) {
        // Если сеть офлайн и буфер не загрузился — остаёмся на мягком fallback
        fbGain.gain.setTargetAtTime(0.18, this.ctx.currentTime, 0.04);
        return;
      }
      const now = this.ctx.currentTime;
      const layers = bufs.map((buf, idx) => {
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const g = this.ctx.createGain();
        g.gain.value = idx === 0 ? 1 : 0;
        src.connect(g);
        g.connect(bassEQ);
        src.start(now, Math.random() * Math.min(0.4, buf.duration * 0.5));
        return { src, g, baseRpm: prof.rpms[idx] };
      });
      stateObj.layers = layers;
      // Глушим fallback-синт, переходим на 100% реальные сэмплы!
      fbGain.gain.setTargetAtTime(0.0, now, 0.03);

      // Слой непрерывного подсвиста турбины (если установлен turbo >= 1)
      if (turboLvl > 0 && this._buffers.has(this.FX_URLS.turbo_whine)) {
        const tSrc = this.ctx.createBufferSource();
        tSrc.buffer = this._buffers.get(this.FX_URLS.turbo_whine);
        tSrc.loop = true;
        const tFilt = this.ctx.createBiquadFilter();
        tFilt.type = 'bandpass';
        tFilt.frequency.value = 3200;
        tFilt.Q.value = 2.4;
        const tGain = this.ctx.createGain();
        tGain.gain.value = 0.0001;
        tSrc.connect(tFilt);
        tFilt.connect(tGain);
        tGain.connect(comp);
        tSrc.start(now);
        stateObj.turboSrc = tSrc;
        stateObj.turboFilter = tFilt;
        stateObj.turboGain = tGain;
      }
    };

    if (allReady) {
      attachSamples();
    } else {
      // Включаем тихий fallback на 100 мс пока грузятся WAV, потом мгновенно переключаемся
      fbGain.gain.setTargetAtTime(0.14, c.currentTime, 0.04);
      Promise.all(urls.map((u) => this._loadBuffer(u))).then(attachSamples);
    }
  },

  update(rpm, throttle, limiter) {
    if (!this.nodes || !this.ctx) return;
    const n = this.nodes;
    const now = this.ctx.currentTime;
    const meta = n.meta;

    // Велосипед: реалистичные тихие щелчки трещётки и цепи от оборотов!
    if (n.mode === 'bike') {
      const nowMs = performance.now();
      const speedK = Math.max(0, Math.min(1, (rpm - 700) / Math.max(1000, meta.maxRpm - 700)));
      const interval = Math.max(48, 260 - speedK * 205);
      if (speedK > 0.06 && nowMs - n.lastClickMs >= interval) {
        n.lastClickMs = nowMs;
        this._bikeTick(throttle ? 1150 + speedK * 650 : 1900 + speedK * 700, throttle ? 0.035 : 0.05);
      }
      return;
    }

    const prof = n.prof;
    const effRpm = Math.max(450, rpm * (prof.rpmScale || 1.0));
    const rpmNorm = Math.max(0, Math.min(1.15, (rpm - 800) / Math.max(1500, meta.maxRpm - 800)));

    // 1) Обновляем 3 реальных лупа с плавным equal-power кроссфейдом
    if (n.layers) {
      const [r0, r1, r2] = prof.rpms;
      let w0 = 0, w1 = 0, w2 = 0;
      if (effRpm <= r0) {
        w0 = 1;
      } else if (effRpm <= r1) {
        const u = (effRpm - r0) / Math.max(1, r1 - r0);
        w0 = Math.cos(u * Math.PI * 0.5);
        w1 = Math.sin(u * Math.PI * 0.5);
      } else if (effRpm <= r2) {
        const u = (effRpm - r1) / Math.max(1, r2 - r1);
        w1 = Math.cos(u * Math.PI * 0.5);
        w2 = Math.sin(u * Math.PI * 0.5);
      } else {
        w2 = 1;
      }
      const ws = [w0, w1, w2];
      for (let i = 0; i < 3; i++) {
        const L = n.layers[i];
        const rate = Math.max(0.45, Math.min(2.25, (effRpm / L.baseRpm) * meta.pitchBias));
        L.src.playbackRate.setTargetAtTime(rate, now, 0.025);
        L.g.gain.setTargetAtTime(ws[i], now, 0.035);
      }
    } else if (n.fbOsc) {
      const baseF = Math.max(24, (rpm / 60) * (meta.profile === 'v8' ? 2.8 : 2.0));
      n.fbOsc.frequency.setTargetAtTime(baseF, now, 0.03);
    }

    // 2) Фильтр нагрузки (газ открыт — звук сочнее и ярче; газ отпущен — приглушается)
    const lpTarget = (throttle ? 3400 : 1250) + rpmNorm * 3200 + n.exhLvl * 950;
    n.lp.frequency.setTargetAtTime(Math.min(10500, lpTarget), now, 0.045);

    // Нулевик (intake): под полным газом впуск сочно «всасывает» середину
    const intkBoost = throttle && n.intkLvl > 0 ? (n.intkLvl * 2.1 * (0.35 + 0.65 * rpmNorm)) : 0;
    n.intakeEQ.gain.setTargetAtTime(intkBoost, now, 0.05);

    // 3) Реальная пульсирующая отсечка («тра-та-та-та» на максимальных оборотах!)
    let limMult = 1.0;
    if (limiter) {
      const cutHz = 14 + n.ecuLvl * 3.5; // на чипе Stage 3 отсечка злее и быстрее!
      const pulse = Math.sin(now * cutHz * Math.PI * 2);
      limMult = pulse > -0.15 ? 1.05 : 0.22;
      // Редкие прострелы прямотока на отсечке
      const nowMs = performance.now();
      if (n.exhLvl >= 2 && pulse < -0.8 && nowMs - n.lastPopMs > 190) {
        n.lastPopMs = nowMs;
        this.backfire(0.55 + n.exhLvl * 0.12);
      }
    }

    // 4) Виртуальный наддув турбины (спул-ап под газом -> подсвист, сброс газа -> пшик блоу-оффа!)
    if (n.turboLvl > 0) {
      const targetBoost = throttle && rpmNorm > 0.25 ? Math.min(1, (rpmNorm - 0.22) * 1.25) : 0;
      const prevBoost = n.boost;
      n.boost += (targetBoost - n.boost) * (targetBoost > n.boost ? 0.12 : 0.22);

      if (n.turboSrc && n.turboGain && n.turboFilter) {
        const whineVol = n.boost * (0.045 + n.turboLvl * 0.032) * (throttle ? 1.0 : 0.45);
        const whineRate = 0.72 + n.boost * (0.78 + n.turboLvl * 0.14);
        n.turboGain.gain.setTargetAtTime(whineVol, now, 0.04);
        n.turboSrc.playbackRate.setTargetAtTime(whineRate, now, 0.04);
        n.turboFilter.frequency.setTargetAtTime(2400 + n.boost * (2800 + n.turboLvl * 600), now, 0.05);
      }

      // Автоматический пшик блоу-оффа при резком сбросе газа с высокого наддува (например, в бездорожье или на старте!)
      if (n.lastThrottle && !throttle && prevBoost > 0.58) {
        const nowMs = performance.now();
        if (nowMs - n.lastPopMs > 420) {
          n.lastPopMs = nowMs;
          this.blowoff(n.turboLvl);
        }
      }
    }

    // Прострел (попкорн) прямотока при сбросе газа с высоких оборотов
    if (n.exhLvl >= 2 && n.lastThrottle && !throttle && rpmNorm > 0.65) {
      const nowMs = performance.now();
      if (nowMs - n.lastPopMs > 380) {
        n.lastPopMs = nowMs;
        this.backfire(0.65 + n.exhLvl * 0.12);
      }
    }

    // 5) Итоговая громкость мотора
    const baseG = (prof.gain || 0.34) * (1 + n.exhLvl * 0.08 + n.engLvl * 0.04);
    const loadG = throttle ? (0.76 + 0.32 * rpmNorm) : (0.36 + 0.22 * rpmNorm);
    n.masterG.gain.setTargetAtTime(baseG * loadG * limMult, now, 0.025);

    n.lastThrottle = throttle;
    n.lastRpm = rpm;
  },

  stop() {
    this._startSeq++;
    if (!this.nodes || !this.ctx) { this.nodes = null; return; }
    const n = this.nodes;
    const t = this.ctx.currentTime;
    try {
      if (n.masterG) n.masterG.gain.setTargetAtTime(0, t, 0.04);
      if (n.turboGain) n.turboGain.gain.setTargetAtTime(0, t, 0.04);
      if (n.fbOsc) n.fbOsc.stop(t + 0.22);
      if (n.layers) n.layers.forEach((L) => { try { L.src.stop(t + 0.22); } catch (_) {} });
      if (n.turboSrc) n.turboSrc.stop(t + 0.22);
    } catch (_) {}
    this.nodes = null;
  },

  _bikeTick(freq, vol) {
    const c = this.ctx;
    if (!c) return;
    const t0 = c.currentTime;
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(freq, t0);
    o.frequency.exponentialRampToValueAtTime(freq * 0.38, t0 + 0.022);
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.026);
    o.connect(g); g.connect(c.destination);
    o.start(t0); o.stop(t0 + 0.03);
  },

  /** Пшик блоу-оффа / флаттер турбины («су-ту-ту» на Stage 2-3) */
  blowoff(level = 1) {
    const c = this.ensure();
    if (!c || !level) return;
    const buf = this._buffers.get(this.FX_URLS.turbo_bov);
    const t0 = c.currentTime;
    if (buf) {
      const src = c.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = 0.92 + level * 0.09 + (Math.random() - 0.5) * 0.08;
      const g = c.createGain();
      g.gain.setValueAtTime(0.16 + level * 0.055, t0);
      // На Stage 2-3 делаем лёгкую флаттер-модуляцию (су-ту-ту-ту!)
      if (level >= 2) {
        const pulses = level >= 3 ? 4 : 3;
        for (let i = 0; i < pulses; i++) {
          const pt = t0 + i * 0.085;
          const amp = (0.16 + level * 0.055) * Math.pow(0.76, i);
          g.gain.setValueAtTime(amp, pt);
          g.gain.linearRampToValueAtTime(amp * 0.22, pt + 0.052);
        }
      }
      src.connect(g); g.connect(c.destination);
      src.start(t0);
      return;
    }
    this._loadBuffer(this.FX_URLS.turbo_bov);
    // Fallback если буфер ещё не загрузился
    const dur = 0.14 + level * 0.04;
    const nb = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const ch = nb.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length);
    const src = c.createBufferSource(); src.buffer = nb;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(2400 + level * 400, t0);
    f.frequency.exponentialRampToValueAtTime(900, t0 + dur); f.Q.value = 3;
    const g = c.createGain(); g.gain.setValueAtTime(0.08 + level * 0.03, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(c.destination);
    src.start();
  },

  /** Хлопок/прострел выхлопа (прямоток / сброс газа / отсечка) */
  backfire(intensity = 0.8) {
    const c = this.ensure();
    if (!c) return;
    const buf = this._buffers.get(this.FX_URLS.backfire);
    const t0 = c.currentTime;
    if (buf) {
      const src = c.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = 0.85 + Math.random() * 0.35;
      const g = c.createGain();
      g.gain.value = Math.min(0.32, 0.16 * intensity);
      src.connect(g); g.connect(c.destination);
      src.start(t0);
      return;
    }
    this._loadBuffer(this.FX_URLS.backfire);
  },

  /** Механический щелчок КПП при переключении передачи */
  gearShift(turboLvl = 0, exhLvl = 0) {
    const c = this.ensure();
    if (!c) return;
    const buf = this._buffers.get(this.FX_URLS.gear_shift);
    if (buf) {
      const src = c.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = 0.94 + Math.random() * 0.14;
      const g = c.createGain();
      g.gain.value = 0.14;
      src.connect(g); g.connect(c.destination);
      src.start(c.currentTime);
    } else {
      this._loadBuffer(this.FX_URLS.gear_shift);
    }
    if (turboLvl > 0) this.blowoff(turboLvl);
    if (exhLvl >= 1 && Math.random() < 0.45 + exhLvl * 0.18) {
      setTimeout(() => this.backfire(0.65 + exhLvl * 0.15), 45);
    }
  },

  beep(freq = 600, dur = 0.15, vol = 0.1) {
    const c = this.ensure();
    if (!c) return;
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'square'; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    o.connect(g); g.connect(c.destination);
    o.start(); o.stop(c.currentTime + dur);
  },

  nitroBurst() {
    const c = this.ensure();
    if (!c) return;
    const dur = 0.25;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1);
    const src = c.createBufferSource(); src.buffer = buf;
    const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 1600;
    const g = c.createGain(); g.gain.setValueAtTime(0.11, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    src.connect(f); f.connect(g); g.connect(c.destination);
    src.start();
  },

  /** Крякалка СГУ (два резких полицейских импульса) */
  sguHorn() {
    const c = this.ensure();
    if (!c) return;
    const t0 = c.currentTime;
    [0, 0.24].forEach((off) => {
      const o = c.createOscillator(), lfo = c.createOscillator(), lfoG = c.createGain();
      const f = c.createBiquadFilter(), g = c.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(520, t0 + off);
      o.frequency.linearRampToValueAtTime(760, t0 + off + 0.09);
      o.frequency.linearRampToValueAtTime(430, t0 + off + 0.19);
      lfo.frequency.value = 34; lfoG.gain.value = 75;
      lfo.connect(lfoG); lfoG.connect(o.frequency);
      f.type = 'bandpass'; f.frequency.value = 1150; f.Q.value = 2.2;
      g.gain.setValueAtTime(0.001, t0 + off);
      g.gain.linearRampToValueAtTime(0.18, t0 + off + 0.02);
      g.gain.setValueAtTime(0.16, t0 + off + 0.15);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + off + 0.20);
      o.connect(f); f.connect(g); g.connect(c.destination);
      o.start(t0 + off); lfo.start(t0 + off);
      o.stop(t0 + off + 0.21); lfo.stop(t0 + off + 0.21);
    });
  },

  _lastScreech: 0,
  /** Визг резины на прогреве и буксе */
  tireScreech(intensity = 0.6) {
    const c = this.ensure();
    if (!c) return;
    const now = performance.now();
    if (now - this._lastScreech < 140) return;
    this._lastScreech = now;
    const t0 = c.currentTime, dur = 0.15;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1);
    const src = c.createBufferSource(); src.buffer = buf;
    const f = c.createBiquadFilter(); f.type = 'bandpass';
    f.frequency.value = 1450 + Math.random() * 350; f.Q.value = 7;
    const g = c.createGain();
    g.gain.setValueAtTime(0.04 * intensity, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(c.destination);
    src.start();
  },

  /** Щелчок барабана слот-машины */
  slotTick(pitch = 720) {
    const c = this.ensure();
    if (!c) return;
    const t0 = c.currentTime;
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(pitch, t0);
    o.frequency.exponentialRampToValueAtTime(pitch * 0.45, t0 + 0.045);
    g.gain.setValueAtTime(0.14, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.05);
    o.connect(g); g.connect(c.destination);
    o.start(t0); o.stop(t0 + 0.055);
  },

  /** Финальный аккорд выпадения номера */
  slotWin(rarity) {
    const c = this.ensure();
    if (!c) return;
    const notes = rarity === 'legendary' ? [523, 659, 784, 1046, 1318]
      : rarity === 'epic' ? [440, 554, 659, 880]
      : rarity === 'rare' ? [440, 554, 659]
      : [440, 523];
    const t0 = c.currentTime;
    notes.forEach((f, i) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const st = t0 + i * 0.07;
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.14, st + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.35);
      o.connect(g); g.connect(c.destination);
      o.start(st); o.stop(st + 0.38);
    });
  },

  /** Звук подбора монетки (бездорожье) */
  coinPickup() {
    const c = this.ensure();
    if (!c) return;
    const t0 = c.currentTime;
    [[988, 0, 0.08], [1318, 0.055, 0.14]].forEach(([f, off, dur]) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.001, t0 + off);
      g.gain.linearRampToValueAtTime(0.11, t0 + off + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + off + dur);
      o.connect(g); g.connect(c.destination);
      o.start(t0 + off); o.stop(t0 + off + dur + 0.02);
    });
  },

  /** Звук заправки канистрой ⛽ */
  fuelPickup() {
    const c = this.ensure();
    if (!c) return;
    const t0 = c.currentTime;
    [330, 440, 587, 784].forEach((f, i) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      const st = t0 + i * 0.05;
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.13, st + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.16);
      o.connect(g); g.connect(c.destination);
      o.start(st); o.stop(st + 0.18);
    });
  },

  /** Фанфара за сальто / чекпоинт / рекорд */
  flipFanfare() {
    const c = this.ensure();
    if (!c) return;
    const t0 = c.currentTime;
    [523, 659, 784, 1046].forEach((f, i) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      const st = t0 + i * 0.055;
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.13, st + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.24);
      o.connect(g); g.connect(c.destination);
      o.start(st); o.stop(st + 0.26);
    });
  },

  _lastBump: 0,
  /** Удар колеса/днища о камень или бревно */
  offBump(intensity = 0.7) {
    const c = this.ensure();
    if (!c) return;
    const now = performance.now();
    if (now - this._lastBump < 140) return;
    this._lastBump = now;
    const t0 = c.currentTime;
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(115 + intensity * 35, t0);
    o.frequency.exponentialRampToValueAtTime(34, t0 + 0.12);
    g.gain.setValueAtTime(Math.min(0.22, 0.10 + 0.10 * intensity), t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
    o.connect(g); g.connect(c.destination);
    o.start(t0); o.stop(t0 + 0.15);
  },

  _lastMud: 0,
  /** Хлюпанье грязи / брызги лужи */
  mudSquelch(intensity = 0.6) {
    const c = this.ensure();
    if (!c) return;
    const now = performance.now();
    if (now - this._lastMud < 220) return;
    this._lastMud = now;
    const t0 = c.currentTime, dur = 0.16;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length);
    const src = c.createBufferSource(); src.buffer = buf;
    const f = c.createBiquadFilter(); f.type = 'bandpass';
    f.frequency.setValueAtTime(380 + Math.random() * 180, t0);
    f.frequency.exponentialRampToValueAtTime(170, t0 + dur);
    f.Q.value = 3.5;
    const g = c.createGain();
    g.gain.setValueAtTime(Math.min(0.14, 0.06 * intensity), t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(c.destination);
    src.start(t0);
  },

  /** Переворот на крышу / жёсткая авария */
  offCrash() {
    const c = this.ensure();
    if (!c) return;
    const t0 = c.currentTime, dur = 0.34;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / ch.length, 1.5);
    const src = c.createBufferSource(); src.buffer = buf;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 650;
    const g = c.createGain();
    g.gain.setValueAtTime(0.22, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(c.destination);
    src.start(t0);
  },

  toggle() {
    this.enabled = !this.enabled;
    localStorage.setItem('drag_sound', this.enabled ? 'on' : 'off');
    if (!this.enabled) this.stop();
    return this.enabled;
  },
};
window.EngineAudio = EngineAudio;
