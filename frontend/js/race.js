/* Экран заезда: игровой цикл, рендер сцены (параллакс, машины, частицы) и HUD. */
'use strict';
const RaceScene = (() => {
  const TAU = Math.PI * 2;
  const COL = { me: '#ff6a3d', ghost: '#3d9bff' };

  function rng(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function makeCanvas(w, h, dpr) {
    const c = document.createElement('canvas');
    c.width = Math.ceil(w * dpr); c.height = Math.ceil(h * dpr);
    const x = c.getContext('2d'); x.scale(dpr, dpr);
    return [c, x];
  }
  function rr(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }

  // ---------- Параллакс-слои (3 окружения × 3 времени суток) ----------
  const TIME_PAL = {
    day: {
      sky: ['#5fb4f5', '#a6d8ff', '#dff1ff'],
      cloud: 'rgba(255,255,255,0.9)',
      farSil: '#a9bccf',
      bld: ['#d9d2c3', '#c8c1b3', '#bfc6cc', '#e0d6c2', '#b9b2a6', '#cfc7d6', '#d8c9b0'],
      winOn: '#ffe7a0', winOff: '#5d6f82', winChance: 0.16,
      bush1: '#4f8a36', bush2: '#5f9c40', tree1: '#4c8f2f', tree2: '#6fb24a',
      sidewalk: '#a9a49b', roadTop: '#4b4b54', roadBot: '#2d2d34', line: '#f2f2f2',
      lights: 0, lampGlow: 0,
    },
    sunset: {
      sky: ['#240e4a', '#7c2b88', '#e65c9c', '#ff9e68'],
      cloud: 'rgba(255,170,210,0.55)',
      farSil: '#4a2468',
      bld: ['#47285c', '#572d66', '#3d2252', '#61336d', '#4f2c63', '#3b244e'],
      winOn: '#ffd27d', winOff: '#2a183b', winChance: 0.45,
      bush1: '#2d2444', bush2: '#3a2952', tree1: '#2b2042', tree2: '#442b5e',
      sidewalk: '#523b59', roadTop: '#31233a', roadBot: '#1b1424', line: '#e8c4df',
      lights: 0.65, lampGlow: 0.45,
    },
    night: {
      sky: ['#050816', '#0d1530', '#18244a'],
      cloud: 'rgba(130,150,200,0.16)',
      farSil: '#0e1428',
      bld: ['#181e30', '#1d2438', '#141a2b', '#22283d', '#192033'],
      winOn: '#ffe082', winOff: '#0d1220', winChance: 0.58,
      bush1: '#12211b', bush2: '#172b22', tree1: '#102019', tree2: '#1a3327',
      sidewalk: '#292d38', roadTop: '#1d1f29', roadBot: '#10121a', line: '#9aa4b8',
      lights: 1.0, lampGlow: 0.9,
    },
  };

  function drawLamp(x, px, H, pal) {
    x.fillStyle = pal.lights > 0.5 ? '#353a46' : '#6b6f76';
    x.fillRect(px, H - 120, 4, 120); x.fillRect(px, H - 120, 26, 3);
    x.fillStyle = pal.lampGlow > 0 ? '#fff3c4' : '#d6cfa8';
    x.fillRect(px + 20, H - 117, 10, 4);
    if (pal.lampGlow > 0) {
      x.save();
      const lg = x.createLinearGradient(px + 25, H - 114, px + 25, H);
      lg.addColorStop(0, `rgba(255, 224, 140, ${0.42 * pal.lampGlow})`);
      lg.addColorStop(1, 'rgba(255, 224, 140, 0)');
      x.fillStyle = lg;
      x.beginPath();
      x.moveTo(px + 20, H - 114); x.lineTo(px + 30, H - 114);
      x.lineTo(px + 58, H); x.lineTo(px - 8, H); x.closePath(); x.fill();
      x.restore();
    }
  }

  function buildFar(H, dpr, env, tod) {
    const PW = 1400;
    const [c, x] = makeCanvas(PW, H, dpr);
    const seedMap = { industrial: 31, highway: 53, bridge: 71, airport: 89, village: 103, moscow: 127 };
    const r = rng(seedMap[env] || 7);
    const pal = TIME_PAL[tod] || TIME_PAL.day;

    if (env === 'bridge') {
      // далёкий берег + водная гладь с бликами + вантовые пилоны и тросы
      x.fillStyle = pal.farSil;
      x.beginPath(); x.moveTo(0, H);
      for (let px = 0; px <= PW; px += 50) x.lineTo(px, H - H * (0.20 + 0.10 * Math.sin(px * 0.009) + 0.05 * Math.cos(px * 0.025)));
      x.lineTo(PW, H); x.closePath(); x.fill();
      // река у горизонта
      const waterY = Math.round(H * 0.72);
      const wg = x.createLinearGradient(0, waterY, 0, H);
      wg.addColorStop(0, tod === 'day' ? '#3d79a8' : tod === 'sunset' ? '#6b3b6e' : '#0d1a33');
      wg.addColorStop(1, tod === 'day' ? '#24527a' : tod === 'sunset' ? '#351f4d' : '#070f20');
      x.fillStyle = wg; x.fillRect(0, waterY, PW, H - waterY);
      // блики на воде
      x.fillStyle = tod === 'day' ? 'rgba(255,255,255,0.22)' : tod === 'sunset' ? 'rgba(255,175,115,0.32)' : 'rgba(120,190,255,0.20)';
      for (let i = 0; i < 65; i++) {
        const rx = r() * PW, ry = waterY + 3 + r() * (H - waterY - 6);
        x.fillRect(rx, ry, 16 + r() * 34, 2);
      }
      // 2 гигантских вантовых пилона + веер тросов
      const pylonCol = tod === 'day' ? '#dde3ea' : tod === 'sunset' ? '#58446e' : '#283148';
      const cableCol = tod === 'day' ? 'rgba(225,232,240,0.65)' : tod === 'sunset' ? 'rgba(255,190,150,0.45)' : 'rgba(130,195,255,0.42)';
      for (const px of [350, 1050]) {
        const topY = Math.round(H * 0.06);
        // веер вантов
        x.strokeStyle = cableCol; x.lineWidth = 1.4;
        for (let k = 1; k <= 9; k++) {
          const span = k * 34;
          const anchorY = topY + 12 + k * 7;
          x.beginPath();
          x.moveTo(px - 4, anchorY); x.lineTo(px - span, H);
          x.moveTo(px + 4, anchorY); x.lineTo(px + span, H);
          x.stroke();
        }
        // А-образный пилон
        x.fillStyle = pylonCol;
        x.beginPath();
        x.moveTo(px - 28, H); x.lineTo(px - 8, topY); x.lineTo(px + 8, topY); x.lineTo(px + 28, H);
        x.lineTo(px + 16, H); x.lineTo(px + 3, topY + 26); x.lineTo(px - 3, topY + 26); x.lineTo(px - 16, H);
        x.closePath(); x.fill();
        // перемычка
        x.fillRect(px - 17, H * 0.48, 34, 7);
        x.fillRect(px - 11, H * 0.28, 22, 5);
        // сигнальный маячок и подсветка ночью
        if (pal.lights > 0) {
          x.fillStyle = '#ff2a3a';
          x.beginPath(); x.arc(px, topY - 3, 3.5, 0, TAU); x.fill();
          x.fillStyle = 'rgba(255,42,58,0.28)';
          x.beginPath(); x.arc(px, topY - 3, 10, 0, TAU); x.fill();
        }
      }
      return { c, w: PW, h: H };
    }

    if (env === 'airport') {
      // аэродром: далекая полоса леса + диспетчерская вышка + ангары + силуэты самолётов
      x.fillStyle = pal.farSil;
      x.fillRect(0, H - H * 0.16, PW, H * 0.16);
      for (let px = 20; px < PW - 100;) {
        const t = r();
        if (t < 0.36) { // арочный ангар
          const w = 150 + r() * 80, h = H * (0.34 + r() * 0.14);
          x.fillStyle = tod === 'day' ? '#9aa4b0' : tod === 'sunset' ? '#48385c' : '#222a3d';
          x.beginPath();
          x.moveTo(px, H); x.lineTo(px, H - h * 0.55);
          x.quadraticCurveTo(px + w / 2, H - h * 1.15, px + w, H - h * 0.55);
          x.lineTo(px + w, H); x.closePath(); x.fill();
          // ворота ангара
          x.fillStyle = 'rgba(0,0,0,0.28)';
          x.fillRect(px + 22, H - h * 0.52, w - 44, h * 0.52);
          x.fillStyle = 'rgba(255,255,255,0.08)';
          for (let gx = px + 28; gx < px + w - 26; gx += 12) x.fillRect(gx, H - h * 0.52, 2, h * 0.52);
          px += w + 35 + r() * 35;
        } else if (t < 0.62) { // диспетчерская вышка КДП с радаром
          const h = H * 0.78, cx = px + 26;
          x.fillStyle = tod === 'day' ? '#c5ccd4' : tod === 'sunset' ? '#523d66' : '#262f46';
          x.fillRect(cx - 10, H - h * 0.78, 20, h * 0.78);
          // кабина трапецией
          x.beginPath();
          x.moveTo(cx - 24, H - h); x.lineTo(cx + 24, H - h);
          x.lineTo(cx + 16, H - h * 0.76); x.lineTo(cx - 16, H - h * 0.76); x.closePath(); x.fill();
          // панорамное остекление
          x.fillStyle = pal.lights > 0 ? '#6ce5ff' : '#355c7d';
          x.fillRect(cx - 19, H - h + 6, 38, 12);
          // радарная тарелка
          x.strokeStyle = tod === 'day' ? '#667' : '#8aa2c8'; x.lineWidth = 2;
          x.beginPath(); x.moveTo(cx, H - h); x.lineTo(cx, H - h - 14);
          x.arc(cx, H - h - 16, 10, Math.PI * 0.15, Math.PI * 0.85); x.stroke();
          if (pal.lights > 0) {
            x.fillStyle = '#ff3030'; x.beginPath(); x.arc(cx + 18, H - h - 3, 3, 0, TAU); x.fill();
          }
          px += 95 + r() * 55;
        } else { // припаркованный авиалайнер
          const sy = H - 22, len = 115;
          x.fillStyle = tod === 'day' ? '#dce2e8' : tod === 'sunset' ? '#6a557c' : '#323d56';
          // фюзеляж
          rr(x, px, sy - 10, len, 15, 7); x.fill();
          // киль (хвост)
          x.beginPath();
          x.moveTo(px + 6, sy - 8); x.lineTo(px - 6, sy - 34); x.lineTo(px + 12, sy - 34); x.lineTo(px + 26, sy - 8);
          x.closePath(); x.fill();
          // полоса авиакомпании + иллюминаторы
          x.fillStyle = '#c62828'; x.fillRect(px + 10, sy - 3, len - 22, 3);
          x.fillStyle = pal.lights > 0 ? '#ffe599' : '#263849';
          for (let wx = px + 26; wx < px + len - 20; wx += 7) x.fillRect(wx, sy - 7, 3, 3);
          // шасси
          x.fillStyle = '#1b1d24';
          x.fillRect(px + 54, sy + 5, 4, 15); x.fillRect(px + len - 22, sy + 5, 3, 15);
          if (pal.lights > 0) {
            x.fillStyle = '#38ff7a'; x.beginPath(); x.arc(px + len - 3, sy - 3, 2.5, 0, TAU); x.fill();
          }
          px += len + 50 + r() * 45;
        }
      }
      return { c, w: PW, h: H };
    }

    if (env === 'village') {
      // деревня: мягкие поля/холмы, далёкий лес, водонапорная башня, ЛЭП и купола
      x.fillStyle = tod === 'day' ? '#6e9c58' : tod === 'sunset' ? '#493554' : '#131d24';
      x.beginPath(); x.moveTo(0, H);
      for (let px = 0; px <= PW; px += 40) x.lineTo(px, H - H * (0.24 + 0.11 * Math.sin(px * 0.007) + 0.05 * Math.cos(px * 0.019)));
      x.lineTo(PW, H); x.closePath(); x.fill();
      // дальняя полоса леса
      x.fillStyle = pal.tree1;
      for (let px = 0; px < PW; px += 22) {
        const th = H * (0.18 + r() * 0.16);
        x.beginPath(); x.arc(px + 10, H - th * 0.55, th * 0.55, 0, TAU); x.fill();
      }
      // водонапорная башня Рожновского + силосные башни
      for (let px = 160; px < PW - 80; px += 430) {
        const th = H * 0.72;
        x.fillStyle = tod === 'day' ? '#7b8794' : '#352b44';
        x.fillRect(px - 6, H - th * 0.7, 12, th * 0.7);
        x.fillRect(px - 14, H - th, 28, th * 0.34);
        x.beginPath(); x.moveTo(px - 17, H - th); x.lineTo(px, H - th - 14); x.lineTo(px + 17, H - th); x.closePath(); x.fill();
      }
      return { c, w: PW, h: H };
    }

    if (env === 'moscow') {
      // мегаполис «Сити»: высокие стеклянные небоскрёбы, шпили и неоновые линии
      x.fillStyle = pal.farSil;
      for (let px = 0; px < PW;) { const w = 50 + r() * 65, h = H * (0.35 + r() * 0.35); x.fillRect(px, H - h, w + 1, h); px += w; }
      const glassCols = tod === 'day'
        ? ['#4b7096', '#3d5e80', '#5f84a8', '#445973']
        : tod === 'sunset'
          ? ['#342552', '#472a5c', '#2b244a', '#522f59']
          : ['#121d38', '#162447', '#1c1840', '#10243d'];
      const neonCols = ['#00e5ff', '#ff2e93', '#ffb800', '#7c4dff'];
      for (let px = 8; px < PW - 50;) {
        const w = 52 + Math.floor(r() * 48);
        const h = Math.floor(H * (0.55 + r() * 0.42)), y = H - h;
        if (px + w > PW - 6) break;
        const style = r();
        x.fillStyle = glassCols[Math.floor(r() * glassCols.length)];
        if (style < 0.35) { // скошенная вершина
          x.beginPath(); x.moveTo(px, H); x.lineTo(px, y + 18); x.lineTo(px + w, y); x.lineTo(px + w, H); x.closePath(); x.fill();
        } else if (style < 0.65) { // ступенчатая башня
          x.fillRect(px, y + 22, w, h - 22);
          x.fillRect(px + 8, y + 8, w - 16, 16);
          x.fillRect(px + w * 0.3, y - 6, w * 0.4, 16);
        } else {
          x.fillRect(px, y, w, h);
        }
        // сетка стеклянных окон
        const stepX = 9, stepY = 10;
        for (let yy = y + 20; yy < H - 8; yy += stepY) {
          for (let xx = px + 5; xx < px + w - 6; xx += stepX) {
            x.fillStyle = r() < pal.winChance + 0.12 ? (r() < 0.3 ? '#8be9ff' : pal.winOn) : 'rgba(255,255,255,0.06)';
            x.fillRect(xx, yy, 5, 5);
          }
        }
        // неоновая полоса на крыше / ребре в закат и ночь
        if (pal.lights > 0) {
          const nc = neonCols[Math.floor(r() * neonCols.length)];
          x.fillStyle = nc;
          x.fillRect(px + 2, y + 18, w - 4, 2.5);
          if (r() < 0.5) x.fillRect(px + 2, y + 18, 2, h * 0.6);
        }
        // шпиль с маячком
        if (r() < 0.55) {
          const sx = px + w * 0.5;
          x.strokeStyle = tod === 'day' ? '#9cb2c9' : '#50648a'; x.lineWidth = 1.6;
          x.beginPath(); x.moveTo(sx, y); x.lineTo(sx, Math.max(4, y - 24)); x.stroke();
          if (pal.lights > 0) {
            x.fillStyle = '#ff2a4b'; x.beginPath(); x.arc(sx, Math.max(4, y - 24), 2.8, 0, TAU); x.fill();
          }
        }
        px += w + 6 + Math.floor(r() * 18);
      }
      return { c, w: PW, h: H };
    }

    if (env === 'highway') {
      // далёкие холмы и ЛЭП
      x.fillStyle = pal.farSil;
      x.beginPath(); x.moveTo(0, H);
      for (let px = 0; px <= PW; px += 40) x.lineTo(px, H - H * (0.28 + 0.18 * Math.sin(px * 0.008) + 0.08 * Math.cos(px * 0.02)));
      x.lineTo(PW, H); x.closePath(); x.fill();
      // дальний лес
      x.fillStyle = pal.tree1;
      for (let px = 0; px < PW; px += 18) {
        const th = H * (0.22 + r() * 0.16);
        x.beginPath(); x.moveTo(px, H); x.lineTo(px + 10, H - th); x.lineTo(px + 20, H); x.closePath(); x.fill();
      }
      // опоры ЛЭП
      x.strokeStyle = tod === 'day' ? '#606d7a' : '#261e38'; x.lineWidth = 1.6;
      for (let px = 120; px < PW; px += 350) {
        const th = H * 0.78;
        x.beginPath();
        x.moveTo(px - 14, H); x.lineTo(px - 4, H - th); x.lineTo(px + 4, H - th); x.lineTo(px + 14, H);
        x.moveTo(px - 26, H - th * 0.82); x.lineTo(px + 26, H - th * 0.82);
        x.moveTo(px - 20, H - th * 0.62); x.lineTo(px + 20, H - th * 0.62);
        x.stroke();
      }
      return { c, w: PW, h: H };
    }

    if (env === 'industrial') {
      // силуэт заводов + трубы ТЭЦ + краны
      x.fillStyle = pal.farSil;
      for (let px = 0; px < PW;) { const w = 60 + r() * 100, h = H * (0.24 + r() * 0.25); x.fillRect(px, H - h, w + 1, h); px += w; }
      for (let px = 10; px < PW - 80;) {
        const t = r();
        if (t < 0.45) { // цех / ангар
          const w = 110 + r() * 80, h = H * (0.35 + r() * 0.22);
          x.fillStyle = pal.bld[Math.floor(r() * pal.bld.length)];
          x.fillRect(px, H - h, w, h);
          x.fillStyle = pal.winOn;
          for (let wx = px + 10; wx < px + w - 16; wx += 18) if (r() < pal.winChance + 0.2) x.fillRect(wx, H - h + 10, 11, 16);
          px += w + 16;
        } else if (t < 0.78) { // труба ТЭЦ
          const h = H * (0.75 + r() * 0.22);
          x.fillStyle = tod === 'day' ? '#b8bcc2' : '#3a2d4a';
          x.beginPath(); x.moveTo(px, H); x.lineTo(px + 6, H - h); x.lineTo(px + 16, H - h); x.lineTo(px + 22, H); x.closePath(); x.fill();
          // красно-белые полосы
          x.fillStyle = '#c62828';
          x.fillRect(px + 5, H - h + 6, 12, 8); x.fillRect(px + 4, H - h + 22, 14, 8);
          if (pal.lights > 0) { // сигнальный маяк
            x.fillStyle = '#ff2a2a'; x.beginPath(); x.arc(px + 11, H - h - 2, 3, 0, TAU); x.fill();
          }
          px += 52 + r() * 40;
        } else { // башенный / портовый кран
          const h = H * 0.85;
          x.strokeStyle = tod === 'day' ? '#d4822a' : '#4a3358'; x.lineWidth = 2.2;
          x.beginPath();
          x.moveTo(px + 10, H); x.lineTo(px + 10, H - h); x.moveTo(px + 20, H); x.lineTo(px + 20, H - h);
          x.moveTo(px - 10, H - h + 8); x.lineTo(px + 85, H - h + 8); x.moveTo(px + 15, H - h - 10); x.lineTo(px + 85, H - h + 8);
          x.stroke();
          px += 110 + r() * 50;
        }
      }
      return { c, w: PW, h: H };
    }

    // city: панельки
    x.fillStyle = pal.farSil;
    for (let px = 0; px < PW;) { const w = 40 + r() * 80, h = H * (0.2 + r() * 0.25); x.fillRect(px, H - h, w + 1, h); px += w; }
    for (let px = 4; px < PW - 60;) {
      const w = 80 + Math.floor(r() * 70), h = Math.floor(H * (0.45 + r() * 0.5)), y = H - h;
      if (px + w > PW - 4) break;
      x.fillStyle = pal.bld[Math.floor(r() * pal.bld.length)];
      x.fillRect(px, y, w, h);
      x.fillStyle = 'rgba(0,0,0,0.08)';
      for (let yy = y + 14; yy < H; yy += 14) x.fillRect(px, yy, w, 1);
      const cols = Math.max(2, Math.floor((w - 10) / 13)), cw = (w - 10) / cols;
      for (let yy = y + 5; yy < H - 12; yy += 14) {
        for (let i = 0; i < cols; i++) {
          x.fillStyle = r() < pal.winChance ? pal.winOn : pal.winOff;
          x.fillRect(px + 6 + i * cw, yy, cw - 5, 7);
        }
      }
      if (r() < 0.5) {
        x.fillStyle = tod === 'day' ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.3)';
        const bx = px + 6 + Math.floor(r() * (cols - 1)) * cw;
        for (let yy = y + 12; yy < H - 12; yy += 14) x.fillRect(bx - 2, yy, cw * 2, 3);
      }
      x.fillStyle = 'rgba(0,0,0,0.28)'; x.fillRect(px - 2, y - 3, w + 4, 4);
      x.fillStyle = 'rgba(0,0,0,0.16)'; x.fillRect(px + w - 8, y, 8, h);
      if (r() < 0.6) {
        x.strokeStyle = tod === 'day' ? '#555' : '#251c35'; x.lineWidth = 1.2; x.beginPath();
        const ax = px + w * (0.2 + r() * 0.6);
        x.moveTo(ax, y - 3); x.lineTo(ax, y - 18); x.moveTo(ax - 7, y - 13); x.lineTo(ax + 7, y - 13); x.stroke();
      }
      px += w + 6 + Math.floor(r() * 30);
    }
    return { c, w: PW, h: H };
  }

  function buildMid(H, dpr, env, tod) {
    const PW = 1100;
    const [c, x] = makeCanvas(PW, H, dpr);
    const seedMap = { industrial: 41, highway: 67, bridge: 79, airport: 97, village: 109, moscow: 131 };
    const r = rng(seedMap[env] || 13);
    const pal = TIME_PAL[tod] || TIME_PAL.day;

    if (env === 'bridge') {
      // перила моста, стойки, мачты освещения и речные щиты
      const railCol = tod === 'day' ? '#9fa9b5' : tod === 'sunset' ? '#4f4066' : '#2a334a';
      x.fillStyle = railCol;
      x.fillRect(0, H - 30, PW, 4);
      x.fillRect(0, H - 17, PW, 4);
      for (let px = 0; px < PW; px += 28) x.fillRect(px, H - 32, 4, 32);
      // красно-белые маркеры безопасности
      for (let px = 14; px < PW; px += 140) {
        x.fillStyle = '#e53935'; x.fillRect(px, H - 24, 14, 7);
        x.fillStyle = '#f5f5f5'; x.fillRect(px + 14, H - 24, 14, 7);
      }
      // мачты фонарей моста
      for (let px = 45; px < PW - 40; px += 155) drawLamp(x, px, H, pal);
      return { c, w: PW, h: H };
    }

    if (env === 'airport') {
      // сетка-забор, таблички ВПП, ветроуказатель, синие/оранжевые огни ВПП и прожекторы
      x.strokeStyle = tod === 'day' ? 'rgba(130,140,152,0.7)' : 'rgba(90,102,126,0.5)';
      x.lineWidth = 1.4;
      for (let px = 0; px < PW; px += 38) {
        x.beginPath(); x.moveTo(px, H); x.lineTo(px, H - 34); x.stroke();
      }
      x.beginPath(); x.moveTo(0, H - 32); x.lineTo(PW, H - 32); x.moveTo(0, H - 16); x.lineTo(PW, H - 16); x.stroke();
      const rwySigns = ['RWY 27L', 'ВПП 09', 'A3 →', 'DRAG 402', 'B1'];
      for (let px = 25; px < PW - 90;) {
        const t = r();
        if (t < 0.42) { // табличка ВПП жёлто-чёрная
          x.fillStyle = '#f5b800'; x.fillRect(px, H - 26, 68, 22);
          x.strokeStyle = '#111'; x.lineWidth = 2; x.strokeRect(px, H - 26, 68, 22);
          x.fillStyle = '#111'; x.font = '900 11px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle';
          x.fillText(rwySigns[Math.floor(r() * rwySigns.length)], px + 34, H - 15);
          px += 115 + r() * 45;
        } else if (t < 0.72) { // прожекторная мачта
          drawLamp(x, px, H, pal);
          px += 105 + r() * 45;
        } else { // ветроуказатель-«колдун»
          x.fillStyle = '#88929e'; x.fillRect(px + 10, H - 72, 3, 72);
          for (let s = 0; s < 5; s++) {
            x.fillStyle = s % 2 === 0 ? '#ff5722' : '#f5f5f5';
            x.fillRect(px + 13 + s * 7, H - 71 + s * 1.2, 7, 13 - s * 1.3);
          }
          px += 120 + r() * 55;
        }
      }
      // огни края рулёжки вдоль полосы
      for (let px = 18; px < PW; px += 62) {
        x.fillStyle = '#263238'; x.fillRect(px - 2, H - 9, 4, 9);
        x.fillStyle = pal.lights > 0 ? '#29b6f6' : '#0277bd';
        x.beginPath(); x.arc(px, H - 11, 3.2, 0, TAU); x.fill();
        if (pal.lights > 0) {
          x.fillStyle = 'rgba(41,182,246,0.32)';
          x.beginPath(); x.arc(px, H - 11, 10, 0, TAU); x.fill();
        }
      }
      return { c, w: PW, h: H };
    }

    if (env === 'village') {
      // деревня: штакетник, деревянные избы с трубами и тёплыми окнами, стога сена, берёзы
      for (let px = 0; px < PW; px += 18) {
        x.fillStyle = r() < 0.5 ? pal.bush1 : pal.bush2;
        x.beginPath(); x.arc(px, H - 5, 10 + r() * 7, 0, TAU); x.fill();
      }
      // деревянный забор-штакетник
      const fCol = tod === 'day' ? '#8c6b48' : tod === 'sunset' ? '#4a323c' : '#261e26';
      x.fillStyle = fCol;
      x.fillRect(0, H - 18, PW, 3); x.fillRect(0, H - 8, PW, 3);
      for (let px = 0; px < PW; px += 10) x.fillRect(px, H - 24, 4, 24);
      const signs = ['ДУБРОВКА', 'СЕЛЬПО', 'ОСТОРОЖНО', '402 М'];
      for (let px = 18; px < PW - 110;) {
        const t = r();
        if (t < 0.36) { // деревянная изба
          const w = 78 + r() * 26, h = 44 + r() * 14, y = H - h;
          x.fillStyle = tod === 'day' ? '#9e7043' : tod === 'sunset' ? '#52363e' : '#2b2029';
          x.fillRect(px, y, w, h);
          // горизонтальные брёвна
          x.fillStyle = 'rgba(0,0,0,0.18)';
          for (let ly = y + 6; ly < H; ly += 6) x.fillRect(px, ly, w, 1);
          // двускатная крыша + печная труба
          x.fillStyle = tod === 'day' ? '#6d3b2e' : tod === 'sunset' ? '#3d2236' : '#1d1624';
          x.beginPath(); x.moveTo(px - 8, y); x.lineTo(px + w / 2, y - 28); x.lineTo(px + w + 8, y); x.closePath(); x.fill();
          x.fillStyle = tod === 'day' ? '#8b3e30' : '#2e1d2a';
          x.fillRect(px + w * 0.68, y - 26, 9, 18);
          // окна с белыми наличниками
          for (const ox of [px + 14, px + w - 28]) {
            x.fillStyle = tod === 'day' ? '#e8e4dc' : '#6e6a78';
            x.fillRect(ox - 2, y + 12, 16, 18);
            x.fillStyle = r() < pal.winChance + 0.35 ? '#ffd466' : pal.winOff;
            x.fillRect(ox, y + 14, 12, 14);
          }
          px += w + 28 + r() * 35;
        } else if (t < 0.62) { // берёза
          const h = 60 + r() * 44, tx = px + 14;
          x.fillStyle = pal.tree1;
          for (let i = 0; i < 6; i++) { x.beginPath(); x.arc(tx + (r() - 0.5) * 32, H - h + (r() - 0.3) * 26, 11 + r() * 9, 0, TAU); x.fill(); }
          x.fillStyle = tod === 'day' ? '#f4f1ea' : '#7b7888'; x.fillRect(tx - 3, H - h + 10, 6, h - 10);
          x.fillStyle = '#222';
          for (let yy = H - h + 16; yy < H - 4; yy += 9 + r() * 5) x.fillRect(tx - 3 + (r() < 0.5 ? 0 : 2), yy, 4, 2);
          px += 52 + r() * 28;
        } else if (t < 0.84) { // рулоны сена
          x.fillStyle = tod === 'day' ? '#cfa44c' : tod === 'sunset' ? '#7a5242' : '#3a3026';
          for (let k = 0; k < 2; k++) {
            x.beginPath(); x.arc(px + 18 + k * 28, H - 15, 14, 0, TAU); x.fill();
            x.strokeStyle = 'rgba(0,0,0,0.22)'; x.lineWidth = 1.5;
            x.beginPath(); x.arc(px + 18 + k * 28, H - 15, 8, 0, TAU); x.stroke();
          }
          px += 78 + r() * 35;
        } else { // указатель деревни
          x.fillStyle = '#666'; x.fillRect(px + 34, H - 56, 3, 56);
          x.fillStyle = '#f2f2f2'; x.fillRect(px, H - 76, 72, 22);
          x.strokeStyle = '#222'; x.lineWidth = 2; x.strokeRect(px, H - 76, 72, 22);
          x.fillStyle = '#111'; x.font = '900 10px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle';
          x.fillText(signs[Math.floor(r() * signs.length)], px + 36, H - 65);
          px += 96 + r() * 36;
        }
      }
      return { c, w: PW, h: H };
    }

    if (env === 'moscow') {
      // мегаполис «Сити»: современный парапет, неоновые пилоны, стеклянные остановки и LED-фонари
      x.fillStyle = tod === 'day' ? '#727d8c' : '#232b40';
      x.fillRect(0, H - 16, PW, 16);
      if (pal.lights > 0) {
        x.fillStyle = 'rgba(0,229,255,0.45)';
        x.fillRect(0, H - 16, PW, 2);
      }
      const signs = ['СИТИ', 'DRAG', 'TURBO', 'NIGHT', '402 М'];
      for (let px = 22; px < PW - 90;) {
        const t = r();
        if (t < 0.44) { // современный фонарь
          drawLamp(x, px, H, pal);
          px += 82 + r() * 36;
        } else if (t < 0.74) { // неоновый сити-лайт пилон
          x.fillStyle = '#1d2236'; x.fillRect(px, H - 78, 38, 62);
          const col = r() < 0.5 ? '#00d4ff' : '#ff2e93';
          x.fillStyle = pal.lights > 0 ? col : '#224a70';
          x.fillRect(px + 4, H - 74, 30, 50);
          x.fillStyle = '#fff'; x.font = '900 10px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle';
          x.fillText(signs[Math.floor(r() * signs.length)], px + 19, H - 49);
          px += 78 + r() * 45;
        } else { // стеклянная остановка + деревья в кадках
          x.fillStyle = tod === 'day' ? 'rgba(180,220,245,0.45)' : 'rgba(90,175,235,0.22)';
          x.fillRect(px, H - 44, 72, 28);
          x.strokeStyle = tod === 'day' ? '#4a5568' : '#7a92b8'; x.lineWidth = 2;
          x.strokeRect(px, H - 44, 72, 28);
          x.fillStyle = '#2a3347'; x.fillRect(px - 4, H - 47, 80, 4);
          px += 105 + r() * 45;
        }
      }
      return { c, w: PW, h: H };
    }

    if (env === 'highway') {
      // сосны, дорожные указатели, отбойник и фонари
      for (let px = 0; px < PW; px += 18) {
        x.fillStyle = r() < 0.5 ? pal.bush1 : pal.bush2;
        x.beginPath(); x.arc(px, H - 6, 11 + r() * 7, 0, TAU); x.fill();
      }
      const signs = ['МОСКВА →', 'КАЗАНЬ 402', 'АЗС 500м', 'ВОЛГА'];
      for (let px = 20; px < PW - 100;) {
        const t = r();
        if (t < 0.58) { // ель/сосна
          const h = 65 + r() * 55, tx = px + 14;
          x.fillStyle = tod === 'day' ? '#5c4028' : '#241818';
          x.fillRect(tx - 3, H - 26, 6, 26);
          for (let j = 0; j < 4; j++) {
            const w = 26 - j * 4, y0 = H - 20 - j * (h * 0.22);
            x.fillStyle = j % 2 ? pal.tree2 : pal.tree1;
            x.beginPath(); x.moveTo(tx - w, y0); x.lineTo(tx, y0 - h * 0.32); x.lineTo(tx + w, y0); x.closePath(); x.fill();
          }
          px += 42 + r() * 24;
        } else if (t < 0.82) {
          drawLamp(x, px, H, pal);
          px += 75 + r() * 40;
        } else { // зелёный указатель трассы
          x.fillStyle = '#666'; x.fillRect(px + 12, H - 62, 3, 62); x.fillRect(px + 74, H - 62, 3, 62);
          x.fillStyle = '#146b3a'; x.fillRect(px, H - 96, 88, 34);
          x.strokeStyle = '#eee'; x.lineWidth = 2; x.strokeRect(px, H - 96, 88, 34);
          x.fillStyle = '#fff'; x.font = '900 12px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle';
          x.fillText(signs[Math.floor(r() * signs.length)], px + 44, H - 79);
          px += 120 + r() * 40;
        }
      }
      // отбойник
      x.fillStyle = tod === 'day' ? '#8c949e' : '#3a404f';
      x.fillRect(0, H - 15, PW, 5);
      return { c, w: PW, h: H };
    }

    if (env === 'industrial') {
      // бетонный забор ПО-2 (ромбики) + фонари + контейнеры
      const fenceCol = tod === 'day' ? '#95989e' : tod === 'sunset' ? '#493757' : '#262b38';
      x.fillStyle = fenceCol; x.fillRect(0, H - 30, PW, 30);
      x.strokeStyle = 'rgba(0,0,0,0.22)'; x.lineWidth = 1;
      for (let px = 0; px < PW; px += 24) {
        x.strokeRect(px, H - 30, 24, 30);
        x.strokeRect(px + 6, H - 23, 12, 14);
      }
      for (let px = 30; px < PW - 90;) {
        const t = r();
        if (t < 0.45) {
          drawLamp(x, px, H, pal);
          px += 85 + r() * 45;
        } else if (t < 0.8) { // морской контейнер
          const cols = tod === 'day' ? ['#b83227', '#1e5b8c', '#c7831e'] : ['#521d2b', '#1a2f52', '#5c3c1e'];
          x.fillStyle = cols[Math.floor(r() * cols.length)];
          x.fillRect(px, H - 62, 84, 34);
          x.fillStyle = 'rgba(0,0,0,0.2)';
          for (let gx = px + 6; gx < px + 80; gx += 8) x.fillRect(gx, H - 60, 2, 30);
          px += 105 + r() * 40;
        } else { // цистерна
          x.fillStyle = tod === 'day' ? '#cfd4db' : '#383c4c';
          rr(x, px, H - 66, 76, 36, 16); x.fill();
          x.fillStyle = '#c62828'; x.fillRect(px + 14, H - 52, 48, 8);
          px += 100 + r() * 40;
        }
      }
      return { c, w: PW, h: H };
    }

    // city: кусты, берёзы, фонари, гаражи, билборды
    for (let px = 0; px < PW; px += 18) {
      x.fillStyle = r() < 0.5 ? pal.bush1 : pal.bush2;
      x.beginPath(); x.arc(px, H - 6, 12 + r() * 8, 0, TAU); x.fill();
    }
    const ads = ['ЖИГУЛИ', 'КВАС', 'ШИНОМОНТАЖ', 'ЗАПЧАСТИ', 'ДРАГ 402м', 'ШАУРМА'];
    for (let px = 20; px < PW - 110;) {
      const t = r();
      if (t < 0.4) { // берёза
        const h = 60 + r() * 50, tx = px + 10;
        x.fillStyle = pal.tree1;
        for (let i = 0; i < 7; i++) { x.beginPath(); x.arc(tx + (r() - 0.5) * 34, H - h + (r() - 0.3) * 30, 12 + r() * 10, 0, TAU); x.fill(); }
        x.fillStyle = pal.tree2;
        for (let i = 0; i < 4; i++) { x.beginPath(); x.arc(tx + (r() - 0.5) * 26, H - h + (r() - 0.6) * 24, 8 + r() * 7, 0, TAU); x.fill(); }
        x.fillStyle = tod === 'day' ? '#f4f1ea' : '#7b7888'; x.fillRect(tx - 3, H - h + 10, 6, h - 10);
        x.fillStyle = '#222';
        for (let yy = H - h + 16; yy < H - 4; yy += 9 + r() * 6) x.fillRect(tx - 3 + (r() < 0.5 ? 0 : 2), yy, 4, 2);
        px += 46 + r() * 30;
      } else if (t < 0.65) { // фонарь
        drawLamp(x, px, H, pal);
        px += 60 + r() * 40;
      } else if (t < 0.85) { // гаражи-ракушки
        const n = 2 + Math.floor(r() * 3);
        const cols = tod === 'day' ? ['#7d5a3c', '#5f6e7a', '#8a3b2f', '#4d6b4a'] : ['#3d2b3b', '#2b3245', '#4a242c', '#253831'];
        for (let i = 0; i < n; i++) {
          x.fillStyle = cols[Math.floor(r() * cols.length)];
          x.fillRect(px + i * 42, H - 34, 40, 34);
          x.fillStyle = 'rgba(0,0,0,0.3)'; x.fillRect(px + i * 42 + 6, H - 28, 28, 28);
          x.fillStyle = 'rgba(255,255,255,0.12)'; x.fillRect(px + i * 42, H - 36, 40, 3);
        }
        px += n * 42 + 20 + r() * 30;
      } else { // билборд
        x.fillStyle = '#444'; x.fillRect(px + 14, H - 70, 4, 70); x.fillRect(px + 72, H - 70, 4, 70);
        x.fillStyle = r() < 0.5 ? '#c62828' : '#1565c0'; x.fillRect(px, H - 110, 90, 42);
        x.strokeStyle = '#eee'; x.lineWidth = 3; x.strokeRect(px, H - 110, 90, 42);
        x.fillStyle = '#fff'; x.font = '900 13px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle';
        x.fillText(ads[Math.floor(r() * ads.length)], px + 45, H - 89);
        px += 120 + r() * 40;
      }
    }
    return { c, w: PW, h: H };
  }

  function drawLayer(c, layer, offPx, y, W) {
    let ox = Math.floor(-(((offPx % layer.w) + layer.w) % layer.w));
    const iy = Math.round(y);
    if (layer.tiles) {
      for (; ox < W; ox += layer.w) {
        for (let i = 0; i < layer.tiles.length; i++) {
          const tl = layer.tiles[i];
          const dx = Math.floor(ox + tl.x);
          if (dx + tl.w < 0 || dx > W) continue;
          c.drawImage(tl.c, dx, iy, Math.ceil(tl.w), layer.h);
        }
      }
      return;
    }
    for (; ox < W; ox += layer.w) c.drawImage(layer.c, Math.floor(ox), iy, layer.w, layer.h);
  }

  /** Разбивает широкий параллакс-слой на безопасные для мобильных GPU тайлы (<= 1800px) */
  function makeTiledLayer(PW, H, dpr, drawFn) {
    const MAX_TILE = 1800;
    const tiles = [];
    for (let tx = 0; tx < PW; tx += MAX_TILE) {
      const tw = Math.min(MAX_TILE, PW - tx);
      const [c, x] = makeCanvas(tw, H, dpr);
      x.save();
      x.translate(-tx, 0);
      drawFn(x, tx, tw, H, PW);
      x.restore();
      tiles.push({ c, x: tx, w: tw });
    }
    return { tiles, w: PW, h: H };
  }

  // ---------- Модульные спрайт-пропы для карты «🏢 Район» (city) ----------
  const PROP_CACHE = {};
  let propsLoadListeners = [];
  const CITY_PROPS = [
    // дальний план
    'panel_14', 'panel_9', 'panel_5', 'boiler_house', 'fire_station', 'polyclinic', 'dk_cinema', 'school_2f', 'house_2f_brick',
    // средний план
    'arch_courtyard', 'playground_rocket', 'workout_bball', 'kiosk_shop', 'trash_shed', 'universam',
    'garages_brick3', 'garages_metal3', 'estakada', 'shinomontazh', 'tires_stack', 'heat_pipe_arch',
    'transformer', 'fence_po2', 'mini_market', 'kiosk_blue', 'billboard', 'gas_pylon', 'garage_tires', 'kiosk_atm',
    // природа (общая)
    'tree_poplar', 'tree_birch', 'bush',
    // ближний план
    'street_lamp', 'bus_stop', 'fence_pedestrian', 'traffic_light', 'road_signs', 'scooters_rack',
    'lamp_camera', 'barrier_gate', 'speed_camera', 'barrier_plastic',
  ];

  function loadProp(name) {
    if (!PROP_CACHE[name]) {
      const im = new Image();
      const notify = () => {
        propsLoadListeners.forEach((fn) => { try { fn(name); } catch (_) {} });
      };
      im.onload = notify;
      im.onerror = () => { im._failed = true; notify(); };
      im.src = `img/props/${name}.webp`;
      PROP_CACHE[name] = im;
    }
    return PROP_CACHE[name];
  }

  const IND_PROPS = [
    // дальний план
    'ind_cooling_tower', 'ind_chimney', 'ind_silos', 'ind_pylon', 'ind_factory_brick', 'ind_hangar', 'boiler_house',
    // средний план + трубы
    'ind_tank', 'ind_crane', 'ind_containers', 'heat_pipe_arch', 'ind_rail_tank', 'transformer',
    'ind_gate_wire', 'ind_kpp', 'garages_metal3',
    'ind_pipe_high', 'ind_pipe_catwalk', 'ind_pipe_valves', 'ind_pipe_insulated', 'ind_pipe_triple', 'ind_pipe_thick',
    // ближний план на тротуаре
    'ind_floodlight', 'fence_po2', 'street_lamp', 'ind_spool_barrels', 'ind_pipes_scrap',
    'rail_crossing', 'barrier_concrete', 'barrier_plastic', 'tires_stack',
  ];

  const HW_PROPS = [
    // дальний план
    'hw_hills', 'hw_forest_pine', 'hw_forest_mixed', 'hw_spruce_group', 'ind_pylon', 'hw_cell_tower',
    // средний план
    'hw_azs', 'hw_motel', 'hw_overpass', 'hw_dps_station', 'hw_autoservice', 'hw_garage_brick', 'hw_traktir',
    'hw_semi_truck', 'gas_pylon', 'cafe_wood', 'fruit_stall', 'city_stele', 'billboard',
    'tree_pine', 'tree_birch', 'tree_spruce',
    // ближний план на обочине
    'hw_guardrail_long', 'hw_noise_wall', 'hw_hedge', 'hw_gantry', 'hw_lamp_double',
    'sign_moscow', 'km_post', 'speed_camera',
  ];

  function propsListReady(list) {
    let ok = 0;
    for (let i = 0; i < list.length; i++) {
      const im = PROP_CACHE[list[i]];
      if (!im) return false;
      if (im.complete && im.naturalWidth > 0) ok++;
      else if (!im._failed) return false;
    }
    return ok >= Math.ceil(list.length * 0.8);
  }
  function cityPropsReady() { return propsListReady(CITY_PROPS); }
  function indPropsReady() { return propsListReady(IND_PROPS); }
  function hwPropsReady() { return propsListReady(HW_PROPS); }

  // Ленивая загрузка пропов ТОЛЬКО нужной карты (экономит ~50 МБ RAM на телефоне!)
  const ENV_PROP_LISTS = { city: CITY_PROPS, industrial: IND_PROPS, highway: HW_PROPS };
  function preloadEnvProps(env) {
    const list = ENV_PROP_LISTS[env];
    if (list) list.forEach((n) => loadProp(n));
  }

  function drawProp(ctx, name, x, H, targetH) {
    const im = loadProp(name);
    if (!im || !im.complete || !im.naturalWidth) return 0;
    const h = Math.max(1, Math.round(targetH));
    const w = Math.max(1, Math.round(im.naturalWidth * (h / im.naturalHeight)));
    ctx.drawImage(im, Math.round(x), Math.round(H - h), w, h);
    return w;
  }

  function propW(name, targetH) {
    const im = PROP_CACHE[name];
    if (!im || !im.naturalHeight) return 0;
    const h = Math.max(1, Math.round(targetH));
    return Math.max(1, Math.round(im.naturalWidth * (h / im.naturalHeight)));
  }

  const BUILDING_WINDOWS = {
    panel_14: [[0.109,0.143,0.127,0.029],[0.799,0.151,0.071,0.018],[0.662,0.154,0.041,0.024],[0.434,0.163,0.01,0.029],[0.297,0.166,0.041,0.012],[0.53,0.178,0.046,0.009],[0.769,0.207,0.061,0.024],[0.84,0.207,0.061,0.026],[0.14,0.216,0.071,0.018],[0.307,0.216,0.035,0.024],[0.667,0.216,0.035,0.024],[0.535,0.243,0.041,0.009],[0.104,0.269,0.137,0.026],[0.302,0.278,0.041,0.024],[0.667,0.278,0.035,0.024],[0.799,0.278,0.071,0.018],[0.774,0.331,0.056,0.024],[0.84,0.331,0.03,0.026],[0.876,0.331,0.025,0.026],[0.14,0.34,0.071,0.021],[0.307,0.343,0.035,0.021],[0.667,0.343,0.035,0.024],[0.434,0.357,0.01,0.024],[0.104,0.396,0.137,0.026],[0.83,0.402,0.041,0.018],[0.307,0.404,0.01,0.024],[0.327,0.404,0.015,0.021],[0.662,0.404,0.041,0.021],[0.434,0.41,0.015,0.035],[0.104,0.457,0.137,0.026],[0.307,0.466,0.01,0.024],[0.327,0.466,0.015,0.024],[0.667,0.466,0.035,0.024],[0.799,0.469,0.066,0.015],[0.434,0.475,0.015,0.026],[0.769,0.519,0.132,0.026],[0.135,0.528,0.076,0.021],[0.327,0.531,0.015,0.018],[0.662,0.531,0.041,0.024],[0.434,0.537,0.01,0.026],[0.109,0.584,0.132,0.026],[0.799,0.59,0.071,0.021],[0.307,0.593,0.03,0.024],[0.667,0.593,0.03,0.021],[0.434,0.61,0.01,0.024],[0.84,0.646,0.056,0.026],[0.774,0.648,0.056,0.024],[0.135,0.651,0.015,0.015],[0.19,0.654,0.02,0.018],[0.307,0.654,0.035,0.024],[0.667,0.657,0.03,0.021],[0.429,0.66,0.015,0.035],[0.109,0.707,0.127,0.029],[0.799,0.716,0.071,0.018],[0.302,0.719,0.041,0.024],[0.667,0.719,0.035,0.024],[0.535,0.743,0.035,0.009],[0.104,0.772,0.132,0.026],[0.769,0.772,0.025,0.026],[0.805,0.772,0.025,0.024],[0.84,0.772,0.061,0.026],[0.307,0.778,0.03,0.024],[0.667,0.778,0.035,0.026],[0.434,0.787,0.01,0.032],[0.561,0.804,0.02,0.009],[0.769,0.837,0.132,0.024],[0.667,0.843,0.035,0.024],[0.135,0.846,0.076,0.018],[0.307,0.846,0.035,0.024],[0.135,0.907,0.076,0.024],[0.667,0.907,0.035,0.024],[0.799,0.907,0.076,0.026],[0.307,0.91,0.03,0.015]],
    panel_9: [[0.872,0.181,0.057,0.038],[0.811,0.184,0.053,0.035],[0.265,0.193,0.015,0.038],[0.357,0.193,0.038,0.038],[0.605,0.193,0.038,0.041],[0.097,0.196,0.072,0.029],[0.731,0.202,0.027,0.029],[0.246,0.219,0.011,0.012],[0.464,0.231,0.069,0.024],[0.101,0.278,0.088,0.041],[0.074,0.281,0.019,0.035],[0.83,0.29,0.076,0.032],[0.265,0.293,0.015,0.035],[0.357,0.293,0.034,0.035],[0.605,0.293,0.038,0.035],[0.742,0.293,0.015,0.035],[0.72,0.296,0.015,0.029],[0.25,0.307,0.008,0.021],[0.136,0.31,0.023,0.009],[0.166,0.31,0.015,0.009],[0.468,0.328,0.027,0.021],[0.502,0.328,0.03,0.021],[0.842,0.375,0.084,0.044],[0.811,0.378,0.023,0.041],[0.097,0.39,0.069,0.026],[0.246,0.39,0.011,0.032],[0.265,0.39,0.015,0.032],[0.357,0.39,0.038,0.035],[0.605,0.39,0.038,0.035],[0.72,0.39,0.015,0.035],[0.742,0.39,0.015,0.032],[0.468,0.425,0.027,0.021],[0.502,0.425,0.03,0.021],[0.605,0.487,0.015,0.032],[0.628,0.487,0.015,0.032],[0.097,0.49,0.069,0.026],[0.242,0.49,0.038,0.032],[0.72,0.49,0.015,0.032],[0.742,0.49,0.015,0.032],[0.83,0.49,0.072,0.026],[0.361,0.501,0.034,0.021],[0.464,0.522,0.03,0.021],[0.502,0.522,0.03,0.021],[0.071,0.569,0.115,0.044],[0.265,0.584,0.015,0.038],[0.357,0.584,0.034,0.035],[0.605,0.584,0.034,0.038],[0.72,0.584,0.015,0.035],[0.242,0.587,0.015,0.035],[0.742,0.587,0.015,0.032],[0.838,0.593,0.008,0.021],[0.468,0.622,0.027,0.015],[0.502,0.622,0.03,0.018],[0.357,0.681,0.034,0.035],[0.605,0.681,0.038,0.035],[0.72,0.681,0.038,0.035],[0.25,0.684,0.03,0.032],[0.811,0.69,0.011,0.021],[0.838,0.69,0.008,0.021],[0.865,0.69,0.008,0.018],[0.155,0.693,0.008,0.018],[0.468,0.719,0.065,0.018],[0.071,0.766,0.088,0.041],[0.811,0.766,0.053,0.041],[0.872,0.766,0.053,0.041],[0.166,0.775,0.019,0.029],[0.72,0.778,0.038,0.038],[0.246,0.781,0.03,0.035],[0.357,0.781,0.038,0.032],[0.605,0.781,0.038,0.038],[0.468,0.816,0.065,0.018],[0.097,0.875,0.015,0.041],[0.151,0.875,0.015,0.038],[0.357,0.875,0.038,0.038],[0.834,0.875,0.011,0.041],[0.861,0.875,0.034,0.038],[0.124,0.878,0.015,0.035],[0.742,0.884,0.011,0.029]],
    panel_5: [[0.862,0.213,0.013,0.054],[0.072,0.216,0.053,0.06],[0.442,0.219,0.036,0.057],[0.909,0.219,0.013,0.045],[0.934,0.219,0.009,0.042],[0.362,0.222,0.011,0.063],[0.888,0.222,0.008,0.045],[0.175,0.225,0.015,0.06],[0.344,0.225,0.013,0.06],[0.564,0.225,0.017,0.051],[0.793,0.225,0.015,0.057],[0.814,0.225,0.009,0.051],[0.194,0.228,0.013,0.057],[0.425,0.228,0.013,0.045],[0.526,0.228,0.032,0.051],[0.625,0.228,0.015,0.054],[0.644,0.228,0.013,0.051],[0.253,0.28,0.021,0.033],[0.278,0.28,0.019,0.033],[0.728,0.28,0.019,0.033],[0.711,0.285,0.013,0.027],[0.407,0.349,0.019,0.067],[0.052,0.352,0.019,0.06],[0.1,0.352,0.019,0.063],[0.123,0.352,0.017,0.067],[0.43,0.352,0.019,0.063],[0.457,0.352,0.015,0.06],[0.478,0.352,0.015,0.06],[0.881,0.352,0.019,0.063],[0.075,0.355,0.019,0.06],[0.86,0.358,0.017,0.051],[0.905,0.358,0.04,0.057],[0.526,0.367,0.032,0.057],[0.176,0.37,0.011,0.057],[0.192,0.37,0.015,0.057],[0.625,0.373,0.015,0.06],[0.644,0.373,0.015,0.057],[0.344,0.376,0.013,0.054],[0.362,0.376,0.013,0.054],[0.564,0.376,0.015,0.045],[0.793,0.376,0.017,0.048],[0.814,0.376,0.011,0.042],[0.253,0.427,0.021,0.03],[0.278,0.427,0.019,0.03],[0.709,0.43,0.015,0.03],[0.732,0.43,0.017,0.027],[0.407,0.5,0.019,0.06],[0.51,0.5,0.008,0.012],[0.56,0.5,0.008,0.012],[0.581,0.5,0.011,0.012],[0.476,0.506,0.017,0.057],[0.43,0.509,0.019,0.045],[0.453,0.509,0.017,0.054],[0.627,0.518,0.013,0.054],[0.108,0.521,0.019,0.051],[0.178,0.521,0.009,0.051],[0.192,0.521,0.015,0.051],[0.348,0.521,0.008,0.039],[0.362,0.521,0.013,0.057],[0.644,0.521,0.013,0.057],[0.814,0.521,0.011,0.051],[0.073,0.524,0.032,0.051],[0.795,0.524,0.013,0.015],[0.877,0.524,0.013,0.048],[0.898,0.524,0.032,0.048],[0.56,0.527,0.009,0.039],[0.509,0.53,0.009,0.036],[0.531,0.53,0.004,0.036],[0.581,0.533,0.009,0.033],[0.795,0.542,0.013,0.024],[0.253,0.573,0.021,0.036],[0.707,0.573,0.017,0.036],[0.278,0.576,0.019,0.03],[0.728,0.576,0.019,0.033],[0.054,0.648,0.017,0.06],[0.098,0.648,0.021,0.057],[0.123,0.648,0.019,0.06],[0.507,0.648,0.015,0.067],[0.575,0.648,0.017,0.06],[0.86,0.648,0.017,0.057],[0.883,0.648,0.015,0.06],[0.075,0.654,0.019,0.045],[0.905,0.654,0.015,0.051],[0.928,0.654,0.019,0.054],[0.554,0.66,0.017,0.051],[0.627,0.66,0.013,0.057],[0.644,0.663,0.013,0.06],[0.192,0.666,0.015,0.057],[0.44,0.666,0.036,0.051],[0.531,0.666,0.013,0.042],[0.814,0.666,0.013,0.057],[0.18,0.669,0.008,0.021],[0.343,0.669,0.015,0.048],[0.425,0.669,0.015,0.045],[0.793,0.669,0.015,0.048],[0.362,0.672,0.015,0.051],[0.176,0.69,0.011,0.027],[0.728,0.721,0.019,0.03],[0.255,0.724,0.015,0.03],[0.28,0.724,0.017,0.033],[0.707,0.724,0.015,0.027],[0.644,0.808,0.013,0.06],[0.425,0.811,0.013,0.057],[0.465,0.811,0.015,0.06],[0.526,0.811,0.034,0.057],[0.627,0.811,0.013,0.057],[0.072,0.814,0.013,0.048],[0.087,0.814,0.021,0.057],[0.11,0.814,0.015,0.054],[0.175,0.814,0.015,0.054],[0.343,0.814,0.013,0.054],[0.362,0.814,0.015,0.057],[0.564,0.814,0.013,0.054],[0.797,0.814,0.011,0.054],[0.812,0.814,0.013,0.054],[0.873,0.814,0.038,0.054],[0.915,0.814,0.015,0.054],[0.192,0.817,0.013,0.051],[0.442,0.817,0.019,0.051],[0.255,0.887,0.008,0.024]],
    house_2f_brick: [[0.345,0.416,0.016,0.027],[0.367,0.42,0.016,0.089],[0.211,0.424,0.016,0.036],[0.461,0.429,0.04,0.089],[0.579,0.451,0.013,0.093],[0.598,0.451,0.011,0.071],[0.684,0.456,0.011,0.022],[0.703,0.456,0.011,0.102],[0.09,0.46,0.016,0.022],[0.206,0.46,0.021,0.076],[0.345,0.464,0.013,0.062],[0.792,0.473,0.027,0.129],[0.888,0.482,0.024,0.093],[0.681,0.487,0.011,0.058],[0.09,0.509,0.016,0.036],[0.203,0.704,0.024,0.111],[0.214,0.704,0.011,0.022],[0.345,0.704,0.016,0.027],[0.367,0.704,0.016,0.111],[0.598,0.709,0.013,0.102],[0.09,0.713,0.016,0.013],[0.891,0.731,0.021,0.084],[0.09,0.744,0.016,0.071],[0.345,0.744,0.013,0.071],[0.579,0.749,0.008,0.067],[0.681,0.749,0.013,0.058],[0.7,0.749,0.013,0.062]],
    school_2f: [[0.098,0.256,0.058,0.045],[0.201,0.256,0.058,0.045],[0.313,0.256,0.054,0.045],[0.418,0.256,0.056,0.045],[0.523,0.256,0.058,0.045],[0.631,0.256,0.06,0.045],[0.739,0.256,0.058,0.045],[0.844,0.256,0.06,0.045],[0.095,0.312,0.016,0.124],[0.116,0.312,0.04,0.118],[0.201,0.312,0.018,0.118],[0.223,0.312,0.018,0.112],[0.245,0.312,0.016,0.118],[0.308,0.312,0.018,0.112],[0.353,0.312,0.016,0.118],[0.436,0.312,0.02,0.118],[0.461,0.312,0.016,0.112],[0.651,0.312,0.038,0.118],[0.757,0.312,0.02,0.112],[0.781,0.312,0.016,0.118],[0.864,0.312,0.02,0.118],[0.889,0.312,0.016,0.118],[0.331,0.317,0.018,0.112],[0.416,0.317,0.016,0.107],[0.521,0.317,0.018,0.107],[0.544,0.317,0.02,0.112],[0.568,0.317,0.016,0.107],[0.631,0.317,0.016,0.107],[0.844,0.317,0.016,0.101],[0.737,0.329,0.016,0.096],[0.098,0.61,0.056,0.034],[0.205,0.61,0.054,0.034],[0.427,0.61,0.043,0.034],[0.53,0.61,0.045,0.034],[0.737,0.61,0.058,0.034],[0.844,0.61,0.058,0.039],[0.532,0.654,0.016,0.124],[0.737,0.654,0.06,0.129],[0.095,0.66,0.016,0.118],[0.116,0.66,0.018,0.118],[0.138,0.66,0.018,0.118],[0.203,0.66,0.009,0.118],[0.223,0.66,0.04,0.118],[0.844,0.66,0.016,0.118],[0.889,0.66,0.013,0.118],[0.425,0.666,0.018,0.118],[0.864,0.666,0.02,0.112],[0.45,0.671,0.02,0.101],[0.557,0.671,0.02,0.107]],
    polyclinic: [[0.685,0.184,0.031,0.041],[0.66,0.202,0.019,0.1],[0.579,0.207,0.028,0.027],[0.546,0.211,0.025,0.114],[0.468,0.216,0.025,0.032],[0.36,0.23,0.033,0.109],[0.443,0.23,0.019,0.1],[0.685,0.23,0.033,0.082],[0.846,0.23,0.025,0.114],[0.338,0.234,0.017,0.109],[0.263,0.243,0.031,0.109],[0.579,0.243,0.025,0.077],[0.24,0.248,0.017,0.1],[0.051,0.261,0.047,0.109],[0.468,0.261,0.031,0.064],[0.168,0.293,0.025,0.068],[0.682,0.434,0.033,0.036],[0.579,0.443,0.025,0.036],[0.546,0.448,0.028,0.114],[0.66,0.448,0.019,0.109],[0.468,0.452,0.031,0.032],[0.365,0.461,0.028,0.109],[0.44,0.461,0.025,0.109],[0.24,0.47,0.053,0.114],[0.846,0.47,0.022,0.109],[0.149,0.475,0.044,0.109],[0.343,0.475,0.011,0.104],[0.471,0.479,0.028,0.091],[0.685,0.479,0.031,0.077],[0.579,0.484,0.025,0.077],[0.054,0.493,0.017,0.1],[0.076,0.493,0.022,0.023],[0.263,0.511,0.031,0.068],[0.076,0.525,0.022,0.068],[0.66,0.689,0.019,0.109],[0.69,0.689,0.025,0.027],[0.276,0.693,0.072,0.127],[0.44,0.693,0.022,0.114],[0.474,0.693,0.022,0.032],[0.546,0.693,0.031,0.114],[0.576,0.693,0.028,0.027],[0.06,0.711,0.011,0.096],[0.149,0.711,0.011,0.091],[0.079,0.716,0.019,0.018],[0.576,0.73,0.031,0.077],[0.688,0.73,0.028,0.077],[0.468,0.734,0.028,0.073],[0.846,0.734,0.031,0.182],[0.246,0.739,0.011,0.023],[0.385,0.739,0.008,0.023],[0.076,0.743,0.022,0.064]],
    dk_cinema: [[0.801,0.276,0.013,0.108],[0.304,0.29,0.063,0.292],[0.851,0.295,0.016,0.099],[0.207,0.299,0.06,0.283],[0.115,0.314,0.058,0.283],[0.901,0.323,0.011,0.094],[0.943,0.342,0.011,0.09],[0.572,0.512,0.011,0.104],[0.257,0.54,0.011,0.043],[0.941,0.573,0.013,0.033],[0.212,0.686,0.058,0.043],[0.304,0.686,0.066,0.174],[0.509,0.686,0.071,0.156],[0.162,0.691,0.008,0.137],[0.441,0.691,0.032,0.17],[0.117,0.696,0.042,0.151],[0.801,0.71,0.016,0.033],[0.209,0.738,0.06,0.118],[0.801,0.757,0.016,0.061]],
    fire_station: [[0.604,0.458,0.019,0.016],[0.675,0.468,0.061,0.032],[0.764,0.51,0.033,0.01],[0.355,0.561,0.03,0.022],[0.211,0.564,0.014,0.016],[0.452,0.568,0.025,0.026],[0.548,0.584,0.025,0.019],[0.079,0.587,0.014,0.026],[0.209,0.587,0.011,0.058],[0.355,0.59,0.014,0.051],[0.374,0.59,0.011,0.051],[0.634,0.59,0.025,0.022],[0.468,0.6,0.008,0.055],[0.449,0.603,0.014,0.048],[0.551,0.606,0.025,0.051],[0.728,0.606,0.019,0.013],[0.805,0.613,0.008,0.016],[0.634,0.616,0.025,0.048],[0.084,0.619,0.005,0.042],[0.725,0.625,0.008,0.042],[0.739,0.625,0.008,0.016],[0.91,0.629,0.014,0.019],[0.802,0.635,0.014,0.039],[0.907,0.654,0.008,0.039]],
    universam: [[0.117,0.435,0.185,0.11],[0.315,0.435,0.09,0.11],[0.413,0.435,0.093,0.11],[0.514,0.435,0.087,0.11],[0.607,0.435,0.096,0.11],[0.764,0.449,0.101,0.116],[0.115,0.558,0.09,0.294],[0.21,0.558,0.09,0.301],[0.312,0.558,0.093,0.301],[0.416,0.558,0.09,0.301],[0.514,0.558,0.087,0.294],[0.613,0.558,0.087,0.294],[0.767,0.599,0.038,0.205],[0.822,0.599,0.041,0.192]],
    ind_factory_brick: [[0.71,0.281,0.019,0.012],[0.732,0.281,0.062,0.016],[0.815,0.281,0.041,0.02],[0.856,0.281,0.019,0.02],[0.699,0.465,0.008,0.02],[0.71,0.465,0.006,0.02],[0.755,0.465,0.017,0.025],[0.776,0.465,0.01,0.025],[0.79,0.465,0.01,0.025],[0.803,0.465,0.006,0.025],[0.846,0.473,0.019,0.061],[0.869,0.477,0.031,0.061],[0.658,0.494,0.008,0.037],[0.67,0.494,0.01,0.037],[0.683,0.494,0.01,0.037],[0.697,0.494,0.01,0.037],[0.757,0.498,0.016,0.033],[0.79,0.498,0.01,0.037],[0.385,0.51,0.012,0.09],[0.4,0.51,0.023,0.09],[0.235,0.514,0.05,0.238],[0.511,0.514,0.023,0.037],[0.538,0.514,0.023,0.037],[0.776,0.514,0.01,0.02],[0.1,0.518,0.048,0.234],[0.127,0.523,0.012,0.033],[0.418,0.527,0.006,0.025],[0.373,0.559,0.008,0.041],[0.511,0.559,0.023,0.041],[0.538,0.559,0.023,0.041],[0.373,0.609,0.008,0.143],[0.385,0.609,0.012,0.041],[0.4,0.609,0.023,0.143],[0.511,0.609,0.023,0.143],[0.538,0.609,0.008,0.02],[0.247,0.658,0.012,0.094],[0.385,0.658,0.012,0.094],[0.418,0.658,0.006,0.094],[0.538,0.658,0.023,0.094],[0.784,0.74,0.043,0.143],[0.737,0.744,0.043,0.148],[0.106,0.76,0.033,0.041],[0.142,0.76,0.006,0.041],[0.235,0.76,0.039,0.041],[0.278,0.76,0.006,0.041],[0.375,0.76,0.006,0.041],[0.385,0.76,0.012,0.041],[0.4,0.76,0.021,0.041],[0.511,0.76,0.023,0.041],[0.538,0.76,0.012,0.041],[0.553,0.76,0.008,0.041],[0.111,0.809,0.012,0.037],[0.127,0.809,0.021,0.041],[0.235,0.809,0.023,0.037],[0.263,0.809,0.012,0.037],[0.278,0.809,0.006,0.037],[0.375,0.809,0.006,0.037],[0.385,0.809,0.012,0.037],[0.4,0.809,0.021,0.037],[0.553,0.809,0.01,0.037],[0.522,0.822,0.012,0.025],[0.538,0.826,0.012,0.02]],
    ind_hangar: [[0.181,0.186,0.032,0.063],[0.222,0.204,0.017,0.081],[0.847,0.217,0.013,0.027],[0.494,0.222,0.021,0.013],[0.637,0.231,0.013,0.018],[0.875,0.244,0.015,0.013],[0.14,0.276,0.021,0.135],[0.652,0.28,0.024,0.054],[0.282,0.316,0.015,0.063],[0.194,0.321,0.039,0.063],[0.237,0.321,0.013,0.058],[0.258,0.321,0.019,0.054],[0.301,0.321,0.017,0.054],[0.327,0.321,0.011,0.049],[0.177,0.325,0.011,0.049],[0.669,0.352,0.015,0.022],[0.198,0.433,0.009,0.049],[0.226,0.433,0.013,0.063],[0.155,0.437,0.013,0.013]],
    ind_kpp: [[0.25,0.419,0.116,0.263],[0.394,0.419,0.132,0.158],[0.583,0.427,0.019,0.021],[0.693,0.435,0.041,0.233],[0.585,0.519,0.01,0.054],[0.394,0.602,0.039,0.075],[0.492,0.602,0.035,0.075],[0.446,0.615,0.029,0.062],[0.589,0.702,0.014,0.046],[0.721,0.735,0.01,0.046]],
    boiler_house: [[0.338,0.719,0.123,0.047],[0.526,0.719,0.083,0.05]],
    hw_motel: [[0.382,0.354,0.026,0.142],[0.252,0.358,0.021,0.142],[0.417,0.358,0.021,0.142],[0.522,0.37,0.023,0.142],[0.555,0.374,0.021,0.138],[0.657,0.386,0.023,0.134],[0.688,0.39,0.021,0.134],[0.818,0.398,0.021,0.138],[0.786,0.402,0.023,0.13],[0.382,0.715,0.023,0.142],[0.417,0.715,0.021,0.142],[0.809,0.72,0.028,0.146],[0.627,0.724,0.019,0.142],[0.683,0.724,0.028,0.138],[0.72,0.724,0.026,0.142],[0.14,0.728,0.019,0.134],[0.776,0.728,0.03,0.138],[0.865,0.732,0.026,0.138],[0.9,0.732,0.023,0.138],[0.555,0.748,0.016,0.102]],
    hw_dps_station: [[0.143,0.458,0.043,0.011],[0.31,0.464,0.071,0.132],[0.398,0.464,0.071,0.135],[0.457,0.47,0.081,0.138],[0.233,0.473,0.081,0.129],[0.526,0.49,0.074,0.12],[0.219,0.625,0.033,0.017],[0.795,0.725,0.043,0.017],[0.295,0.797,0.043,0.023],[0.431,0.797,0.038,0.023],[0.14,0.799,0.04,0.023],[0.588,0.808,0.029,0.02],[0.517,0.817,0.031,0.063],[0.295,0.831,0.043,0.066],[0.431,0.831,0.036,0.066],[0.14,0.834,0.04,0.063],[0.586,0.84,0.033,0.06],[0.757,0.883,0.024,0.026]],
    hw_traktir: [[0.475,0.609,0.018,0.051],[0.507,0.609,0.018,0.051],[0.63,0.619,0.014,0.046],[0.475,0.68,0.021,0.112],[0.507,0.68,0.018,0.112],[0.142,0.69,0.016,0.102],[0.169,0.69,0.016,0.107],[0.63,0.69,0.014,0.102],[0.653,0.69,0.011,0.102]],
    hw_azs: [[0.687,0.64,0.059,0.065],[0.753,0.645,0.055,0.225],[0.662,0.65,0.017,0.06],[0.852,0.65,0.03,0.21],[0.592,0.655,0.034,0.18],[0.662,0.71,0.017,0.135],[0.687,0.725,0.023,0.235],[0.721,0.725,0.023,0.235],[0.594,0.845,0.008,0.09]],
    hw_autoservice: [[0.368,0.709,0.03,0.101],[0.536,0.73,0.027,0.037],[0.584,0.735,0.03,0.037],[0.634,0.735,0.03,0.037],[0.759,0.741,0.025,0.042],[0.802,0.741,0.027,0.042],[0.848,0.741,0.025,0.037]],
    hw_garage_brick: [[0.636,0.595,0.017,0.055],[0.636,0.669,0.021,0.11],[0.271,0.699,0.036,0.043],[0.152,0.706,0.036,0.037],[0.212,0.706,0.033,0.037],[0.8,0.742,0.017,0.08]],
  };

  function drawExactLitWindows(x, items, H, tx, tw, tod, seed) {
    if (tod === 'day') return;
    x.save();
    x.globalCompositeOperation = 'source-atop';
    const baseChance = tod === 'sunset' ? 0.30 : 0.44;
    const warmCol = tod === 'sunset' ? 'rgba(255,222,125,0.62)' : 'rgba(255,224,130,0.80)';
    const coolCol = tod === 'sunset' ? 'rgba(210,235,255,0.44)' : 'rgba(210,238,255,0.62)';
    items.forEach((it, idx) => {
      if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
      const panes = BUILDING_WINDOWS[it.name];
      if (!panes || !panes.length) return;
      const wr = rng(seed + idx * 97 + Math.round(it.x) * 3);
      const isShop = it.name === 'universam' || it.name === 'dk_cinema';
      const chance = isShop ? (tod === 'sunset' ? 0.62 : 0.76) : baseChance;
      const by = H - it.h;
      for (let i = 0; i < panes.length; i++) {
        if (wr() >= chance) continue;
        const p = panes[i];
        x.fillStyle = (wr() < 0.16) ? coolCol : warmCol;
        x.fillRect(
          it.x + p[0] * it.w,
          by + p[1] * it.h,
          Math.max(1.2, p[2] * it.w),
          Math.max(1.2, p[3] * it.h)
        );
      }
    });
    x.restore();
  }

  function gradeTile(ctx, tx, tw, H, rgba) {
    if (!rgba) return;
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = rgba;
    ctx.fillRect(tx, 0, tw, H);
    ctx.restore();
  }

  function buildCityFarSprites(s, maxSkyH, dpr, tod) {
    const seq = [
      ['panel_14', 8.2, -10], ['panel_9', 6.8, -8], ['panel_14', 7.8, -6],
      ['boiler_house', 6.8, -10], ['panel_9', 7.0, -8], ['panel_14', 8.4, -6],
      ['fire_station', 5.4, -6], ['panel_9', 6.6, -10], ['panel_14', 8.0, -8],
      ['panel_5', 5.2, -8], ['panel_9', 7.1, -6], ['panel_14', 8.3, -8],
      ['panel_9', 6.7, -6],
    ];
    const H = Math.max(120, Math.min(Math.round(maxSkyH), Math.round(8.8 * s)));
    const items = [];
    let cx = 0;
    seq.forEach(([name, hm, gap]) => {
      const h = Math.min(H, Math.round(hm * s));
      const w = propW(name, h);
      items.push({ name, x: cx, w, h });
      cx += w + gap;
    });
    const PW = Math.max(900, Math.round(cx));
    const silCol = tod === 'day' ? '#a2b8d0' : tod === 'sunset' ? '#462262' : '#0c1226';
    const grade = tod === 'day' ? 'rgba(175,202,232,0.28)' : tod === 'sunset' ? 'rgba(84,34,96,0.60)' : 'rgba(10,18,42,0.80)';

    return makeTiledLayer(PW, H, dpr, (x, tx, tw) => {
      const r = rng(17);
      x.fillStyle = silCol;
      for (let px = 0; px < PW;) {
        const bw = 40 + r() * 60, bh = H * (0.35 + r() * 0.28);
        if (px + bw >= tx - 4 && px <= tx + tw + 4) x.fillRect(px, H - bh, bw + 1, bh);
        px += bw;
      }
      const beacons = [];
      items.forEach((it) => {
        if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
        drawProp(x, it.name, it.x, H, it.h);
        if (it.name === 'boiler_house') beacons.push([it.x + it.w * 0.82, H - it.h * 0.96]);
      });
      gradeTile(x, tx, tw, H, grade);
      if (tod !== 'day') {
        drawExactLitWindows(x, items, H, tx, tw, tod, 99);
        beacons.forEach(([bx, by]) => {
          const bg = x.createRadialGradient(bx, by, 1, bx, by, 10);
          bg.addColorStop(0, 'rgba(255,60,60,0.95)');
          bg.addColorStop(0.45, 'rgba(255,40,48,0.38)');
          bg.addColorStop(1, 'rgba(255,40,48,0)');
          x.fillStyle = bg; x.beginPath(); x.arc(bx, by, 10, 0, TAU); x.fill();
          x.fillStyle = '#ff5252'; x.beginPath(); x.arc(bx, by, 2.5, 0, TAU); x.fill();
        });
      }
    });
  }

  function buildCityMidSprites(s, maxSkyH, dpr, tod) {
    // Плотная застройка: пятиэтажки + многоэтажки и спереди, минимум пустоты, соразмерные пропы 2-го плана
    const seq = [
      ['panel_5', 6.0, 4], ['tree_poplar', 4.3, -24], ['panel_5', 5.9, 6],
      ['arch_courtyard', 2.5, 4], ['playground_rocket', 1.9, 8], ['tree_birch', 3.6, -16],
      ['panel_9', 7.4, 4], ['kiosk_shop', 1.55, 6], ['universam', 2.2, 6],
      ['house_2f_brick', 3.6, 4], ['garages_brick3', 1.55, 4], ['garages_metal3', 1.45, 6],
      ['shinomontazh', 1.75, 4], ['tires_stack', 0.72, 6], ['panel_5', 6.0, 4],
      ['trash_shed', 1.40, 6], ['workout_bball', 1.85, 6], ['school_2f', 3.4, 6],
      ['tree_poplar', 4.4, -18], ['panel_14', 8.6, 6], ['mini_market', 1.85, 6],
      ['kiosk_blue', 1.55, 6], ['polyclinic', 4.5, 6], ['heat_pipe_arch', 2.6, 4],
      ['transformer', 1.55, 4], ['fence_po2', 1.35, 4], ['estakada', 1.30, 6],
      ['garage_tires', 1.70, 6], ['dk_cinema', 4.2, 6], ['billboard', 3.1, 8],
      ['kiosk_atm', 1.50, 6], ['gas_pylon', 2.7, 6], ['fire_station', 4.8, 6],
    ];
    const H = Math.max(120, Math.min(Math.round(maxSkyH), Math.round(8.8 * s)));
    const items = [];
    let cx = 4;
    seq.forEach(([name, hm, gap]) => {
      const h = Math.min(H, Math.round(hm * s));
      const w = propW(name, h);
      items.push({ name, x: cx, w, h });
      cx += w + gap;
    });
    const PW = Math.max(1200, Math.round(cx));
    const grade = tod === 'sunset' ? 'rgba(88,38,84,0.40)' : tod === 'night' ? 'rgba(12,20,44,0.66)' : null;
    return makeTiledLayer(PW, H, dpr, (x, tx, tw) => {
      items.forEach((it) => {
        if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
        drawProp(x, it.name, it.x, H, it.h);
      });
      gradeTile(x, tx, tw, H, grade);
      drawExactLitWindows(x, items, H, tx, tw, tod, 141);
    });
  }

  function buildCityNearSprites(s, dpr, tod) {
    // Передний план на тротуаре (чуть дальше бордюра): соразмерные пропы, регулярные фонари, редкая остановка (1 раз на ~4000px!)
    const seq = [
      ['street_lamp', 3.8, 130], ['fence_pedestrian', 0.70, 6], ['fence_pedestrian', 0.70, 145],
      ['street_lamp', 3.8, 120], ['bus_stop', 1.85, 165],
      ['street_lamp', 3.8, 175], ['road_signs', 2.15, 125],
      ['street_lamp', 3.8, 140], ['scooters_rack', 0.82, 155],
      ['street_lamp', 3.8, 155], ['traffic_light', 3.4, 165],
      ['street_lamp', 3.8, 135], ['bush', 0.78, 10], ['fence_pedestrian', 0.70, 145],
      ['lamp_camera', 3.8, 180], ['barrier_gate', 1.05, 130],
      ['street_lamp', 3.8, 160], ['speed_camera', 2.5, 150],
      ['street_lamp', 3.8, 125], ['road_signs', 2.15, 165],
      ['street_lamp', 3.8, 150], ['barrier_plastic', 0.62, 150],
    ];
    const H = Math.max(90, Math.round(4.2 * s));
    const items = [];
    let cx = 40;
    seq.forEach(([name, hm, gap]) => {
      const h = Math.round(hm * s);
      const w = propW(name, h);
      items.push({ name, x: cx, w, h });
      cx += w + gap;
    });
    const PW = Math.max(1600, Math.round(cx));
    const grade = tod === 'sunset' ? 'rgba(72,32,76,0.28)' : tod === 'night' ? 'rgba(14,22,46,0.54)' : null;

    return makeTiledLayer(PW, H, dpr, (x, tx, tw) => {
      const bulbs = [];
      const tlights = [];
      items.forEach((it) => {
        if (it.x + it.w < tx - 45 || it.x > tx + tw + 45) return;
        // Мягкая контактная тень на тротуаре
        x.fillStyle = 'rgba(0,0,0,0.24)';
        x.beginPath();
        x.ellipse(it.x + it.w * 0.5, H - 1.5, Math.max(6, it.w * 0.42), 2.5, 0, 0, TAU);
        x.fill();
        drawProp(x, it.name, it.x, H, it.h);
        if (it.name === 'street_lamp') bulbs.push([it.x + it.w * 0.86, H - it.h + 4]);
        else if (it.name === 'lamp_camera') bulbs.push([it.x + it.w * 0.14, H - it.h + 4]);
        else if (it.name === 'traffic_light') tlights.push([it.x + it.w * 0.84, H - it.h * 0.80]);
      });
      gradeTile(x, tx, tw, H, grade);

      if (tod !== 'day') {
        const coneA = tod === 'night' ? 0.30 : 0.18;
        bulbs.forEach(([lx, ly]) => {
          const lg = x.createLinearGradient(lx, ly, lx, H);
          lg.addColorStop(0, `rgba(255,224,135,${coneA})`);
          lg.addColorStop(1, 'rgba(255,224,135,0)');
          x.fillStyle = lg;
          x.beginPath();
          x.moveTo(lx - 4, ly); x.lineTo(lx + 4, ly);
          x.lineTo(lx + 34, H); x.lineTo(lx - 34, H);
          x.closePath(); x.fill();
          x.fillStyle = '#fff5cc';
          x.beginPath(); x.ellipse(lx, ly, 5, 2.8, 0, 0, TAU); x.fill();
        });
        tlights.forEach(([txp, typ]) => {
          const tg = x.createRadialGradient(txp, typ, 1, txp, typ, 10);
          tg.addColorStop(0, 'rgba(70,255,140,0.95)');
          tg.addColorStop(0.5, 'rgba(46,240,122,0.38)');
          tg.addColorStop(1, 'rgba(46,240,122,0)');
          x.fillStyle = tg; x.beginPath(); x.arc(txp, typ, 10, 0, TAU); x.fill();
          x.fillStyle = '#80ffaa'; x.beginPath(); x.arc(txp, typ, 3, 0, TAU); x.fill();
        });
      }
    });
  }


  // ---------- Модульная 3-слойная «🏭 Промзона» с трубами на разных планах и живым дымом ----------
  function buildIndFarSprites(s, maxSkyH, dpr, tod) {
    const seq = [
      ['ind_cooling_tower', 6.3, -14], ['ind_chimney', 7.4, -6], ['ind_silos', 5.9, -10],
      ['ind_pylon', 6.8, -12], ['ind_factory_brick', 4.3, -12], ['ind_cooling_tower', 6.5, -10],
      ['ind_chimney', 7.3, -8], ['boiler_house', 6.1, -10], ['ind_silos', 6.0, -8],
      ['ind_pylon', 6.7, -14], ['ind_cooling_tower', 6.2, -10], ['ind_chimney', 7.2, -8],
      ['ind_hangar', 3.9, -10],
    ];
    const H = Math.max(120, Math.min(Math.round(maxSkyH), Math.round(8.2 * s)));
    const items = [];
    const emitters = [];
    let cx = 0;
    seq.forEach(([name, hm, gap]) => {
      const h = Math.min(H, Math.round(hm * s));
      const w = propW(name, h);
      items.push({ name, x: cx, w, h });
      if (name === 'ind_chimney') emitters.push({ x: cx + w * 0.56, y: H - h + 4, kind: 'chimney' });
      else if (name === 'ind_cooling_tower') emitters.push({ x: cx + w * 0.50, y: H - h + 6, kind: 'cooling' });
      else if (name === 'boiler_house') emitters.push({ x: cx + w * 0.82, y: H - h * 0.96, kind: 'boiler' });
      cx += w + gap;
    });
    const PW = Math.max(1000, Math.round(cx));
    const silCol = tod === 'day' ? '#9aa8b8' : tod === 'sunset' ? '#402256' : '#0c1224';
    const grade = tod === 'day' ? 'rgba(170,188,206,0.30)' : tod === 'sunset' ? 'rgba(84,34,92,0.60)' : 'rgba(10,18,40,0.80)';

    const layer = makeTiledLayer(PW, H, dpr, (x, tx, tw) => {
      const r = rng(31);
      x.fillStyle = silCol;
      for (let px = 0; px < PW;) {
        const bw = 50 + r() * 80, bh = H * (0.28 + r() * 0.26);
        if (px + bw >= tx - 4 && px <= tx + tw + 4) x.fillRect(px, H - bh, bw + 1, bh);
        px += bw;
      }
      const beacons = [];
      items.forEach((it) => {
        if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
        drawProp(x, it.name, it.x, H, it.h);
        if (it.name === 'ind_chimney') beacons.push([it.x + it.w * 0.56, H - it.h + 2]);
        else if (it.name === 'boiler_house') beacons.push([it.x + it.w * 0.82, H - it.h * 0.96]);
      });
      gradeTile(x, tx, tw, H, grade);
      if (tod !== 'day') {
        drawExactLitWindows(x, items, H, tx, tw, tod, 211);
        beacons.forEach(([bx, by]) => {
          const bg = x.createRadialGradient(bx, by, 1, bx, by, 10);
          bg.addColorStop(0, 'rgba(255,60,60,0.95)');
          bg.addColorStop(0.45, 'rgba(255,40,48,0.38)');
          bg.addColorStop(1, 'rgba(255,40,48,0)');
          x.fillStyle = bg; x.beginPath(); x.arc(bx, by, 10, 0, TAU); x.fill();
          x.fillStyle = '#ff5252'; x.beginPath(); x.arc(bx, by, 2.5, 0, TAU); x.fill();
        });
      }
    });
    layer.emitters = emitters;
    return layer;
  }

  function buildIndMidSprites(s, maxSkyH, dpr, tod) {
    // Плотная промышленная застройка + трубы, которые уходят ЗА здания и выходят ПЕРЕД ними (с разрывами)
    const seq = [
      ['ind_factory_brick', 4.3, -4], ['ind_tank', 2.5, 6], ['ind_crane', 5.2, -14],
      ['ind_containers', 2.7, 4], ['ind_hangar', 3.6, 2], ['heat_pipe_arch', 2.9, -4],
      ['ind_silos', 6.1, -6], ['ind_rail_tank', 2.35, 6], ['ind_factory_brick', 4.1, 2],
      ['transformer', 1.75, 4], ['ind_gate_wire', 1.9, 4], ['ind_kpp', 2.3, 6],
      ['ind_tank', 2.6, 4], ['ind_hangar', 3.5, 4], ['ind_crane', 5.0, -18],
      ['ind_containers', 2.7, 6], ['boiler_house', 5.8, -4], ['garages_metal3', 1.6, 6],
      ['ind_factory_brick', 4.2, 4], ['ind_rail_tank', 2.35, 4],
    ];
    const H = Math.max(120, Math.min(Math.round(maxSkyH), Math.round(6.6 * s)));
    const items = [];
    const emitters = [];
    let cx = 0;
    seq.forEach(([name, hm, gap]) => {
      const h = Math.min(H, Math.round(hm * s));
      const w = propW(name, h);
      items.push({ name, x: cx, w, h });
      if (name === 'boiler_house') emitters.push({ x: cx + w * 0.82, y: H - h * 0.96, kind: 'boiler' });
      cx += w + gap;
    });
    const PW = Math.max(1400, Math.round(cx));

    // Трубы на эстакаде ЗА зданиями (идут участками, скрываются за цехами и снова выходят)
    const backPipeRuns = [
      ['ind_pipe_high', 0.00, 2.55, 2],
      ['ind_pipe_catwalk', 0.34, 2.45, 2],
      ['ind_pipe_high', 0.68, 2.55, 2],
    ];
    const backPipes = [];
    backPipeRuns.forEach(([pname, sf, hm, reps]) => {
      let px = Math.round(PW * sf);
      const ph = Math.round(hm * s);
      const pw = propW(pname, ph);
      for (let k = 0; k < reps; k++) {
        backPipes.push({ name: pname, x: px, w: pw, h: ph });
        px += pw - 4;
      }
    });

    // Более низкие участки труб ПЕРЕД частью зданий (и прерываются на проездах/у цехов)
    const frontPipeRuns = [
      ['ind_pipe_valves', 0.14, 1.45, 1],
      ['ind_pipe_insulated', 0.44, 1.30, 1],
      ['ind_pipe_triple', 0.78, 1.25, 1],
    ];
    const frontPipes = [];
    frontPipeRuns.forEach(([pname, sf, hm, reps]) => {
      let px = Math.round(PW * sf);
      const ph = Math.round(hm * s);
      const pw = propW(pname, ph);
      for (let k = 0; k < reps; k++) {
        frontPipes.push({ name: pname, x: px, w: pw, h: ph });
        px += pw - 4;
      }
    });

    const grade = tod === 'sunset' ? 'rgba(86,38,82,0.40)' : tod === 'night' ? 'rgba(12,20,42,0.66)' : null;
    const layer = makeTiledLayer(PW, H, dpr, (x, tx, tw) => {
      backPipes.forEach((it) => {
        if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
        drawProp(x, it.name, it.x, H, it.h);
      });
      items.forEach((it) => {
        if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
        drawProp(x, it.name, it.x, H, it.h);
      });
      frontPipes.forEach((it) => {
        if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
        drawProp(x, it.name, it.x, H, it.h);
      });
      gradeTile(x, tx, tw, H, grade);
      drawExactLitWindows(x, items, H, tx, tw, tod, 257);
    });
    layer.emitters = emitters;
    return layer;
  }

  function buildIndNearSprites(s, dpr, tod) {
    // Передний план на тротуаре: прожекторные мачты, фонари, редкие короткие трубы/забор ПО-2/бочки/ж-д переезд
    const seq = [
      ['ind_floodlight', 5.1, 130], ['fence_po2', 1.25, 2], ['fence_po2', 1.25, 110],
      ['street_lamp', 3.8, 115], ['ind_spool_barrels', 1.08, 135],
      ['street_lamp', 3.8, 105], ['ind_pipe_thick', 1.05, 130],
      ['ind_floodlight', 5.1, 145], ['ind_pipes_scrap', 0.90, 120],
      ['street_lamp', 3.8, 125], ['rail_crossing', 2.25, 145],
      ['street_lamp', 3.8, 115], ['barrier_concrete', 0.72, 10], ['barrier_plastic', 0.62, 135],
      ['ind_floodlight', 5.1, 150], ['fence_po2', 1.25, 2], ['ind_gate_wire', 1.45, 135],
      ['street_lamp', 3.8, 130], ['ind_pipe_valves', 1.12, 135],
      ['street_lamp', 3.8, 135], ['tires_stack', 0.70, 115],
    ];
    const H = Math.max(110, Math.round(5.4 * s));
    const items = [];
    let cx = 36;
    seq.forEach(([name, hm, gap]) => {
      const h = Math.round(hm * s);
      const w = propW(name, h);
      items.push({ name, x: cx, w, h });
      cx += w + gap;
    });
    const PW = Math.max(1800, Math.round(cx));
    const grade = tod === 'sunset' ? 'rgba(70,32,74,0.28)' : tod === 'night' ? 'rgba(14,22,44,0.54)' : null;

    return makeTiledLayer(PW, H, dpr, (x, tx, tw) => {
      const bulbs = [];
      const floods = [];
      items.forEach((it) => {
        if (it.x + it.w < tx - 70 || it.x > tx + tw + 70) return;
        x.fillStyle = 'rgba(0,0,0,0.24)';
        x.beginPath();
        x.ellipse(it.x + it.w * 0.5, H - 1.5, Math.max(6, it.w * 0.42), 2.5, 0, 0, TAU);
        x.fill();
        drawProp(x, it.name, it.x, H, it.h);
        if (it.name === 'street_lamp') bulbs.push([it.x + it.w * 0.86, H - it.h + 4]);
        else if (it.name === 'ind_floodlight') floods.push([it.x + it.w * 0.50, H - it.h * 0.92]);
      });
      gradeTile(x, tx, tw, H, grade);

      if (tod !== 'day') {
        const coneA = tod === 'night' ? 0.30 : 0.18;
        bulbs.forEach(([lx, ly]) => {
          const lg = x.createLinearGradient(lx, ly, lx, H);
          lg.addColorStop(0, `rgba(255,224,135,${coneA})`);
          lg.addColorStop(1, 'rgba(255,224,135,0)');
          x.fillStyle = lg;
          x.beginPath();
          x.moveTo(lx - 4, ly); x.lineTo(lx + 4, ly);
          x.lineTo(lx + 34, H); x.lineTo(lx - 34, H);
          x.closePath(); x.fill();
          x.fillStyle = '#fff5cc';
          x.beginPath(); x.ellipse(lx, ly, 5, 2.8, 0, 0, TAU); x.fill();
        });
        const fA = tod === 'night' ? 0.24 : 0.14;
        floods.forEach(([fx, fy]) => {
          const fg = x.createLinearGradient(fx, fy, fx, H);
          fg.addColorStop(0, `rgba(220,242,255,${fA})`);
          fg.addColorStop(1, 'rgba(220,242,255,0)');
          x.fillStyle = fg;
          x.beginPath();
          x.moveTo(fx - 12, fy); x.lineTo(fx + 12, fy);
          x.lineTo(fx + 70, H); x.lineTo(fx - 70, H);
          x.closePath(); x.fill();
          x.fillStyle = '#eef8ff';
          x.beginPath(); x.ellipse(fx, fy, 13, 4.5, 0, 0, TAU); x.fill();
        });
      }
    });
  }

  // ---------- Модульная 3-слойная «🌲 Трасса» (федеральная трасса с лесом, АЗС, мотелем, отбойниками) ----------
  function buildHwFarSprites(s, maxSkyH, dpr, tod) {
    // Дальний план: непрерывная гряда лесистых холмов + густой хвойный/смешанный лес + ЛЭП и вышки сотовой связи
    const H = Math.max(120, Math.min(Math.round(maxSkyH), Math.round(8.2 * s)));
    const forestSeq = [
      ['hw_forest_pine', 4.6, -24], ['hw_cell_tower', 7.4, -18], ['hw_forest_mixed', 4.7, -22],
      ['hw_spruce_group', 5.0, -24], ['hw_forest_pine', 4.8, -16], ['ind_pylon', 6.8, -18],
      ['hw_forest_mixed', 4.5, -22], ['hw_forest_pine', 4.9, -20], ['hw_spruce_group', 4.8, -22],
      ['hw_cell_tower', 7.2, -18], ['hw_forest_mixed', 4.6, -24], ['ind_pylon', 6.9, -20],
      ['hw_forest_pine', 4.7, -20],
    ];
    const items = [];
    let cx = 0;
    forestSeq.forEach(([name, hm, gap]) => {
      const h = Math.min(H, Math.round(hm * s));
      const w = propW(name, h);
      items.push({ name, x: cx, w, h });
      cx += w + gap;
    });
    const PW = Math.max(1200, Math.round(cx));
    const hillH = Math.min(H, Math.round(3.1 * s));
    const hillW = Math.max(120, propW('hw_hills', hillH));
    const grade = tod === 'day' ? 'rgba(162,196,220,0.24)' : tod === 'sunset' ? 'rgba(92,38,94,0.58)' : 'rgba(10,18,40,0.80)';
    const baseFill = tod === 'day' ? '#496e4b' : tod === 'sunset' ? '#2c223e' : '#0c161e';

    return makeTiledLayer(PW, H, dpr, (x, tx, tw) => {
      // Сплошная лесная подложка внизу слоя — исключает просветы у горизонта
      x.fillStyle = baseFill;
      x.fillRect(tx, H - Math.round(1.6 * s), tw, Math.round(1.6 * s) + 1);
      // Гряда далёких лесистых холмов по всей ширине
      for (let hx = 0; hx < PW + hillW; hx += hillW - 16) {
        if (hx + hillW < tx - 4 || hx > tx + tw + 4) continue;
        drawProp(x, 'hw_hills', hx, H - Math.round(0.4 * s), hillH);
      }
      const beacons = [];
      items.forEach((it) => {
        if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
        drawProp(x, it.name, it.x, H, it.h);
        if (it.name === 'hw_cell_tower') beacons.push([it.x + it.w * 0.52, H - it.h + 4]);
      });
      gradeTile(x, tx, tw, H, grade);
      if (tod !== 'day') {
        beacons.forEach(([bx, by]) => {
          const bg = x.createRadialGradient(bx, by, 1, bx, by, 11);
          bg.addColorStop(0, 'rgba(255,55,55,0.98)');
          bg.addColorStop(0.45, 'rgba(255,40,48,0.40)');
          bg.addColorStop(1, 'rgba(255,40,48,0)');
          x.fillStyle = bg; x.beginPath(); x.arc(bx, by, 11, 0, TAU); x.fill();
          x.fillStyle = '#ff5252'; x.beginPath(); x.arc(bx, by, 2.6, 0, TAU); x.fill();
        });
      }
    });
  }

  function buildHwMidSprites(s, maxSkyH, dpr, tod) {
    // Средний план: сплошная густая лесополоса на заднике + придорожные комплексы (АЗС, мотель, переход, ДПС, трактир, фура)
    const seq = [
      ['hw_forest_pine', 5.2, -16], ['hw_azs', 3.4, 4], ['gas_pylon', 3.0, 12],
      ['hw_forest_mixed', 5.1, -18], ['hw_motel', 4.1, 8], ['hw_semi_truck', 1.62, 16],
      ['tree_birch', 4.1, -12], ['hw_forest_pine', 5.3, -10], ['hw_overpass', 4.4, 8],
      ['hw_spruce_group', 4.9, -12], ['hw_dps_station', 4.3, 14], ['city_stele', 3.5, 16],
      ['hw_forest_mixed', 5.2, -14], ['hw_traktir', 3.0, 10], ['fruit_stall', 2.1, 14],
      ['tree_pine', 4.6, -12], ['hw_autoservice', 3.05, 8], ['hw_garage_brick', 2.85, 14],
      ['hw_forest_pine', 5.1, -16], ['cafe_wood', 2.65, 12], ['billboard', 3.1, 16],
      ['hw_spruce_group', 5.0, -14], ['hw_semi_truck', 1.62, 14], ['tree_spruce', 4.3, -10],
    ];
    const H = Math.max(120, Math.min(Math.round(maxSkyH), Math.round(5.8 * s)));
    const items = [];
    let cx = 0;
    seq.forEach(([name, hm, gap]) => {
      const h = Math.min(H, Math.round(hm * s));
      const w = propW(name, h);
      items.push({ name, x: cx, w, h });
      cx += w + gap;
    });
    const PW = Math.max(1600, Math.round(cx));

    // Плотный лесной задник вдоль всей трассы позади строений и стоянок (0 пустот!)
    const backForest = [];
    const bfNames = ['hw_forest_pine', 'hw_forest_mixed', 'hw_spruce_group'];
    let bx = -12, bi = 0;
    while (bx < PW + 60) {
      const bn = bfNames[bi % bfNames.length];
      const bh = Math.min(H, Math.round((4.5 + (bi % 3) * 0.25) * s));
      const bw = Math.max(80, propW(bn, bh));
      backForest.push({ name: bn, x: bx, w: bw, h: bh });
      bx += bw - 28;
      bi++;
    }

    const grade = tod === 'sunset' ? 'rgba(84,38,80,0.40)' : tod === 'night' ? 'rgba(12,20,42,0.66)' : null;
    const baseGrass = tod === 'day' ? '#3d6b34' : tod === 'sunset' ? '#282236' : '#0e1b16';

    return makeTiledLayer(PW, H, dpr, (x, tx, tw) => {
      // Узкая полоса травы в основании деревьев, чтобы стволы не висели в воздухе
      x.fillStyle = baseGrass;
      x.fillRect(tx, H - 5, tw, 6);
      backForest.forEach((it) => {
        if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
        drawProp(x, it.name, it.x, H, it.h);
      });
      const azsGlows = [];
      const dpsBeacons = [];
      items.forEach((it) => {
        if (it.x + it.w < tx - 4 || it.x > tx + tw + 4) return;
        drawProp(x, it.name, it.x, H, it.h);
        if (it.name === 'hw_azs') azsGlows.push([it.x + it.w * 0.42, H - it.h * 0.62, it.w * 0.56, it.h * 0.58]);
        else if (it.name === 'hw_dps_station') dpsBeacons.push([it.x + it.w * 0.21, H - it.h * 0.62]);
      });
      gradeTile(x, tx, tw, H, grade);
      drawExactLitWindows(x, items, H, tx, tw, tod, 317);

      if (tod !== 'day') {
        const gA = tod === 'night' ? 0.34 : 0.20;
        azsGlows.forEach(([ax, ay, aw, ah]) => {
          const ag = x.createRadialGradient(ax, ay, 4, ax, ay + ah * 0.4, Math.max(aw, ah));
          ag.addColorStop(0, `rgba(220,242,255,${gA})`);
          ag.addColorStop(1, 'rgba(220,242,255,0)');
          x.fillStyle = ag; x.fillRect(ax - aw * 0.6, ay - 6, aw * 1.2, ah + 10);
        });
        dpsBeacons.forEach(([dx, dy]) => {
          const dg = x.createRadialGradient(dx, dy, 1, dx, dy, 14);
          dg.addColorStop(0, 'rgba(60,165,255,0.95)');
          dg.addColorStop(0.5, 'rgba(30,130,255,0.36)');
          dg.addColorStop(1, 'rgba(30,130,255,0)');
          x.fillStyle = dg; x.beginPath(); x.arc(dx, dy, 14, 0, TAU); x.fill();
        });
      }
    });
  }

  function buildHwNearSprites(s, dpr, tod) {
    // Передний план на обочине: длинные участки отбойников и шумозащитных экранов (с разрывами на съезды),
    // дикая поросль кустов, П-образная рамка со знаками «Москва / С.-Петербург», двойные трассовые фонари, км-столбики
    const seq = [
      ['hw_lamp_double', 4.3, 40], ['hw_guardrail_long', 0.80, -6], ['hw_guardrail_long', 0.80, 95],
      ['hw_lamp_double', 4.3, 65], ['hw_hedge', 1.05, 85],
      ['hw_gantry', 4.5, 110], ['km_post', 0.92, 95],
      ['hw_lamp_double', 4.3, 45], ['hw_noise_wall', 2.25, -4], ['hw_noise_wall', 2.25, 110],
      ['hw_lamp_double', 4.3, 80], ['sign_moscow', 2.2, 115],
      ['hw_guardrail_long', 0.80, -6], ['hw_guardrail_long', 0.80, -6], ['hw_guardrail_long', 0.80, 95],
      ['hw_lamp_double', 4.3, 75], ['speed_camera', 2.4, 115],
      ['hw_hedge', 1.05, -10], ['hw_hedge', 1.05, 110],
      ['hw_lamp_double', 4.3, 60], ['hw_noise_wall', 2.25, -4], ['hw_noise_wall', 2.25, 120],
      ['km_post', 0.92, 90],
    ];
    const H = Math.max(110, Math.round(4.9 * s));
    const items = [];
    let cx = 30;
    seq.forEach(([name, hm, gap]) => {
      const h = Math.round(hm * s);
      const w = propW(name, h);
      items.push({ name, x: cx, w, h });
      cx += w + gap;
    });
    const PW = Math.max(1800, Math.round(cx));
    const grade = tod === 'sunset' ? 'rgba(70,32,74,0.28)' : tod === 'night' ? 'rgba(14,22,44,0.54)' : null;

    return makeTiledLayer(PW, H, dpr, (x, tx, tw) => {
      const lamps = [];
      items.forEach((it) => {
        if (it.x + it.w < tx - 65 || it.x > tx + tw + 65) return;
        x.fillStyle = 'rgba(0,0,0,0.20)';
        x.beginPath();
        x.ellipse(it.x + it.w * 0.5, H - 1.5, Math.max(6, it.w * 0.44), 2.2, 0, 0, TAU);
        x.fill();
        drawProp(x, it.name, it.x, H, it.h);
        if (it.name === 'hw_lamp_double') {
          lamps.push([it.x + it.w * 0.14, H - it.h + 5]);
          lamps.push([it.x + it.w * 0.86, H - it.h + 5]);
        }
      });
      gradeTile(x, tx, tw, H, grade);

      if (tod !== 'day') {
        const coneA = tod === 'night' ? 0.28 : 0.16;
        lamps.forEach(([lx, ly]) => {
          const lg = x.createLinearGradient(lx, ly, lx, H);
          lg.addColorStop(0, `rgba(255,232,165,${coneA})`);
          lg.addColorStop(1, 'rgba(255,232,165,0)');
          x.fillStyle = lg;
          x.beginPath();
          x.moveTo(lx - 4, ly); x.lineTo(lx + 4, ly);
          x.lineTo(lx + 36, H); x.lineTo(lx - 36, H);
          x.closePath(); x.fill();
          x.fillStyle = '#fff8dc';
          x.beginPath(); x.ellipse(lx, ly, 5, 2.6, 0, 0, TAU); x.fill();
        });
      }
    });
  }

  /** Анимированный живой дым и пар из труб ТЭЦ, градирен и котельных (60 FPS, без аллокаций) */
  function drawSmokePlumes(c, layer, offPx, layerY, W, tod, nowSec) {
    const emitters = layer && layer.emitters;
    if (!emitters || !emitters.length) return;
    const lw = layer.w;
    let ox = -(((offPx % lw) + lw) % lw);
    c.save();
    for (; ox < W + 160; ox += lw) {
      for (let ei = 0; ei < emitters.length; ei++) {
        const em = emitters[ei];
        const sx0 = ox + em.x;
        if (sx0 < -160 || sx0 > W + 160) continue;
        const sy0 = layerY + em.y;
        const isCool = em.kind === 'cooling';
        const nPuffs = isCool ? 6 : 5;
        const speed = isCool ? 0.18 : 0.25;
        for (let k = 0; k < nPuffs; k++) {
          const p = (nowSec * speed + k / nPuffs + ei * 0.17) % 1;
          const dx = p * (isCool ? 74 : 58) + Math.sin(p * 6 + k + ei) * 5;
          const dy = p * (isCool ? 72 : 62);
          const rx = (isCool ? 14 : 6) + p * (isCool ? 28 : 19);
          const ry = rx * 0.76;
          const fadeIn = Math.min(1, p * 4.5);
          const a = (1 - p) * Math.sin(fadeIn * Math.PI * 0.5) * (isCool ? 0.52 : 0.44);
          if (a <= 0.01) continue;
          if (tod === 'day') {
            c.fillStyle = isCool ? `rgba(240,245,252,${a})` : `rgba(186,192,202,${a})`;
          } else if (tod === 'sunset') {
            c.fillStyle = isCool ? `rgba(236,164,186,${a})` : `rgba(150,96,128,${a})`;
          } else {
            c.fillStyle = isCool ? `rgba(116,134,168,${a * 0.72})` : `rgba(76,88,116,${a * 0.68})`;
          }
          c.beginPath();
          c.ellipse(sx0 + dx, sy0 - dy, rx, ry, 0, 0, TAU);
          c.fill();
        }
      }
    }
    c.restore();
  }

  // ======================================================================
  class Scene {
    constructor(canvas, btns) {
      this.cv = canvas;
      this.ctx = canvas.getContext('2d');
      this.btns = btns;
      this.running = false;
      this.gas = false;
      this._loop = this.loop.bind(this);
      this.clouds = Array.from({ length: 6 }, (_, i) => ({ x: i * 170 + Math.random() * 80, y: 0.08 + Math.random() * 0.3, k: 0.6 + Math.random() * 0.7 }));
      this.stars = Array.from({ length: 42 }, () => ({ x: Math.random(), y: Math.random() * 0.62, r: 0.7 + Math.random() * 1.4, p: Math.random() * 6 }));
      this.precip = Array.from({ length: 58 }, () => ({ x: Math.random(), y: Math.random(), v: 0.6 + Math.random() * 0.8, sz: 1 + Math.random() * 2 }));
      this.env = 'city'; this.tod = 'day'; this.weather = 'clear'; this.distance = 402; this.track = PHYS.TRACK;
      this.nitro = false;
      this.grad = null;
      this.dials = null;
      this.bindControls();
      window.addEventListener('resize', () => { if (this.running) this.resize(); });
      propsLoadListeners.push(() => {
        if (!this.running) return;
        const ok = (this.env === 'city' && cityPropsReady()) ||
          (this.env === 'industrial' && indPropsReady()) ||
          (this.env === 'highway' && hwPropsReady());
        if (ok && this.sizeKey && this.sizeKey.endsWith('xvec')) this.resize();
      });
    }

    bindControls() {
      const { gas, up, down, nitro, sgu } = this.btns;
      const press = (e) => {
        e.preventDefault();
        if (!this.running) return;
        this.gas = true; gas.classList.add('pressed');
        try { gas.setPointerCapture(e.pointerId); } catch (_) {}
      };
      const release = () => { this.gas = false; gas.classList.remove('pressed'); };
      gas.addEventListener('pointerdown', press);
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => gas.addEventListener(ev, release));
      if (nitro) {
        const nPress = (e) => {
          e.preventDefault();
          if (!this.running || !this.phys || !this.phys.started || this.phys.nitroLeft <= 0) return;
          if (!this.nitro) { EngineAudio.nitroBurst(); TG.haptic('impact', 'heavy'); }
          this.nitro = true; nitro.classList.add('pressed');
          try { nitro.setPointerCapture(e.pointerId); } catch (_) {}
        };
        const nRel = () => { this.nitro = false; nitro.classList.remove('pressed'); };
        nitro.addEventListener('pointerdown', nPress);
        ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => nitro.addEventListener(ev, nRel));
        nitro.addEventListener('contextmenu', (e) => e.preventDefault());
      }
      if (sgu) {
        sgu.addEventListener('pointerdown', (e) => { e.preventDefault(); this.honkSgu(); });
        sgu.addEventListener('contextmenu', (e) => e.preventDefault());
      }
      up.addEventListener('pointerdown', (e) => { e.preventDefault(); this.shift(1); });
      down.addEventListener('pointerdown', (e) => { e.preventDefault(); this.shift(-1); });
      [gas, up, down].forEach((b) => b.addEventListener('contextmenu', (e) => e.preventDefault()));
      // клавиатура для отладки на ПК: Пробел/W — газ, ↑/E — вверх, ↓/Q — вниз, N/Shift — нитро, H — крякалка
      window.addEventListener('keydown', (e) => {
        if (!this.running) return;
        if (e.code === 'Space' || e.code === 'KeyW') { e.preventDefault(); this.gas = true; gas.classList.add('pressed'); }
        else if (e.code === 'KeyN' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
          if (!this.nitro && this.phys && this.phys.started && this.phys.nitroLeft > 0) EngineAudio.nitroBurst();
          this.nitro = true; if (nitro) nitro.classList.add('pressed');
        }
        else if (!e.repeat && e.code === 'KeyH') this.honkSgu();
        else if (!e.repeat && (e.code === 'ArrowUp' || e.code === 'KeyE')) this.shift(1);
        else if (!e.repeat && (e.code === 'ArrowDown' || e.code === 'KeyQ')) this.shift(-1);
      });
      window.addEventListener('keyup', (e) => {
        if (e.code === 'Space' || e.code === 'KeyW') release();
        else if (e.code === 'KeyN' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
          this.nitro = false; if (nitro) nitro.classList.remove('pressed');
        }
      });
    }

    resize() {
      // Ограничиваем DPR до 1.5 на мобильных: картинка остаётся чёткой, а нагрузка на GPU падает на ~44%!
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      // Слои фона запекаем в DPR=1 — на движущемся параллаксе разницы не видно, а VRAM и время сборки в 4× меньше!
      const bgDpr = 1;
      const rect = this.cv.getBoundingClientRect();
      const W = Math.max(320, rect.width), H = Math.max(480, rect.height);
      this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const sizeKey = `${W}x${H}x${bgDpr}x${this.env}x${this.tod}`;
      this.W = W; this.H = H;
      this.sceneH = Math.round(H * 0.6);
      const maxLen = Math.max(this.mySpec.length, this.oppSpec.length);
      this.scale = W / Math.max(12, maxLen * 2.05);
      // Постоянная пропорциональная ширина дороги (не раздувается на вытянутых экранах!)
      const roadH = Math.round(Math.max(106, Math.min(136, this.scale * 3.65, this.sceneH * 0.38)));
      this.roadTop = this.sceneH - roadH;
      this.farY = this.roadTop + roadH * 0.44;
      this.divY = this.roadTop + roadH * 0.54;
      this.nearY = this.roadTop + roadH * 0.90;
      this.playerX = W * 0.66;
      const hudH = H - this.sceneH;
      const tr = Math.min(W * 0.21, hudH * 0.36);
      this.tacho = { cx: W * 0.50, cy: this.sceneH + hudH * 0.59, r: tr };
      const availH = Math.max(70, hudH - 148);
      const sr = Math.max(28, Math.min(W * 0.125, availH * 0.44, (this.tacho.cx - tr - 18) * 0.50));
      this.speedo = { cx: 12 + sr, cy: this.sceneH + 20 + sr, r: sr };
      const useSprMap = (this.env === 'city' && cityPropsReady()) ||
        (this.env === 'industrial' && indPropsReady()) ||
        (this.env === 'highway' && hwPropsReady());
      const bgKey = `${sizeKey}x${Math.round(this.scale * 10)}x${useSprMap ? 'spr' : 'vec'}`;
      if (this.sizeKey !== bgKey) {
        this.sizeKey = bgKey;
        if (useSprMap && this.env === 'city') {
          const maxSkyH = Math.max(120, this.roadTop - 10);
          this.bg = {
            isSprMap: true,
            far: buildCityFarSprites(this.scale, maxSkyH, bgDpr, this.tod),
            mid: buildCityMidSprites(this.scale, maxSkyH, bgDpr, this.tod),
            near: buildCityNearSprites(this.scale, bgDpr, this.tod),
          };
        } else if (useSprMap && this.env === 'industrial') {
          const maxSkyH = Math.max(120, this.roadTop - 10);
          this.bg = {
            isSprMap: true,
            far: buildIndFarSprites(this.scale, maxSkyH, bgDpr, this.tod),
            mid: buildIndMidSprites(this.scale, maxSkyH, bgDpr, this.tod),
            near: buildIndNearSprites(this.scale, bgDpr, this.tod),
          };
        } else if (useSprMap && this.env === 'highway') {
          const maxSkyH = Math.max(120, this.roadTop - 10);
          this.bg = {
            isSprMap: true,
            far: buildHwFarSprites(this.scale, maxSkyH, bgDpr, this.tod),
            mid: buildHwMidSprites(this.scale, maxSkyH, bgDpr, this.tod),
            near: buildHwNearSprites(this.scale, bgDpr, this.tod),
          };
        } else {
          this.bg = {
            isSprMap: false,
            far: buildFar(Math.round(this.roadTop * 0.78), bgDpr, this.env, this.tod),
            mid: buildMid(Math.round(this.roadTop * 0.62), bgDpr, this.env, this.tod),
            near: null,
          };
        }
      }
      this.buildGradCache();
      this.buildDialCaches(dpr);
    }

    buildGradCache() {
      const c = this.ctx, W = this.W, H = this.H, pal = this.pal || TIME_PAL.day;
      const swH = this.bg && this.bg.isSprMap ? 15 : 12;
      const sky = c.createLinearGradient(0, 0, 0, this.roadTop);
      pal.sky.forEach((col, idx) => sky.addColorStop(idx / (pal.sky.length - 1), col));

      const ground = c.createLinearGradient(0, this.roadTop - swH, 0, this.roadTop);
      if (this.env === 'highway') {
        if (this.tod === 'day') { ground.addColorStop(0, '#446f35'); ground.addColorStop(0.55, '#597a40'); ground.addColorStop(1, '#787866'); }
        else if (this.tod === 'sunset') { ground.addColorStop(0, '#2a2236'); ground.addColorStop(0.6, '#392d42'); ground.addColorStop(1, '#4a384f'); }
        else { ground.addColorStop(0, '#101d17'); ground.addColorStop(0.6, '#172420'); ground.addColorStop(1, '#222830'); }
      } else if (this.env === 'industrial') {
        if (this.tod === 'day') { ground.addColorStop(0, '#6e7075'); ground.addColorStop(1, '#8c8d92'); }
        else if (this.tod === 'sunset') { ground.addColorStop(0, '#3a2b42'); ground.addColorStop(1, '#4e3a54'); }
        else { ground.addColorStop(0, '#1a1e29'); ground.addColorStop(1, '#262b38'); }
      } else {
        if (this.tod === 'day') { ground.addColorStop(0, '#85827b'); ground.addColorStop(1, '#a9a49b'); }
        else if (this.tod === 'sunset') { ground.addColorStop(0, '#3e2d48'); ground.addColorStop(1, '#523b59'); }
        else { ground.addColorStop(0, '#1d202b'); ground.addColorStop(1, '#292d38'); }
      }

      const road = c.createLinearGradient(0, this.roadTop, 0, this.sceneH);
      road.addColorStop(0, this.weather === 'snow' ? '#586270' : pal.roadTop);
      road.addColorStop(1, this.weather === 'rain' ? '#181c28' : pal.roadBot);

      const hud = c.createLinearGradient(0, this.sceneH, 0, H);
      hud.addColorStop(0, '#24242f'); hud.addColorStop(1, '#0d0d14');

      const mx = W * 0.82, my = this.roadTop * 0.24;
      const moon = c.createRadialGradient(mx, my, 8, mx, my, 46);
      moon.addColorStop(0, 'rgba(220,235,255,0.45)'); moon.addColorStop(1, 'rgba(220,235,255,0)');

      const sx = W * 0.76, sy = this.roadTop * 0.52;
      const sun = c.createRadialGradient(sx, sy, 12, sx, sy, 85);
      sun.addColorStop(0, 'rgba(255,210,150,0.9)');
      sun.addColorStop(0.4, 'rgba(255,110,165,0.45)');
      sun.addColorStop(1, 'rgba(180,60,160,0)');

      this.grad = { sky, ground, road, hud, moon, sun, mx, my, sx, sy };
    }

    /** Запекает статичные шкалы и подписи спидометра и тахометра 1 раз вместо 60 раз/сек */
    buildDialCaches(dpr) {
      if (!this.car || !this.phys || !this.tacho || !this.speedo) return;
      const pwr = this.car.power || 100;
      const sMax = pwr >= 1200 ? 500 : pwr >= 550 ? 400 : pwr >= 260 ? 320 : pwr >= 130 ? 260 : 200;
      const tMax = this.phys.maxRpm;
      const tScaleMax = Math.ceil(tMax * 1.08 / 1000) * 1000;
      const dKey = `${this.speedo.r.toFixed(1)}x${this.tacho.r.toFixed(1)}x${dpr}x${sMax}x${tMax}x${this.phys.greenLo.toFixed(2)}x${this.phys.greenHi.toFixed(2)}`;
      if (this.dials && this.dials.key === dKey) return;

      const a0 = Math.PI * 0.75, sweep = Math.PI * 1.5;

      // 1) Спидометр
      const sr = this.speedo.r, sPad = 6, sSz = Math.ceil((sr + sPad) * 2);
      const [sCv, sc] = makeCanvas(sSz, sSz, dpr);
      const scx = sSz * 0.5, scy = sSz * 0.5;
      const sAng = (v) => a0 + sweep * Math.min(1.04, Math.max(0, v / sMax));
      const sbz = sc.createLinearGradient(scx, scy - sr, scx, scy + sr);
      sbz.addColorStop(0, '#d9dde3'); sbz.addColorStop(1, '#5d6168');
      sc.fillStyle = sbz; sc.beginPath(); sc.arc(scx, scy, sr + 4, 0, TAU); sc.fill();
      sc.fillStyle = '#0b0b12'; sc.beginPath(); sc.arc(scx, scy, sr, 0, TAU); sc.fill();
      sc.lineWidth = Math.max(3, sr * 0.10); sc.lineCap = 'butt';
      sc.beginPath(); sc.arc(scx, scy, sr * 0.85, sAng(sMax * 0.75), sAng(sMax));
      sc.strokeStyle = '#ff6a3d'; sc.stroke();
      const sMaj = sMax >= 400 ? 100 : sMax >= 260 ? 60 : 40, sMin = sMaj / 2;
      sc.strokeStyle = '#e8e8ee'; sc.fillStyle = '#d4d8e6';
      sc.textAlign = 'center'; sc.textBaseline = 'middle';
      sc.font = `800 ${Math.max(7, Math.round(sr * 0.18))}px Arial`;
      for (let v = 0; v <= sMax; v += sMin) {
        const a = sAng(v), isMaj = v % sMaj === 0;
        const r1 = sr * (isMaj ? 0.66 : 0.73), r2 = sr * 0.80;
        sc.lineWidth = isMaj ? 2 : 1;
        sc.beginPath();
        sc.moveTo(scx + Math.cos(a) * r1, scy + Math.sin(a) * r1);
        sc.lineTo(scx + Math.cos(a) * r2, scy + Math.sin(a) * r2);
        sc.stroke();
        if (isMaj && v < sMax) sc.fillText(String(v), scx + Math.cos(a) * sr * 0.48, scy + Math.sin(a) * sr * 0.48);
      }
      sc.fillStyle = '#7d7d92'; sc.font = `700 ${Math.max(7, Math.round(sr * 0.14))}px Arial`;
      sc.fillText('КМ/Ч', scx, scy - sr * 0.20);

      // 2) Тахометр (2 готовых циферблата: лаунч + гонка)
      const tr = this.tacho.r, tPad = 8, tSz = Math.ceil((tr + tPad) * 2);
      const tcx = tSz * 0.5, tcy = tSz * 0.5;
      const tAng = (v) => a0 + sweep * Math.min(1.03, Math.max(0, v / tScaleMax));
      const makeTachoFace = (isLaunch) => {
        const [tCv, tc] = makeCanvas(tSz, tSz, dpr);
        const tbz = tc.createLinearGradient(tcx, tcy - tr, tcx, tcy + tr);
        tbz.addColorStop(0, '#d9dde3'); tbz.addColorStop(1, '#5d6168');
        tc.fillStyle = tbz; tc.beginPath(); tc.arc(tcx, tcy, tr + 6, 0, TAU); tc.fill();
        tc.fillStyle = '#0b0b12'; tc.beginPath(); tc.arc(tcx, tcy, tr, 0, TAU); tc.fill();
        const zr = tr * 0.85;
        tc.lineWidth = tr * 0.12; tc.lineCap = 'butt';
        const zone = (lo, hi, col) => { tc.beginPath(); tc.arc(tcx, tcy, zr, tAng(lo), tAng(hi)); tc.strokeStyle = col; tc.stroke(); };
        if (isLaunch) zone(PHYS.LAUNCH_LO * tMax, PHYS.LAUNCH_HI * tMax, '#20d5d2');
        else zone(this.phys.greenLo * tMax, this.phys.greenHi * tMax, '#2ee07a');
        zone(this.phys.greenHi * tMax, tScaleMax, '#ff3b3b');
        const minor = tScaleMax <= 4000 ? 250 : 500, major = minor * 2;
        tc.strokeStyle = '#e8e8ee'; tc.fillStyle = '#e8e8ee';
        tc.textAlign = 'center'; tc.textBaseline = 'middle';
        tc.font = `800 ${Math.round(tr * 0.14)}px Arial`;
        for (let v = 0; v <= tScaleMax; v += minor) {
          const a = tAng(v), isMaj = v % major === 0, r1 = tr * (isMaj ? 0.66 : 0.72), r2 = tr * 0.78;
          tc.lineWidth = isMaj ? 2.5 : 1.2;
          tc.beginPath(); tc.moveTo(tcx + Math.cos(a) * r1, tcy + Math.sin(a) * r1); tc.lineTo(tcx + Math.cos(a) * r2, tcy + Math.sin(a) * r2); tc.stroke();
          if (isMaj) {
            const lbl = v % 1000 === 0 ? String(v / 1000) : (v / 1000).toFixed(1);
            tc.fillText(lbl, tcx + Math.cos(a) * tr * 0.52, tcy + Math.sin(a) * tr * 0.52);
          }
        }
        tc.fillStyle = '#7d7d92'; tc.font = `700 ${Math.round(tr * 0.09)}px Arial`;
        tc.fillText('x1000 об/мин', tcx, tcy - tr * 0.28);
        return tCv;
      };

      this.dials = {
        key: dKey,
        speedoCv: sCv, sSz, sMax,
        tachoLaunchCv: makeTachoFace(true),
        tachoRaceCv: makeTachoFace(false),
        tSz, tScaleMax,
      };
    }

    /** opts: { car, oppCar, ghost:{telemetry, finish_time}, live, onLiveState, onLiveSgu, onLocalFinish, oppName, myPlate, oppPlate, env, tod, distance, weather } */
    start(opts, onEnd) {
      this.car = opts.car; this.oppCar = opts.oppCar; this.oppName = opts.oppName || 'Соперник';
      this.myPlate = opts.myPlate || null; this.oppPlate = opts.oppPlate || null;
      this.env = opts.env || 'city'; this.tod = opts.tod || 'day';
      preloadEnvProps(this.env);
      this.distance = [402, 800, 4000].includes(opts.distance) ? opts.distance : 402;
      this.weather = opts.weather || 'clear';
      this.isLive = Boolean(opts.live);
      this.onLiveState = opts.onLiveState || null;
      this.onLiveSgu = opts.onLiveSgu || null;
      this.onLocalFinish = opts.onLocalFinish || null;
      this.liveSendAcc = 0;
      this.liveFinishSent = false;
      this.liveState = { d: 0, v: 0, rpm: 0, nitro: false, spin: false, fin: false, rxMs: performance.now(), finishedTime: null, sguTimer: 0 };
      this.pal = TIME_PAL[this.tod] || TIME_PAL.day;
      this.mySpec = CarArt.spec(this.car.code); this.oppSpec = CarArt.spec(this.oppCar.code);
      this.phys = new CarPhysics(this.car, this.distance, this.weather);
      this.track = this.phys.track;
      this.ghost = opts.ghost ? new GhostPlayer(opts.ghost.telemetry, opts.ghost.finish_time) : new GhostPlayer([[0, 0]], 999);
      this.rec = new TelemetryRecorder(this.track);
      this.onEnd = onEnd;
      Object.assign(this, {
        phase: 'countdown', phaseT: 0, acc: 0, light: -1, ghostD: 0, afterFinish: 0, trap: 0,
        msgs: [], parts: [], skids: [], pitch: 0, needle: this.car.idle_rpm, speedNeedle: 0, burnRot: 0, ghostDoneShown: false,
        warmShown: false, camM: 0, nitro: false, sguTimer: 0, rareEvents: this.isLive ? [] : this.rollRareEvents(),
      });
      this.gas = false; this.btns.gas.classList.remove('pressed');
      if (this.btns.nitro) {
        this.btns.nitro.classList.remove('pressed');
        this.btns.nitro.classList.toggle('hidden', this.phys.nitroMax <= 0);
        this.updateNitroBtn();
      }
      if (this.btns.sgu) {
        const hasSiren = this.car.tuning && this.car.tuning.siren && this.car.tuning.siren !== 'none';
        this.btns.sgu.classList.toggle('hidden', !hasSiren);
      }
      this.resize();
      this.running = true;
      this.last = performance.now();
      EngineAudio.start(this.car);
      requestAnimationFrame(this._loop);
    }

    updateNitroBtn() {
      const nb = this.btns.nitro;
      if (!nb || this.phys.nitroMax <= 0) return;
      const pct = Math.max(0, Math.min(100, (this.phys.nitroLeft / this.phys.nitroMax) * 100));
      nb.style.setProperty('--fill', pct.toFixed(0) + '%');
      nb.disabled = this.phys.nitroLeft <= 0;
    }

    honkSgu() {
      if (!this.running) return;
      const hasSiren = this.car && this.car.tuning && this.car.tuning.siren && this.car.tuning.siren !== 'none';
      if (!hasSiren) return;
      EngineAudio.sguHorn();
      this.sguTimer = 0.85;
      if (this.isLive && this.onLiveSgu) this.onLiveSgu();
      TG.haptic('impact', 'medium');
    }

    pushOppState(st) {
      if (!this.isLive || !st) return;
      this.liveState.d = Number(st.d) || 0;
      this.liveState.v = Number(st.v) || 0;
      this.liveState.rpm = Number(st.rpm) || 0;
      this.liveState.nitro = Boolean(st.nitro);
      this.liveState.spin = Boolean(st.spin);
      this.liveState.fin = Boolean(st.fin);
      this.liveState.rxMs = performance.now();
    }

    pushOppSgu() {
      if (!this.isLive) return;
      this.liveState.sguTimer = 0.85;
      EngineAudio.sguHorn();
    }

    pushOppFinished(ft) {
      if (!this.isLive) return;
      this.liveState.finishedTime = ft;
      if (!this.ghostDoneShown && !this.phys.finished) {
        this.ghostDoneShown = true;
        this.msg(ft ? `${this.oppName}: ${ft.toFixed(3)} с` : `${this.oppName} на финише`, COL.ghost, 0.78);
      }
    }

    stop() { this.running = false; EngineAudio.stop(); }

    loop(now) {
      if (!this.running) return;
      const dt = Math.min(0.05, (now - this.last) / 1000);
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

    shift(dir) {
      if (!this.running) return;
      const p = this.phys;
      if (!p.started) { this.msg('Ждём зелёный!', '#ffb400', 0.8); TG.haptic('notify', 'warning'); return; }
      if (p.finished) return;
      const q = dir > 0 ? p.shiftUp() : p.shiftDown();
      if (!q) return;
      const M = {
        perfect: ['ИДЕАЛЬНО!', '#2ee07a', 1.25], good: ['Хорошо', '#ffffff', 0.9], early: ['Рано!', '#ffd54a', 0.9],
        late: ['Поздно!', '#ff9a3d', 0.9], denied: ['Перекрут!', '#ff3b3b', 0.9], down: ['Пониженная', '#cccccc', 0.8],
      };
      const [t, c, sz] = M[q];
      this.msg(t, c, sz);
      const turbo = (this.car.tuning && this.car.tuning.turbo) || 0;
      const exh = (this.car.tuning && this.car.tuning.exhaust) || 0;
      if (dir > 0 && q !== 'denied') {
        EngineAudio.gearShift(turbo, exh);
        if (turbo > 0 || exh >= 2) this.flame();
      } else if (dir < 0 && q !== 'denied') {
        EngineAudio.gearShift(0, exh >= 2 ? exh : 0);
      }
      if (q === 'perfect') { TG.haptic('notify', 'success'); this.flame(); EngineAudio.beep(1300, 0.05, 0.05); }
      else if (q === 'denied') TG.haptic('notify', 'error');
      else TG.haptic('impact', dir > 0 ? 'medium' : 'light');
    }

    // ---------- частицы ----------
    smoke(worldX, y, v, n, alpha = 0.5) {
      for (let i = 0; i < n; i++) {
        if (this.parts.length > 100) this.parts.shift();
        this.parts.push({ k: 's', x: worldX, y, vx: v * 0.35 + (Math.random() - 0.5) * 2, vy: -(12 + Math.random() * 28),
          r: 4 + Math.random() * 6, life: 0, max: 0.8 + Math.random() * 0.8, a: alpha });
      }
    }
    flame(blue = false) {
      const sp = this.mySpec, s = this.scale, p = this.phys;
      const x = sp.exhaustX != null ? p.d - sp.length + sp.exhaustX : p.d - sp.length - 0.15;
      this.parts.push({ k: 'f', x, y: this.nearY - (sp.exhaustY || 0.25) * s, vx: p.v, vy: 0, r: 0, life: 0, max: blue ? 0.14 : 0.2, up: sp.exhaustX != null, blue });
    }

    update(dt) {
      const p = this.phys;
      this.phaseT += dt;
      if (this.phase === 'countdown') {
        this.acc += dt;
        while (this.acc >= PHYS.DT) { p.step(PHYS.DT, this.gas); this.acc -= PHYS.DT; }
        const li = Math.floor(this.phaseT - 0.6);
        if (li >= 0 && li <= 2 && li !== this.light) {
          this.light = li; EngineAudio.beep(520, 0.18); TG.haptic('impact', 'light');
        }
        if (this.gas && p.rpmX > 0.48) { // букс и густой дым шин на прогреве!
          const powerK = Math.min(1, (p.rpmX - 0.45) / 0.45);
          this.burnRot += dt * (28 + 38 * powerK);
          const sp = this.mySpec;
          const driveWheels = CarArt.driveWheels(this.car.code, this.car.drive_factor);
          driveWheels.forEach((wx) => {
            const worldW = p.d - sp.length + wx;
            this.smoke(worldW - 0.08, this.nearY - 3, -1.6 - powerK * 2.2, powerK > 0.5 ? 3 : 2, 0.55 + powerK * 0.25);
            if (this.skids.length < 18) this.skids.push({ x1: worldW - 0.25, x2: worldW + 0.12, y: this.nearY - 2 });
          });
          if (powerK > 0.45) EngineAudio.tireScreech(0.45 + powerK * 0.55);
          if (!this.warmShown && p.rpmX > 0.62) { this.warmShown = true; this.msg('Прогрев резины 🔥💨', '#ffb400', 0.8); }
        }
        if (this.phaseT >= 3.6) {
          this.phase = 'race'; this.light = 3; this.acc = 0;
          const q = p.launchNow();
          const L = { perfect: ['ИДЕАЛЬНЫЙ СТАРТ!', '#2ee07a'], spin: ['Пробуксовка!', '#ff9a3d'], bog: ['Вялый старт', '#ffd54a'], ok: ['Старт!', '#ffffff'] };
          this.msg(L[q][0], L[q][1], q === 'perfect' ? 1.2 : 1);
          EngineAudio.beep(1040, 0.35);
          TG.haptic(q === 'perfect' ? 'notify' : 'impact', q === 'perfect' ? 'success' : 'heavy');
        }
      } else {
        this.acc += dt;
        while (this.acc >= PHYS.DT) {
          const was = p.finished;
          p.step(PHYS.DT, this.gas && !p.finished, this.nitro && !p.finished);
          this.rec.sample(p);
          if (!was && p.finished) {
            this.rec.finish(p.finishTime);
            this.trap = p.v;
            if (this.isLive) {
              const oppFt = this.liveState.finishedTime;
              const win = oppFt == null || p.finishTime < oppFt;
              this.msg(win ? 'ФИНИШ! 🏁' : 'ФИНИШ', win ? '#2ee07a' : '#ffffff', 1.35);
              TG.haptic('notify', win ? 'success' : 'warning');
              if (!this.liveFinishSent && this.onLocalFinish) {
                this.liveFinishSent = true;
                this.onLocalFinish({
                  finished: true,
                  finishTime: Math.round(p.finishTime * 1000) / 1000,
                  telemetry: this.rec.points,
                  perfectShifts: p.perfectShifts,
                  trapKmh: this.trap * 3.6,
                  launch: p.launch,
                });
              }
            } else {
              const win = p.finishTime < this.ghost.finishTime;
              this.msg(win ? 'ПОБЕДА!' : 'ФИНИШ', win ? '#2ee07a' : '#ffffff', 1.4);
              TG.haptic('notify', win ? 'success' : 'warning');
            }
          }
          this.acc -= PHYS.DT;
        }
        if (this.isLive) {
          const age = Math.min(0.28, (performance.now() - this.liveState.rxMs) / 1000);
          const targetD = this.liveState.d + this.liveState.v * age;
          this.ghostD += (targetD - this.ghostD) * Math.min(1, dt * 18);
          if (this.liveState.sguTimer > 0) this.liveState.sguTimer -= dt;
          if (this.liveState.spin && Math.random() < 0.7) {
            const os = this.oppSpec;
            const oppDW = CarArt.driveWheels(this.oppCar.code, this.oppCar.drive_factor);
            oppDW.forEach((wx) => {
              this.smoke(this.ghostD - os.length * 0.88 + wx * 0.88, this.farY - 2, this.liveState.v, 1, 0.35);
            });
          }
          if (this.liveState.nitro) {
            const os = this.oppSpec;
            this.parts.push({ k: 'f', x: this.ghostD - os.length * 0.88 - 0.12, y: this.farY - (os.exhaustY || 0.25) * this.scale * 0.88, vx: this.liveState.v, vy: 0, r: 0, life: 0, max: 0.12, up: false, blue: true });
          }
        } else {
          this.ghostD = this.ghost.distAt(p.t);
          if (!this.ghostDoneShown && this.ghostD >= this.track && !p.finished) {
            this.ghostDoneShown = true; this.msg(`${this.oppName} на финише`, COL.ghost, 0.7);
          }
        }
        // дым, прокрутка колёс, визг и следы резины при пробуксовке
        const sp = this.mySpec;
        if (p.spinning || (p.launch === 'spin' && p.gripPenalty > 0)) {
          this.burnRot += dt * 34;
          EngineAudio.tireScreech(0.75);
          const driveWheels = CarArt.driveWheels(this.car.code, this.car.drive_factor);
          driveWheels.forEach((wx) => {
            const worldW = p.d - sp.length + wx;
            this.smoke(worldW, this.nearY - 3, p.v, 2, 0.65);
            if (this.skids.length > 260) this.skids.shift();
            this.skids.push({ x1: worldW - Math.max(0.2, p.v * dt * 1.4), x2: worldW, y: this.nearY - 2 });
          });
        }
        if (p.nitroActive) this.flame(true);
        this.updateNitroBtn();
        if (!this.isLive && p.t < 0.9 && Math.random() < 0.6) {
          const os = this.oppSpec;
          const oppDW = CarArt.driveWheels(this.oppCar.code, this.oppCar.drive_factor);
          oppDW.forEach((wx) => {
            this.smoke(this.ghostD - os.length * 0.88 + wx * 0.88, this.farY - 2, this.ghost.speedAt(p.t), 1, 0.3);
          });
        }
        const maxSec = this.distance >= 4000 ? 600 : (this.distance >= 800 ? 95 : 60);
        if (!p.finished && p.t > maxSec) { this.end(false); return; }
        if (p.finished) {
          this.afterFinish += dt;
          const rollDone = this.isLive ? (this.afterFinish > 1.35) : (this.afterFinish > 2.6 || (this.ghostD >= this.track && this.afterFinish > 1.3));
          if (rollDone) { this.end(true); return; }
        }
      }
      if (this.isLive && this.onLiveState) {
        this.liveSendAcc += dt;
        if (this.liveSendAcc >= 0.055) {
          this.liveSendAcc = 0;
          this.onLiveState({
            t: p.t, d: p.d, v: p.v, rpm: p.rpm,
            nitro: p.nitroActive, spin: p.spinning || (!p.started && this.gas && p.rpmX > 0.55),
            fin: p.finished,
          });
        }
      }
      if (this.sguTimer > 0) this.sguTimer -= dt;
      // обновление редких событий (< 1%)
      if (this.rareEvents) {
        for (const ev of this.rareEvents) {
          if (ev.type === 'golden_plane') {
            ev.x += ev.vx * dt;
            if (!ev.announced && p.started && ev.x > 0.08 && ev.x < 0.92) {
              ev.announced = true;
              this.msg('✨ Золотой самолёт!', '#ffd54a', 0.9);
            }
          } else if (ev.type === 'traffic_car') {
            ev.d += ev.v * dt;
            if (!ev.announced && p.started && p.d >= ev.d - 2) {
              ev.announced = true;
              this.msg('🚗 Обгон попутки!', '#60d5ff', 0.85);
            }
          } else if ((ev.type === 'roadside_police' || ev.type === 'roadside_fire') && !ev.announced && p.started && Math.abs(p.d - ev.m) < 25) {
            ev.announced = true;
            this.msg(ev.type === 'roadside_police' ? '🚓 Пост ДПС на обочине!' : '🚒 Пожарные на обочине!',
              ev.type === 'roadside_police' ? '#4da6ff' : '#ff5e4d', 0.82);
          }
        }
      }
      // визуальные сглаживания
      this.needle += (p.rpm - this.needle) * Math.min(1, dt * 22);
      this.speedNeedle += (p.kmh - this.speedNeedle) * Math.min(1, dt * 18);
      const warmupSquat = !p.started && this.gas && p.rpmX > 0.5 ? 0.018 + Math.sin(this.phaseT * 42) * 0.004 : (this.gas ? 0.008 : 0);
      const targetPitch = p.started ? Math.max(-0.015, Math.min(0.05, p.a / 9.81 * 0.07)) : warmupSquat;
      this.pitch += (targetPitch - this.pitch) * Math.min(1, dt * 6);
      this.msgs.forEach((m) => (m.t += dt));
      this.msgs = this.msgs.filter((m) => m.t < 1.3);
      for (const q of this.parts) { q.life += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.r += 20 * dt; }
      this.parts = this.parts.filter((q) => q.life < q.max);
      EngineAudio.update(p.rpm, this.gas && !p.finished, p.onLimiter);
    }

    end(finished) {
      this.running = false;
      this.gas = false; this.btns.gas.classList.remove('pressed');
      EngineAudio.stop();
      const p = this.phys;
      const res = {
        finished,
        finishTime: finished ? Math.round(p.finishTime * 1000) / 1000 : null,
        telemetry: finished ? this.rec.points : null,
        perfectShifts: p.perfectShifts,
        trapKmh: this.trap * 3.6,
        launch: p.launch,
        ghostTime: this.ghost.finishTime,
        rareEvents: (this.rareEvents || []).map((e) => e.type),
      };
      if (this.onEnd) this.onEnd(res);
    }

    // ================== РЕНДЕР ==================
    sx(m) { return this.playerX + (m - this.camM) * this.scale; }

    render() {
      const c = this.ctx, W = this.W, p = this.phys, s = this.scale;
      this.camM = p.d;
      const camPx = this.camM * s;
      c.save();
      c.beginPath(); c.rect(0, 0, W, this.sceneH); c.clip();
      if (p.onLimiter || p.spinning || p.nitroActive || (p.started && p.boostTimer > 0.6)) {
        const sh = p.nitroActive ? 3.5 : 2.4;
        c.translate((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh);
      }

      // небо (кэшированные градиенты — 0 аллокаций на кадр)
      const pal = this.pal || TIME_PAL.day;
      const gr = this.grad;
      const nowSec = performance.now() / 1000;
      c.fillStyle = gr.sky; c.fillRect(-5, -5, W + 10, this.roadTop + 5);

      if (this.tod === 'night') {
        for (const st of this.stars) {
          const a = 0.45 + 0.55 * Math.sin(nowSec * 2.2 + st.p);
          c.fillStyle = `rgba(255,255,240,${a})`;
          c.beginPath(); c.arc(st.x * W, st.y * this.roadTop, st.r, 0, TAU); c.fill();
        }
        c.fillStyle = gr.moon; c.beginPath(); c.arc(gr.mx, gr.my, 46, 0, TAU); c.fill();
        c.fillStyle = '#eef4ff'; c.beginPath(); c.arc(gr.mx, gr.my, 16, 0, TAU); c.fill();
      } else if (this.tod === 'sunset') {
        c.fillStyle = gr.sun; c.beginPath(); c.arc(gr.sx, gr.sy, 85, 0, TAU); c.fill();
        c.fillStyle = '#ffd59e'; c.beginPath(); c.arc(gr.sx, gr.sy, 28, 0, TAU); c.fill();
      } else {
        c.fillStyle = '#fff6c9'; c.beginPath(); c.arc(W * 0.83, this.roadTop * 0.24, 20, 0, TAU); c.fill();
      }
      this.drawClouds(c, camPx * 0.03 + performance.now() * 0.004, pal.cloud);
      this.drawRareSky(c, nowSec);
      const swH = this.bg.isSprMap ? 15 : 12;
      if (this.bg.isSprMap) {
        // 1) Дальний план опущен глубоко за полосу земли — никаких серых щелей между 1-м и 2-м слоями!
        const farY0 = this.roadTop - this.bg.far.h - 6;
        if (this.bg.far.emitters) drawSmokePlumes(c, this.bg.far, camPx * 0.16, farY0, W, this.tod, nowSec);
        drawLayer(c, this.bg.far, camPx * 0.16, farY0, W);

        // 2) Полоса земли/тротуара/обочины рисуется ДО среднего и ближнего планов
        c.fillStyle = gr.ground; c.fillRect(0, this.roadTop - swH, W, swH + 1);

        // 3) Средний план стоит на заднем краю полосы земли (roadTop - 11)
        const midY0 = this.roadTop - this.bg.mid.h - 11;
        if (this.bg.mid.emitters) drawSmokePlumes(c, this.bg.mid, camPx * 0.48, midY0, W, this.tod, nowSec);
        drawLayer(c, this.bg.mid, camPx * 0.48, midY0, W);

        // 4) Передний план стоит на переднем краю тротуара/обочины прямо за бордюром (roadTop - 6)
        if (this.bg.near) drawLayer(c, this.bg.near, camPx * 0.90, this.roadTop - this.bg.near.h - 6, W);
        this.drawRareRoadside(c, nowSec);
      } else {
        drawLayer(c, this.bg.far, camPx * 0.12, this.roadTop - this.bg.far.h - 6, W);
        drawLayer(c, this.bg.mid, camPx * 0.45, this.roadTop - this.bg.mid.h - 4, W);
        this.drawRareRoadside(c, nowSec);
        c.fillStyle = pal.sidewalk; c.fillRect(0, this.roadTop - swH, W, swH);
      }

      // бордюр
      const leftM = this.camM - this.playerX / s, rightM = this.camM + (W - this.playerX) / s;
      for (let m = Math.floor(leftM / 2) * 2; m < rightM + 2; m += 2) {
        c.fillStyle = (Math.round(m / 2) % 2 === 0) ? pal.line : '#23232c';
        c.fillRect(this.sx(m), this.roadTop - 4, 2 * s + 1, 5);
      }
      // дорога (кэшированный градиент)
      c.fillStyle = gr.road; c.fillRect(0, this.roadTop + 1, W, this.sceneH - this.roadTop);
      if (this.weather === 'snow') {
        c.fillStyle = 'rgba(235,244,255,0.45)';
        c.fillRect(0, this.roadTop - 12, W, 10);
        c.fillRect(0, this.roadTop + 1, W, 7);
        c.fillRect(0, this.sceneH - 8, W, 8);
      } else if (this.weather === 'rain') {
        c.fillStyle = 'rgba(130,170,220,0.09)';
        c.fillRect(0, this.roadTop + 1, W, this.sceneH - this.roadTop);
      }
      c.fillStyle = 'rgba(0,0,0,0.14)';
      for (let m = Math.floor(leftM / 7) * 7; m < rightM + 7; m += 7) {
        const k = Math.abs(Math.sin(m * 12.9898) * 43758.5453) % 1;
        c.fillRect(this.sx(m + k * 3), this.roadTop + 8 + k * (this.sceneH - this.roadTop - 20), 1.2 * s, 3);
      }
      c.fillStyle = pal.line;
      c.fillRect(0, this.roadTop + 4, W, 2); c.fillRect(0, this.sceneH - 5, W, 2);
      for (let m = Math.floor(leftM / 6) * 6; m < rightM + 6; m += 6) c.fillRect(this.sx(m), this.divY - 2, 3 * s, 4);

      // чёрные следы пробуксовки на асфальте
      if (this.skids.length) {
        c.strokeStyle = 'rgba(12,12,16,0.58)'; c.lineWidth = Math.max(3, s * 0.14);
        c.beginPath();
        for (const sk of this.skids) {
          const x1 = this.sx(sk.x1), x2 = this.sx(sk.x2);
          if (x2 < -20 || x1 > W + 20) continue;
          c.moveTo(x1, sk.y); c.lineTo(x2, sk.y);
        }
        c.stroke();
      }

      // старт / финиш / таблички
      this.drawStartFinish(c, 0, false);
      this.drawStartFinish(c, this.track, true);
      for (let m = 100; m < this.track; m += 100) {
        const x = this.sx(m);
        if (x < -50 || x > W + 50) continue;
        c.fillStyle = '#555'; c.fillRect(x - 1.5, this.roadTop - 46, 3, 36);
        c.fillStyle = '#fff'; rr(c, x - 20, this.roadTop - 62, 40, 20, 4); c.fill();
        c.strokeStyle = '#222'; c.lineWidth = 2; c.stroke();
        c.fillStyle = '#111'; c.font = '900 12px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText(`${m} м`, x, this.roadTop - 52);
      }

      // линии скорости
      if (p.v > 22) {
        c.strokeStyle = `rgba(255,255,255,${Math.min(0.35, (p.v - 22) / 60)})`; c.lineWidth = 1.5;
        for (let i = 0; i < 7; i++) {
          const y = this.roadTop + Math.random() * (this.sceneH - this.roadTop), x = Math.random() * W, l = 30 + p.v * 1.5;
          c.beginPath(); c.moveTo(x, y); c.lineTo(x + l, y); c.stroke();
        }
      }

      // призрак соперника (дальний ряд)
      this.drawRareTraffic(c, nowSec, pal.lights);
      const os = this.oppSpec, gs = s * 0.88;
      const gx = this.sx(this.ghostD) - os.length * gs;
      const oppSpd = this.isLive ? this.liveState.v : this.ghost.speedAt(p.t);
      CarArt.draw(c, this.oppCar.code, gx, this.farY, gs, {
        alpha: this.isLive ? 1.0 : 0.72, rot: this.ghostD / os.wheelR, pitch: this.phase === 'race' && p.t < 1.5 ? 0.02 : 0,
        blur: Math.min(1, oppSpd / 25),
        tuning: this.oppCar.tuning, lights: pal.lights, time: nowSec,
        sirenFast: this.isLive && this.liveState.sguTimer > 0,
      });
      if (gx + os.length * gs > 0 && gx < W) {
        const tx = gx + os.length * gs / 2, ty = this.farY - CarArt.height(this.oppCar.code) * gs - 12;
        if (this.oppPlate) this.drawMiniPlate(c, this.oppPlate, tx, ty - 2);
        const ny = this.oppPlate ? ty - 22 : ty;
        c.font = '700 11px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
        const lbl = this.isLive ? `🟢 ${this.oppName}` : this.oppName;
        const tw = c.measureText(lbl).width + 12;
        c.fillStyle = this.isLive ? 'rgba(34,197,94,0.88)' : 'rgba(61,155,255,0.85)'; rr(c, tx - tw / 2, ny - 9, tw, 18, 9); c.fill();
        c.fillStyle = '#fff'; c.fillText(lbl, tx, ny);
      } else if (this.ghostD > this.camM) {
        const diff = this.ghostD - this.camM;
        c.fillStyle = COL.ghost; c.font = '800 12px Arial'; c.textAlign = 'right'; c.textBaseline = 'middle';
        c.fillText(`${this.oppName} +${diff.toFixed(0)} м ▶`, W - 8, this.farY - 30);
      }

      // частицы (цветной дым шин из косметики за 💎!)
      const SMOKE_RGB = {
        stock: '225,225,228', red: '255,62,62', blue: '56,189,248',
        green: '46,224,122', purple: '172,96,255', pink: '255,95,180', gold: '255,210,55',
      };
      const smokeKey = (this.car && this.car.tuning && this.car.tuning.tire_smoke) || 'stock';
      for (const q of this.parts) {
        const x = this.sx(q.x), k = q.life / q.max;
        if (q.k === 's') {
          const al = q.a * (1 - k);
          if (smokeKey === 'rainbow') {
            const hue = ((nowSec * 180) + q.x * 26) % 360;
            c.fillStyle = `hsla(${hue},95%,62%,${al})`;
          } else {
            const rgb = SMOKE_RGB[smokeKey] || SMOKE_RGB.stock;
            c.fillStyle = `rgba(${rgb},${al})`;
          }
          c.beginPath(); c.arc(x, q.y, q.r, 0, TAU); c.fill();
        }
      }

      // машина игрока
      const ms = this.mySpec;
      CarArt.draw(c, this.car.code, this.playerX - ms.length * s, this.nearY, s, {
        rot: p.d / ms.wheelR, driveBurnRot: this.burnRot, driveFactor: this.car.drive_factor,
        pitch: this.pitch, blur: Math.min(1, p.v / 25 + (!p.started && this.gas && p.rpmX > 0.5 ? 0.7 : 0)),
        tuning: this.car.tuning, lights: pal.lights, time: nowSec, sirenFast: this.sguTimer > 0,
      });
      if (this.myPlate) {
        const mx = this.playerX - ms.length * s / 2;
        const my = this.nearY - CarArt.height(this.car.code) * s - 14;
        this.drawMiniPlate(c, this.myPlate, mx, my);
      }
      for (const q of this.parts) {
        if (q.k !== 'f') continue;
        const x = this.sx(q.x), k = 1 - q.life / q.max, L = (q.blue ? 36 : 26) * k + 6;
        const fg = c.createRadialGradient(x, q.y, 1, x, q.y, L);
        if (q.blue) {
          fg.addColorStop(0, 'rgba(220,250,255,0.98)'); fg.addColorStop(0.45, 'rgba(40,170,255,0.9)'); fg.addColorStop(1, 'rgba(20,60,255,0)');
        } else {
          fg.addColorStop(0, 'rgba(255,255,200,0.95)'); fg.addColorStop(0.4, 'rgba(255,150,30,0.85)'); fg.addColorStop(1, 'rgba(255,60,0,0)');
        }
        c.fillStyle = fg; c.beginPath();
        if (q.up) { c.moveTo(x - 5, q.y); c.lineTo(x, q.y - L * 1.6); c.lineTo(x + 5, q.y); }
        else { c.moveTo(x, q.y - 5); c.lineTo(x - L * 1.6, q.y); c.lineTo(x, q.y + 5); }
        c.fill();
      }

      // осадки: дождь / снег
      if (this.weather === 'rain' || this.weather === 'snow') {
        const dt = 0.016, wind = 0.35 + p.v * 0.03;
        if (this.weather === 'rain') {
          c.strokeStyle = 'rgba(185,215,255,0.55)'; c.lineWidth = 1.2;
          c.beginPath();
          for (const d of this.precip) {
            d.y = (d.y + dt * 2.2 * d.v) % 1;
            d.x = (d.x - dt * wind * d.v + 10) % 1;
            const px = d.x * W, py = d.y * this.sceneH;
            c.moveTo(px, py); c.lineTo(px - 6 - p.v * 0.25, py + 15);
          }
          c.stroke();
        } else {
          c.fillStyle = 'rgba(245,250,255,0.85)';
          for (const d of this.precip) {
            d.y = (d.y + dt * 0.45 * d.v) % 1;
            d.x = (d.x - dt * (0.08 + p.v * 0.015) * d.v + 10) % 1;
            const px = d.x * W + Math.sin(nowSec * 3 + d.sz * 5) * 4, py = d.y * this.sceneH;
            c.beginPath(); c.arc(px, py, d.sz, 0, TAU); c.fill();
          }
        }
      }
      c.restore();

      this.drawProgress(c);
      this.drawTree(c);
      this.drawMsgs(c);
      this.drawHUD(c);
    }

    drawMiniPlate(c, plateStr, cx, cy) {
      const parts = String(plateStr).trim().split(/\s+/);
      const main = parts[0] || plateStr, reg = parts[1] || '77';
      c.save();
      c.font = '900 10px "Arial Narrow", Arial, sans-serif';
      const mw = c.measureText(main).width + 10;
      const rw = Math.max(18, c.measureText(reg).width + 8);
      const w = mw + rw, h = 16, x = cx - w / 2, y = cy - h / 2;
      c.fillStyle = '#f8f9fa'; rr(c, x, y, w, h, 3); c.fill();
      c.strokeStyle = '#141418'; c.lineWidth = 1.4; c.stroke();
      c.beginPath(); c.moveTo(x + mw, y); c.lineTo(x + mw, y + h); c.stroke();
      c.fillStyle = '#111'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(main, x + mw / 2, y + h / 2 + 0.5);
      c.font = '900 8px Arial, sans-serif';
      c.fillText(reg, x + mw + rw / 2, y + 6);
      // мини-триколор РФ
      const fx = x + mw + rw / 2 - 4, fy = y + 10.5;
      c.fillStyle = '#fff'; c.fillRect(fx, fy, 8, 1.3);
      c.fillStyle = '#0039a6'; c.fillRect(fx, fy + 1.3, 8, 1.3);
      c.fillStyle = '#d52b1e'; c.fillRect(fx, fy + 2.6, 8, 1.3);
      c.restore();
    }

    drawClouds(c, off, color = 'rgba(255,255,255,0.9)') {
      const span = this.W + 240;
      c.fillStyle = color;
      for (const cl of this.clouds) {
        const x = ((cl.x - off) % span + span) % span - 120, y = this.roadTop * cl.y, k = cl.k;
        c.beginPath();
        c.arc(x, y, 16 * k, 0, TAU); c.arc(x + 18 * k, y - 8 * k, 20 * k, 0, TAU);
        c.arc(x + 40 * k, y, 15 * k, 0, TAU); c.fill();
      }
    }

    drawStartFinish(c, m, finish) {
      const x = this.sx(m), s = this.scale;
      if (x < -80 || x > this.W + 80) return;
      const top = this.roadTop + 6, bot = this.sceneH - 6;
      if (!finish) { c.fillStyle = '#ffffff'; c.fillRect(x - 0.25 * s, top, 0.5 * s, bot - top); return; }
      const cell = Math.max(6, 0.45 * s), rows = Math.ceil((bot - top) / cell);
      for (let i = 0; i < rows; i++) for (let j = 0; j < 2; j++) {
        c.fillStyle = (i + j) % 2 ? '#111' : '#fff';
        c.fillRect(x + j * cell - cell, top + i * cell, cell, Math.min(cell, bot - top - i * cell));
      }
      // ферма над финишем
      c.fillStyle = '#444'; c.fillRect(x - 3, this.roadTop - 96, 6, 96);
      c.fillStyle = '#c62828'; rr(c, x - 52, this.roadTop - 110, 104, 26, 5); c.fill();
      c.fillStyle = '#fff'; c.font = '900 14px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(this.distance >= 4000 ? 'ФИНИШ 4 КМ' : `ФИНИШ ${this.distance} м`, x, this.roadTop - 97);
    }

    drawProgress(c) {
      const W = this.W, p = this.phys, x0 = 26, x1 = W - 26, y = 22;
      c.fillStyle = 'rgba(0,0,0,0.5)'; rr(c, 8, 6, W - 16, 44, 12); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.25)'; rr(c, x0, y - 2, x1 - x0, 5, 2.5); c.fill();
      for (let i = 0; i < 4; i++) { c.fillStyle = i % 2 ? '#111' : '#fff'; c.fillRect(x1 - 2, y - 8 + i * 4, 4, 4); }
      const mark = (d, col, label) => {
        const fx = x0 + (x1 - x0) * Math.min(1, d / this.track);
        c.fillStyle = col; c.beginPath(); c.arc(fx, y, 7, 0, TAU); c.fill();
        c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke();
        c.fillStyle = '#fff'; c.font = '800 8px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(label, fx, y + 0.5);
      };
      mark(this.ghostD, COL.ghost, 'С');
      mark(p.d, COL.me, 'Я');
      c.font = '700 11px Arial'; c.textBaseline = 'middle';
      c.textAlign = 'left'; c.fillStyle = COL.me; c.fillText(`Ты: ${Math.min(this.track, p.d).toFixed(0)} м`, x0 - 6, y + 17);
      const wIcon = this.weather === 'rain' ? '🌧️ ' : this.weather === 'snow' ? '❄️ ' : '';
      c.textAlign = 'right'; c.fillStyle = COL.ghost; c.fillText(`${wIcon}${this.oppName}: ${Math.min(this.track, this.ghostD).toFixed(0)} м`, x1 + 6, y + 17);
    }

    drawTree(c) {
      const p = this.phys;
      if (!(this.phase === 'countdown' || p.t < 1.0)) return;
      const cx = this.W / 2, top = 64, cell = 30;
      c.fillStyle = '#16161c'; rr(c, cx - 22, top, 44, cell * 4 + 10, 10); c.fill();
      c.strokeStyle = '#555'; c.lineWidth = 2; c.stroke();
      for (let i = 0; i < 4; i++) {
        const y = top + 5 + cell * i + cell / 2;
        let col;
        if (i < 3) col = (this.phase === 'countdown' && this.light >= i) ? '#ffb400' : '#4a3a10';
        else col = this.light === 3 ? '#2ee07a' : '#103a20';
        if (col === '#ffb400' || col === '#2ee07a') {
          c.fillStyle = col === '#ffb400' ? 'rgba(255,180,0,0.28)' : 'rgba(46,224,122,0.28)';
          c.beginPath(); c.arc(cx, y, 18, 0, TAU); c.fill();
        }
        c.fillStyle = col; c.beginPath(); c.arc(cx, y, 11, 0, TAU); c.fill();
      }
      c.textAlign = 'center'; c.textBaseline = 'middle';
      if (this.phase === 'countdown') {
        const txt = this.light < 0 ? 'Приготовься' : String(3 - this.light);
        const tx = cx + (this.light < 0 ? 0 : 70), ty = this.light < 0 ? top + cell * 4 + 34 : top + 66;
        c.font = this.light < 0 ? '900 18px Arial' : '900 italic 54px Arial';
        c.lineWidth = 5; c.strokeStyle = '#000'; c.strokeText(txt, tx, ty);
        c.fillStyle = '#fff'; c.fillText(txt, tx, ty);
        c.font = '700 12px Arial'; c.fillStyle = '#20d5d2';
        c.strokeStyle = '#000'; c.lineWidth = 3;
        const hint = 'Держи обороты в бирюзовой зоне';
        c.strokeText(hint, cx, this.sceneH - 14); c.fillText(hint, cx, this.sceneH - 14);
      } else {
        c.font = '900 italic 54px Arial'; c.lineWidth = 5; c.strokeStyle = '#000';
        c.strokeText('GO!', cx + 80, top + 66); c.fillStyle = '#2ee07a'; c.fillText('GO!', cx + 80, top + 66);
      }
    }

    drawMsgs(c) {
      c.textAlign = 'center'; c.textBaseline = 'middle';
      this.msgs.forEach((m, i) => {
        const pop = 1 + 0.5 * Math.max(0, 1 - m.t * 7);
        const a = m.t < 0.85 ? 1 : Math.max(0, 1 - (m.t - 0.85) / 0.45);
        const y = this.sceneH * 0.47 - m.t * 22 + (i - this.msgs.length + 1) * 34;
        c.save(); c.globalAlpha = a;
        c.font = `900 italic ${Math.round(26 * m.size * pop)}px Arial`;
        c.lineWidth = 6; c.strokeStyle = '#000'; c.strokeText(m.text, this.W / 2, y);
        c.fillStyle = m.color; c.fillText(m.text, this.W / 2, y);
        c.restore();
      });
    }

    drawHUD(c) {
      const W = this.W, H = this.H, top = this.sceneH, p = this.phys;
      c.fillStyle = this.grad ? this.grad.hud : '#181822'; c.fillRect(0, top, W, H - top);
      c.fillStyle = COL.me; c.fillRect(0, top, W, 3);

      // shift-light
      const n = 10, lw = Math.min(20, (W * 0.46) / n), lx = W / 2 - (n * lw) / 2, ly = top + 16;
      const x = p.rpmX, inGreen = p.started && x >= p.greenLo && x <= p.greenHi && !p.shifting;
      const blink = Math.floor(performance.now() / 70) % 2 === 0;
      for (let i = 0; i < n; i++) {
        const thr = 0.5 + i * (p.greenLo - 0.5) / (n - 1);
        let col = i < 5 ? '#2ee07a' : i < 8 ? '#ffd54a' : '#ff3b3b';
        let on = x >= thr;
        if (inGreen) { col = '#3d9bff'; on = blink; }
        if (!p.started) on = on && x <= PHYS.LAUNCH_HI + 0.1;
        c.fillStyle = on ? col : '#2a2a36';
        c.beginPath(); c.arc(lx + lw * i + lw / 2, ly, lw * 0.36, 0, TAU); c.fill();
      }

      this.drawTacho(c);
      this.drawSpeedo(c);

      // время и дистанция
      const t = p.started ? (p.finished ? p.finishTime : p.t) : 0;
      c.textAlign = 'right'; c.textBaseline = 'alphabetic';
      c.fillStyle = p.finished ? '#2ee07a' : '#fff'; c.font = '800 26px Menlo, Consolas, monospace';
      c.fillText(t.toFixed(2), W - 12, top + 64);
      c.fillStyle = '#9a9ab0'; c.font = '700 11px Arial';
      c.fillText(`СЕК · ${Math.max(0, this.track - p.d).toFixed(0)} м`, W - 12, top + 82);
    }

    drawSpeedo(c) {
      if (!this.speedo || !this.dials) return;
      const { cx, cy, r } = this.speedo;
      const { speedoCv, sSz, sMax } = this.dials;
      const a0 = Math.PI * 0.75, sweep = Math.PI * 1.5;
      const a = a0 + sweep * Math.min(1.04, Math.max(0, (this.speedNeedle || 0) / sMax));

      // Готовый запечённый циферблат (0 fillText шкалы и 0 градиентов на кадр!)
      c.drawImage(speedoCv, cx - sSz * 0.5, cy - sSz * 0.5, sSz, sSz);

      // цифровое дублирование скорости внизу шкалы
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillStyle = '#ffffff';
      c.font = `900 ${Math.max(11, Math.round(r * 0.34))}px Arial`;
      c.fillText(String(Math.round(this.speedNeedle || 0)), cx, cy + r * 0.56);

      // стрелка спидометра (без тормозного shadowBlur — мягкий ореол полупрозрачным штрихом!)
      const cos = Math.cos(a), sin = Math.sin(a);
      const x1 = cx - cos * r * 0.12, y1 = cy - sin * r * 0.12;
      const x2 = cx + cos * r * 0.78, y2 = cy + sin * r * 0.78;
      const nw = Math.max(2, r * 0.055);
      c.lineCap = 'round';
      c.strokeStyle = 'rgba(32,213,210,0.30)'; c.lineWidth = nw * 2.5;
      c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
      c.strokeStyle = '#20d5d2'; c.lineWidth = nw;
      c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
      c.fillStyle = '#2b2b33'; c.beginPath(); c.arc(cx, cy, r * 0.11, 0, TAU); c.fill();
      c.strokeStyle = '#888'; c.lineWidth = 1.5; c.stroke();
    }

    drawTacho(c) {
      if (!this.tacho || !this.dials) return;
      const { cx, cy, r } = this.tacho, p = this.phys;
      const { tachoLaunchCv, tachoRaceCv, tSz, tScaleMax } = this.dials;
      const a0 = Math.PI * 0.75, sweep = Math.PI * 1.5;
      const a = a0 + sweep * Math.min(1.03, Math.max(0, this.needle / tScaleMax));

      // Готовый запечённый циферблат тахометра
      c.drawImage(p.started ? tachoRaceCv : tachoLaunchCv, cx - tSz * 0.5, cy - tSz * 0.5, tSz, tSz);

      c.textAlign = 'center'; c.textBaseline = 'middle';
      const msgY = cy + r * 0.22;
      if (p.nitroActive) { c.fillStyle = '#33b5ff'; c.font = `900 ${Math.round(r * 0.14)}px Arial`; c.fillText('NITRO 🔥', cx, msgY); }
      else if (p.onLimiter) { c.fillStyle = '#ff3b3b'; c.font = `900 ${Math.round(r * 0.13)}px Arial`; c.fillText('ОТСЕЧКА', cx, msgY); }
      else if (p.started && p.boostTimer > 0) { c.fillStyle = '#20d5d2'; c.font = `900 ${Math.round(r * 0.13)}px Arial`; c.fillText('BOOST', cx, msgY); }

      // передача
      const gtxt = p.started ? (p.shifting ? '·' : String(p.gear)) : 'N';
      const inGreen = p.started && p.rpmX >= p.greenLo && p.rpmX <= p.greenHi;
      c.fillStyle = inGreen ? '#2ee07a' : '#ffffff';
      c.font = `900 ${Math.round(r * 0.4)}px Arial`;
      c.fillText(gtxt, cx, cy + r * 0.55);

      // стрелка (без shadowBlur — мягкий ореол полупрозрачным штрихом!)
      const cos = Math.cos(a), sin = Math.sin(a);
      const x1 = cx - cos * r * 0.12, y1 = cy - sin * r * 0.12;
      const x2 = cx + cos * r * 0.8, y2 = cy + sin * r * 0.8;
      const nw = Math.max(2.5, r * 0.045);
      c.lineCap = 'round';
      c.strokeStyle = 'rgba(255,59,48,0.30)'; c.lineWidth = nw * 2.5;
      c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
      c.strokeStyle = '#ff3b30'; c.lineWidth = nw;
      c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
      c.fillStyle = '#2b2b33'; c.beginPath(); c.arc(cx, cy, r * 0.09, 0, TAU); c.fill();
      c.strokeStyle = '#888'; c.lineWidth = 2; c.stroke();
    }

    // ---------- Редкие случайные события (шанс каждого < 1%) ----------
    rollRareEvents() {
      const evs = [];
      const maxM = this.distance >= 4000 ? 3700 : (this.distance >= 800 ? 680 : 325);
      // 1) Золотой самолёт в небе (0.5%)
      if (Math.random() < 0.005) {
        const dir = Math.random() < 0.5 ? 1 : -1;
        evs.push({
          type: 'golden_plane',
          x: dir > 0 ? -0.12 : 1.12,
          y: 0.14 + Math.random() * 0.16,
          vx: dir * (0.045 + Math.random() * 0.025),
          dir, announced: false,
        });
      }
      // 2) Обгон попутной машины (0.7%, везде кроме аэродрома!)
      if (this.env !== 'airport' && Math.random() < 0.007) {
        const civCars = ['vaz2104', 'vaz2107', 'volga24', 'granta', 'vaz2115', 'niva', 'gazelle'];
        const civCols = ['#e8ecf2', '#c82828', '#1d5fd0', '#7f8c8d', '#2ecc71', '#d4a017'];
        evs.push({
          type: 'traffic_car',
          code: civCars[Math.floor(Math.random() * civCars.length)],
          color: civCols[Math.floor(Math.random() * civCols.length)],
          d: 65 + Math.random() * (this.distance >= 4000 ? 650 : (this.distance >= 800 ? 150 : 75)),
          v: 11 + Math.random() * 6,
          announced: false,
        });
      }
      // 3) Полицейские ДПС в одной точке на краю дороги (0.6%)
      if (Math.random() < 0.006) {
        evs.push({
          type: 'roadside_police',
          m: 95 + Math.random() * (maxM - 95),
          announced: false,
        });
      }
      // 4) Пожарная машина в одной точке на краю дороги (0.6%)
      if (Math.random() < 0.006) {
        evs.push({
          type: 'roadside_fire',
          m: 110 + Math.random() * (maxM - 110),
          announced: false,
        });
      }
      return evs;
    }

    drawRareSky(c, nowSec) {
      if (!this.rareEvents) return;
      for (const ev of this.rareEvents) {
        if (ev.type !== 'golden_plane') continue;
        const px = ev.x * this.W, py = ev.y * this.roadTop;
        if (px < -140 || px > this.W + 140) continue;
        c.save();
        // золотистый инверсионный след
        const tailX = px - ev.dir * 120;
        const tg = c.createLinearGradient(px, py, tailX, py);
        tg.addColorStop(0, 'rgba(255, 226, 110, 0.72)');
        tg.addColorStop(0.5, 'rgba(255, 240, 185, 0.32)');
        tg.addColorStop(1, 'rgba(255, 240, 185, 0)');
        c.strokeStyle = tg; c.lineWidth = 3.2;
        c.beginPath(); c.moveTo(px - ev.dir * 18, py + 1); c.lineTo(tailX, py + 1); c.stroke();
        // золотой авиалайнер
        c.translate(px, py);
        if (ev.dir < 0) c.scale(-1, 1);
        const shimmer = 0.7 + 0.3 * Math.sin(nowSec * 9);
        c.fillStyle = `rgba(255,213,74,${0.26 * shimmer})`;
        c.beginPath(); c.ellipse(0, 0, 32, 12, 0, 0, TAU); c.fill();
        const gg = c.createLinearGradient(0, -6, 0, 6);
        gg.addColorStop(0, '#fff4b8'); gg.addColorStop(0.45, '#f5b800'); gg.addColorStop(1, '#9c6a00');
        c.fillStyle = gg;
        // фюзеляж
        c.beginPath();
        c.moveTo(-22, -2); c.lineTo(18, -3); c.quadraticCurveTo(28, 0, 18, 3); c.lineTo(-22, 2); c.closePath();
        c.fill();
        // крыло и хвост
        c.beginPath(); c.moveTo(-4, 0); c.lineTo(-14, 9); c.lineTo(-7, 9); c.lineTo(4, 1); c.closePath(); c.fill();
        c.beginPath(); c.moveTo(-17, -2); c.lineTo(-24, -10); c.lineTo(-19, -10); c.lineTo(-11, -2); c.closePath(); c.fill();
        // блеск
        c.fillStyle = `rgba(255,255,240,${shimmer})`;
        c.beginPath(); c.arc(10, -1, 2.2, 0, TAU); c.fill();
        c.restore();
      }
    }

    drawRareRoadside(c, nowSec) {
      if (!this.rareEvents) return;
      const yBase = this.roadTop - 2, s = this.scale * 0.72;
      for (const ev of this.rareEvents) {
        if (ev.type !== 'roadside_police' && ev.type !== 'roadside_fire') continue;
        const x = this.sx(ev.m);
        if (x < -160 || x > this.W + 160) continue;
        c.save();
        const flash = Math.floor(nowSec * 10) % 2 === 0;
        if (ev.type === 'roadside_police') {
          // патрульная машина ДПС на обочине
          const w = 4.3 * s, h = 1.42 * s;
          c.fillStyle = '#f2f5fa'; rr(c, x - w / 2, yBase - h * 0.62, w, h * 0.48, 4); c.fill();
          c.beginPath();
          c.moveTo(x - w * 0.34, yBase - h * 0.62); c.lineTo(x - w * 0.18, yBase - h);
          c.lineTo(x + w * 0.22, yBase - h); c.lineTo(x + w * 0.36, yBase - h * 0.62); c.closePath(); c.fill();
          // синяя полоса ДПС + окна
          c.fillStyle = '#1565c0'; c.fillRect(x - w / 2, yBase - h * 0.42, w, h * 0.14);
          c.fillStyle = '#263850'; c.fillRect(x - w * 0.2, yBase - h * 0.92, w * 0.42, h * 0.26);
          // колёса
          c.fillStyle = '#15151a';
          c.beginPath(); c.arc(x - w * 0.28, yBase - h * 0.14, h * 0.18, 0, TAU);
          c.arc(x + w * 0.28, yBase - h * 0.14, h * 0.18, 0, TAU); c.fill();
          // мигалка на крыше
          const bCol = flash ? '#2979ff' : '#ff2a3a';
          c.fillStyle = bCol; c.fillRect(x - 6, yBase - h - 5, 12, 5);
          c.fillStyle = flash ? 'rgba(41,121,255,0.42)' : 'rgba(255,42,58,0.42)';
          c.beginPath(); c.arc(x, yBase - h - 3, 18, 0, TAU); c.fill();
          // инспектор ДПС с полосатым жезлом
          const ix = x + w * 0.64;
          c.fillStyle = '#1b3154'; c.fillRect(ix - 3, yBase - 24, 6, 16); // форма
          c.fillStyle = '#ccff00'; c.fillRect(ix - 3.5, yBase - 22, 7, 7); // жилет
          c.fillStyle = '#f2c49b'; c.beginPath(); c.arc(ix, yBase - 27, 3.2, 0, TAU); c.fill();
          c.fillStyle = '#1b3154'; c.fillRect(ix - 4, yBase - 31, 8, 3); // фуражка
          // жезл
          c.strokeStyle = flash ? '#fff' : '#111'; c.lineWidth = 2.2;
          c.beginPath(); c.moveTo(ix + 3, yBase - 20); c.lineTo(ix + 11, yBase - 27); c.stroke();
          // конус
          c.fillStyle = '#ff6d00';
          c.beginPath(); c.moveTo(x - w * 0.65, yBase); c.lineTo(x - w * 0.60, yBase - 11); c.lineTo(x - w * 0.55, yBase); c.closePath(); c.fill();
        } else {
          // пожарная автоцистерна АЦ на обочине
          const w = 6.2 * s, h = 2.25 * s;
          c.fillStyle = '#d32f2f'; rr(c, x - w / 2, yBase - h * 0.88, w, h * 0.72, 4); c.fill();
          // белая полоса + надпись 01
          c.fillStyle = '#f8f9fa'; c.fillRect(x - w / 2, yBase - h * 0.52, w, h * 0.14);
          // кабина спереди
          c.fillStyle = '#263850'; c.fillRect(x + w * 0.25, yBase - h * 0.80, w * 0.20, h * 0.26);
          // металлическая лестница на крыше
          c.strokeStyle = '#cfd8dc'; c.lineWidth = 2;
          c.beginPath(); c.moveTo(x - w * 0.44, yBase - h * 0.92); c.lineTo(x + w * 0.24, yBase - h * 0.92); c.stroke();
          // отсеки-жалюзи
          c.fillStyle = '#b0bec5'; c.fillRect(x - w * 0.34, yBase - h * 0.44, w * 0.46, h * 0.22);
          // колёса
          c.fillStyle = '#15151a';
          c.beginPath(); c.arc(x - w * 0.30, yBase - h * 0.16, h * 0.18, 0, TAU);
          c.arc(x + w * 0.30, yBase - h * 0.16, h * 0.18, 0, TAU); c.fill();
          // синий маяк
          const fCol = flash ? '#29b6f6' : '#0277bd';
          c.fillStyle = fCol; c.fillRect(x + w * 0.30, yBase - h * 0.95, 10, 6);
          if (flash) {
            c.fillStyle = 'rgba(41,182,246,0.45)';
            c.beginPath(); c.arc(x + w * 0.33, yBase - h * 0.92, 20, 0, TAU); c.fill();
          }
          // конус
          c.fillStyle = '#ff6d00';
          c.beginPath(); c.moveTo(x - w * 0.62, yBase); c.lineTo(x - w * 0.58, yBase - 12); c.lineTo(x - w * 0.54, yBase); c.closePath(); c.fill();
        }
        c.restore();
      }
    }

    drawRareTraffic(c, nowSec, lights) {
      if (!this.rareEvents) return;
      for (const ev of this.rareEvents) {
        if (ev.type !== 'traffic_car') continue;
        const ts = this.scale * 0.80;
        const sp = CarArt.spec(ev.code);
        const tx = this.sx(ev.d) - sp.length * ts;
        if (tx + sp.length * ts < -40 || tx > this.W + 40) continue;
        CarArt.draw(c, ev.code, tx, this.roadTop + (this.farY - this.roadTop) * 0.45, ts, {
          rot: ev.d / sp.wheelR,
          blur: 0.35,
          tuning: { color: ev.color },
          lights, time: nowSec,
        });
      }
    }
  }

  Scene.preload = preloadEnvProps;
  return Scene;
})();
