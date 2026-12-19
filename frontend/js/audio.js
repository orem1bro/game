/* Синтез звука двигателя через WebAudio (без внешних файлов). */
'use strict';
const EngineAudio = {
  ctx: null,
  nodes: null,
  cyl: 4,
  enabled: localStorage.getItem('drag_sound') !== 'off',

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

  start(cyl = 4) {
    const c = this.ensure();
    if (!c) return;
    this.stop();
    this.cyl = cyl;
    const o1 = c.createOscillator(); o1.type = 'sawtooth';
    const o2 = c.createOscillator(); o2.type = 'square';
    const sub = c.createGain(); sub.gain.value = 0.4;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 800; f.Q.value = 5;
    const g = c.createGain(); g.gain.value = 0;
    o1.connect(f); o2.connect(sub); sub.connect(f); f.connect(g); g.connect(c.destination);
    o1.start(); o2.start();
    this.nodes = { o1, o2, f, g };
  },

  update(rpm, throttle, limiter) {
    if (!this.nodes) return;
    const t = this.ctx.currentTime, n = this.nodes;
    const base = Math.max(20, rpm / 60 * this.cyl / 2);   // частота вспышек в цилиндрах
    n.o1.frequency.setTargetAtTime(base, t, 0.03);
    n.o2.frequency.setTargetAtTime(base / 2, t, 0.03);
    n.f.frequency.setTargetAtTime(350 + rpm * 0.22 + (throttle ? 700 : 0), t, 0.05);
    n.g.gain.setTargetAtTime((throttle ? 0.14 : 0.07) * (limiter ? 0.45 : 1), t, 0.03);
  },

  stop() {
    if (!this.nodes || !this.ctx) { this.nodes = null; return; }
    const { o1, o2, g } = this.nodes, t = this.ctx.currentTime;
    try { g.gain.setTargetAtTime(0, t, 0.05); o1.stop(t + 0.3); o2.stop(t + 0.3); } catch (e) {}
    this.nodes = null;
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

  /** Пшик блоу-оффа турбины при переключении */
  blowoff(level = 1) {
    const c = this.ensure();
    if (!c || !level) return;
    const dur = 0.14 + level * 0.04;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length);
    const src = c.createBufferSource(); src.buffer = buf;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(2400 + level * 400, c.currentTime);
    f.frequency.exponentialRampToValueAtTime(900, c.currentTime + dur); f.Q.value = 3;
    const g = c.createGain(); g.gain.setValueAtTime(0.08 + level * 0.03, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    src.connect(f); f.connect(g); g.connect(c.destination);
    src.start();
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
