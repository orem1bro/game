/* Бесконечная 3-полосная погоня от ДПС (автогаз, смена полос ▲/▼, звёзды 1★–5★, СГУ-перемигивание). */
'use strict';
const ChaseScene = (() => {
  const TAU = Math.PI * 2;
  const STAR_DIST = [0, 350, 850, 1500, 2300]; // 1★..5★
  const COP_CARS = ['vaz2114', 'priora', 'vesta_sport', 'bmw_m5f90', 'g63_amg'];
  const COP_TITLES = ['ДПС 2114', 'ДПС Приора', 'ДПС Веста', 'Спецполк M5', 'Спецполк Гелик'];
  const TRAFFIC_CODES = ['vaz2104', 'vaz2107', 'volga24', 'granta', 'vaz2115', 'niva', 'gazelle'];
  const TRAFFIC_COLS = ['#e8ecf2', '#c82828', '#1d5fd0', '#8d99ae', '#2ecc71', '#d4a017', '#6c5ce7'];
  const SGU_REPLIES = [
    '🚔 Моргнул дальним: «Свой что ли?!»',
    '🚔 ДПС мигает фарами в ответ!',
    '🚔 Фарами моргнул, но гонится дальше!',
    '🚔 «Водитель, мигалка не спасёт!»',
  ];

  const PAL = {
    day: { sky: ['#5ba4e5', '#9ed1f7', '#d8ecfc'], road: ['#454852', '#2f323a'], bld: '#7c8b9c', lights: 0 },
    sunset: { sky: ['#1f0c45', '#6e2378', '#cf488b', '#ff8b78'], road: ['#352d42', '#201b2b'], bld: '#3d2852', lights: 0.7 },
    night: { sky: ['#050814', '#0c1530', '#18254a'], road: ['#232733', '#141720'], bld: '#151d33', lights: 1.0 },
  };

  function rr(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }

  class Scene {
    constructor(canvas, btns) {
      this.cv = canvas;
      this.ctx = canvas.getContext('2d');
      this.btns = btns; // { up, down, escape, sgu }
      this.running = false;
      this._loop = this.loop.bind(this);
      this.starsBg = Array.from({ length: 42 }, () => ({ x: Math.random(), y: Math.random() * 0.75, r: 0.8 + Math.random() * 1.4, p: Math.random() * 6 }));
      this.bindControls();
      window.addEventListener('resize', () => { if (this.running) this.resize(); });
    }

    bindControls() {
      const { up, down, escape, sgu } = this.btns;
      up.addEventListener('pointerdown', (e) => { e.preventDefault(); this.moveLane(-1); });
      down.addEventListener('pointerdown', (e) => { e.preventDefault(); this.moveLane(1); });
      escape.addEventListener('pointerdown', (e) => { e.preventDefault(); this.tryEscape(); });
      if (sgu) sgu.addEventListener('pointerdown', (e) => { e.preventDefault(); this.honkSgu(); });
      [up, down, escape, sgu].filter(Boolean).forEach((b) => b.addEventListener('contextmenu', (e) => e.preventDefault()));

      // свайп вверх/вниз по экрану погони
      let sy = null;
      this.cv.addEventListener('pointerdown', (e) => { if (this.running) sy = e.clientY; });
      this.cv.addEventListener('pointerup', (e) => {
        if (!this.running || sy == null) return;
        const dy = e.clientY - sy;
        if (Math.abs(dy) > 28) this.moveLane(dy < 0 ? -1 : 1);
        sy = null;
      });

      window.addEventListener('keydown', (e) => {
        if (!this.running) return;
        if (!e.repeat && (e.code === 'ArrowUp' || e.code === 'KeyW')) { e.preventDefault(); this.moveLane(-1); }
        else if (!e.repeat && (e.code === 'ArrowDown' || e.code === 'KeyS')) { e.preventDefault(); this.moveLane(1); }
        else if (!e.repeat && e.code === 'KeyH') this.honkSgu();
        else if (!e.repeat && (e.code === 'KeyE' || e.code === 'Enter')) this.tryEscape();
      });
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = this.cv.getBoundingClientRect();
      const W = Math.max(320, rect.width), H = Math.max(480, rect.height);
      this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.W = W; this.H = H;
      this.roadTop = Math.round(H * 0.34);
      this.roadBot = Math.round(H * 0.78);
      this.roadH = this.roadBot - this.roadTop;
      this.laneH = this.roadH / 3;
      // нижняя кромка колёс для каждой из 3 полос
      this.laneYs = [
        this.roadTop + this.laneH * 0.84,
        this.roadTop + this.laneH * 1.84,
        this.roadTop + this.laneH * 2.84,
      ];
      // Дальность обзора увеличена в 2 раза: видно сильно больше дороги впереди
      this.scale = Math.max(8, Math.min(13, W / 36));
      this.playerX = W * 0.34;
    }

    start(opts, onEnd) {
      this.car = opts.car;
      this.bet = opts.bet || 0;
      this.coinBonus = (opts.car && opts.car.coin_bonus) || 0;
      this.env = opts.env || 'city';
      this.tod = opts.tod || 'night';
      this.pal = PAL[this.tod] || PAL.night;
      this.mySpec = CarArt.spec(this.car.code);
      this.onEnd = onEnd;

      const pwrBoost = Math.min(7, Math.sqrt((this.car.power || 70) / 120) * 2.2);
      Object.assign(this, {
        running: true, crashed: false, crashT: 0, escaped: false,
        dist: 0, speed: 27 + pwrBoost, baseSpeed: 27 + pwrBoost,
        lane: 1, lanePos: 1.0, tilt: 0,
        copLanePos: 1.0, copDistBehind: 7.2, copFlashT: 0,
        stars: 1, nextSpawnD: 80, obstacles: [], parts: [], msgs: [],
        sguTimer: 0, heliX: -0.2,
      });

      const hasSiren = this.car.tuning && this.car.tuning.siren && this.car.tuning.siren !== 'none';
      if (this.btns.sgu) this.btns.sgu.classList.toggle('hidden', !hasSiren);
      this.updateEscapeBtn();
      this.resize();
      this.msg('🚓 ПОГОНЯ НАЧАЛАСЬ! УХОДИ!', '#ff6a3d', 1.05);
      EngineAudio.start(this.car);
      this.last = performance.now();
      requestAnimationFrame(this._loop);
    }

    stop() {
      this.running = false;
      EngineAudio.stop();
    }

    loop(now) {
      if (!this.running) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
      this.last = now;
      this.update(dt);
      if (!this.running) return;
      this.render();
      requestAnimationFrame(this._loop);
    }

    msg(text, color, size = 1) {
      this.msgs.push({ text, color, size, t: 0 });
      if (this.msgs.length > 3) this.msgs.shift();
    }

    moveLane(dir) {
      if (!this.running || this.crashed || this.escaped) return;
      const next = Math.max(0, Math.min(2, this.lane + dir));
      if (next === this.lane) return;
      this.lane = next;
      this.tilt = dir * 0.08;
      TG.haptic('impact', 'light');
      EngineAudio.beep(dir < 0 ? 640 : 480, 0.04, 0.04);
    }

    honkSgu() {
      if (!this.running || this.crashed || this.sguTimer > 0.35) return;
      this.sguTimer = 1.2;
      this.copFlashT = 1.7; // мент сзади моргает фарами в ответ!
      EngineAudio.sguHorn();
      TG.haptic('impact', 'medium');
      this.msg(SGU_REPLIES[Math.floor(Math.random() * SGU_REPLIES.length)], '#6ce5ff', 0.85);
    }

    curPayout() {
      const distBonus = Math.floor(this.dist * 0.65 * (1 + this.coinBonus));
      if (this.bet > 0) return Math.floor(this.bet * this.stars + distBonus);
      return Math.floor((250 * this.stars + distBonus) * (1 + this.coinBonus));
    }

    updateEscapeBtn() {
      const btn = this.btns.escape;
      if (!btn) return;
      const can = this.dist >= 120 && !this.crashed && !this.escaped;
      btn.disabled = !can;
      btn.classList.toggle('hot', can && this.stars >= 2);
      const pay = this.curPayout();
      btn.innerHTML = can
        ? `<b>🏃 УЙТИ</b><span>+${pay.toLocaleString('ru-RU')} ₽ (×${this.stars})</span>`
        : `<b>🏃 УЙТИ</b><span>проедь ${Math.max(0, Math.ceil(120 - this.dist))} м</span>`;
    }

    tryEscape() {
      if (!this.running || this.crashed || this.escaped || this.dist < 120) return;
      this.escaped = true;
      this.running = false;
      EngineAudio.stop();
      TG.haptic('notify', 'success');
      if (this.onEnd) this.onEnd({ escaped: true, distance: Math.floor(this.dist), stars: this.stars });
    }

    spawnWave() {
      // Всегда оставляем минимум 1 свободную полосу (никогда не строим непроходимую стену!)
      const lanes = [0, 1, 2];
      // перемешиваем
      for (let i = lanes.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [lanes[i], lanes[j]] = [lanes[j], lanes[i]];
      }
      // На 3★+ уже реально тяжко: 84%–95% волн перекрывают 2 полосы + летят встречные ДПС!
      const twoProbs = [0.38, 0.66, 0.84, 0.92, 0.96];
      const twoProb = twoProbs[Math.min(4, this.stars - 1)];
      const count = Math.random() < twoProb ? 2 : 1;
      const aheadM = Math.max(66, (this.W - this.playerX) / this.scale + 16);
      const baseD = this.dist + Math.max(aheadM, this.speed * 1.38);

      let spawnedOncoming = false;
      for (let k = 0; k < count; k++) {
        const ln = lanes[k];
        const r = Math.random();
        const dOff = k === 1 ? (Math.random() - 0.5) * 6 : 0;
        // На 3★+ появляется встречный экипаж ДПС, несущийся прямо в лоб!
        const oncProb = this.stars >= 5 ? 0.34 : this.stars >= 4 ? 0.28 : this.stars >= 3 ? 0.20 : 0;
        if (!spawnedOncoming && oncProb > 0 && r < oncProb) {
          spawnedOncoming = true;
          const code = this.stars >= 4 ? 'bmw_m5f90' : 'priora';
          const sp = CarArt.spec(code);
          this.obstacles.push({
            kind: 'oncoming_cop', lane: ln,
            d: baseD + Math.max(32, this.speed * 0.65),
            v: -(16 + this.stars * 3.5),
            len: sp.length, code,
          });
        } else if (r < 0.48) {
          const code = TRAFFIC_CODES[Math.floor(Math.random() * TRAFFIC_CODES.length)];
          const sp = CarArt.spec(code);
          this.obstacles.push({
            kind: 'traffic', lane: ln, d: baseD + dOff,
            v: 8 + Math.random() * 8,
            len: sp.length, code,
            color: TRAFFIC_COLS[Math.floor(Math.random() * TRAFFIC_COLS.length)],
          });
        } else if (this.stars >= 2 && r < 0.72) {
          this.obstacles.push({ kind: 'spikes', lane: ln, d: baseD + dOff, v: 0, len: 2.2 });
        } else if (r < 0.84) {
          this.obstacles.push({ kind: 'trash', lane: ln, d: baseD + dOff, v: 0, len: 2.3 });
        } else if (r < 0.93) {
          this.obstacles.push({ kind: 'tires', lane: ln, d: baseD + dOff, v: 0, len: 1.9 });
        } else {
          this.obstacles.push({ kind: 'cones', lane: ln, d: baseD + dOff, v: 0, len: 2.2 });
        }
      }
      // Плотный темп: на 3★ волны каждые ~0.58–0.74 с, на 5★ — ~0.40–0.52 с!
      const baseGaps = [1.18, 0.86, 0.57, 0.47, 0.39];
      const gapSec = baseGaps[Math.min(4, this.stars - 1)] + Math.random() * (this.stars >= 3 ? 0.16 : 0.24);
      this.nextSpawnD = this.dist + this.speed * gapSec;
    }

    triggerCrash() {
      this.crashed = true;
      this.crashT = 0;
      TG.haptic('notify', 'error');
      EngineAudio.beep(130, 0.35, 0.15);
      EngineAudio.tireScreech(0.95);
      this.msg('💥 АВАРИЯ! ПОЙМАН ДПС!', '#ff3b4d', 1.25);
      for (let i = 0; i < 28; i++) {
        this.parts.push({
          x: this.playerX - 10 + (Math.random() - 0.5) * 35,
          y: this.laneYs[this.lane] - 15 + (Math.random() - 0.5) * 18,
          vx: (Math.random() - 0.5) * 180,
          vy: -40 - Math.random() * 140,
          r: 3 + Math.random() * 5,
          col: i % 2 ? '#ffb800' : '#ff3b4d',
          life: 0, max: 0.7 + Math.random() * 0.4,
        });
      }
      this.updateEscapeBtn();
    }

    update(dt) {
      if (this.crashed) {
        this.crashT += dt;
        this.speed = Math.max(0, this.speed - 45 * dt);
        this.copDistBehind = Math.max(this.mySpec.length + 1.2, this.copDistBehind - 12 * dt);
        for (const q of this.parts) { q.life += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 220 * dt; }
        this.msgs.forEach((m) => (m.t += dt));
        if (this.crashT >= 1.15) {
          this.running = false;
          EngineAudio.stop();
          if (this.onEnd) this.onEnd({ escaped: false, distance: Math.floor(this.dist), stars: this.stars });
        }
        return;
      }

      // звёзды розыска по дистанции
      let newStars = 1;
      for (let i = 0; i < STAR_DIST.length; i++) if (this.dist >= STAR_DIST[i]) newStars = i + 1;
      if (newStars > this.stars) {
        this.stars = newStars;
        TG.haptic('notify', 'warning');
        EngineAudio.beep(880, 0.14, 0.08);
        this.msg(`⭐ РОЗЫСК ${this.stars}★ · МНОЖИТЕЛЬ ×${this.stars}!`, '#ffd54a', 1.12);
      }

      // автогаз: скорость быстро растёт — на 3★ уже 210+ км/ч, на 5★ ураган!
      const targetSpd = this.baseSpeed + (this.stars - 1) * 11.2 + Math.min(18, this.dist / 240);
      this.speed += (targetSpd - this.speed) * Math.min(1, dt * 1.8);
      this.dist += this.speed * dt;

      // плавная смена полосы
      this.lanePos += (this.lane - this.lanePos) * Math.min(1, dt * 14);
      this.tilt *= Math.max(0, 1 - dt * 10);
      // мент сзади повторяет нашу полосу с небольшой задержкой
      this.copLanePos += (this.lanePos - this.copLanePos) * Math.min(1, dt * 3.8);
      const targetCopDist = 6.8 + Math.sin(performance.now() * 0.0022) * 1.1 - (this.stars - 1) * 0.25;
      this.copDistBehind += (targetCopDist - this.copDistBehind) * Math.min(1, dt * 2.5);
      if (this.copFlashT > 0) this.copFlashT = Math.max(0, this.copFlashT - dt);
      if (this.sguTimer > 0) this.sguTimer = Math.max(0, this.sguTimer - dt);
      if (this.stars >= 4) this.heliX = ((this.heliX + dt * 0.06 + 1.4) % 1.4) - 0.2;

      if (this.dist >= this.nextSpawnD) this.spawnWave();

      // движение препятствий и проверка столкновения
      const myLen = this.mySpec.length;
      const myFront = this.dist - 0.35;
      const myRear = this.dist - myLen + 0.45;
      for (const ob of this.obstacles) {
        if (ob.v) ob.d += ob.v * dt;
        const obFront = ob.d - 0.15;
        const obRear = ob.d - ob.len + 0.15;
        if (Math.abs(this.lanePos - ob.lane) < 0.44 && myFront > obRear && myRear < obFront) {
          this.triggerCrash();
          return;
        }
      }
      this.obstacles = this.obstacles.filter((ob) => ob.d > this.dist - 35);

      this.msgs.forEach((m) => (m.t += dt));
      this.msgs = this.msgs.filter((m) => m.t < 1.5);
      this.updateEscapeBtn();
      EngineAudio.update(Math.min(this.car.max_rpm * 0.92, this.car.idle_rpm + this.speed * 85), true, false);
    }

    sx(m) { return this.playerX + (m - this.dist) * this.scale; }

    laneY(pos) {
      const i0 = Math.max(0, Math.min(2, Math.floor(pos)));
      const i1 = Math.max(0, Math.min(2, Math.ceil(pos)));
      const f = pos - i0;
      return this.laneYs[i0] + (this.laneYs[i1] - this.laneYs[i0]) * f;
    }

    render() {
      const c = this.ctx, W = this.W, H = this.H, s = this.scale, pal = this.pal;
      const now = performance.now() / 1000;
      c.save();
      if (this.crashed && this.crashT < 0.45) {
        c.translate((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10);
      }

      // небо
      const sg = c.createLinearGradient(0, 0, 0, this.roadTop);
      pal.sky.forEach((col, i) => sg.addColorStop(i / (pal.sky.length - 1), col));
      c.fillStyle = sg; c.fillRect(-10, -10, W + 20, this.roadTop + 14);
      if (this.tod === 'night') {
        for (const st of this.starsBg) {
          c.fillStyle = `rgba(255,255,245,${0.4 + 0.5 * Math.sin(now * 2 + st.p)})`;
          c.beginPath(); c.arc(st.x * W, st.y * this.roadTop, st.r, 0, TAU); c.fill();
        }
      }

      // параллакс-силуэт города / трассы
      c.fillStyle = pal.bld;
      const bStep = 78, bOff = -((this.dist * 6) % bStep);
      for (let x = bOff - bStep; x < W + bStep; x += bStep) {
        const idx = Math.floor((x - bOff + this.dist * 6) / bStep);
        const bh = 38 + (Math.abs(Math.sin(idx * 12.9)) * 75);
        c.fillRect(x, this.roadTop - bh, bStep - 6, bh);
        if (pal.lights > 0) {
          c.fillStyle = 'rgba(255,220,130,0.45)';
          for (let wy = this.roadTop - bh + 8; wy < this.roadTop - 14; wy += 12) {
            if ((idx + wy) % 3 !== 0) c.fillRect(x + 8, wy, 10, 6);
            if ((idx + wy) % 2 === 0) c.fillRect(x + 28, wy, 10, 6);
          }
          c.fillStyle = pal.bld;
        }
      }

      // вертолёт ДПС с прожектором на 4★ и 5★!
      if (this.stars >= 4) {
        const hx = this.heliX * W, hy = this.roadTop * 0.42 + Math.sin(now * 3) * 6;
        c.save();
        // луч прожектора
        const beam = c.createLinearGradient(hx, hy, this.playerX, this.laneY(this.lanePos));
        beam.addColorStop(0, 'rgba(220,245,255,0.42)');
        beam.addColorStop(1, 'rgba(220,245,255,0.03)');
        c.fillStyle = beam;
        c.beginPath();
        c.moveTo(hx - 4, hy + 8); c.lineTo(hx + 8, hy + 8);
        c.lineTo(this.playerX + 55, this.roadBot); c.lineTo(this.playerX - 55, this.roadBot);
        c.closePath(); c.fill();
        // силуэт вертолёта
        c.fillStyle = '#182238';
        rr(c, hx - 22, hy - 8, 36, 15, 7); c.fill();
        c.fillRect(hx - 44, hy - 3, 24, 5);
        c.fillRect(hx - 47, hy - 10, 4, 14);
        c.fillStyle = '#60a5fa'; c.fillRect(hx - 2, hy - 5, 13, 7);
        // вращающийся винт
        c.strokeStyle = 'rgba(220,230,245,0.75)'; c.lineWidth = 2;
        const rw = 20 + Math.sin(now * 55) * 14;
        c.beginPath(); c.moveTo(hx - rw, hy - 12); c.lineTo(hx + rw, hy - 12); c.stroke();
        c.fillStyle = Math.floor(now * 8) % 2 ? '#ff2a3a' : '#2979ff';
        c.beginPath(); c.arc(hx - 8, hy + 7, 3, 0, TAU); c.fill();
        c.restore();
      }

      // 3-полосная дорога
      const rg = c.createLinearGradient(0, this.roadTop, 0, this.roadBot);
      rg.addColorStop(0, pal.road[0]); rg.addColorStop(1, pal.road[1]);
      c.fillStyle = rg; c.fillRect(0, this.roadTop, W, this.roadH);
      // нижняя обочина (под кнопками)
      c.fillStyle = '#10121e'; c.fillRect(0, this.roadBot, W, H - this.roadBot);
      // отбойник сверху
      c.fillStyle = '#7c8594'; c.fillRect(0, this.roadTop - 6, W, 6);
      c.fillStyle = '#e5e7eb'; c.fillRect(0, this.roadTop + 2, W, 2); c.fillRect(0, this.roadBot - 3, W, 2);
      // пунктирные линии между 3 полосами
      const dashOff = -((this.dist * s) % (6 * s));
      c.fillStyle = 'rgba(255,255,255,0.68)';
      for (let ln = 1; ln <= 2; ln++) {
        const ly = this.roadTop + this.laneH * ln;
        for (let x = dashOff - 6 * s; x < W + 6 * s; x += 6 * s) c.fillRect(x, ly - 1.5, 3 * s, 3);
      }

      // сортируем по глубине Y (верхняя полоса рисуется раньше нижней)
      const drawables = [];
      for (const ob of this.obstacles) {
        drawables.push({ y: this.laneYs[ob.lane], fn: () => this.drawObstacle(c, ob, now) });
      }
      drawables.push({ y: this.laneY(this.copLanePos), fn: () => this.drawCopCar(c, now) });
      drawables.push({ y: this.laneY(this.lanePos), fn: () => this.drawPlayerCar(c, now) });
      drawables.sort((a, b) => a.y - b.y);
      drawables.forEach((d) => d.fn());

      // частицы аварии
      for (const q of this.parts) {
        c.fillStyle = q.col;
        c.globalAlpha = Math.max(0, 1 - q.life / q.max);
        c.beginPath(); c.arc(q.x, q.y, q.r, 0, TAU); c.fill();
      }
      c.globalAlpha = 1;

      this.drawHUD(c, now);
      this.drawMsgs(c);
      c.restore();
    }

    drawPlayerCar(c, now) {
      const s = this.scale * 0.92, sp = this.mySpec;
      const y = this.laneY(this.lanePos);
      CarArt.draw(c, this.car.code, this.playerX - sp.length * s, y, s, {
        rot: this.dist / sp.wheelR, pitch: this.tilt,
        blur: Math.min(1, this.speed / 28),
        tuning: this.car.tuning, lights: this.pal.lights, time: now,
        sirenFast: this.sguTimer > 0,
      });
    }

    drawCopCar(c, now) {
      const idx = Math.min(COP_CARS.length - 1, Math.max(0, this.stars - 1));
      const code = COP_CARS[idx];
      const sp = CarArt.spec(code), s = this.scale * 0.90;
      const x = this.sx(this.dist - this.copDistBehind) - sp.length * s;
      const y = this.laneY(this.copLanePos);

      // сине-красное свечение мигалки ДПС на асфальте
      const fl = Math.floor(now * 11) % 2 === 0;
      const cx = x + sp.length * s * 0.5;
      const glow = c.createRadialGradient(cx, y - 16, 4, cx, y - 10, 68);
      glow.addColorStop(0, fl ? 'rgba(41,121,255,0.52)' : 'rgba(255,42,58,0.52)');
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = glow; c.beginPath(); c.arc(cx, y - 10, 68, 0, TAU); c.fill();

      // если игрок нажал СГУ — мент сзади моргает дальним светом!
      const highBeam = this.copFlashT > 0 && Math.floor(now * 16) % 2 === 0;
      if (highBeam) {
        const frontX = x + sp.length * s;
        const beamY = y - CarArt.height(code) * s * 0.42;
        const hg = c.createLinearGradient(frontX, beamY, frontX + 185, beamY);
        hg.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
        hg.addColorStop(0.4, 'rgba(210, 240, 255, 0.55)');
        hg.addColorStop(1, 'rgba(210, 240, 255, 0)');
        c.fillStyle = hg;
        c.beginPath();
        c.moveTo(frontX - 2, beamY - 6);
        c.lineTo(frontX + 185, beamY - 46);
        c.lineTo(frontX + 185, beamY + 34);
        c.lineTo(frontX - 2, beamY + 6);
        c.closePath(); c.fill();
      }

      CarArt.draw(c, code, x, y, s, {
        rot: (this.dist - this.copDistBehind) / sp.wheelR,
        blur: 0.7,
        tuning: { color: idx >= 3 ? '#15171b' : '#e8ecf2', siren: 'police', headlights: 'xenon', tint: 'bunker' },
        lights: highBeam ? 1.5 : Math.max(0.7, this.pal.lights),
        time: now, sirenFast: true,
      });
      // плашка ДПС над преследователем
      const ty = y - CarArt.height(code) * s - 14;
      c.font = '800 10px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillStyle = fl ? 'rgba(29,111,224,0.88)' : 'rgba(217,38,56,0.88)';
      rr(c, cx - 34, ty - 8, 68, 16, 7); c.fill();
      c.fillStyle = '#fff'; c.fillText(COP_TITLES[idx], cx, ty);
    }

    drawObstacle(c, ob, now) {
      const s = this.scale * 0.90;
      const xRight = this.sx(ob.d), y = this.laneYs[ob.lane];
      // Предупреждение о встречном экипаже ДПС у правого края полосы до его вылета в кадр!
      if (ob.kind === 'oncoming_cop' && xRight - ob.len * s > this.W - 8 && xRight - ob.len * s < this.W + 320) {
        const blink = Math.floor(now * 14) % 2 === 0;
        c.save();
        c.fillStyle = blink ? 'rgba(255,40,60,0.92)' : 'rgba(30,144,255,0.92)';
        rr(c, this.W - 46, y - 24, 40, 20, 7); c.fill();
        c.fillStyle = '#fff'; c.font = '900 12px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('◄ 🚨', this.W - 26, y - 14);
        c.restore();
        return;
      }
      if (xRight < -120 || xRight - ob.len * s > this.W + 120) return;
      if (ob.kind === 'oncoming_cop') {
        const sp = CarArt.spec(ob.code);
        c.save();
        c.translate(xRight, y);
        c.scale(-1, 1); // едет навстречу (влево)!
        CarArt.draw(c, ob.code, 0, 0, s, {
          rot: -ob.d / sp.wheelR, blur: 0.85,
          tuning: { color: '#e8ecf2', siren: 'police', headlights: 'xenon', tint: 'bunker' },
          lights: 1.25, time: now, sirenFast: true,
        });
        c.restore();
      } else if (ob.kind === 'traffic') {
        const sp = CarArt.spec(ob.code);
        CarArt.draw(c, ob.code, xRight - sp.length * s, y, s, {
          rot: ob.d / sp.wheelR, blur: 0.3,
          tuning: { color: ob.color }, lights: this.pal.lights, time: now,
        });
      } else if (ob.kind === 'trash') {
        // перевёрнутый мусорный бак + пакеты и доски
        const x = xRight - ob.len * s, w = ob.len * s;
        c.fillStyle = '#2d6a4f'; rr(c, x + 2, y - 16, w * 0.58, 15, 3); c.fill();
        c.fillStyle = '#1b4332'; c.fillRect(x + 3, y - 18, w * 0.54, 3);
        c.fillStyle = '#1a1a22';
        c.beginPath(); c.arc(x + w * 0.74, y - 6, 6.5, 0, TAU); c.arc(x + w * 0.88, y - 5, 5, 0, TAU); c.fill();
        c.fillStyle = '#c89b3c'; c.fillRect(x + w * 0.55, y - 4, 12, 3);
      } else if (ob.kind === 'tires') {
        // разбросанные покрышки и хлам
        const x = xRight - ob.len * s, w = ob.len * s;
        c.fillStyle = '#14151c';
        for (let i = 0; i < 3; i++) {
          c.beginPath(); c.ellipse(x + 6 + i * 7, y - 4 - (i === 1 ? 4 : 0), 6.5, 4, 0, 0, TAU); c.fill();
          c.strokeStyle = '#4a4e5e'; c.lineWidth = 1.2; c.stroke();
        }
      } else if (ob.kind === 'spikes') {
        // полицейская лента с шипами
        const x = xRight - ob.len * s, w = ob.len * s;
        c.fillStyle = '#111'; c.fillRect(x, y - 6, w, 6);
        c.fillStyle = '#ffd54a';
        for (let px = x + 1; px < x + w - 3; px += 7) c.fillRect(px, y - 6, 3.5, 6);
        c.fillStyle = '#e8ecf2';
        for (let px = x + 2; px < x + w - 2; px += 5) {
          c.beginPath(); c.moveTo(px, y - 6); c.lineTo(px + 1.5, y - 11); c.lineTo(px + 3, y - 6); c.closePath(); c.fill();
        }
      } else {
        // дорожные конусы и барьер
        const x = xRight - ob.len * s, w = ob.len * s;
        c.fillStyle = '#e53935'; c.fillRect(x + 2, y - 15, w - 4, 6);
        c.fillStyle = '#fff'; c.fillRect(x + 6, y - 15, 5, 6); c.fillRect(x + w - 11, y - 15, 5, 6);
        c.fillStyle = '#555'; c.fillRect(x + 4, y - 9, 2.5, 9); c.fillRect(x + w - 6.5, y - 9, 2.5, 9);
        c.fillStyle = '#ff6d00';
        c.beginPath(); c.moveTo(x - 1, y); c.lineTo(x + 3, y - 12); c.lineTo(x + 7, y); c.closePath(); c.fill();
      }
    }

    drawHUD(c, now) {
      const W = this.W;
      // верхняя стеклянная плашка звёзд розыска и банка
      c.fillStyle = 'rgba(12, 15, 28, 0.72)'; rr(c, 10, 10, W - 20, 62, 14); c.fill();
      c.strokeStyle = this.stars >= 4 && Math.floor(now * 6) % 2 ? 'rgba(255,59,77,0.8)' : 'rgba(255,255,255,0.16)';
      c.lineWidth = 1.5; c.stroke();

      // звёзды 1★–5★
      c.textAlign = 'left'; c.textBaseline = 'middle';
      c.font = '900 20px Arial';
      for (let i = 0; i < 5; i++) {
        c.fillStyle = i < this.stars ? '#ffd54a' : 'rgba(255,255,255,0.18)';
        c.fillText('★', 22 + i * 22, 31);
      }
      // множитель
      c.fillStyle = '#2ee07a'; c.font = '900 16px Arial';
      c.fillText(`×${this.stars}`, 138, 31);

      // дистанция и скорость
      c.fillStyle = '#a8b0c8'; c.font = '700 11px Arial';
      c.fillText(`${Math.floor(this.dist)} м · ${Math.round(this.speed * 3.6)} км/ч`, 22, 54);

      // текущий банк (если уйти сейчас)
      c.textAlign = 'right';
      c.fillStyle = '#ffb800'; c.font = '900 18px Arial';
      c.fillText(`+${this.curPayout().toLocaleString('ru-RU')} ₽`, W - 20, 31);
      const nextIdx = this.stars < 5 ? this.stars : -1;
      c.fillStyle = '#60d5ff'; c.font = '700 11px Arial';
      c.fillText(nextIdx >= 0 ? `До ${this.stars + 1}★: ${Math.max(0, Math.ceil(STAR_DIST[nextIdx] - this.dist))} м` : 'МАКС. РОЗЫСК ×5!', W - 20, 54);
    }

    drawMsgs(c) {
      c.textAlign = 'center'; c.textBaseline = 'middle';
      this.msgs.forEach((m, i) => {
        const pop = 1 + 0.35 * Math.max(0, 1 - m.t * 6);
        const a = m.t < 1.0 ? 1 : Math.max(0, 1 - (m.t - 1.0) / 0.5);
        const y = this.roadTop - 22 - m.t * 16 + (i - this.msgs.length + 1) * 28;
        c.save(); c.globalAlpha = a;
        c.font = `900 italic ${Math.round(20 * m.size * pop)}px Arial`;
        c.lineWidth = 5; c.strokeStyle = '#000'; c.strokeText(m.text, this.W / 2, y);
        c.fillStyle = m.color; c.fillText(m.text, this.W / 2, y);
        c.restore();
      });
    }
  }

  return Scene;
})();
