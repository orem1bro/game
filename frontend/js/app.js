/* Главный контроллер: экраны гаража, подбора соперника, заезда и результатов. */
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ENVS = [
    { id: 'city', label: '🏢 Район' },
    { id: 'industrial', label: '🏭 Промзона' },
    { id: 'highway', label: '🌲 Трасса' },
    { id: 'bridge', label: '🌉 Мост' },
    { id: 'airport', label: '✈️ Аэродром' },
    { id: 'village', label: '🏡 Деревня' },
    { id: 'moscow', label: '🏙️ Сити' },
  ];
  const TODS = [
    { id: 'day', label: '☀️ День', icon: '☀️', lights: 0 },
    { id: 'sunset', label: '🌇 Закат', icon: '🌇', lights: 0.65 },
    { id: 'night', label: '🌙 Ночь', icon: '🌙', lights: 1.0 },
  ];
  const TOD_LABELS = { day: '☀️ День', sunset: '🌇 Закат', night: '🌙 Ночь' };
  const TOD_LIGHTS = { day: 0, sunset: 0.65, night: 1.0 };
  const ENV_LABELS = {
    city: '🏢 Район', industrial: '🏭 Промзона', highway: '🌲 Трасса',
    bridge: '🌉 Мост', airport: '✈️ Аэродром', village: '🏡 Деревня', moscow: '🏙️ Сити',
  };
  const WEATHER_LABELS = { clear: '☀️ Ясно', rain: '🌧️ Дождь (−8% зацеп)', snow: '❄️ Снег (−15% зацеп)' };
  const RARITY_RU = { common: 'Обычный', rare: 'Редкий', epic: 'Эпический', legendary: '🔥 ЛЕГЕНДАРНЫЙ' };
  const ACTIVE_ENVS = new Set(['city', 'industrial', 'highway']);
  const savedEnv = localStorage.getItem('drag_env') || 'city';
  const state = {
    user: null, cars: [], idx: 0, match: null, busy: false, lastGhostId: null,
    lastMatchId: null, lastLossTrophies: 0, lastTrophySaved: false,
    catalog: null, tuneSub: 'stages', screen: 'garage', raceStarted: false,
    freeRace: localStorage.getItem('drag_free') === '1',
    env: ACTIVE_ENVS.has(savedEnv) ? savedEnv : 'city',
    distance: [402, 800, 4000].includes(Number(localStorage.getItem('drag_dist'))) ? Number(localStorage.getItem('drag_dist')) : 402,
    previewColor: null, previewHlPitch: null, previewHlSpread: null, previewLbPitch: null, previewLbSpread: null,
    previewRims: null, previewRimSize: null,
  };
  let race = null;
  let chase = null;
  let chaseSession = null;
  let offroad = null;
  let offroadSession = null;
  let offroadSavePromise = null;
  let offroadBiome = localStorage.getItem('drag_off_biome') || 'forest';
  let energyAnchorMs = Date.now();
  let rubX2AnchorMs = Date.now();
  let adsgramCtrl = null;
  let adsgramCtrlBlock = null;
  let previewRaf = null;

  function getLiveRubX2Sec() {
    const u = state.user;
    const base = (u && u.rub_x2_sec) || 0;
    if (base <= 0) return 0;
    const elapsed = Math.floor((Date.now() - rubX2AnchorMs) / 1000);
    return Math.max(0, base - elapsed);
  }

  function getLiveEnergy() {
    const u = state.user;
    if (!u) return { cur: 100, max: 100, nextSec: 0 };
    const maxE = u.max_energy || 100;
    const regen = u.energy_regen_sec || 90;
    const base = u.energy != null ? u.energy : maxE;
    if (base >= maxE) return { cur: maxE, max: maxE, nextSec: 0 };
    const baseNext = u.energy_next_sec || regen;
    const elapsed = Math.max(0, Math.floor((Date.now() - energyAnchorMs) / 1000));
    if (elapsed < baseNext) {
      return { cur: base, max: maxE, nextSec: baseNext - elapsed };
    }
    const afterFirst = elapsed - baseNext;
    const extra = 1 + Math.floor(afterFirst / regen);
    const cur = Math.min(maxE, base + extra);
    if (cur >= maxE) return { cur: maxE, max: maxE, nextSec: 0 };
    return { cur, max: maxE, nextSec: regen - (afterFirst % regen) };
  }

  function fmtSec(s) {
    const m = Math.floor(s / 60), sec = s % 60;
    return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  function renderPlateEl(plateStr, small = false) {
    if (!plateStr) return null;
    const parts = String(plateStr).trim().split(/\s+/);
    const main = parts[0] || plateStr, reg = parts[1] || '77';
    const el = document.createElement('span');
    el.className = 'rf-plate' + (small ? ' sm' : '');
    const m = document.createElement('span'); m.className = 'p-main'; m.textContent = main;
    const r = document.createElement('span'); r.className = 'p-reg';
    const b = document.createElement('b'); b.textContent = reg;
    const rus = document.createElement('span'); rus.className = 'p-rus';
    const flag = document.createElement('i'); flag.className = 'p-flag';
    rus.append('RUS', flag);
    r.append(b, rus);
    el.append(m, r);
    return el;
  }

  // ---------- утилиты ----------
  function toast(msg, ms = 2400) {
    const t = $('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
  }
  const NAV_SCREENS = new Set(['garage', 'tuning', 'plates', 'top', 'profile']);
  function show(name) {
    if (name !== 'tuning') state.previewColor = null;
    state.screen = name;
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
    const nav = $('bottom-nav');
    if (nav) {
      nav.classList.toggle('hidden', !NAV_SCREENS.has(name));
      nav.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    }
    if (name === 'garage') { drawGarage(); ensurePreviewLoop(); syncGarage(); }
    else if (name === 'tuning') { renderTuning(); ensurePreviewLoop(); syncGarage(); }
    else if (name === 'showroom') { renderShowroom(); ensurePreviewLoop(); }
    else {
      stopPreviewLoop();
      if (name === 'plates') { renderPlatesScreen(); syncGarage(); }
      else if (name === 'top') loadTop();
      else if (name === 'profile') loadProfile();
    }
  }
  const money = (n) => Number(n || 0).toLocaleString('ru-RU');
  function setAvatar(el, photo, name) {
    if (photo) { el.style.backgroundImage = `url("${String(photo).replace(/"/g, '%22')}")`; el.textContent = ''; }
    else { el.style.backgroundImage = ''; el.textContent = (name || '?').trim().charAt(0).toUpperCase(); }
  }
  function fitCanvas(cv) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2), r = cv.getBoundingClientRect();
    cv.width = Math.max(1, Math.round(r.width * dpr)); cv.height = Math.max(1, Math.round(r.height * dpr));
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }
  /** Машина по центру канваса */
  function drawCarCentered(ctx, code, w, h, padX = 0.86, padY = 0.62, groundK = 0.84, opts = {}, proportional = false) {
    const sp = CarArt.spec(code), ht = CarArt.height(code);
    let s;
    if (proportional) {
      // Единый реальный масштаб (px/м) по базе 6.4×2.85 м: велик маленький, легковушка средняя,
      // буханка высокая, а ПАЗик/ГАЗель/КАМАЗ выглядят реально огромными (с защитой от обрезки гигантов).
      const refS = Math.min((w * 0.86) / 6.4, (h * 0.76) / 2.85);
      const fitS = Math.min((w * 0.90) / sp.length, (h * 0.80) / ht);
      s = Math.min(refS, fitS);
    } else {
      s = Math.min(w * padX / sp.length, h * padY / ht);
    }
    CarArt.draw(ctx, code, (w - sp.length * s) / 2, h * groundK, s, opts);
  }
  const ownedCars = () => {
    const o = state.cars.filter((c) => c.owned);
    return o.length ? o : state.cars;
  };
  const curCar = () => {
    const o = ownedCars();
    return o[state.idx] || o[0] || state.cars[0];
  };
  const selectedCar = () => state.cars.find((c) => c.id === state.user.selected_car_id);

  function syncSetupUI() {
    if (typeof RaceScene !== 'undefined' && RaceScene.preload) RaceScene.preload(state.env);
    document.querySelectorAll('#setup-mode .setup-opt').forEach((b) =>
      b.classList.toggle('active', (b.dataset.free === '1') === Boolean(state.freeRace)));
    document.querySelectorAll('#setup-dist .setup-opt').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.dist) === state.distance));
    document.querySelectorAll('#setup-env .setup-opt').forEach((b) =>
      b.classList.toggle('active', b.dataset.env === state.env));
    const lb = $('setup-league-banner');
    if (lb && state.user) {
      const lg = state.user.league || { id: 1, name: 'Район', icon: '🏘️', floor: 0 };
      const fl = lg.floor || state.user.rating_floor || 0;
      const flTxt = fl > 0 ? ` · 🛡️ Порог ${money(fl)} 🏆` : '';
      lb.textContent = state.freeRace
        ? `🆓 Свободный заезд · подбор под твою тачку · кубки не меняются`
        : `${lg.icon} Лига ${lg.id} · ${lg.name} (${money(state.user.rating)} 🏆)${flTxt}`;
    }
    const sum = $('drag-quick-summary');
    if (sum) {
      const mTxt = state.freeRace ? '🆓 Свободный' : '🏆 Рейтинг';
      const dTxt = state.distance === 4000 ? '4 км' : `${state.distance} м`;
      const eTxt = ENV_LABELS[state.env] || state.env;
      sum.textContent = `${mTxt} · ${dTxt} · ${eTxt}`;
    }
  }

  function openCoinsModal() {
    if ($('modal-crystals')) $('modal-crystals').textContent = `${money(state.user && state.user.crystals)} 💎`;
    refreshAdsUI();
    $('coins-modal').classList.remove('hidden');
    TG.haptic('select');
  }
  function closeCoinsModal() { $('coins-modal').classList.add('hidden'); }
  async function buyCoinsPack(crystals) {
    if (state.busy) return;
    state.busy = true;
    try {
      const r = await API.buyCoins(crystals);
      state.user = r.user;
      renderUser();
      if ($('tune-balance')) $('tune-balance').textContent = money(r.user.balance);
      if ($('modal-crystals')) $('modal-crystals').textContent = `${money(r.user.crystals)} 💎`;
      TG.haptic('notify', 'success');
      toast(`💰 +${money(r.rub_added)} ₽ за ${r.crystals_spent} 💎!`);
    } catch (e) {
      TG.haptic('notify', 'error');
      toast(e.message);
    } finally { state.busy = false; }
  }

  // ---------- гараж и авто-синхронизация ----------
  let syncInFlight = false;
  let lastSyncSig = '';

  function applyGarage(g, fromSync = false) {
    const sig = JSON.stringify([
      g.user && g.user.balance, g.user && g.user.crystals, g.user && g.user.rating,
      g.user && g.user.energy, g.user && g.user.best_offroad_m, g.user && g.user.xp_boost_x2,
      g.user && g.user.rub_x2_sec, g.user && g.user.ads && g.user.ads.counts,
      g.user && g.user.wheel_ready, g.user && g.user.plate_sell_price,
      g.user && g.user.level, g.user && g.user.selected_car_id, g.user && g.user.plate,
      g.user && g.user.owned_plates, g.user && g.user.max_plates, g.user && g.user.bosses_count,
      g.user && g.user.quests_ready, g.user && g.user.achievements_ready,
      (g.cars || []).map((c) => [c.id, c.owned, c.power, c.tuning]),
    ]);
    if (fromSync && sig === lastSyncSig) return;
    lastSyncSig = sig;
    state.user = g.user;
    energyAnchorMs = Date.now();
    rubX2AnchorMs = Date.now();
    state.cars = g.cars;
    if (g.tuning_catalog) state.catalog = g.tuning_catalog;
    const owned = ownedCars();
    const sel = owned.findIndex((c) => c.id === state.user.selected_car_id);
    if (state.idx >= owned.length || state.idx < 0) state.idx = Math.max(0, sel);
    if (!applyGarage.inited && sel >= 0) { state.idx = sel; applyGarage.inited = true; }
    renderUser();
    if ($('tune-balance')) $('tune-balance').textContent = money(state.user && state.user.balance);
    if ($('modal-crystals')) $('modal-crystals').textContent = `${money(state.user && state.user.crystals)} 💎`;
    renderCar();
    if (state.screen === 'showroom') renderShowroom();
    const editingInput = document.activeElement && document.activeElement.tagName === 'INPUT';
    if (state.screen === 'tuning' && !(fromSync && editingInput)) renderTuning();
    if (state.screen === 'plates' && !slotTimer) renderPlatesScreen();
    if (fromSync && state.screen === 'profile') loadProfile();
  }

  async function syncGarage() {
    if (syncInFlight || state.busy || document.hidden || !NAV_SCREENS.has(state.screen)) return;
    syncInFlight = true;
    try {
      const g = await API.garage();
      applyGarage(g, true);
    } catch (_) {}
    finally { syncInFlight = false; }
  }

  function renderUser() {
    const u = state.user; if (!u) return;
    const tgu = TG.user;
    $('player-name').textContent = u.first_name || u.username || 'Гонщик';
    $('player-rating').textContent = u.rating;
    if ($('player-level')) {
      const hasX2 = Boolean(u.xp_boost_x2);
      $('player-level').textContent = hasX2 ? `Ур. ${u.level || 1} ⚡×2` : `Ур. ${u.level || 1}`;
      $('player-level').classList.toggle('x2-on', hasX2);
    }
    $('player-balance').textContent = money(u.balance);
    if ($('player-crystals')) $('player-crystals').textContent = money(u.crystals || 0);
    if ($('pl-crystals')) $('pl-crystals').textContent = money(u.crystals || 0);
    const liveE = getLiveEnergy();
    if ($('player-energy')) $('player-energy').textContent = liveE.cur;
    const sp = $('player-streak');
    if (sp) {
      const ws = u.win_streak || 0;
      sp.textContent = `🔥 ${ws}`;
      sp.classList.toggle('hidden', ws < 2);
    }
    const qb = $('q-badge');
    const qReady = (u.quests_ready || 0), aReady = (u.achievements_ready || 0);
    if (qb) qb.classList.toggle('hidden', (qReady + aReady) <= 0);
    if ($('w-badge')) $('w-badge').classList.toggle('hidden', !u.wheel_ready);
    if ($('q-tab-daily-dot')) $('q-tab-daily-dot').classList.toggle('hidden', qReady <= 0);
    if ($('q-tab-ach-dot')) $('q-tab-ach-dot').classList.toggle('hidden', aReady <= 0);
    const bp = $('boss-prog');
    if (bp) bp.textContent = `${u.bosses_count || 0}/${u.bosses_total || 10}`;
    setAvatar($('player-avatar'), u.photo_url || (tgu && tgu.photo_url), u.first_name);
    refreshAdsUI();
  }

  function renderCar() {
    const owned = ownedCars();
    if ($('prev-car')) $('prev-car').classList.toggle('hidden', owned.length <= 1);
    if ($('next-car')) $('next-car').classList.toggle('hidden', owned.length <= 1);
    const car = curCar(); if (!car) return;
    $('car-name').textContent = car.name;
    const badge = $('car-class');
    if (car.admin_only) {
      badge.textContent = `👑 ${car.car_class === 'M' ? 'РОФЛ' : 'АДМИН ' + car.car_class}`;
      badge.className = 'badge ' + car.car_class;
    } else if ((car.price_crystals || 0) > 0) {
      badge.textContent = `💎 КРИСТАЛЛ ${car.car_class}`;
      badge.className = 'badge cryst';
    } else {
      badge.textContent = `Класс ${car.car_class}`;
      badge.className = 'badge ' + car.car_class;
    }
    $('car-desc').textContent = (car.engine_swapped && car.engine_car_name)
      ? `🔁 Свап мотора от ${car.engine_car_name} · ${car.description}` : car.description;
    const set = (k, pct, val) => { $('st-' + k).style.width = Math.min(100, pct) + '%'; $('sv-' + k).textContent = val; };
    set('power', Math.sqrt(car.power / 1000) * 100, `${car.power} л.с.`);
    set('weight', Math.sqrt(car.weight / 10000) * 100, `${money(car.weight)} кг`);
    set('grip', car.grip * 100, car.drive_factor >= 1 ? '4×4' : car.grip.toFixed(2));
    set('gears', car.gear_ratios.length / 6 * 100, `${car.gear_ratios.length} ст.`);
    const [gLo, gHi, gDiff] = PHYS.greenZone(car);
    const gPct = Math.round((gHi - gLo) * 100);
    const gCls = gPct >= 15 ? 'easy' : gPct >= 11 ? 'mid' : gPct >= 7 ? 'hard' : 'pro';
    const bestEl = $('car-best');
    bestEl.innerHTML = '';
    const zSpan = document.createElement('span');
    zSpan.textContent = 'КПП: ';
    const zTag = document.createElement('span');
    zTag.className = 'shift-tag ' + gCls;
    zTag.textContent = `${gDiff} (${gPct}%)`;
    bestEl.append(zSpan, zTag);
    if ((car.coin_bonus || 0) > 0) {
      const cb = document.createElement('span');
      cb.className = 'coin-bonus-tag';
      cb.textContent = `💰 +${Math.round(car.coin_bonus * 100)}% ₽`;
      bestEl.append(cb);
    }
    if (car.owned) {
      const maxW = car.max_wear || 15;
      const wear = car.wear || 0;
      const rem = Math.max(0, maxW - wear);
      const wt = document.createElement('span');
      wt.className = 'wear-tag' + (car.broken ? ' broken' : (rem <= 4 ? ' warn' : ''));
      wt.textContent = car.broken ? '⚠️ СЛОМАНА' : `🔧 ${rem}/${maxW}`;
      wt.title = wear > 0 ? 'Нажми для ремонта авто' : 'Машина полностью исправна';
      if (wear > 0) wt.onclick = () => openRepairModal(car);
      bestEl.append(wt);
    }
    if (car.best_time) bestEl.append(` · ⏱ ${car.best_time.toFixed(3)} с`);
    else if (car.owned) bestEl.append(' · нет заездов');
    const btn = $('btn-car-action');
    if (car.owned) {
      const sel = car.id === state.user.selected_car_id;
      btn.textContent = sel ? 'Выбрана ✓' : 'Выбрать';
      btn.disabled = sel;
    } else if ((car.price_crystals || 0) > 0) {
      const needLvl = car.min_level || 1;
      const myLvl = (state.user && state.user.level) || 1;
      btn.textContent = myLvl < needLvl
        ? `🔒 Ур. ${needLvl} · ${money(car.price_crystals)} 💎`
        : `💎 Купить · ${money(car.price_crystals)} 💎`;
      btn.disabled = false;
    } else if ((car.min_rating || 0) > 0) {
      const myR = (state.user && state.user.rating) || 0;
      btn.textContent = myR >= car.min_rating ? `🏆 Забрать (${car.min_rating} 🏆)` : `🔒 ЭКСКЛЮЗИВ · ${car.min_rating} 🏆`;
      btn.disabled = false;
    } else {
      const needLvl = car.min_level || 1;
      const myLvl = (state.user && state.user.level) || 1;
      if (myLvl < needLvl) {
        btn.textContent = `🔒 Ур. ${needLvl} · ${money(car.price)} ₽`;
      } else {
        btn.textContent = `Купить · ${money(car.price)} ₽`;
      }
      btn.disabled = false;
    }
    const sc = selectedCar();
    const activeForRace = car.owned ? car : sc;
    $('btn-race').textContent = (activeForRace && activeForRace.broken)
      ? '🔧 ПОЧИНИТЬ АВТО'
      : (car.owned || !sc ? 'В ЗАЕЗД 🏁' : `В ЗАЕЗД на ${sc.name.split(' ')[0]}`);
    drawGarage();
  }

  const garageBg = new Image();
  garageBg.onload = () => {
    if (state.screen === 'garage') drawGarage();
    else if (state.screen === 'tuning') drawTunePreview();
    else if (state.screen === 'showroom') drawShowroom();
  };
  garageBg.src = 'img/garage_bg.webp';
  window.addEventListener('tune-stage-loaded', () => {
    if (state.screen === 'tuning') drawTunePreview();
  });

  function drawStageCanvas(cv, car, showLock, forceWhite = false) {
    if (!cv || !cv.offsetParent) return;
    const { ctx, w, h } = fitCanvas(cv);
    const lights = 0.48;

    // Фон гаража (с точной привязкой стыка задней стены и пола к положению машины)
    if (garageBg.complete && garageBg.naturalWidth > 0) {
      const iw = garageBg.naturalWidth, ih = garageBg.naturalHeight;
      const sc = Math.max(w / iw, h / ih);
      const dw = iw * sc, dh = ih * sc;
      const dx = (w - dw) * 0.5;
      const targetWallY = h < 200 ? 0.64 : 0.66;
      let dy = h * targetWallY - dh * 0.478;
      dy = Math.max(h - dh, Math.min(0, dy));
      ctx.drawImage(garageBg, dx, dy, dw, dh);

      // Мягкая верхняя и нижняя виньетка для плавного перехода в интерфейс
      const topG = ctx.createLinearGradient(0, 0, 0, Math.min(34, h * 0.14));
      topG.addColorStop(0, 'rgba(15, 16, 26, 0.52)');
      topG.addColorStop(1, 'rgba(15, 16, 26, 0)');
      ctx.fillStyle = topG;
      ctx.fillRect(0, 0, w, Math.min(34, h * 0.14));

      const botY = h * 0.80;
      const botG = ctx.createLinearGradient(0, botY, 0, h);
      botG.addColorStop(0, 'rgba(15, 16, 26, 0)');
      botG.addColorStop(0.75, 'rgba(15, 16, 26, 0.62)');
      botG.addColorStop(1, 'rgba(15, 16, 26, 0.94)');
      ctx.fillStyle = botG;
      ctx.fillRect(0, botY, w, h - botY);
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#1e212b'); g.addColorStop(0.66, '#262934');
      g.addColorStop(0.66, '#363840'); g.addColorStop(1, '#141620');
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    }
    if (!car) return;
    ctx.save();
    if (!car.owned && !forceWhite) ctx.filter = 'brightness(0.55) saturate(0.6)';
    const drawOpts = forceWhite
      ? { tuning: { ...(car.tuning || {}), color: '#e8ecf2', admin_paint: 'none' }, color: '#e8ecf2', lights, time: performance.now() / 1000 }
      : { tuning: car.tuning, lights, time: performance.now() / 1000 };
    drawCarCentered(ctx, car.code, w, h, 0.72, 0.58, 0.87, drawOpts, true);
    ctx.restore();
    if (showLock && !car.owned) {
      let lockTxt, lockCol;
      if ((car.price_crystals || 0) > 0) {
        const myC = (state.user && state.user.crystals) || 0;
        const needLvl = car.min_level || 1;
        const myLvl = (state.user && state.user.level) || 1;
        if (myLvl < needLvl) {
          lockTxt = `🔒 Ур. ${needLvl} · ${money(car.price_crystals)} 💎`;
          lockCol = '#c4a6ff';
        } else {
          lockTxt = myC >= car.price_crystals
            ? `💎 ДОСТУПНО · ${money(car.price_crystals)} 💎`
            : `💎 ЭКСКЛЮЗИВ · ${money(car.price_crystals)} 💎`;
          lockCol = myC >= car.price_crystals ? '#2ee07a' : '#5ce1ff';
        }
      } else if ((car.min_rating || 0) > 0) {
        const myR = (state.user && state.user.rating) || 0;
        lockTxt = myR >= car.min_rating ? `🏆 ДОСТУПНО · ${car.min_rating} 🏆` : `🏆 ЭКСКЛЮЗИВ · ${car.min_rating} 🏆`;
        lockCol = myR >= car.min_rating ? '#2ee07a' : '#ffcf40';
      } else {
        const needLvl = car.min_level || 1;
        const myLvl = (state.user && state.user.level) || 1;
        lockTxt = myLvl < needLvl ? `🔒 Ур. ${needLvl} · ${money(car.price)} ₽` : `🔒 ${money(car.price)} ₽`;
        lockCol = myLvl < needLvl ? '#c4a6ff' : '#ffb400';
      }
      ctx.fillStyle = 'rgba(0,0,0,0.68)'; ctx.fillRect(w / 2 - 104, h * 0.06, 208, 30);
      ctx.fillStyle = lockCol;
      ctx.font = '800 13px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(lockTxt, w / 2, h * 0.06 + 15);
    }
  }

  function drawGarage() { drawStageCanvas($('garage-canvas'), curCar(), true); }
  function drawTunePreview() {
    const car = curCar();
    const cv = $('tune-canvas');
    if (!cv || !cv.offsetParent || !car) return;
    const nt = (state.previewColor || state.previewHlPitch != null || state.previewHlSpread != null
      || state.previewLbPitch != null || state.previewLbSpread != null
      || state.previewRims != null || state.previewRimSize != null)
      ? {
          ...(car.tuning || {}),
          ...(state.previewColor ? { color: state.previewColor } : {}),
          ...(state.previewHlPitch != null ? { hl_pitch: state.previewHlPitch } : {}),
          ...(state.previewHlSpread != null ? { hl_spread: state.previewHlSpread } : {}),
          ...(state.previewLbPitch != null ? { lb_pitch: state.previewLbPitch } : {}),
          ...(state.previewLbSpread != null ? { lb_spread: state.previewLbSpread } : {}),
          ...(state.previewRims != null ? { rims: state.previewRims } : {}),
          ...(state.previewRimSize != null ? { rim_size: state.previewRimSize } : {}),
        }
      : (car.tuning || {});
    if (typeof TuneStage !== 'undefined') {
      const { ctx, w, h } = fitCanvas(cv);
      ctx.save();
      if (!car.owned) ctx.filter = 'brightness(0.55) saturate(0.6)';
      TuneStage.draw(ctx, w, h, car.code, { tuning: nt, lights: 0.48, time: performance.now() / 1000 });
      ctx.restore();
    } else {
      drawStageCanvas(cv, { ...car, tuning: nt }, false);
    }
  }
  function drawShowroom() { drawStageCanvas($('showroom-canvas'), curShowroomCar(), true, true); }

  function stopPreviewLoop() {
    if (previewRaf) { cancelAnimationFrame(previewRaf); previewRaf = null; }
  }
  function ensurePreviewLoop() {
    stopPreviewLoop();
    const tick = () => {
      if (state.screen !== 'garage' && state.screen !== 'tuning' && state.screen !== 'showroom') { previewRaf = null; return; }
      const car = state.screen === 'showroom' ? curShowroomCar() : curCar();
      const ct = car && car.tuning;
      const ANIM_CARS = new Set(['potato', 'chariot_bull', 'ufo', 'delorean', 'pyramid', 'unicorn', 'pazik', 'stels_pilot']);
      const hasAnim = (car && ANIM_CARS.has(car.code)) || (ct && (
        (ct.siren && ct.siren !== 'none') ||
        (ct.admin_paint && ct.admin_paint !== 'none') ||
        (ct.admin_aura && ct.admin_aura !== 'none') ||
        (ct.admin_roof && ct.admin_roof !== 'none') ||
        (ct.admin_wheels && ct.admin_wheels !== 'none')
      ));
      if (hasAnim) {
        if (state.screen === 'garage') drawGarage();
        else if (state.screen === 'showroom') drawShowroom();
        else drawTunePreview();
      }
      previewRaf = requestAnimationFrame(tick);
    };
    previewRaf = requestAnimationFrame(tick);
  }

  // ---------- тюнинг ----------
  function renderTuning() {
    const car = curCar();
    const list = $('tune-list');
    if (!car || !state.catalog) return;
    $('tune-car-title').textContent = `🔧 ${car.name}`;
    $('tune-balance').textContent = money(state.user && state.user.balance);
    drawTunePreview();
    list.innerHTML = '';

    if (!car.owned) {
      const box = document.createElement('div');
      box.className = 'empty-msg';
      box.textContent = 'Сначала купите эту машину в гараже, чтобы её тюнинговать.';
      list.append(box);
      return;
    }

    const t = car.tuning || {};
    const tMult = car.tuning_mult || 1.0;
    const eMult = car.engine_tuning_mult != null ? car.engine_tuning_mult : tMult;
    const scalePrice = (p, mult = tMult) => (p <= 0 ? 0 : Math.max(50, Math.round(p * mult / 50) * 50));
    if (state.tuneSub === 'stages' || state.tuneSub === 'offroad') {
      const isOff = state.tuneSub === 'offroad';
      const catDict = (isOff ? state.catalog.offroad : state.catalog.stages) || {};
      const maxStages = t.max_stages || {};
      if (isOff) {
        const banner = document.createElement('div');
        banner.className = 'tune-card offroad-card';
        banner.innerHTML = `<div class="tune-title">🏔️ Подготовка к бездорожью</div>
          <div class="tune-sub">Усиливает машину в грязи, горах и на брёвнах, но ухудшает её в Драге. Купленные уровни сохраняются навсегда — переключаться между Драгом и Оффроудом можно <b>бесплатно</b>!</div>`;
        list.append(banner);
      }
      Object.entries(catDict).forEach(([key, meta]) => {
        const lvl = t[key] || 0;
        const maxOwned = Math.max(lvl, Number(maxStages[key] || 0));
        const card = document.createElement('div');
        card.className = 'tune-card' + (isOff ? ' offroad-card' : '');
        const head = document.createElement('div'); head.className = 'tune-head';
        const left = document.createElement('div');
        const title = document.createElement('div'); title.className = 'tune-title';
        const engTag = (key === 'engine' && car.engine_swapped && car.engine_car_name)
          ? ` (от ${car.engine_car_name})` : '';
        title.textContent = `${meta.icon} ${meta.name}${engTag} · ${meta.labels[lvl]}`;
        const sub = document.createElement('div'); sub.className = 'tune-sub';
        sub.textContent = (key === 'engine' && car.engine_swapped)
          ? `${meta.desc} · цена по донору` : meta.desc;
        left.append(title, sub);

        if (meta.conflict) {
          const confActive = meta.conflict === 'suspension'
            ? (t.suspension === 'low1' || t.suspension === 'low2')
            : ((t[meta.conflict] || 0) > 0);
          const confEl = document.createElement('div');
          confEl.className = 'tune-conflict' + (confActive ? ' hot' : '');
          confEl.textContent = confActive
            ? `⚠️ Сбросит в 0: ${meta.conflict_name} (сейчас активно — потом вернёшь бесплатно)`
            : `↔ Несовместимо с: ${meta.conflict_name}`;
          left.append(confEl);
        }

        const btn = document.createElement('button'); btn.className = 'tune-buy';
        if (maxOwned >= meta.max) {
          if (lvl < maxOwned) {
            btn.textContent = `Установить Ур.${maxOwned}`;
            btn.onclick = () => doTune(car.id, key, String(maxOwned), 0);
          } else {
            btn.textContent = 'MAX ✓'; btn.disabled = true;
          }
        } else {
          const nextBuy = maxOwned + 1;
          const price = scalePrice(meta.prices[maxOwned], key === 'engine' ? eMult : tMult);
          btn.textContent = `Купить Ур.${nextBuy} · ${money(price)} ₽`;
          btn.onclick = () => doTune(car.id, key, String(nextBuy), price);
        }
        head.append(left, btn);

        const pips = document.createElement('div'); pips.className = 'tune-pips';
        for (let i = 0; i < meta.max; i++) {
          const pip = document.createElement('i');
          if (i < lvl) pip.className = 'on';
          pips.append(pip);
        }
        card.append(head, pips);

        // Бесплатное переключение между уже купленными уровнями (0..maxOwned)
        if (maxOwned > 0) {
          const swRow = document.createElement('div'); swRow.className = 'tune-lvl-row';
          for (let lv = 0; lv <= maxOwned; lv++) {
            const chip = document.createElement('button');
            chip.className = 'tune-lvl-chip' + (lvl === lv ? ' active' : '');
            chip.textContent = lv === 0 ? 'Снять (0)' : `Ур.${lv}${lvl === lv ? ' ✓' : ''}`;
            chip.onclick = () => { if (lvl !== lv) doTune(car.id, key, String(lv), 0); };
            swRow.append(chip);
          }
          card.append(swRow);
        }
        list.append(card);
      });
    } else if (state.tuneSub === 'setup') {
      const psi = t.tire_psi != null ? Number(t.tire_psi) : 2.2;
      const fm = t.final_mult != null ? Number(t.final_mult) : 1.0;
      const baseFd = car.base_final_drive || (car.final_drive / (fm || 1));

      // Карточка 1: Давление в шинах
      const c1 = document.createElement('div'); c1.className = 'tune-card';
      const h1 = document.createElement('div'); h1.className = 'tune-head';
      const t1 = document.createElement('div');
      t1.innerHTML = `<div class="tune-title">🛞 Давление в шинах</div><div class="tune-sub">Бесплатная настройка · влияет на старт и накат</div>`;
      const r1 = document.createElement('button'); r1.className = 'slider-reset'; r1.textContent = 'Сток 2.2';
      r1.onclick = () => doTune(car.id, 'tire_psi', '2.2', 0);
      h1.append(t1, r1);
      const w1 = document.createElement('div'); w1.className = 'slider-wrap';
      const vr1 = document.createElement('div'); vr1.className = 'slider-val-row';
      const eff1 = document.createElement('div'); eff1.className = 'slider-effect';
      const updPsiUI = (v) => {
        const dp = 2.2 - v;
        const dg = dp >= 0 ? 0.16 * dp : 0.12 * dp;
        const rm = dp >= 0 ? 1 + 0.85 * dp : Math.max(0.45, 1 + 0.50 * dp);
        vr1.innerHTML = `<span>Текущее давление</span><b>${v.toFixed(1)} бар</b>`;
        const gTxt = dg >= 0 ? `+${dg.toFixed(2)} зацеп` : `${dg.toFixed(2)} зацеп`;
        const rTxt = rm <= 1 ? `+${Math.round((1 - rm) * 100)}% накат` : `+${Math.round((rm - 1) * 100)}% трение`;
        eff1.textContent = `${gTxt} · ${rTxt} (итого зацеп: ${Math.max(0.45, (car.base_grip || car.grip) + 0.08 * (t.tires || 0) + dg).toFixed(2)})`;
      };
      updPsiUI(psi);
      const s1 = document.createElement('input');
      s1.type = 'range'; s1.className = 'slider-input'; s1.min = '1.2'; s1.max = '3.2'; s1.step = '0.1'; s1.value = String(psi);
      s1.oninput = () => updPsiUI(Number(s1.value));
      s1.onchange = () => doTune(car.id, 'tire_psi', s1.value, 0);
      const sc1 = document.createElement('div'); sc1.className = 'slider-scale';
      sc1.innerHTML = '<span>1.2 (макс. зацеп)</span><span>2.2 (сток)</span><span>3.2 (макс. накат)</span>';
      w1.append(vr1, s1, sc1, eff1);
      c1.append(h1, w1);
      list.append(c1);

      // Карточка 2: Главная пара (передаточное число)
      const c2 = document.createElement('div'); c2.className = 'tune-card';
      const h2 = document.createElement('div'); h2.className = 'tune-head';
      const t2 = document.createElement('div');
      t2.innerHTML = `<div class="tune-title">⚙️ Главная пара (ПЧ)</div><div class="tune-sub">Бесплатная настройка · баланс разгона и максималки</div>`;
      const r2 = document.createElement('button'); r2.className = 'slider-reset'; r2.textContent = 'Сток ×1.00';
      r2.onclick = () => doTune(car.id, 'final_mult', '1.0', 0);
      h2.append(t2, r2);
      const w2 = document.createElement('div'); w2.className = 'slider-wrap';
      const vr2 = document.createElement('div'); vr2.className = 'slider-val-row';
      const eff2 = document.createElement('div'); eff2.className = 'slider-effect';
      const updFmUI = (v) => {
        const fd = baseFd * v;
        vr2.innerHTML = `<span>Главная пара</span><b>${fd.toFixed(2)} (×${v.toFixed(2)})</b>`;
        eff2.textContent = v > 1.01 ? 'Короткая пара: быстрее разгон, ниже потолок передач'
          : v < 0.99 ? 'Длинная пара: выше скорость на передачах, меньше переключений'
          : 'Заводское передаточное число';
      };
      updFmUI(fm);
      const s2 = document.createElement('input');
      s2.type = 'range'; s2.className = 'slider-input'; s2.min = '0.75'; s2.max = '1.35'; s2.step = '0.02'; s2.value = String(fm);
      s2.oninput = () => updFmUI(Number(s2.value));
      s2.onchange = () => doTune(car.id, 'final_mult', s2.value, 0);
      const sc2 = document.createElement('div'); sc2.className = 'slider-scale';
      sc2.innerHTML = '<span>×0.75 (длиннее)</span><span>×1.00 (сток)</span><span>×1.35 (короче)</span>';
      w2.append(vr2, s2, sc2, eff2);
      c2.append(h2, w2);
      list.append(c2);

      // Карточка 3: Регулировка фар (наклон вверх/вниз + ширина и нижняя подсветка)
      const hlPitch = t.hl_pitch != null ? Number(t.hl_pitch) : 0;
      const hlSpread = t.hl_spread != null ? Number(t.hl_spread) : 1.0;
      const cHl = document.createElement('div'); cHl.className = 'tune-card';
      const hHl = document.createElement('div'); hHl.className = 'tune-head';
      const tHl = document.createElement('div');
      tHl.innerHTML = `<div class="tune-title">💡 Регулировка света фар</div><div class="tune-sub">Бесплатная настройка · угол вверх/вниз и ширина пучка</div>`;
      const rHl = document.createElement('button'); rHl.className = 'slider-reset'; rHl.textContent = 'Сток';
      rHl.onclick = async () => {
        state.previewHlPitch = null; state.previewHlSpread = null;
        await doTune(car.id, 'hl_pitch', '0', 0);
        await doTune(car.id, 'hl_spread', '1.0', 0);
      };
      hHl.append(tHl, rHl);

      const wHl1 = document.createElement('div'); wHl1.className = 'slider-wrap';
      const vrHl1 = document.createElement('div'); vrHl1.className = 'slider-val-row';
      const updPitchUI = (v) => {
        const dir = v > 0.4 ? 'вверх' : (v < -0.4 ? 'вниз на дорогу' : 'ровно');
        vrHl1.innerHTML = `<span>Наклон пучка</span><b>${v > 0 ? '+' : ''}${v.toFixed(0)}° (${dir})</b>`;
      };
      updPitchUI(hlPitch);
      const sHl1 = document.createElement('input');
      sHl1.type = 'range'; sHl1.className = 'slider-input'; sHl1.min = '-18'; sHl1.max = '18'; sHl1.step = '1'; sHl1.value = String(hlPitch);
      sHl1.oninput = () => { const v = Number(sHl1.value); state.previewHlPitch = v; updPitchUI(v); drawTunePreview(); };
      sHl1.onchange = async () => {
        const v = sHl1.value;
        state.previewHlPitch = Number(v);
        await doTune(car.id, 'hl_pitch', v, 0, 'rub', true);
      };
      const scHl1 = document.createElement('div'); scHl1.className = 'slider-scale';
      scHl1.innerHTML = '<span>−18° (вниз)</span><span>0°</span><span>+18° (вверх)</span>';
      wHl1.append(vrHl1, sHl1, scHl1);

      const wHl2 = document.createElement('div'); wHl2.className = 'slider-wrap'; wHl2.style.marginTop = '8px';
      const vrHl2 = document.createElement('div'); vrHl2.className = 'slider-val-row';
      const updSpreadUI = (v) => {
        vrHl2.innerHTML = `<span>Ширина и засветка внизу</span><b>×${v.toFixed(2)}</b>`;
      };
      updSpreadUI(hlSpread);
      const sHl2 = document.createElement('input');
      sHl2.type = 'range'; sHl2.className = 'slider-input'; sHl2.min = '0.6'; sHl2.max = '2.2'; sHl2.step = '0.05'; sHl2.value = String(hlSpread);
      sHl2.oninput = () => { const v = Number(sHl2.value); state.previewHlSpread = v; updSpreadUI(v); drawTunePreview(); };
      sHl2.onchange = async () => {
        const v = sHl2.value;
        state.previewHlSpread = Number(v);
        await doTune(car.id, 'hl_spread', v, 0, 'rub', true);
      };
      const scHl2 = document.createElement('div'); scHl2.className = 'slider-scale';
      scHl2.innerHTML = '<span>×0.6 (узкий)</span><span>×1.0 (сток)</span><span>×2.2 (широкий)</span>';
      wHl2.append(vrHl2, sHl2, scHl2);

      cHl.append(hHl, wHl1, wHl2);
      list.append(cHl);

      // Карточка 3б: Регулировка дополнительной балки света / прожектора (появляется только если балка установлена!)
      if (t.lightbar === 'led' || t.lightbar === 'rack') {
        const lbPitch = t.lb_pitch != null ? Number(t.lb_pitch) : 0;
        const lbSpread = t.lb_spread != null ? Number(t.lb_spread) : 1.0;
        const lbName = t.lightbar === 'rack' ? 'Экспедиционная люстра' : 'LED-прожектор на крыше';
        const cLb = document.createElement('div'); cLb.className = 'tune-card';
        const hLb = document.createElement('div'); hLb.className = 'tune-head';
        const tLb = document.createElement('div');
        tLb.innerHTML = `<div class="tune-title">🔦 Регулировка: ${lbName}</div><div class="tune-sub">Бесплатная настройка · угол вверх/вниз и ширина верхнего луча (очень помогает ночью в бездорожье!)</div>`;
        const rLb = document.createElement('button'); rLb.className = 'slider-reset'; rLb.textContent = 'Сток';
        rLb.onclick = async () => {
          state.previewLbPitch = null; state.previewLbSpread = null;
          await doTune(car.id, 'lb_pitch', '0', 0, 'rub', true);
          await doTune(car.id, 'lb_spread', '1.0', 0, 'rub', true);
        };
        hLb.append(tLb, rLb);

        const wLb1 = document.createElement('div'); wLb1.className = 'slider-wrap';
        const vrLb1 = document.createElement('div'); vrLb1.className = 'slider-val-row';
        const updLbPitchUI = (v) => {
          const dir = v > 0.4 ? 'выше вдаль' : (v < -0.4 ? 'ниже на дорогу' : 'ровно');
          vrLb1.innerHTML = `<span>Наклон балки / прожектора</span><b>${v > 0 ? '+' : ''}${v.toFixed(0)}° (${dir})</b>`;
        };
        updLbPitchUI(lbPitch);
        const sLb1 = document.createElement('input');
        sLb1.type = 'range'; sLb1.className = 'slider-input'; sLb1.min = '-25'; sLb1.max = '20'; sLb1.step = '1'; sLb1.value = String(lbPitch);
        sLb1.oninput = () => { const v = Number(sLb1.value); state.previewLbPitch = v; updLbPitchUI(v); drawTunePreview(); };
        sLb1.onchange = async () => {
          const v = sLb1.value;
          state.previewLbPitch = Number(v);
          await doTune(car.id, 'lb_pitch', v, 0, 'rub', true);
        };
        const scLb1 = document.createElement('div'); scLb1.className = 'slider-scale';
        scLb1.innerHTML = '<span>−25° (под колёса)</span><span>0°</span><span>+20° (вдаль)</span>';
        wLb1.append(vrLb1, sLb1, scLb1);

        const wLb2 = document.createElement('div'); wLb2.className = 'slider-wrap'; wLb2.style.marginTop = '8px';
        const vrLb2 = document.createElement('div'); vrLb2.className = 'slider-val-row';
        const updLbSpreadUI = (v) => {
          vrLb2.innerHTML = `<span>Ширина верхнего луча</span><b>×${v.toFixed(2)}</b>`;
        };
        updLbSpreadUI(lbSpread);
        const sLb2 = document.createElement('input');
        sLb2.type = 'range'; sLb2.className = 'slider-input'; sLb2.min = '0.6'; sLb2.max = '2.2'; sLb2.step = '0.05'; sLb2.value = String(lbSpread);
        sLb2.oninput = () => { const v = Number(sLb2.value); state.previewLbSpread = v; updLbSpreadUI(v); drawTunePreview(); };
        sLb2.onchange = async () => {
          const v = sLb2.value;
          state.previewLbSpread = Number(v);
          await doTune(car.id, 'lb_spread', v, 0, 'rub', true);
        };
        const scLb2 = document.createElement('div'); scLb2.className = 'slider-scale';
        scLb2.innerHTML = '<span>×0.6 (узкий)</span><span>×1.0 (сток)</span><span>×2.2 (широкий)</span>';
        wLb2.append(vrLb2, sLb2, scLb2);

        cLb.append(hLb, wLb1, wLb2);
        list.append(cLb);
      }

      // Карточка 3: Свап двигателя между купленными машинами
      const c3 = document.createElement('div'); c3.className = 'tune-card';
      const engName = car.engine_car_name || car.name;
      const engLvl = t.engine || 0;
      const head3 = document.createElement('div');
      head3.innerHTML = `<div class="tune-title">🔁 Свап двигателя${car.engine_swapped ? '<span class="swap-badge">СВАП</span>' : ''}</div>`
        + `<div class="tune-sub">Сейчас стоит: <b>${engName}</b> (база ${car.base_power} л.с., Stage ${engLvl}) · меняет моторы местами вместе с прокачкой и ценой донора</div>`;
      c3.append(head3);
      const others = state.cars.filter((o) => o.owned && o.id !== car.id);
      const swList = document.createElement('div'); swList.className = 'swap-list';
      if (!others.length) {
        const em = document.createElement('div'); em.className = 'tune-sub';
        em.textContent = 'Купи ещё хотя бы одну машину в гараже, чтобы менять двигатели местами.';
        swList.append(em);
      } else {
        others.forEach((o) => {
          const row = document.createElement('div'); row.className = 'swap-row';
          const info = document.createElement('div'); info.className = 'swap-info';
          const oEng = o.engine_car_name || o.name;
          const oLvl = (o.tuning && o.tuning.engine) || 0;
          const b = document.createElement('b'); b.textContent = `${o.name}`;
          const sp = document.createElement('span');
          sp.textContent = `Мотор внутри: ${oEng} (${o.base_power} л.с., St.${oLvl})`;
          info.append(b, sp);
          const btn = document.createElement('button'); btn.className = 'swap-btn';
          btn.textContent = '🔁 Поменять';
          btn.onclick = async () => {
            if (state.busy) return;
            state.busy = true;
            try {
              const r = await API.swapEngine(car.id, o.id);
              applyGarage(r);
              TG.haptic('notify', 'success');
              toast(`🔁 Мотор от ${oEng} установлен в ${car.name}!`, 3000);
              if (r.new_achievements && r.new_achievements.length) {
                r.new_achievements.forEach((a) => toast(`🏅 Ачивка: ${a.icon} ${a.title} (+${a.reward} 💎 в Заданиях)`, 3800));
              }
            } catch (e) { toast(e.message); }
            finally { state.busy = false; }
          };
          row.append(info, btn);
          swList.append(row);
        });
      }
      c3.append(swList);
      list.append(c3);
    } else {
      const owned = t.owned || {};
      const carSp = CarArt.spec(car.code);
      Object.entries(state.catalog.options).forEach(([key, meta]) => {
        if (key === 'spoiler' && carSp && carSp.noSpoiler) return;
        const curVal = t[key];
        const ownedArr = owned[key] || [];
        const isCryst = meta.currency === 'crystals';
        const card = document.createElement('div'); card.className = 'tune-card';
        const title = document.createElement('div'); title.className = 'tune-title';
        title.textContent = `${meta.icon} ${meta.name}`;
        const row = document.createElement('div'); row.className = 'opt-row';
        meta.items.forEach((it) => {
          const isCur = curVal === it.id;
          const isRimPrev = key === 'rims' && state.previewRims === it.id && !isCur;
          const itemPrice = isCryst ? it.price : scalePrice(it.price);
          const isBought = itemPrice === 0 || ownedArr.includes(it.id);
          const chip = document.createElement('button');
          chip.className = 'opt-chip' + (isCur ? ' active' : '') + (isRimPrev ? ' previewing' : '') + (isCryst ? ' cryst' : '');
          if (key === 'rims' && CarArt.RIM_SPRITES && CarArt.RIM_SPRITES[it.id]) {
            const rImg = document.createElement('img');
            rImg.className = 'rim-ico';
            rImg.src = CarArt.RIM_SPRITES[it.id];
            rImg.alt = '';
            chip.append(rImg);
          } else if (it.hex) {
            const dot = document.createElement('span'); dot.className = 'dot';
            dot.style.background = it.hex;
            chip.append(dot);
          }
          const lbl = document.createElement('span'); lbl.textContent = it.label;
          chip.append(lbl);
          if (!isCur) {
            const pr = document.createElement('span'); pr.className = 'price';
            pr.textContent = isBought ? '✓' : (isCryst ? `${money(itemPrice)} 💎` : `${money(itemPrice)} ₽`);
            chip.append(pr);
          }
          if (key === 'rims') {
            chip.onclick = () => {
              state.previewRims = isCur ? null : it.id;
              TG.haptic('select');
              renderTuning();
            };
          } else {
            chip.onclick = () => { if (!isCur) { if (key === 'color') state.previewColor = null; doTune(car.id, key, it.id, isBought ? 0 : itemPrice, isCryst ? 'crystals' : 'rub'); } };
          }
          row.append(chip);
        });
        if (key === 'color') {
          const presetIds = new Set(meta.items.map((x) => String(x.id).toLowerCase()));
          const customOwned = [...new Set(ownedArr.map((x) => String(x || '').toLowerCase()).filter((x) => /^#[0-9a-f]{6}$/.test(x) && !presetIds.has(x)))];
          customOwned.forEach((hex) => {
            const isCur = String(curVal || '').toLowerCase() === hex;
            const chip = document.createElement('button');
            chip.className = 'opt-chip' + (isCur ? ' active' : '');
            const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = hex;
            const lbl = document.createElement('span'); lbl.textContent = hex.toUpperCase();
            chip.append(dot, lbl);
            if (!isCur) {
              const pr = document.createElement('span'); pr.className = 'price'; pr.textContent = '✓';
              chip.append(pr);
            }
            chip.onclick = () => { if (!isCur) { state.previewColor = null; doTune(car.id, 'color', hex, 0, 'rub'); } };
            row.append(chip);
          });
        }
        card.append(title, row);
        if (key === 'rims') {
          // Блок примерки дисков + кнопка «Применить / Купить» + бесплатный ползунок радиуса R13–R22
          const rBox = document.createElement('div');
          rBox.className = 'rim-preview-bar';

          const prevItem = state.previewRims && state.previewRims !== curVal
            ? meta.items.find((x) => x.id === state.previewRims)
            : null;
          if (prevItem) {
            const pPrice = scalePrice(prevItem.price);
            const pBought = pPrice === 0 || ownedArr.includes(prevItem.id);
            const actRow = document.createElement('div');
            actRow.className = 'rim-apply-row';
            const applyBtn = document.createElement('button');
            applyBtn.type = 'button';
            applyBtn.className = 'btn primary sm';
            applyBtn.style.flex = '1';
            applyBtn.textContent = pBought
              ? `✅ Применить «${prevItem.label}»`
              : `🛒 Купить и применить · ${money(pPrice)} ₽`;
            applyBtn.onclick = async () => {
              await doTune(car.id, 'rims', prevItem.id, pBought ? 0 : pPrice, 'rub', true);
            };
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'paint-reset-btn';
            cancelBtn.textContent = 'Сброс';
            cancelBtn.onclick = () => {
              state.previewRims = null;
              renderTuning();
            };
            actRow.append(applyBtn, cancelBtn);
            rBox.append(actRow);
          } else {
            const hint = document.createElement('div');
            hint.className = 'muted-sm';
            hint.textContent = '👀 Нажми на любой диск выше, чтобы примерить его на машине перед покупкой';
            rBox.append(hint);
          }

          const curRimSz = state.previewRimSize != null ? state.previewRimSize : (t.rim_size != null ? Number(t.rim_size) : 16);
          const szWrap = document.createElement('div');
          szWrap.className = 'slider-wrap';
          szWrap.style.marginTop = '6px';
          const szRow = document.createElement('div');
          szRow.className = 'slider-val-row';
          const updRimSzUI = (v) => {
            const prof = v <= 14 ? 'жирный профиль' : (v >= 20 ? 'низкий профиль' : (v === 16 ? 'сток' : 'спорт'));
            szRow.innerHTML = `<span>⭕ Радиус дисков (бесплатно)</span><b>R${v} (${prof})</b>`;
          };
          updRimSzUI(curRimSz);
          const szInp = document.createElement('input');
          szInp.type = 'range'; szInp.className = 'slider-input';
          szInp.min = '13'; szInp.max = '22'; szInp.step = '1'; szInp.value = String(curRimSz);
          szInp.oninput = () => {
            const v = Number(szInp.value);
            state.previewRimSize = v;
            updRimSzUI(v);
            drawTunePreview();
          };
          szInp.onchange = async () => {
            const v = Number(szInp.value);
            state.previewRimSize = v;
            await doTune(car.id, 'rim_size', String(v), 0, 'rub', true);
          };
          const szScale = document.createElement('div');
          szScale.className = 'slider-scale';
          szScale.innerHTML = '<span>R13 (жирная)</span><span>R16 (сток)</span><span>R22 (изолента)</span>';
          szWrap.append(szRow, szInp, szScale);
          rBox.append(szWrap);
          card.append(rBox);
        }
        if (key === 'color') {
          const startHex = /^#[0-9a-f]{6}$/i.test(state.previewColor || '')
            ? state.previewColor
            : (/^#[0-9a-f]{6}$/i.test(curVal || '') ? curVal : (CarArt.spec(car.code).color || '#2596ff'));
          const pBox = document.createElement('div'); pBox.className = 'custom-paint-box';
          const pHead = document.createElement('div'); pHead.className = 'custom-paint-head';
          pHead.innerHTML = '<span>🎨 Свой цвет из палитры</span><span class="muted-sm">за рекламу</span>';
          const pRow = document.createElement('div'); pRow.className = 'paint-picker-row';
          const picker = document.createElement('input');
          picker.type = 'color'; picker.id = 'custom-paint-picker'; picker.className = 'paint-picker';
          picker.value = startHex.toLowerCase();
          const hexTag = document.createElement('span'); hexTag.className = 'paint-hex-tag';
          hexTag.textContent = picker.value.toUpperCase();
          const resetBtn = document.createElement('button');
          resetBtn.type = 'button'; resetBtn.className = 'paint-reset-btn'; resetBtn.textContent = 'Сброс';
          resetBtn.style.display = state.previewColor ? '' : 'none';
          const adBtn = document.createElement('button');
          adBtn.type = 'button'; adBtn.className = 'btn ad-btn sm full';
          adBtn.textContent = `📺 Применить ${picker.value.toUpperCase()} за рекламу`;
          picker.oninput = () => {
            const v = picker.value.toLowerCase();
            state.previewColor = v;
            hexTag.textContent = v.toUpperCase();
            adBtn.textContent = `📺 Применить ${v.toUpperCase()} за рекламу`;
            resetBtn.style.display = '';
            drawTunePreview();
          };
          resetBtn.onclick = () => {
            state.previewColor = null;
            resetBtn.style.display = 'none';
            const base = /^#[0-9a-f]{6}$/i.test(curVal || '') ? curVal.toLowerCase() : (CarArt.spec(car.code).color || '#2596ff');
            picker.value = base;
            hexTag.textContent = base.toUpperCase();
            adBtn.textContent = `📺 Применить ${base.toUpperCase()} за рекламу`;
            drawTunePreview();
          };
          adBtn.onclick = async () => {
            const chosen = (state.previewColor || picker.value || '').toLowerCase();
            if (!/^#[0-9a-f]{6}$/.test(chosen)) { toast('Выбери корректный цвет'); return; }
            const res = await watchRewardedAd('custom_paint', car.id, null, chosen);
            if (res && res.ok) {
              state.previewColor = null;
              drawTunePreview();
            }
          };
          pRow.append(picker, hexTag, resetBtn);
          pBox.append(pHead, pRow, adBtn);
          card.append(pBox);
        }
        list.append(card);
      });
    }
  }

  async function doTune(carId, part, value, price, currency = 'rub', queueIfBusy = false) {
    if (state.busy) {
      if (!queueIfBusy) return;
      let tries = 0;
      while (state.busy && tries < 30) {
        await new Promise((r) => setTimeout(r, 60));
        tries++;
      }
      if (state.busy) return;
    }
    if (price > 0) {
      if (currency === 'crystals' && (state.user.crystals || 0) < price) {
        TG.haptic('notify', 'error');
        toast(`Не хватает ${money(price - (state.user.crystals || 0))} 💎`);
        return;
      }
      if (currency !== 'crystals' && state.user.balance < price) {
        TG.haptic('notify', 'error');
        toast(`Не хватает ${money(price - state.user.balance)} ₽`);
        return;
      }
    }
    state.busy = true;
    try {
      const res = await API.tuneCar(carId, part, value);
      if (part === 'hl_pitch') state.previewHlPitch = null;
      if (part === 'hl_spread') state.previewHlSpread = null;
      if (part === 'lb_pitch') state.previewLbPitch = null;
      if (part === 'lb_spread') state.previewLbSpread = null;
      if (part === 'rims') state.previewRims = null;
      if (part === 'rim_size') state.previewRimSize = null;
      applyGarage(res);
      TG.haptic('notify', 'success');
      if (part === 'turbo') EngineAudio.blowoff(2);
      else if (part === 'exhaust') EngineAudio.backfire(0.9);
    } catch (e) { toast(e.message); }
    finally { state.busy = false; }
  }

  async function onCarAction() {
    const car = curCar(); if (!car || state.busy) return;
    state.busy = true;
    try {
      if (car.owned) {
        applyGarage(await API.selectCar(car.id));
        TG.haptic('select');
      } else if ((car.price_crystals || 0) > 0) {
        const needLvl = car.min_level || 1;
        if ((state.user.level || 1) < needLvl) {
          TG.haptic('notify', 'error');
          toast(`Нужен уровень ${needLvl} (сейчас ${state.user.level || 1}). Качайся в заездах или возьми ×2 XP!`);
          return;
        }
        if ((state.user.crystals || 0) < car.price_crystals) {
          TG.haptic('notify', 'error');
          toast(`Не хватает ${money(car.price_crystals - (state.user.crystals || 0))} 💎!`);
          return;
        }
        applyGarage(await API.buyCar(car.id));
        TG.haptic('notify', 'success');
        toast(`💎 ${car.name} теперь в твоём гараже!`);
      } else if ((car.min_rating || 0) > 0) {
        if ((state.user.rating || 0) < car.min_rating) {
          TG.haptic('notify', 'error');
          toast(`Нужно ${money(car.min_rating)} 🏆 кубков (у вас ${money(state.user.rating || 0)}). Побеждай в заездах!`);
          return;
        }
        if (!confirm(`Забрать эксклюзив ${car.name}?\nВаши кубки откатятся в начало (1 000 🏆)!`)) return;
        applyGarage(await API.buyCar(car.id));
        TG.haptic('notify', 'success');
        toast(`🏆 ${car.name} получена! Кубки откатились к 1 000 🏆.`, 3500);
      } else {
        const needLvl = car.min_level || 1;
        if ((state.user.level || 1) < needLvl) {
          TG.haptic('notify', 'error');
          toast(`Нужен уровень ${needLvl} (сейчас ${state.user.level || 1}). Участвуй в заездах!`);
          return;
        }
        if (state.user.balance < car.price) {
          TG.haptic('notify', 'error');
          toast(`Не хватает ${money(car.price - state.user.balance)} ₽. Побеждай в заездах!`);
          return;
        }
        applyGarage(await API.buyCar(car.id));
        TG.haptic('notify', 'success');
        toast(`🎉 ${car.name} теперь в твоём гараже!`);
      }
    } catch (e) { toast(e.message); }
    finally { state.busy = false; }
  }

  function switchCar(d) {
    const owned = ownedCars();
    if (owned.length <= 1) return;
    state.previewColor = null;
    state.previewHlPitch = null;
    state.previewHlSpread = null;
    state.previewLbPitch = null;
    state.previewLbSpread = null;
    state.previewRims = null;
    state.previewRimSize = null;
    state.idx = (state.idx + d + owned.length) % owned.length;
    TG.haptic('select');
    renderCar();
  }

  // ---------- Автосалон (покупка всех авто: ₽ / 🏆 / 💎) ----------
  const showroomState = { cat: 'rub', idx: 0 };

  function showroomCars(cat = showroomState.cat) {
    return state.cars.filter((c) => {
      if (c.admin_only) return false;
      if (cat === 'crystals') return (c.price_crystals || 0) > 0;
      if (cat === 'trophies') return (c.min_rating || 0) > 0 && (c.price_crystals || 0) === 0;
      return (c.price_crystals || 0) === 0 && (c.min_rating || 0) === 0;
    });
  }

  function curShowroomCar() {
    const list = showroomCars();
    return list[showroomState.idx] || list[0] || null;
  }

  function openShowroom(cat = null) {
    if (cat) showroomState.cat = cat;
    const list = showroomCars();
    // Показываем первую ещё не купленную машину в выбранной категории
    const firstUnowned = list.findIndex((c) => !c.owned);
    showroomState.idx = firstUnowned >= 0 ? firstUnowned : 0;
    TG.haptic('select');
    show('showroom');
    TG.backButton(closeShowroom);
  }

  function closeShowroom() {
    TG.backButton(null);
    show('garage');
  }

  function switchShowroom(d) {
    const list = showroomCars();
    if (list.length <= 1) return;
    showroomState.idx = (showroomState.idx + d + list.length) % list.length;
    TG.haptic('select');
    renderShowroom();
  }

  function renderShowroom() {
    const u = state.user;
    if (u) {
      if ($('sr-balance')) $('sr-balance').textContent = `${money(u.balance)} ₽`;
      if ($('sr-crystals')) $('sr-crystals').textContent = `${money(u.crystals || 0)} 💎`;
    }
    document.querySelectorAll('#showroom-tabs .tune-tab').forEach((b) =>
      b.classList.toggle('active', b.dataset.cat === showroomState.cat));

    const list = showroomCars();
    if (showroomState.idx >= list.length || showroomState.idx < 0) showroomState.idx = 0;
    const car = list[showroomState.idx];
    if ($('sr-counter')) $('sr-counter').textContent = list.length ? `${showroomState.idx + 1} / ${list.length}` : '0 / 0';
    if ($('sr-prev')) $('sr-prev').classList.toggle('hidden', list.length <= 1);
    if ($('sr-next')) $('sr-next').classList.toggle('hidden', list.length <= 1);
    if (!car) return;

    $('sr-name').textContent = car.name;
    const badge = $('sr-class');
    if ((car.price_crystals || 0) > 0) {
      badge.textContent = `💎 КРИСТАЛЛ ${car.car_class}`;
      badge.className = 'badge cryst';
    } else {
      badge.textContent = `Класс ${car.car_class}`;
      badge.className = 'badge ' + car.car_class;
    }
    $('sr-desc').textContent = car.description || '';
    const set = (k, pct, val) => { $('sr-st-' + k).style.width = Math.min(100, pct) + '%'; $('sr-sv-' + k).textContent = val; };
    set('power', Math.sqrt(car.power / 1000) * 100, `${car.power} л.с.`);
    set('weight', Math.sqrt(car.weight / 10000) * 100, `${money(car.weight)} кг`);
    set('grip', car.grip * 100, car.drive_factor >= 1 ? '4×4' : car.grip.toFixed(2));
    set('gears', car.gear_ratios.length / 6 * 100, `${car.gear_ratios.length} ст.`);

    const [gLo, gHi, gDiff] = PHYS.greenZone(car);
    const gPct = Math.round((gHi - gLo) * 100);
    const gCls = gPct >= 15 ? 'easy' : gPct >= 11 ? 'mid' : gPct >= 7 ? 'hard' : 'pro';
    const bestEl = $('sr-best');
    bestEl.innerHTML = '';
    const zSpan = document.createElement('span'); zSpan.textContent = 'КПП: ';
    const zTag = document.createElement('span'); zTag.className = 'shift-tag ' + gCls; zTag.textContent = `${gDiff} (${gPct}%)`;
    bestEl.append(zSpan, zTag);
    if ((car.coin_bonus || 0) > 0) {
      const cb = document.createElement('span'); cb.className = 'coin-bonus-tag'; cb.textContent = `💰 +${Math.round(car.coin_bonus * 100)}% ₽`;
      bestEl.append(cb);
    }
    if (car.owned) bestEl.append(' · ✅ Уже в гараже');

    const btn = $('btn-sr-buy');
    if (car.owned) {
      const sel = car.id === (u && u.selected_car_id);
      btn.textContent = sel ? '✓ Выбрана · В гараж' : '✅ В гараже · Выбрать';
      btn.className = 'btn secondary full';
    } else if ((car.price_crystals || 0) > 0) {
      const needLvl = car.min_level || 1;
      const myLvl = (u && u.level) || 1;
      btn.textContent = myLvl < needLvl
        ? `🔒 Нужен ур. ${needLvl} · ${money(car.price_crystals)} 💎`
        : `💎 Купить за ${money(car.price_crystals)} 💎`;
      btn.className = 'btn primary full';
    } else if ((car.min_rating || 0) > 0) {
      const myR = (u && u.rating) || 0;
      btn.textContent = myR >= car.min_rating
        ? `🏆 Забрать (${money(car.min_rating)} 🏆)`
        : `🔒 Нужно ${money(car.min_rating)} 🏆 (у тебя ${money(myR)})`;
      btn.className = 'btn primary full';
    } else {
      const needLvl = car.min_level || 1;
      const myLvl = (u && u.level) || 1;
      btn.textContent = myLvl < needLvl
        ? `🔒 Нужен ур. ${needLvl} · ${money(car.price)} ₽`
        : `Купить · ${money(car.price)} ₽`;
      btn.className = 'btn primary full';
    }
    drawShowroom();
  }

  async function onShowroomAction() {
    const car = curShowroomCar(); if (!car || state.busy) return;
    state.busy = true;
    try {
      if (car.owned) {
        if (car.id !== state.user.selected_car_id) applyGarage(await API.selectCar(car.id));
        const idx = ownedCars().findIndex((c) => c.id === car.id);
        if (idx >= 0) state.idx = idx;
        TG.haptic('select');
        closeShowroom();
        return;
      }
      if ((car.price_crystals || 0) > 0) {
        const needLvl = car.min_level || 1;
        if ((state.user.level || 1) < needLvl) {
          TG.haptic('notify', 'error');
          toast(`Нужен уровень ${needLvl} (сейчас ${state.user.level || 1}).`);
          return;
        }
        if ((state.user.crystals || 0) < car.price_crystals) {
          TG.haptic('notify', 'error');
          toast(`Не хватает ${money(car.price_crystals - (state.user.crystals || 0))} 💎!`);
          return;
        }
        applyGarage(await API.buyCar(car.id));
        const idx = ownedCars().findIndex((c) => c.id === car.id);
        if (idx >= 0) state.idx = idx;
        TG.haptic('notify', 'success');
        toast(`💎 ${car.name} теперь в твоём гараже!`);
        closeShowroom();
      } else if ((car.min_rating || 0) > 0) {
        if ((state.user.rating || 0) < car.min_rating) {
          TG.haptic('notify', 'error');
          toast(`Нужно ${money(car.min_rating)} 🏆 кубков (у тебя ${money(state.user.rating || 0)}).`);
          return;
        }
        if (!confirm(`Забрать эксклюзив ${car.name}?\nВаши кубки откатятся в начало (1 000 🏆)!`)) return;
        applyGarage(await API.buyCar(car.id));
        const idx = ownedCars().findIndex((c) => c.id === car.id);
        if (idx >= 0) state.idx = idx;
        TG.haptic('notify', 'success');
        toast(`🏆 ${car.name} получена! Кубки откатились к 1 000 🏆.`, 3500);
        closeShowroom();
      } else {
        const needLvl = car.min_level || 1;
        if ((state.user.level || 1) < needLvl) {
          TG.haptic('notify', 'error');
          toast(`Нужен уровень ${needLvl} (сейчас ${state.user.level || 1}).`);
          return;
        }
        if (state.user.balance < car.price) {
          TG.haptic('notify', 'error');
          toast(`Не хватает ${money(car.price - state.user.balance)} ₽.`);
          return;
        }
        applyGarage(await API.buyCar(car.id));
        const idx = ownedCars().findIndex((c) => c.id === car.id);
        if (idx >= 0) state.idx = idx;
        TG.haptic('notify', 'success');
        toast(`🎉 ${car.name} теперь в твоём гараже!`);
        closeShowroom();
      }
    } catch (e) { toast(e.message); }
    finally { state.busy = false; }
  }

  // ---------- Ремонт авто (износ за 15 заездов) ----------
  let repairCarObj = null;
  function openRepairModal(car) {
    if (!car || !car.owned) return;
    repairCarObj = car;
    const maxW = car.max_wear || 15;
    const wear = car.wear || 0;
    const rem = Math.max(0, maxW - wear);
    if ($('rep-car-name')) $('rep-car-name').textContent = car.name;
    if ($('rep-wear-txt')) {
      $('rep-wear-txt').textContent = car.broken ? `⚠️ Сломана (0/${maxW})` : `Состояние: ${rem}/${maxW}`;
      $('rep-wear-txt').style.color = car.broken ? '#f87171' : (rem <= 4 ? '#fde047' : '#6ee7b7');
    }
    if ($('rep-wear-bar')) $('rep-wear-bar').style.width = `${Math.round((rem / maxW) * 100)}%`;
    const costR = car.repair_cost_rub || 500;
    const costC = car.repair_cost_crystals || 1;
    if ($('btn-repair-rub')) $('btn-repair-rub').textContent = `🔧 ${money(costR)} ₽`;
    if ($('btn-repair-cryst')) $('btn-repair-cryst').textContent = `💎 ${costC} 💎`;
    refreshAdsUI();
    $('repair-modal').classList.remove('hidden');
    TG.haptic('select');
  }

  async function doRepairCar(currency) {
    if (!repairCarObj || state.busy) return;
    state.busy = true;
    try {
      const g = await API.repairCar(repairCarObj.id, currency);
      applyGarage(g);
      $('repair-modal').classList.add('hidden');
      TG.haptic('notify', 'success');
      toast(`🔧 ${repairCarObj.name} полностью отремонтирована (15/15)!`, 3000);
    } catch (e) {
      TG.haptic('notify', 'error');
      toast(e.message, 3200);
    } finally { state.busy = false; }
  }

  // ---------- подбор соперника ----------
  async function openRaceSetup() {
    if (state.busy) return;
    const car = curCar();
    const raceCar = (car && car.owned) ? car : selectedCar();
    if (raceCar && raceCar.broken) {
      openRepairModal(raceCar);
      toast('🔧 Машина сломана! Почини её перед выездом.');
      return;
    }
    state.busy = true;
    try {
      if (car && car.owned && car.id !== state.user.selected_car_id) applyGarage(await API.selectCar(car.id));
    } catch (e) { toast(e.message); state.busy = false; return; }
    state.busy = false;
    EngineAudio.ensure();
    syncSetupUI();
    if ($('drag-settings-panel')) $('drag-settings-panel').classList.add('hidden');
    if ($('btn-drag-settings')) $('btn-drag-settings').classList.remove('active');
    show('match');
    $('match-setup').classList.remove('hidden');
    $('match-searching').classList.add('hidden');
    $('match-found').classList.add('hidden');
    state.match = null;
    state.raceStarted = false;
    TG.backButton(backToGarage);
  }

  async function goMatch() {
    if (state.busy) return;
    const car = curCar();
    state.busy = true;
    try {
      if (car && car.owned && car.id !== state.user.selected_car_id) applyGarage(await API.selectCar(car.id));
    } catch (e) { toast(e.message); state.busy = false; return; }
    state.busy = false;
    EngineAudio.ensure(); // разблокировка WebAudio жестом пользователя
    if (state.match && state.match.my_car) EngineAudio.preload(state.match.my_car);
    show('match');
    $('match-setup').classList.add('hidden');
    $('match-searching').classList.remove('hidden');
    $('match-found').classList.add('hidden');
    state.match = null;
    state.raceStarted = false;
    TG.backButton(backToGarage);
    try {
      const req = { distance: state.distance, free_race: Boolean(state.freeRace) };
      const [m] = await Promise.all([API.findOpponent(req), sleep(300)]);
      state.match = m;
      renderMatch(m);
      TG.haptic('notify', 'success');
    } catch (e) {
      toast(e.message);
      backToGarage();
    }
  }

  function renderMatch(m) {
    const u = state.user, o = m.opponent;
    const tod = m.tod || 'day';
    setAvatar($('vs-me-avatar'), u.photo_url, u.first_name);
    $('vs-me-name').textContent = u.first_name;
    $('vs-me-rating').textContent = `🏆 ${u.rating}`;
    $('vs-me-carname').textContent = m.player_car.name;
    const mp = $('vs-me-plate'); mp.innerHTML = '';
    if (u.plate) mp.append(renderPlateEl(u.plate, true));

    setAvatar($('vs-opp-avatar'), o.photo_url, o.name);
    $('vs-opp-name').textContent = o.name + (o.username ? ` @${o.username}` : '');
    $('vs-opp-rating').textContent = `🏆 ${o.rating}`;
    $('vs-opp-carname').textContent = m.opponent_car.name;
    const fmtDist = (d) => d >= 4000 ? '4 км' : `${d || 402} м`;
    $('vs-opp-time').textContent = m.is_boss && m.boss
      ? `«${m.boss.quote}» · ⏱ ${m.ghost.finish_time.toFixed(3)} с`
      : `Время призрака (${fmtDist(m.distance)}): ${m.ghost.finish_time.toFixed(3)} с`;
    const op = $('vs-opp-plate'); op.innerHTML = '';
    if (o.plate) op.append(renderPlateEl(o.plate, true));

    const matchEnv = (m.is_boss && m.env) ? m.env : state.env;
    $('vs-label').textContent = m.is_boss && m.boss ? `👑 БОСС #${m.boss.id}` : (m.is_free ? '🆓 СВОБОДНЫЙ' : (m.is_duel ? '⚔️ ДУЭЛЬ ⚔️' : 'VS'));
    $('vs-meta').textContent = `🏁 ${fmtDist(m.distance)} · ${ENV_LABELS[matchEnv] || ''} · ${TOD_LABELS[tod] || ''} · ${WEATHER_LABELS[m.weather] || '☀️ Ясно'}`;

    const stEl = $('vs-stakes');
    if (stEl) {
      if (m.is_boss) {
        stEl.className = 'vs-stakes even';
        stEl.textContent = '👑 Босс · при поражении кубки не снимаются';
      } else if (m.is_free) {
        stEl.className = 'vs-stakes free';
        stEl.textContent = '🆓 Свободный заезд · кубки не меняются';
      } else if (m.difficulty_label) {
        const wTxt = `+${m.preview_win_delta || 0} 🏆`;
        const lVal = Number(m.preview_loss_delta || 0);
        const lTxt = lVal < 0 ? `${lVal} 🏆` : '0 🏆 (порог 🛡️)';
        const lgTxt = m.league ? `${m.league.icon} ${m.league.name} · ` : '';
        stEl.className = `vs-stakes ${m.difficulty || 'even'}`;
        stEl.textContent = `${lgTxt}${m.difficulty_label} · ${wTxt} / ${lTxt}`;
      } else {
        stEl.className = 'vs-stakes hidden';
      }
    }
    const mb = $('btn-match-back');
    if (mb) mb.textContent = (m.is_free || m.is_boss) ? 'Назад' : 'Назад (−5 🏆)';

    $('match-setup').classList.add('hidden');
    $('match-searching').classList.add('hidden');
    $('match-found').classList.remove('hidden');
    TG.backButton(cancelMatchAndBack);
    requestAnimationFrame(() => {
      const lights = TOD_LIGHTS[tod] || 0;
      for (const [id, car] of [['vs-me-car', m.player_car], ['vs-opp-car', m.opponent_car]]) {
        const { ctx, w, h } = fitCanvas($(id));
        drawCarCentered(ctx, car.code, w, h, 0.7, 0.78, 0.92, { tuning: car.tuning, lights });
      }
    });
  }

  async function cancelMatchAndBack() {
    const m = state.match;
    if (!m || !m.match_id || state.raceStarted) { backToGarage(); return; }
    if (state.busy) return;
    state.busy = true;
    try {
      const r = await API.cancelMatch(m.match_id);
      if (r && r.user) {
        state.user = r.user;
        renderUser();
        renderCar();
      }
      if (r && r.penalty) toast('⚠️ Побег с заезда: винстрик сброшен, −5 🏆', 3200);
    } catch (_) {}
    state.busy = false;
    state.match = null;
    backToGarage();
  }

  function backToGarage() {
    state.raceStarted = false;
    if (race) race.stop();
    if (chase) chase.stop();
    if (offroad) { offroad.stop(); offroad = null; }
    TG.backButton(null);
    show('garage');
  }

  // ---------- Энергия и Режим «🏔️ Бездорожье» ----------
  function refreshEnergyUI() {
    const u = state.user; if (!u) return;
    const e = getLiveEnergy();
    if ($('player-energy')) $('player-energy').textContent = e.cur;
    if ($('off-en-txt')) $('off-en-txt').textContent = `${e.cur}/${e.max}`;
    if ($('chase-en-txt')) $('chase-en-txt').textContent = `${e.cur}/${e.max}`;
    if ($('en-cur-txt')) $('en-cur-txt').textContent = `⚡ ${e.cur} / ${e.max}`;
    if ($('en-bar')) $('en-bar').style.width = `${Math.min(100, (e.cur / e.max) * 100)}%`;
    const costC = u.energy_refill_crystals || 30;
    const regen = u.energy_regen_sec || 90;
    if ($('en-timer-txt')) {
      if (e.cur >= e.max) $('en-timer-txt').textContent = 'Бак энергии полон!';
      else {
        const fullSec = e.nextSec + Math.max(0, e.max - e.cur - 1) * regen;
        $('en-timer-txt').textContent = `+1 ⚡ через ${fmtSec(e.nextSec)} · до 100 ⚡: ${fmtSec(fullSec)}`;
      }
    }
    const rBtn = $('btn-energy-refill');
    if (rBtn) {
      rBtn.disabled = e.cur >= e.max;
      rBtn.textContent = e.cur >= e.max ? '⚡ Энергия полная (100/100)' : `⚡ Пополнить до ${e.max} ⚡ · ${costC} 💎`;
    }
    refreshAdsUI();
  }

  function refreshAdsUI() {
    const u = state.user;
    if (!u) return;
    const ads = u.ads || { counts: {}, limits: { energy: null, repair: 15, crystals: 10, coins: 3, rub_x2: 3, trophy_shield: 5 } };
    const cnt = ads.counts || {};
    const lim = ads.limits || { energy: null, repair: 15, crystals: 10, coins: 3, rub_x2: 3, trophy_shield: 5 };
    const rem = (k) => (lim[k] == null ? Infinity : Math.max(0, (lim[k] || 0) - (cnt[k] || 0)));

    const x2Sec = getLiveRubX2Sec();
    const x2Pill = $('rub-x2-pill');
    if (x2Pill) {
      x2Pill.classList.toggle('hidden', x2Sec <= 0);
      if (x2Sec > 0) x2Pill.textContent = `🔥×2₽ ${fmtSec(x2Sec)}`;
    }
    const x2Note = $('ad-rubx2-timer');
    if (x2Note) {
      x2Note.classList.toggle('hidden', x2Sec <= 0);
      if (x2Sec > 0) x2Note.textContent = `🔥 Бустер ×2 ₽ активен: ${fmtSec(x2Sec)}`;
    }

    const e = getLiveEnergy();
    const bEn = $('btn-ad-energy');
    if (bEn) {
      const enLim = lim.energy;
      const r = rem('energy');
      bEn.disabled = r <= 0 || e.cur >= e.max;
      bEn.textContent = r <= 0
        ? `📺 Лимит энергии на сегодня (0/${enLim})`
        : (e.cur >= e.max
          ? '⚡ Энергия полная (100/100)'
          : (enLim == null ? '📺 Восстановить 100 ⚡ за рекламу' : `📺 Восстановить 100 ⚡ за рекламу (${r}/${enLim})`));
    }
    const bCo = $('btn-ad-coins');
    if (bCo) {
      const r = rem('coins');
      bCo.disabled = r <= 0;
      bCo.textContent = r <= 0
        ? `📺 Лимит 5 000 ₽ на сегодня (0/${lim.coins || 3})`
        : `📺 +5 000 ₽ за рекламу (${r}/${lim.coins || 3})`;
    }
    const bX2 = $('btn-ad-rubx2');
    if (bX2) {
      const r = rem('rub_x2');
      bX2.disabled = r <= 0;
      bX2.textContent = r <= 0
        ? `🔥 Лимит ×2 ₽ на сегодня (0/${lim.rub_x2 || 3})`
        : (x2Sec > 0 ? `🔥 Продлить ×2 ₽ (+5 мин) (${r}/${lim.rub_x2 || 3})` : `🔥 ×2 ₽ за заезды на 5 мин (${r}/${lim.rub_x2 || 3})`);
    }
    const bCr = $('btn-ad-crystals');
    if (bCr) {
      const r = rem('crystals');
      bCr.disabled = r <= 0;
      bCr.textContent = r <= 0
        ? `📺 Лимит кристаллов на сегодня (0/${lim.crystals || 10})`
        : `📺 +2 💎 за рекламу (${r}/${lim.crystals || 10})`;
    }
    const bRp = $('btn-ad-repair');
    if (bRp) {
      const r = rem('repair');
      bRp.disabled = r <= 0;
      bRp.textContent = r <= 0 ? '📺 Лимит ремонтов на сегодня исчерпан' : '📺 Починить бесплатно за рекламу';
    }
    const bSh = $('btn-ad-trophy-shield');
    if (bSh && !bSh.classList.contains('hidden')) {
      const r = rem('trophy_shield');
      const limSh = lim.trophy_shield || 5;
      if (state.lastTrophySaved) {
        bSh.disabled = true;
        bSh.textContent = `🛡️ Кубки спасены (+${state.lastLossTrophies} 🏆)`;
      } else if (r <= 0) {
        bSh.disabled = true;
        bSh.textContent = `🛡️ Лимит спасения кубков (0/${limSh})`;
      } else {
        bSh.disabled = false;
        bSh.textContent = `🛡️ Вернуть +${state.lastLossTrophies} 🏆 за рекламу (${r}/${limSh})`;
      }
    }
  }

  async function watchRewardedAd(rewardType, carId = null, sessionId = null, value = null) {
    if (state.busy) return null;
    state.busy = true;
    try {
      const prep = await API.adsPrepare(rewardType, carId, sessionId, value);
      const blockId = String(prep.block_id || (state.user && state.user.adsgram_block_id) || '66500');
      const isLocalDev = /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
      if (window.Adsgram && typeof window.Adsgram.init === 'function') {
        if (!adsgramCtrl || adsgramCtrlBlock !== blockId) {
          adsgramCtrl = window.Adsgram.init({ blockId });
          adsgramCtrlBlock = blockId;
        }
        try {
          await adsgramCtrl.show();
        } catch (adErr) {
          const d = (adErr && (adErr.description || adErr.message)) || '';
          toast(d ? `Реклама не завершена: ${d}` : 'Реклама пока недоступна или не досмотрена', 3500);
          return null;
        }
      } else if (!isLocalDev) {
        toast('Рекламный модуль Adsgram ещё загружается, попробуй через пару секунд', 3200);
        return null;
      }

      let res = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          res = await API.adsClaim(rewardType, carId, sessionId, value);
          break;
        } catch (ce) {
          lastErr = ce;
          if (/Ожидаем подтверждение|409/.test(ce.message || '') && attempt < 5) {
            await sleep(750);
            continue;
          }
          throw ce;
        }
      }
      if (!res) throw lastErr || new Error('Не удалось подтвердить просмотр рекламы');

      if (res.garage) {
        applyGarage(res.garage);
        if (rewardType === 'repair' && $('repair-modal')) $('repair-modal').classList.add('hidden');
      } else if (res.user) {
        state.user = res.user;
        energyAnchorMs = Date.now();
        rubX2AnchorMs = Date.now();
        renderUser();
        if ($('modal-crystals')) $('modal-crystals').textContent = `${money(state.user.crystals)} 💎`;
        refreshEnergyUI();
      }
      EngineAudio.flipFanfare();
      TG.haptic('notify', 'success');
      toast(res.message || 'Награда получена!', 3600);
      return res;
    } catch (e) {
      TG.haptic('notify', 'error');
      toast(e.message || 'Не удалось получить награду', 3500);
      return null;
    } finally {
      state.busy = false;
      refreshAdsUI();
    }
  }

  // ---------- Промокоды ----------
  function renderPromoUsed() {
    const used = (state.user && state.user.used_promos) || [];
    const wrap = $('promo-used-wrap'), list = $('promo-used-list');
    if (!wrap || !list) return;
    if (!used.length) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    list.innerHTML = '';
    used.forEach((c) => {
      const p = document.createElement('span');
      p.className = 'promo-pill';
      p.textContent = `✓ ${String(c).toUpperCase()}`;
      list.append(p);
    });
  }

  function openPromoModal() {
    const inp = $('promo-input'), res = $('promo-result');
    if (inp) inp.value = '';
    if (res) { res.textContent = ''; res.classList.add('hidden'); res.classList.remove('err'); }
    renderPromoUsed();
    $('promo-modal').classList.remove('hidden');
    TG.haptic('select');
    if (inp) setTimeout(() => inp.focus(), 120);
  }

  async function redeemPromoCode() {
    if (state.busy) return;
    const inp = $('promo-input'), resEl = $('promo-result'), btn = $('btn-promo-redeem');
    const code = ((inp && inp.value) || '').trim().toUpperCase();
    if (!code) {
      toast('Введи промокод');
      if (inp) inp.focus();
      return;
    }
    state.busy = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Проверка…'; }
    try {
      const r = await API.redeemPromo(code);
      if (r.user) {
        state.user = r.user;
        energyAnchorMs = Date.now();
        renderUser();
        refreshEnergyUI();
      }
      const parts = [];
      if (r.coins > 0) parts.push(`+${money(r.coins)} ₽`);
      if (r.crystals > 0) parts.push(`+${money(r.crystals)} 💎`);
      if (r.energy > 0) parts.push(`+${r.energy} ⚡`);
      const txt = `🎉 Промокод ${r.code} активирован! ${parts.join(' · ')}`;
      if (resEl) { resEl.textContent = txt; resEl.classList.remove('hidden', 'err'); }
      if (inp) inp.value = '';
      renderPromoUsed();
      EngineAudio.flipFanfare();
      TG.haptic('notify', 'success');
      toast(txt, 4000);
    } catch (e) {
      const msg = e.message || 'Не удалось активировать промокод';
      if (resEl) { resEl.textContent = `⚠️ ${msg}`; resEl.classList.remove('hidden'); resEl.classList.add('err'); }
      TG.haptic('notify', 'error');
      toast(msg, 3200);
    } finally {
      state.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = '🎁 Активировать'; }
    }
  }

  function openEnergyModal() {
    refreshEnergyUI();
    $('energy-modal').classList.remove('hidden');
    TG.haptic('select');
  }

  async function refillEnergyNow() {
    if (state.busy) return;
    state.busy = true;
    try {
      const r = await API.refillEnergy();
      state.user = r.user;
      energyAnchorMs = Date.now();
      renderUser();
      refreshEnergyUI();
      TG.haptic('notify', 'success');
      toast(`⚡ Энергия восстановлена до 100 ⚡ за ${r.crystals_spent} 💎!`);
    } catch (e) {
      TG.haptic('notify', 'error');
      toast(e.message);
    } finally { state.busy = false; }
  }

  function openOffroadSetup() {
    if (!state.user) return;
    refreshEnergyUI();
    if ($('off-best-txt')) $('off-best-txt').textContent = `${money(state.user.best_offroad_m || 0)} м`;
    document.querySelectorAll('#offroad-biome-opts .setup-opt').forEach((b) =>
      b.classList.toggle('active', b.dataset.biome === offroadBiome));
    const e = getLiveEnergy();
    const cost = (state.user && state.user.offroad_energy_cost) || 20;
    const hasEn = e.cur >= cost;
    const goBtn = $('btn-offroad-go');
    if (goBtn) {
      goBtn.textContent = hasEn ? `🏔️ В БЕЗДОРОЖЬЕ · −${cost} ⚡` : '🏔️ ЕХАТЬ БЕЗ ЭНЕРГИИ (без ₽)';
    }
    const car = curCar() || selectedCar();
    if (car && $('off-car-tip')) {
      const t = car.tuning || {};
      const offSum = (t.off_tires || 0) + (t.off_gearbox || 0) + (t.off_susp || 0) + (t.off_snorkel || 0) + (t.off_bumper || 0);
      if (!hasEn) {
        $('off-car-tip').textContent = `⚡ Энергии мало (${e.cur}/${cost} ⚡) — можно кататься бесплатно, но рубли и XP даются только за −${cost} ⚡!`;
      } else {
        $('off-car-tip').textContent = offSum > 0
          ? `🚜 ${car.name}: оффроуд-тюнинг активен (${offSum}/15 ур.) — готов месить грязь!`
          : `💡 ${car.name}: загляни в «Тюнинг → 🏔️ Оффроуд», чтобы поставить грязевую резину и лифт!`;
      }
    }
    $('offroad-setup-modal').classList.remove('hidden');
    TG.haptic('select');
  }

  async function startOffroadGame() {
    if (state.busy) return;
    state.busy = true;
    EngineAudio.ensure(); // синхронно в обработчике клика, чтобы WebView разблокировал звук!
    try {
      // Если предыдущий заезд ещё докатывает сохранение в фоне — дожидаемся (обычно 100–200 мс)
      if (offroadSavePromise) { await offroadSavePromise; offroadSavePromise = null; }
      const car = curCar();
      if (car && car.owned && car.id !== state.user.selected_car_id) applyGarage(await API.selectCar(car.id));
      const reqBiome = offroadBiome === 'random' ? '' : offroadBiome;
      const sess = await API.offroadStart(reqBiome);
      offroadSession = sess;
      state.user = sess.user;
      energyAnchorMs = Date.now();
      renderUser();
      $('offroad-setup-modal').classList.add('hidden');
      EngineAudio.ensure();
      EngineAudio.start(sess.car);
      show('offroad');
      TG.backButton(() => { if (offroad) offroad.finishRun('exit'); });
      if (offroad) offroad.stop();
      if ($('offroad-revive-modal')) $('offroad-revive-modal').classList.add('hidden');
      offroad = new OffroadGame($('offroad-canvas'), {
        car: sess.car,
        plate: state.user && state.user.plate,
        seed: sess.seed,
        biome: sess.biome,
        tod: sess.tod,
        isNight: Boolean(sess.is_night || sess.tod === 'night'),
        withReward: sess.with_reward !== false,
        bestRecordM: sess.best_offroad_m || 0,
        level: (state.user && state.user.level) || 1,
        onOfferRevive: openOffroadReviveModal,
      }, onOffroadFinish);
      offroad.start();
      if (sess.is_night || sess.tod === 'night') {
        toast('🌙 Ночная трасса! Видно только в свете фар · награда +20% ₽!', 3400);
      }
      TG.haptic('impact', 'medium');
    } catch (e2) {
      toast(e2.message);
    } finally { state.busy = false; }
  }

  function openOffroadReviveModal(reason, snap) {
    if ($('offrev-title')) $('offrev-title').textContent = reason === 'flip' ? '💥 ПЕРЕВОРОТ!' : '⛽ КОНЧИЛСЯ БЕНЗИН!';
    if ($('offrev-dist')) $('offrev-dist').textContent = `${money(snap.distance || 0)} м`;
    if ($('offrev-coins')) $('offrev-coins').textContent = `+${money(snap.coins_rub || 0)} ₽`;
    if ($('offroad-revive-modal')) $('offroad-revive-modal').classList.remove('hidden');
  }

  async function doOffroadRevive() {
    if (!offroad || !offroadSession) return;
    const res = await watchRewardedAd('offroad_revive', null, offroadSession.session_id);
    if (res && offroad) {
      if ($('offroad-revive-modal')) $('offroad-revive-modal').classList.add('hidden');
      offroad.revive();
    }
  }

  function declineOffroadRevive() {
    if ($('offroad-revive-modal')) $('offroad-revive-modal').classList.add('hidden');
    if (offroad) offroad.declineRevive();
  }

  /** Точная копия серверного offroad_payout для моментального (0 мс) показа награды до ответа БД */
  function estimateOffroadPayout(distance, coinsRub, flips, car, user, isNight = false) {
    const d = Math.max(0, Math.floor(distance || 0));
    if (d <= 0) return { total: 0, dist_rub: 0, cp_rub: 0, coins_rub: 0, flips_rub: 0, night_bonus_rub: 0, flips: 0, checkpoints: 0, xp: 0 };
    const OFF_M = { M: 1.05, D: 1.15, C: 1.35, B: 1.60, A: 1.85, S: 2.05, X: 2.35 };
    const CLS_M = { M: 1.0, D: 1.0, C: 1.3, B: 1.7, A: 2.1, S: 2.5, X: 3.2 };
    const cls = (car && car.car_class) || 'D';
    const lvl = Math.max(1, (user && user.level) || 1);
    const lvlM = Math.round((1.0 + 0.08 * (lvl - 1)) * 100) / 100;
    const cBonus = Math.max(0, Number(car && car.coin_bonus) || 0);
    const b1 = Math.min(d, 300) * 1.6;
    const b2 = Math.max(0, Math.min(d, 800) - 300) * 2.4;
    const b3 = Math.max(0, d - 800) * 3.5;
    const mult = (OFF_M[cls] || 1.15) * lvlM * (1.0 + cBonus);
    let dist_rub = Math.floor((b1 + b2 + b3) * mult);
    const cp_cnt = Math.floor(d / 250);
    let cp_rub = Math.floor(cp_cnt * 160 * mult);
    const rawC = 2.5 * Math.pow(1.155, Math.min(30, lvl) - 1);
    const cBase = rawC < 20 ? Math.max(2, Math.round(rawC)) : (rawC < 100 ? Math.round(rawC / 5) * 5 : Math.round(rawC / 10) * 10);
    const safeCoins = Math.min(Math.max(0, Math.floor(coinsRub || 0)), Math.floor(d * (cBase * 0.16) + cBase * 10 + 80));
    const safeFlips = Math.min(Math.max(0, Math.floor(flips || 0)), Math.max(1, Math.floor(d / 55)));
    let flips_rub = Math.floor(safeFlips * 450 * Math.max(1.0, lvlM * 0.75));
    let coins_scaled = Math.floor(safeCoins * Math.max(1.0, 1.0 + cBonus));
    let total = dist_rub + cp_rub + coins_scaled + flips_rub;
    let night_bonus_rub = 0;
    if (isNight && total > 0) {
      night_bonus_rub = Math.round(total * 0.20);
      total += night_bonus_rub;
    }
    let xp = Math.floor((18 + d * 0.22 + cp_cnt * 25 + safeFlips * 15) * (CLS_M[cls] || 1.0));
    if (total > 0 && getLiveRubX2Sec() > 0) {
      total *= 2; dist_rub *= 2; cp_rub *= 2; coins_scaled *= 2; flips_rub *= 2; night_bonus_rub *= 2;
    }
    if (xp > 0 && user && user.xp_boost_x2) xp *= 2;
    return { total, dist_rub, cp_rub, coins_rub: coins_scaled, flips_rub, night_bonus_rub, flips: safeFlips, checkpoints: cp_cnt, xp };
  }

  function renderOffroadResultUI({ distance, payout, breakdown, rewarded, isRecord, bestM, leveledUp, level, energy, maxEnergy, costE, isNight }) {
    const b = breakdown || {};
    $('offres-dist').textContent = `${money(distance)} м`;
    $('offres-dist-rub').textContent = rewarded ? `+${money((b.dist_rub || 0) + (b.cp_rub || 0))} ₽` : '0 ₽ (без энергии)';
    $('offres-coins-rub').textContent = rewarded ? `+${money(b.coins_rub || 0)} ₽` : '0 ₽';
    $('offres-flips').textContent = `${b.flips || 0}` + (rewarded && (b.flips_rub || 0) > 0 ? ` (+${money(b.flips_rub)} ₽)` : '');
    const nightRow = $('offres-night-row');
    if (nightRow) {
      const nb = b.night_bonus_rub || 0;
      nightRow.classList.toggle('hidden', !isNight);
      if ($('offres-night-rub')) $('offres-night-rub').textContent = rewarded ? `+${money(nb)} ₽` : '0 ₽';
    }
    $('offres-xp').textContent = rewarded ? `+${money(b.xp || 0)} XP` : '0 XP';
    $('offres-payout').textContent = rewarded ? `+${money(payout)} ₽` : '0 ₽ (без ₽)';
    $('offres-record').classList.toggle('hidden', !isRecord);
    $('offres-sub').textContent = !rewarded
      ? `Заезд без энергии — рубли ₽ не начислены · Рекорд: ${money(bestM)} м`
      : (leveledUp
        ? `⭐ Новый уровень ${level}! Рекорд: ${money(bestM)} м`
        : `${isNight ? '🌙 Ночной рейд (+20% ₽) · ' : ''}Рекорд: ${money(bestM)} м · ⚡ ${energy}/${maxEnergy}`);
    const againOffBtn = $('btn-offres-again');
    if (againOffBtn) {
      againOffBtn.textContent = energy >= costE ? `🏔️ Ещё (−${costE} ⚡)` : '🏔️ Ещё (без ₽)';
    }
  }

  async function onOffroadFinish(res) {
    if ($('offroad-revive-modal')) $('offroad-revive-modal').classList.add('hidden');
    EngineAudio.stop();
    TG.backButton(null);
    const sess = offroadSession;
    offroad = null;
    show('garage');
    const REASON_TITLES = {
      fuel: '⛽ КОНЧИЛСЯ БЕНЗИН!',
      flip: '🙃 ПЕРЕВЕРНУЛСЯ НА КРЫШУ!',
      exit: '🏁 ЗАЕЗД ЗАВЕРШЁН!',
    };
    $('offres-title').textContent = REASON_TITLES[res.reason] || '🏁 ЗАЕЗД ЗАВЕРШЁН!';
    $('offres-title').style.color = res.reason === 'flip' ? '#fbbf24' : 'var(--green)';

    // Моментальный (0 мс) расчёт и показ награды — сервер следом подтверждает и сохраняет в БД
    const rewarded = sess ? (sess.with_reward !== false) : true;
    const sessNight = Boolean(sess && (sess.is_night || sess.tod === 'night'));
    const est = rewarded
      ? estimateOffroadPayout(res.distance, res.coins_rub, res.flips, sess && sess.car, state.user, sessNight)
      : { total: 0, dist_rub: 0, cp_rub: 0, coins_rub: 0, flips_rub: 0, night_bonus_rub: 0, flips: res.flips || 0, xp: 0 };
    const prevBest = (state.user && state.user.best_offroad_m) || (sess && sess.best_offroad_m) || 0;
    const estBest = Math.max(prevBest, Math.floor(res.distance || 0));
    const liveE = getLiveEnergy();
    const costE = (state.user && state.user.offroad_energy_cost) || 20;
    renderOffroadResultUI({
      distance: Math.floor(res.distance || 0),
      payout: est.total,
      breakdown: est,
      rewarded,
      isRecord: (res.distance || 0) > prevBest && (res.distance || 0) >= 20,
      bestM: estBest,
      leveledUp: false,
      level: (state.user && state.user.level) || 1,
      energy: liveE.cur,
      maxEnergy: liveE.max,
      costE,
      isNight: sessNight,
    });
    $('offroad-result-modal').classList.remove('hidden');
    if (!sess) return;

    const saveTask = (async () => {
      try {
        const r = await API.offroadFinish({
          session_id: sess.session_id,
          distance: res.distance,
          coins_rub: res.coins_rub,
          flips: res.flips,
          reason: res.reason,
        });
        if (r.user_patch && state.user) {
          state.user = { ...state.user, ...r.user_patch };
        } else if (r.user) {
          state.user = r.user;
        }
        energyAnchorMs = Date.now();
        rubX2AnchorMs = Date.now();
        renderUser();
        renderOffroadResultUI({
          distance: r.distance,
          payout: r.payout,
          breakdown: r.breakdown,
          rewarded: r.with_reward !== false,
          isRecord: r.is_record,
          bestM: r.best_offroad_m,
          leveledUp: r.leveled_up,
          level: r.level,
          energy: state.user.energy,
          maxEnergy: state.user.max_energy || 100,
          costE: state.user.offroad_energy_cost || 20,
          isNight: Boolean(r.is_night || sessNight),
        });
        if (r.new_achievements && r.new_achievements.length) {
          const names = r.new_achievements.map((a) => `${a.icon} ${a.title} (+${a.reward} 💎)`).join(', ');
          toast(`🏅 Новая ачивка: ${names}! Забери в Заданиях`, 4500);
        }
        API.garage().then(applyGarage).catch(() => {});
      } catch (e) {
        toast('Ошибка сохранения заезда: ' + e.message, 3500);
      }
    })();
    offroadSavePromise = saveTask;
    await saveTask;
    if (offroadSavePromise === saveTask) offroadSavePromise = null;
  }

  // ---------- Режим «Погоня от ДПС» ----------
  function openChaseSetup() {
    if (!state.user) return;
    refreshEnergyUI();
    const bal = Math.max(0, state.user.balance || 0);
    const maxBet = Math.floor(Math.min(50000, Math.floor(bal * 0.10)) / 100) * 100;
    const sl = $('chase-bet-slider');
    sl.min = '0';
    sl.max = String(maxBet);
    sl.step = maxBet >= 1000 ? '100' : '50';
    const defBet = maxBet >= 1000 ? Math.min(maxBet, 1000) : maxBet;
    sl.value = String(defBet);
    if ($('chase-bet-max')) $('chase-bet-max').textContent = `${money(maxBet)} ₽`;
    const updBet = () => {
      const v = Number(sl.value) || 0;
      if ($('chase-bet-val')) $('chase-bet-val').textContent = `${money(v)} ₽`;
      if ($('chase-bet-preview')) {
        $('chase-bet-preview').textContent = v > 0
          ? `2★: ${money(v * 2)} ₽ · 3★: ${money(v * 3)} ₽ · 5★: ${money(v * 5)} ₽`
          : 'Без ставки: получишь бонус за звёзды и дистанцию без риска потерять ₽';
      }
    };
    sl.oninput = updBet;
    updBet();
    $('chase-setup-modal').classList.remove('hidden');
    TG.haptic('select');
  }

  async function startChaseGame() {
    if (state.busy) return;
    const e = getLiveEnergy();
    const cost = (state.user && state.user.chase_energy_cost) || 30;
    if (e.cur < cost) {
      $('chase-setup-modal').classList.add('hidden');
      openEnergyModal();
      toast(`Для погони от ДПС нужно ${cost} ⚡ энергии! Подожди таймер или пополни за 💎.`);
      return;
    }
    state.busy = true;
    EngineAudio.ensure();
    try {
      const car = curCar();
      if (car && car.owned && car.id !== state.user.selected_car_id) applyGarage(await API.selectCar(car.id));
      const bet = Number($('chase-bet-slider').value) || 0;
      const sess = await API.chaseStart(bet);
      chaseSession = sess;
      state.user = sess.user;
      energyAnchorMs = Date.now();
      renderUser();
      refreshEnergyUI();
      $('chase-setup-modal').classList.add('hidden');
      EngineAudio.ensure();
      show('chase');
      TG.backButton(null);
      if (!chase) {
        chase = new ChaseScene($('chase-canvas'), {
          up: $('btn-lane-up'), down: $('btn-lane-down'),
          escape: $('btn-chase-escape'), sgu: $('btn-chase-sgu'),
        });
      }
      chase.start({ car: sess.car, bet: sess.bet, env: sess.env, tod: sess.tod }, onChaseEnd);
    } catch (e) {
      toast(e.message, 3200);
    } finally { state.busy = false; }
  }

  async function onChaseEnd(res) {
    const sess = chaseSession;
    show('garage');
    $('chase-result-modal').classList.remove('hidden');
    $('chres-title').textContent = res.escaped ? '🏃 ТЫ УШЁЛ ОТ ДПС!' : '💥 АВАРИЯ! ПОЙМАН ДПС';
    $('chres-title').style.color = res.escaped ? 'var(--green)' : 'var(--red)';
    $('chres-sub').textContent = res.escaped ? 'Подсчитываем добычу…' : (sess && sess.bet > 0 ? `Ставка ${money(sess.bet)} ₽ сгорела` : 'Повезёт в следующий раз!');
    $('chres-stars').textContent = '★'.repeat(res.stars || 1) + ` (×${res.stars || 1})`;
    $('chres-dist').textContent = `${money(res.distance || 0)} м`;
    $('chres-bet').textContent = `${money((sess && sess.bet) || 0)} ₽`;
    $('chres-payout').textContent = res.escaped ? '…' : '0 ₽';
    try {
      const r = await API.chaseFinish({
        session_id: sess.session_id, escaped: res.escaped, distance: res.distance,
      });
      state.user = r.user; renderUser();
      $('chres-stars').textContent = '★'.repeat(r.stars) + ` (×${r.stars})`;
      $('chres-dist').textContent = `${money(r.distance)} м`;
      $('chres-payout').textContent = r.escaped ? `+${money(r.payout)} ₽` : `−${money(r.bet)} ₽`;
      $('chres-payout').style.color = r.escaped ? 'var(--green)' : 'var(--red)';
      $('chres-sub').textContent = r.escaped
        ? (r.bet > 0 ? `Чистая прибыль: ${r.profit >= 0 ? '+' : ''}${money(r.profit)} ₽` : 'Чистый уход без потерь!')
        : (r.bet > 0 ? `Ты врезался и слил ставку ${money(r.bet)} ₽!` : 'Ты врезался — погоня окончена!');
      if (r.new_achievements && r.new_achievements.length) {
        const names = r.new_achievements.map((a) => `${a.icon} ${a.title} (+${a.reward} 💎)`).join(', ');
        toast(`🏅 Новая ачивка: ${names}! Забери в Заданиях`, 4500);
      }
      API.garage().then(applyGarage).catch(() => {});
    } catch (e) {
      toast('Ошибка сохранения погони: ' + e.message, 3500);
    }
  }

  // ---------- заезд ----------
  function startRace() {
    const m = state.match; if (!m) return;
    state.raceStarted = true;
    TG.backButton(null);
    show('race');
    if (!race) {
      race = new RaceScene($('race-canvas'), {
        gas: $('btn-gas'), up: $('btn-gear-up'), down: $('btn-gear-down'),
        nitro: $('btn-nitro'), sgu: $('btn-sgu'),
      });
    }
    race.start({
      car: m.player_car, oppCar: m.opponent_car, ghost: m.ghost,
      oppName: m.opponent.name, myPlate: state.user && state.user.plate, oppPlate: m.opponent.plate,
      env: (m.is_boss && m.env) ? m.env : state.env, tod: m.tod || 'day',
      distance: m.distance || 402, weather: m.weather || 'clear',
    }, onRaceEnd);
  }

  const LAUNCH_TXT = { perfect: 'Идеальный 🔥', spin: 'Пробуксовка', bog: 'Вялый', ok: 'Нормальный' };

  async function onRaceEnd(res) {
    const m = state.match;
    // локальный предварительный результат
    const localWin = res.finished && res.finishTime < res.ghostTime;
    fillResult({
      win: localWin, finish_time: res.finishTime, opponent_time: res.ghostTime,
      reward: null, rating_delta: null, valid: true,
    }, res, m);
    show('result');
    try {
      const r = await API.saveRace({
        match_id: m.match_id, finished: res.finished, finish_time: res.finishTime,
        telemetry: res.telemetry, perfect_shifts: res.perfectShifts,
        perfect_launch: res.launch === 'perfect',
        rare_events: res.rareEvents || [],
        trap_kmh: res.trapKmh || 0,
      });
      state.user = r.user;
      fillResult(r, res, m);
      TG.haptic('notify', r.win ? 'success' : 'error');
      if (r.new_achievements && r.new_achievements.length) {
        const names = r.new_achievements.map((a) => `${a.icon} ${a.title} (+${a.reward} 💎)`).join(', ');
        toast(`🏅 Новая ачивка: ${names}! Забери в Заданиях`, 4500);
      }
      API.garage().then(applyGarage).catch(() => {});
    } catch (e) {
      toast('Результат не сохранён: ' + e.message, 4000);
    }
  }

  function fillResult(r, res, m) {
    duelState.lastResultMode = false;
    const title = $('res-title');
    title.textContent = !res.finished ? 'СХОД' : (r.win ? (m.is_boss ? '👑 БОСС ПОВЕРЖЕН!' : 'ПОБЕДА!') : 'ПОРАЖЕНИЕ');
    title.className = r.win ? 'win' : 'lose';
    $('res-sub').textContent = r.valid === false && r.error ? `Заезд не засчитан: ${r.error}` :
      (r.is_free ? (r.win ? `Свободный заезд — ты сделал ${m.opponent.name}! (без кубков)` : `Свободный заезд — ${m.opponent.name} быстрее (кубки не сняты)`) :
        (r.win && r.boss_first_clear ? `Первая победа над боссом! +${r.crystals_gain} 💎 в копилку!` :
          r.win ? `Ты сделал ${m.opponent.name}!` :
            (m.is_boss ? `${m.opponent.name} сильнее — прокачай тачку! (кубки не сняты)` :
              (r.floor_protected ? `${m.opponent.name} быстрее · 🛡️ Несгораемый порог ${money(r.rating_floor || 0)} 🏆 защитил кубки!` : `${m.opponent.name} оказался быстрее`))));
    $('res-my-time').textContent = r.finish_time ? r.finish_time.toFixed(3) : '—';
    $('res-opp-name').textContent = m.opponent.name;
    $('res-opp-time').textContent = (r.opponent_time || res.ghostTime).toFixed(3);
    $('res-trap').textContent = res.finished ? `${Math.round(res.trapKmh)} км/ч` : '—';
    $('res-perfect').textContent = res.perfectShifts;
    $('res-launch').textContent = LAUNCH_TXT[res.launch] || '—';
    const ws = r.win_streak || 0, sm = r.streak_mult || 1;
    $('res-streak').textContent = ws > 0 ? `🔥 ${ws}${sm > 1 ? ` (×${sm})` : ''}` : '0';
    if ($('res-xp')) $('res-xp').textContent = r.xp_gain == null ? '…' : `+${r.xp_gain} XP`;
    $('res-money').textContent = r.reward == null ? '… ₽' : `+${money(r.reward)} ₽${r.rub_x2_active ? ' (🔥×2)' : ''}`;
    const rc = $('res-crystals');
    if (rc) {
      const cg = r.crystals_gain || 0;
      rc.classList.toggle('hidden', cg <= 0);
      if (cg > 0) rc.textContent = `+${cg} 💎`;
    }
    $('btn-again').textContent = m.is_boss ? '👑 К боссам' : 'Ещё заезд';
    const rd = $('res-rating');
    if (r.rating_delta == null) { rd.textContent = '… 🏆'; rd.className = 'reward rating'; }
    else if (r.is_free) { rd.textContent = '🆓 без 🏆'; rd.className = 'reward rating'; }
    else {
      const sb = r.streak_trophy_bonus > 0 ? ` (🔥+${r.streak_trophy_bonus})` : '';
      const fl = r.floor_protected && r.rating_delta === 0 ? ' (🛡️ порог)' : '';
      rd.textContent = `${r.rating_delta >= 0 ? '+' : ''}${r.rating_delta} 🏆${sb}${fl}`;
      rd.className = 'reward rating ' + (r.rating_delta >= 0 ? 'pos' : 'neg');
    }
    const lu = $('res-lvlup');
    if (lu) {
      lu.classList.toggle('hidden', !r.leveled_up);
      if (r.leveled_up) lu.textContent = `⭐ НОВЫЙ УРОВЕНЬ ${r.level}! Награда ×${r.level_mult}`;
    }
    $('res-pb').classList.toggle('hidden', !r.personal_best);
    state.lastGhostId = r.ghost_id || null;
    state.lastMatchId = r.match_id || (m && m.match_id) || null;
    state.lastLossTrophies = r.rating_delta < 0 ? Math.abs(r.rating_delta) : 0;
    state.lastTrophySaved = false;
    const bSh = $('btn-ad-trophy-shield');
    if (bSh) {
      const showShield = Boolean(r.can_save_trophies && state.lastMatchId && state.lastLossTrophies > 0);
      bSh.classList.toggle('hidden', !showShield);
      if (showShield) refreshAdsUI();
    }
    $('btn-res-duel').classList.remove('hidden');
  }

  async function doTrophyShieldAd() {
    if (!state.lastMatchId || state.lastTrophySaved || state.lastLossTrophies <= 0) return;
    const res = await watchRewardedAd('trophy_shield', null, state.lastMatchId);
    if (!res || !res.ok) return;
    state.lastTrophySaved = true;
    const rd = $('res-rating');
    if (rd) {
      rd.textContent = `🛡️ Спасено (+${res.saved_trophies || state.lastLossTrophies} 🏆)`;
      rd.className = 'reward rating pos';
    }
    refreshAdsUI();
  }

  function shareTelegramLink(url, text) {
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
    if (TG.wa && TG.wa.openTelegramLink) TG.wa.openTelegramLink(shareUrl);
    else window.open(shareUrl, '_blank');
  }

  function copyText(txt, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => toast(okMsg)).catch(() => prompt('Скопируй ссылку:', txt));
    } else prompt('Скопируй ссылку:', txt);
  }

  // ---------- Онлайн-дуэли 1×1 в реальном времени (WebSocket, 10 💎) ----------
  const duelSetup = { distance: 402, env: 'city', weather: 'random', tod: 'random' };
  const duelState = {
    token: null, role: null, uid: null, room: null, ws: null,
    pingTimer: null, myReady: false, racing: false, localRes: null, finished: false,
    reconnecting: false, lastResultMode: false,
  };

  function duelRoomLink(token) {
    const bot = (state.user && state.user.bot_username) || 'ColodkaProductionRacebot';
    return `https://t.me/${bot}?start=room_${token}`;
  }

  function closeDuelWs(clearToken = false) {
    if (duelState.pingTimer) { clearInterval(duelState.pingTimer); duelState.pingTimer = null; }
    if (duelState.ws) {
      const old = duelState.ws;
      duelState.ws = null;
      old.onclose = null;
      old.onerror = null;
      old.onmessage = null;
      try { old.close(); } catch (_) {}
    }
    if (clearToken) {
      duelState.token = null;
      duelState.room = null;
      duelState.role = null;
      duelState.myReady = false;
      duelState.racing = false;
      duelState.localRes = null;
      duelState.finished = false;
      duelState.reconnecting = false;
    }
  }

  function openDuelSetupModal() {
    document.querySelectorAll('#dl-setup-dist .setup-opt').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.dist) === duelSetup.distance));
    document.querySelectorAll('#dl-setup-env .setup-opt').forEach((b) =>
      b.classList.toggle('active', b.dataset.env === duelSetup.env));
    document.querySelectorAll('#dl-setup-weather .setup-opt').forEach((b) =>
      b.classList.toggle('active', b.dataset.w === duelSetup.weather));
    document.querySelectorAll('#dl-setup-tod .setup-opt').forEach((b) =>
      b.classList.toggle('active', b.dataset.tod === duelSetup.tod));
    $('duel-setup-modal').classList.remove('hidden');
    TG.haptic('select');
  }

  async function createDuelRoom(payWith = 'crystals') {
    if (state.busy) return;
    const mode = payWith === 'ad' ? 'ad' : 'crystals';
    const car = curCar();
    state.busy = true;
    try {
      if (car && car.owned && car.id !== state.user.selected_car_id) {
        applyGarage(await API.selectCar(car.id));
      }
      if (mode === 'ad') {
        const prep = await API.adsPrepare('duel_create');
        const blockId = String(prep.block_id || (state.user && state.user.adsgram_block_id) || '66500');
        if (window.Adsgram && typeof window.Adsgram.init === 'function') {
          if (!adsgramCtrl || adsgramCtrlBlock !== blockId) {
            adsgramCtrl = window.Adsgram.init({ blockId });
            adsgramCtrlBlock = blockId;
          }
          try {
            await adsgramCtrl.show();
          } catch (adErr) {
            const d = (adErr && (adErr.description || adErr.message)) || '';
            toast(d ? `Реклама не завершена: ${d}` : 'Реклама пока недоступна или не досмотрена', 3500);
            return;
          }
        } else {
          toast('Рекламный модуль Adsgram ещё загружается, попробуй через пару секунд', 3200);
          return;
        }
        let r = null;
        let lastErr = null;
        for (let attempt = 0; attempt < 6; attempt++) {
          try {
            r = await API.duelCreate({ ...duelSetup, pay_with: 'ad' });
            break;
          } catch (ce) {
            lastErr = ce;
            if (/Ожидаем подтверждение|409/.test(ce.message || '') && attempt < 5) {
              await sleep(750);
              continue;
            }
            throw ce;
          }
        }
        if (!r) throw lastErr || new Error('Не удалось подтвердить просмотр рекламы');
        if (r.user) { state.user = r.user; renderUser(); }
        $('duel-setup-modal').classList.add('hidden');
        TG.haptic('notify', 'success');
        enterDuelRoom(r.token, r.room, 'host');
        return;
      }
      const r = await API.duelCreate({ ...duelSetup, pay_with: 'crystals' });
      if (r.user) { state.user = r.user; renderUser(); }
      $('duel-setup-modal').classList.add('hidden');
      TG.haptic('notify', 'success');
      enterDuelRoom(r.token, r.room, 'host');
    } catch (e) {
      toast(e.message, 3500);
    } finally {
      state.busy = false;
      refreshAdsUI();
    }
  }

  function enterDuelRoom(token, initialRoom = null, initialRole = null) {
    closeDuelWs(true);
    EngineAudio.ensure();
    duelState.token = token;
    duelState.room = initialRoom;
    duelState.role = initialRole;
    duelState.uid = state.user ? state.user.telegram_id : null;
    duelState.lastResultMode = false;
    show('duel-lobby');
    TG.backButton(leaveDuelRoom);
    if (initialRoom) renderDuelLobby();
    connectDuelWs(token);
  }

  function connectDuelWs(token) {
    closeDuelWs(false);
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    const url = `${proto}${location.host}/ws/duel/${encodeURIComponent(token)}`;
    const ws = new WebSocket(url);
    duelState.ws = ws;
    if ($('dl-live-pill')) $('dl-live-pill').textContent = '🟡 Подключение…';

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', init_data: TG.initData || '' }));
      duelState.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 12000);
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      const t = msg.type;
      if (t === 'pong') return;
      if (t === 'joined') {
        duelState.role = msg.role;
        duelState.uid = msg.uid;
        duelState.room = msg.room;
        duelState.reconnecting = false;
        if ($('dl-live-pill')) $('dl-live-pill').textContent = '🟢 LIVE 1×1';
        renderDuelLobby();
      } else if (t === 'lobby') {
        duelState.room = msg.room;
        const me = duelState.role === 'host' ? msg.room.host : msg.room.guest;
        duelState.myReady = Boolean(me && me.ready);
        renderDuelLobby();
      } else if (t === 'start') {
        startLiveDuelRace(msg);
      } else if (t === 'opp_state') {
        if (race) race.pushOppState(msg);
      } else if (t === 'opp_sgu') {
        if (race) race.pushOppSgu();
      } else if (t === 'opp_finished') {
        if (race) race.pushOppFinished(msg.finish_time);
      } else if (t === 'opp_dc') {
        toast(`⚠️ Соперник потерял связь (ждём ${msg.grace_sec || 8} с)…`, 3500);
      } else if (t === 'opp_reconnected') {
        toast('🟢 Соперник переподключился!', 2000);
      } else if (t === 'result') {
        showLiveDuelResult(msg);
      } else if (t === 'cancelled') {
        closeDuelWs(true);
        if (race) race.stop();
        toast(msg.message || 'Комната закрыта', 4200);
        API.garage().then(applyGarage).catch(() => {});
        backToGarage();
      } else if (t === 'error') {
        closeDuelWs(true);
        if (race) race.stop();
        toast(msg.message || 'Ошибка онлайн-дуэли', 4200);
        backToGarage();
      }
    };

    ws.onclose = () => {
      if (duelState.pingTimer) { clearInterval(duelState.pingTimer); duelState.pingTimer = null; }
      if (duelState.ws !== ws) return;
      duelState.ws = null;
      if (duelState.token && !duelState.finished && (duelState.racing || state.screen === 'duel-lobby')) {
        if ($('dl-live-pill')) $('dl-live-pill').textContent = '🟠 Переподключение…';
        if (!duelState.reconnecting) {
          duelState.reconnecting = true;
          const tok = duelState.token;
          setTimeout(() => {
            if (duelState.token === tok && !duelState.finished && !duelState.ws) {
              connectDuelWs(tok);
            }
          }, 1200);
        }
      }
    };
  }

  function renderDuelLobby() {
    const r = duelState.room;
    if (!r) return;
    const fmtD = r.distance >= 4000 ? '4 км' : `${r.distance || 402} м`;
    $('dl-meta').textContent = `🏁 ${fmtD} · ${ENV_LABELS[r.env] || r.env} · ${TOD_LABELS[r.tod] || ''} · ${WEATHER_LABELS[r.weather] || ''}`;

    const h = r.host;
    if (h) {
      setAvatar($('dl-host-avatar'), h.photo_url, h.name);
      $('dl-host-name').textContent = h.name + (h.username ? ` @${h.username}` : '') + (duelState.role === 'host' ? ' (Ты)' : '');
      $('dl-host-rating').textContent = `🏆 ${h.rating} · ${h.car ? h.car.power : 0} л.с.`;
      $('dl-host-carname').textContent = h.car ? h.car.name : '—';
      const hp = $('dl-host-plate'); hp.innerHTML = '';
      if (h.plate) hp.append(renderPlateEl(h.plate, true));
      const hr = $('dl-host-ready');
      hr.textContent = h.ready ? '✅ ГОТОВ!' : (h.connected ? '⏳ Не готов' : '🟠 Переподключение…');
      hr.className = 'dl-ready-badge' + (h.ready ? ' ok' : '');
    }

    const g = r.guest;
    $('dl-guest-wait').classList.toggle('hidden', Boolean(g));
    $('dl-guest-info').classList.toggle('hidden', !g);
    if (g) {
      setAvatar($('dl-guest-avatar'), g.photo_url, g.name);
      $('dl-guest-name').textContent = g.name + (g.username ? ` @${g.username}` : '') + (duelState.role === 'guest' ? ' (Ты)' : '');
      $('dl-guest-rating').textContent = `🏆 ${g.rating} · ${g.car ? g.car.power : 0} л.с.`;
      $('dl-guest-carname').textContent = g.car ? g.car.name : '—';
      const gp = $('dl-guest-plate'); gp.innerHTML = '';
      if (g.plate) gp.append(renderPlateEl(g.plate, true));
      const gr = $('dl-guest-ready');
      gr.textContent = g.ready ? '✅ ГОТОВ!' : (g.connected ? '⏳ Не готов' : '🟠 Переподключение…');
      gr.className = 'dl-ready-badge' + (g.ready ? ' ok' : '');
    }

    const isHost = duelState.role === 'host';
    $('dl-share-row').classList.toggle('hidden', !isHost || Boolean(g));
    const refundCost = Number(r.cost_crystals || 0);
    $('btn-dl-leave').textContent = (isHost && refundCost > 0) ? `Выйти (+${refundCost} 💎)` : 'Выйти';
    const rBtn = $('btn-dl-ready');
    rBtn.disabled = !g;
    rBtn.textContent = !g ? 'Ждём соперника…' : (duelState.myReady ? '⏳ Отменить готовность' : '✅ ГОТОВ!');
    rBtn.className = duelState.myReady ? 'btn secondary' : 'btn primary';

    requestAnimationFrame(() => {
      const lights = TOD_LIGHTS[r.tod] || 0;
      if (h && h.car) {
        const { ctx, w, h: ch } = fitCanvas($('dl-host-car'));
        drawCarCentered(ctx, h.car.code, w, ch, 0.7, 0.78, 0.92, { tuning: h.car.tuning, lights });
      }
      if (g && g.car) {
        const { ctx, w, h: ch } = fitCanvas($('dl-guest-car'));
        drawCarCentered(ctx, g.car.code, w, ch, 0.7, 0.78, 0.92, { tuning: g.car.tuning, lights });
      }
    });
  }

  function toggleDuelReady() {
    if (!duelState.ws || duelState.ws.readyState !== WebSocket.OPEN) return;
    if (!duelState.room || !duelState.room.guest) return;
    duelState.myReady = !duelState.myReady;
    duelState.ws.send(JSON.stringify({ type: 'ready', ready: duelState.myReady }));
    TG.haptic('select');
    renderDuelLobby();
  }

  async function leaveDuelRoom() {
    if (state.busy) return;
    const tok = duelState.token;
    const isHost = duelState.role === 'host';
    if (!tok) { backToGarage(); return; }
    if (duelState.racing) {
      if (duelState.ws && duelState.ws.readyState === WebSocket.OPEN) {
        duelState.ws.send(JSON.stringify({ type: 'leave' }));
      }
      closeDuelWs(true);
      backToGarage();
      return;
    }
    state.busy = true;
    try {
      const r = await API.duelCancel(tok);
      if (r && r.user) { state.user = r.user; renderUser(); }
      if (isHost && r && r.crystals_refunded > 0) {
        toast(`💎 Возвращено ${r.crystals_refunded} 💎 — ссылка на дуэль отключена!`, 4200);
      } else {
        toast('Вы вышли из комнаты. Одноразовая ссылка отключена.', 3200);
      }
    } catch (_) {
      toast('Комната закрыта', 2400);
    } finally {
      state.busy = false;
      closeDuelWs(true);
      backToGarage();
    }
  }

  function startLiveDuelRace(msg) {
    duelState.racing = true;
    duelState.finished = false;
    duelState.localRes = null;
    TG.backButton(null);
    show('race');
    const me = duelState.role === 'host' ? msg.host : msg.guest;
    const opp = duelState.role === 'host' ? msg.guest : msg.host;
    if (!race) {
      race = new RaceScene($('race-canvas'), {
        gas: $('btn-gas'), up: $('btn-gear-up'), down: $('btn-gear-down'),
        nitro: $('btn-nitro'), sgu: $('btn-sgu'),
      });
    }
    const sendFinish = (res) => {
      duelState.localRes = res;
      if (duelState.ws && duelState.ws.readyState === WebSocket.OPEN) {
        duelState.ws.send(JSON.stringify({
          type: 'finish',
          finished: Boolean(res.finished),
          finish_time: res.finishTime,
          telemetry: res.telemetry,
          trap_kmh: res.trapKmh || 0,
          perfect_shifts: res.perfectShifts || 0,
          launch: res.launch || null,
        }));
      }
    };
    race.start({
      live: true,
      car: me.car,
      oppCar: opp.car,
      oppName: opp.name,
      myPlate: me.plate,
      oppPlate: opp.plate,
      env: msg.env || 'city',
      tod: msg.tod || 'day',
      distance: msg.distance || 402,
      weather: msg.weather || 'clear',
      onLiveState: (st) => {
        if (duelState.ws && duelState.ws.readyState === WebSocket.OPEN) {
          duelState.ws.send(JSON.stringify({ type: 'state', ...st }));
        }
      },
      onLiveSgu: () => {
        if (duelState.ws && duelState.ws.readyState === WebSocket.OPEN) {
          duelState.ws.send(JSON.stringify({ type: 'sgu' }));
        }
      },
      onLocalFinish: (res) => {
        sendFinish(res);
      },
    }, (res) => {
      if (!duelState.localRes) sendFinish(res);
      if (!duelState.finished) {
        // Ждём финиша соперника — показываем предварительный экран
        duelState.lastResultMode = true;
        const title = $('res-title');
        title.textContent = '🏁 ФИНИШ!';
        title.className = 'win';
        $('res-sub').textContent = 'Ждём финиша соперника в реальном времени…';
        $('res-my-time').textContent = res.finishTime ? res.finishTime.toFixed(3) : '—';
        $('res-opp-name').textContent = opp.name;
        $('res-opp-time').textContent = 'едет…';
        $('res-trap').textContent = res.finished ? `${Math.round(res.trapKmh)} км/ч` : '—';
        $('res-perfect').textContent = res.perfectShifts || 0;
        $('res-launch').textContent = LAUNCH_TXT[res.launch] || '—';
        $('res-streak').textContent = '—';
        if ($('res-xp')) $('res-xp').textContent = '0 XP';
        $('res-money').textContent = 'На интерес';
        if ($('res-crystals')) $('res-crystals').classList.add('hidden');
        const rd = $('res-rating'); rd.textContent = '0 🏆'; rd.className = 'reward rating';
        if ($('res-lvlup')) $('res-lvlup').classList.add('hidden');
        $('res-pb').classList.add('hidden');
        if ($('btn-ad-trophy-shield')) $('btn-ad-trophy-shield').classList.add('hidden');
        $('btn-res-duel').classList.add('hidden');
        $('btn-again').textContent = '⚔️ Новая дуэль';
        show('result');
      }
    });
  }

  function showLiveDuelResult(msg) {
    duelState.finished = true;
    duelState.racing = false;
    duelState.lastResultMode = true;
    if (race) race.stop();
    const isHost = duelState.role === 'host';
    const me = isHost ? msg.host : msg.guest;
    const opp = isHost ? msg.guest : msg.host;
    const iWon = msg.winner_id != null && msg.winner_id === me.id;
    const isTie = msg.winner_id == null;

    const title = $('res-title');
    title.textContent = isTie ? '🤝 НИЧЬЯ!' : (iWon ? '⚔️ ПОБЕДА!' : 'ПОРАЖЕНИЕ');
    title.className = (iWon || isTie) ? 'win' : 'lose';

    let sub = 'Онлайн-дуэль на интерес · без износа и кубков';
    if (me.finish_time && opp.finish_time) {
      const diff = Math.abs(me.finish_time - opp.finish_time).toFixed(3);
      sub = iWon ? `Ты обогнал ${opp.name} на ${diff} с! · без износа и кубков`
        : (isTie ? 'Абсолютная ничья! · без износа и кубков' : `${opp.name} опередил на ${diff} с · без износа и кубков`);
    } else if (iWon && opp.error) {
      sub = `Техпобеда (${opp.name}: ${opp.error}) · без износа и кубков`;
    } else if (!iWon && me.error) {
      sub = `Сход (${me.error}) · без износа и кубков`;
    }
    $('res-sub').textContent = sub;
    $('res-my-time').textContent = me.finish_time != null ? me.finish_time.toFixed(3) : (me.tech_win ? 'Техпобеда' : 'Сход');
    $('res-opp-name').textContent = opp.name;
    $('res-opp-time').textContent = opp.finish_time != null ? opp.finish_time.toFixed(3) : (opp.tech_win ? 'Техпобеда' : 'Сход');
    const lr = duelState.localRes;
    $('res-trap').textContent = me.trap_kmh ? `${Math.round(me.trap_kmh)} км/ч` : (lr && lr.trapKmh ? `${Math.round(lr.trapKmh)} км/ч` : '—');
    $('res-perfect').textContent = me.perfect_shifts != null ? me.perfect_shifts : (lr ? lr.perfectShifts : 0);
    $('res-launch').textContent = LAUNCH_TXT[me.launch || (lr && lr.launch)] || '—';
    $('res-streak').textContent = '— (дуэль)';
    if ($('res-xp')) $('res-xp').textContent = '0 XP';
    $('res-money').textContent = 'На интерес';
    if ($('res-crystals')) $('res-crystals').classList.add('hidden');
    const rd = $('res-rating'); rd.textContent = '0 🏆'; rd.className = 'reward rating';
    if ($('res-lvlup')) $('res-lvlup').classList.add('hidden');
    $('res-pb').classList.add('hidden');
    if ($('btn-ad-trophy-shield')) $('btn-ad-trophy-shield').classList.add('hidden');
    $('btn-res-duel').classList.add('hidden');
    $('btn-again').textContent = '⚔️ Новая дуэль';
    TG.haptic('notify', iWon ? 'success' : 'error');
    closeDuelWs(true);
    show('result');
  }

  // ---------- топ ----------
  const MEDALS = { 1: '🥇', 2: '🥈', 3: '🥉' };
  const TOP_MODES = ['rating', 'offroad', 'referrals'];
  let topMode = 'rating';
  let topData = null;

  function makeTopRow(item, mode = 'rating') {
    const row = document.createElement('div');
    row.className = 'top-row' + (item.is_me ? ' me' : '');
    const pl = document.createElement('div');
    pl.className = 'top-place';
    pl.textContent = MEDALS[item.place] || `#${item.place}`;
    const av = document.createElement('div');
    av.className = 'avatar';
    setAvatar(av, item.photo_url, item.first_name);
    const info = document.createElement('div');
    info.className = 'top-info';
    const nm = document.createElement('div');
    nm.className = 'top-name';
    nm.textContent = item.first_name + (item.is_me ? ' (ты)' : '');
    const sub = document.createElement('div');
    sub.className = 'top-sub';
    if (mode === 'offroad' || mode === 'referrals') {
      sub.textContent = `${item.car_name}` + (item.plate ? ` · ${item.plate}` : '');
    } else {
      sub.textContent = `${item.car_name} · ${item.wins} побед` + (item.plate ? ` · ${item.plate}` : '');
    }
    info.append(nm, sub);
    const sc = document.createElement('div');
    sc.className = 'top-score';
    const b = document.createElement('b');
    const sp = document.createElement('span');
    if (mode === 'offroad') {
      b.textContent = `${money(item.best_offroad_m || 0)} м`;
      sp.textContent = `🏆 ${item.rating}`;
    } else if (mode === 'referrals') {
      b.textContent = `${money(item.referrals_count || 0)} друз.`;
      sp.textContent = `🏆 ${item.rating}`;
    } else {
      b.textContent = `${item.rating} 🏆`;
      sp.textContent = `${item.races} заезд.`;
    }
    sc.append(b, sp);
    row.append(pl, av, info, sc);
    return row;
  }

  function renderTopView() {
    const list = $('top-list');
    const meBar = $('top-me-bar');
    if (!list || !topData) return;
    const isOff = topMode === 'offroad';
    const isRef = topMode === 'referrals';
    if ($('top-title')) {
      $('top-title').textContent = isOff
        ? '🏔️ Топ-20 бездорожья'
        : (isRef ? '👥 Топ-20 рефералов' : '🏆 Топ-20 гонщиков');
    }
    const items = (isOff ? (topData.offroad_items || []) : (isRef ? (topData.ref_items || []) : (topData.items || []))).slice(0, 20);
    const myPlace = isOff ? topData.offroad_my_place : (isRef ? topData.ref_my_place : topData.my_place);
    const meObj = isOff ? topData.offroad_me : (isRef ? topData.ref_me : topData.me);
    if ($('top-my-place')) $('top-my-place').textContent = myPlace ? `Ты #${myPlace}` : '';
    list.innerHTML = '';
    list.scrollTop = 0;
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-msg';
      empty.textContent = isOff
        ? 'Пока никто не покорял бездорожье'
        : (isRef ? 'Пока никто не пригласил друзей' : 'Пока нет гонщиков');
      list.append(empty);
    } else {
      items.forEach((it) => list.append(makeTopRow(it, topMode)));
    }
    const inTop = items.some((it) => it.is_me);
    if (meBar) {
      meBar.innerHTML = '';
      meBar.classList.toggle('hidden', inTop || !meObj);
      if (!inTop && meObj) meBar.append(makeTopRow(meObj, topMode));
    }
  }

  function switchTopMode(delta) {
    const idx = TOP_MODES.indexOf(topMode);
    topMode = TOP_MODES[(idx + delta + TOP_MODES.length) % TOP_MODES.length];
    TG.haptic('select');
    renderTopView();
  }

  async function loadTop() {
    try {
      topData = await API.top();
      renderTopView();
    } catch (e) {
      toast('Не удалось загрузить топ: ' + e.message);
    }
  }

  // ---------- профиль ----------
  function renderProfilePlates(u, dropMeta = null) {
    const owned = u.owned_plates || [];
    const maxP = u.max_plates || 3;
    if ($('prof-plates-cnt')) $('prof-plates-cnt').textContent = owned.length;
    if ($('prof-plates-max')) $('prof-plates-max').textContent = maxP;

    const pbox = $('prof-pending-box');
    if (u.pending_plate) {
      pbox.classList.remove('hidden');
      const pslot = $('prof-pending-plate');
      pslot.innerHTML = '';
      pslot.append(renderPlateEl(u.pending_plate, false));
      const drop = $('prof-plate-drop');
      if (dropMeta) {
        drop.className = `plate-drop ${dropMeta.rarity}`;
        const bonusTxt = dropMeta.bonus_rub ? ` · 🎉 +${money(dropMeta.bonus_rub)} ₽!` : '';
        drop.textContent = `${RARITY_RU[dropMeta.rarity] || dropMeta.rarity}${bonusTxt}`;
      } else {
        drop.className = 'plate-drop';
        drop.textContent = 'Выпавший номер — оставь себе или продай:';
      }
      const keepBtn = $('btn-plate-keep');
      const full = owned.length >= (u.max_plates || 3);
      keepBtn.textContent = full ? `Макс. ${u.max_plates || 3}/${u.max_plates || 3} (продай старый)` : '✅ Оставить';
      keepBtn.disabled = full;
    } else {
      pbox.classList.add('hidden');
    }

    const slot = $('prof-active-plate');
    slot.innerHTML = '';
    if (u.plate) slot.append(renderPlateEl(u.plate, false));
    else {
      const m = document.createElement('span'); m.className = 'muted-sm'; m.textContent = 'Номер не установлен';
      slot.append(m);
    }
    const sellP = u.plate_sell_price || 80;
    const boxP = u.plate_box_price || 1;
    if ($('btn-plate-box')) $('btn-plate-box').textContent = `🎁 ${boxP} 💎`;
    if ($('btn-plate-sell')) $('btn-plate-sell').textContent = `💰 Продать (+${money(sellP)} ₽)`;
    if ($('btn-slot-sell')) $('btn-slot-sell').textContent = `💰 Продать (+${money(sellP)} ₽)`;
    const grid = $('prof-plates');
    grid.innerHTML = '';
    owned.forEach((pl) => {
      const wrap = document.createElement('div');
      wrap.className = 'plate-item-wrap' + (u.plate === pl ? ' active' : '');
      const btn = document.createElement('button');
      btn.className = 'plate-chip';
      btn.append(renderPlateEl(pl, true));
      btn.onclick = async () => {
        try {
          const r = await API.selectPlate(pl);
          state.user = r.user; renderUser(); renderProfilePlates(r.user);
          TG.haptic('select');
        } catch (e) { toast(e.message); }
      };
      const mkt = document.createElement('button');
      mkt.className = 'plate-mkt-btn';
      mkt.textContent = '🏪';
      mkt.title = 'Выставить на рынок';
      mkt.onclick = () => openListPlateModal(pl);

      const sell = document.createElement('button');
      sell.className = 'plate-sell-btn';
      sell.textContent = `${money(sellP)}₽ ✕`;
      sell.title = `Продать номер за ${money(sellP)} ₽ (5% от лучшей машины)`;
      sell.onclick = async () => {
        try {
          const r = await API.sellPlate(pl);
          state.user = r.user; renderUser();
          $('prof-balance').textContent = `${money(r.user.balance)} ₽`;
          renderProfilePlates(r.user);
          toast(`💰 Номер продан за +${money(r.rub_added)} ₽`);
        } catch (e) { toast(e.message); }
      };
      wrap.append(btn, mkt, sell);
      grid.append(wrap);
    });
  }

  const SLOT_LETTERS = 'АВЕКМНОРСТУХ';
  const SLOT_REGS = ['77', '99', '97', '50', '78', '16', '23', '63', '74', '116', '150', '177', '197', '199', '777', '799'];
  const BLAT_SERIES = new Set(['АМР', 'ЕКХ', 'ВОР', 'ХАМ', 'ООО', 'ААА', 'МММ', 'ККК', 'ССС']);
  const ROUND_NUMS = new Set(['001', '002', '003', '005', '007', '009', '100', '200', '300', '500', '700', '900']);
  let slotTimer = null;
  let plateTurbo = localStorage.getItem('drag_pl_turbo') === '1';
  let lastDropMeta = null;
  const rollHistory = [];

  function parsePlateParts(plateStr) {
    const parts = String(plateStr || 'А777АА 77').trim().split(/\s+/);
    const main = (parts[0] || 'А777АА').padEnd(6, 'А');
    const reg = parts[1] || '77';
    return { l1: main[0], num: main.slice(1, 4), l2: main[4], l3: main[5], reg, chars: [main[0], main[1], main[2], main[3], main[4], main[5], reg] };
  }

  function classifyPlateLocal(plateStr) {
    const { l1, num, l2, l3 } = parsePlateParts(plateStr);
    const sameD = num[0] === num[1] && num[1] === num[2];
    const sameL = l1 === l2 && l2 === l3;
    const mirror = num[0] === num[2];
    const roundN = ROUND_NUMS.has(num);
    const ser = l1 + l2 + l3;
    const blat = BLAT_SERIES.has(ser);
    let rarity = 'common';
    if ((sameD && sameL) || (blat && (sameD || roundN))) rarity = 'legendary';
    else if (sameD || sameL || roundN) rarity = 'epic';
    else if (mirror || l2 === l3 || l1 === l2) rarity = 'rare';
    const notes = [];
    if (blat) notes.push(`блатная серия ${ser}`);
    else if (sameL) notes.push(`три буквы ${ser}`);
    else if (l1 === l2 || l2 === l3) notes.push(`парные буквы ${ser}`);
    if (sameD) notes.push(`три цифры ${num}`);
    else if (roundN) notes.push(`круглый номер ${num}`);
    else if (mirror) notes.push(`зеркало ${num}`);
    return { rarity, combo: notes.length ? notes.join(' + ') : 'Случайная комбинация · уникальный в базе' };
  }

  function setCabinetDrums(plateStr, lockState = 'idle') {
    const { chars } = parsePlateParts(plateStr);
    for (let i = 0; i < 7; i++) {
      const el = $('pl-reel-' + i), dot = $('pl-dot-' + i);
      if (el) {
        el.textContent = chars[i];
        el.classList.remove('spinning', 'locked');
        if (lockState === 'locked') el.classList.add('locked');
      }
      if (dot) {
        dot.classList.remove('spin', 'locked');
        if (lockState === 'locked') dot.classList.add('locked');
      }
    }
  }

  function setCabinetLeds(mode, step = 0) {
    const leds = document.querySelectorAll('#pl-leds i');
    leds.forEach((el, idx) => {
      if (mode === 'chase') el.classList.toggle('on', (idx + step) % 3 === 0);
      else if (mode === 'win') el.classList.toggle('on', true);
      else el.classList.toggle('on', idx % 2 === 0);
    });
  }

  function renderPlatesScreen() {
    const u = state.user; if (!u) return;
    if ($('pl-crystals')) $('pl-crystals').textContent = money(u.crystals || 0);
    const owned = u.owned_plates || [];
    const maxP = u.max_plates || 3;
    const price = u.plate_box_price || 1;
    const sellP = u.plate_sell_price || 80;
    if ($('pl-owned-cnt')) $('pl-owned-cnt').textContent = owned.length;
    if ($('pl-max-cnt')) $('pl-max-cnt').textContent = maxP;
    renderPlateStorageUpgrades(maxP, u.plate_storage_upgrades);
    if ($('btn-pl-spin')) $('btn-pl-spin').textContent = `🎰 КРУТИТЬ БОКС · ${price} 💎`;
    if ($('btn-pl-sell')) $('btn-pl-sell').textContent = `💰 Продать (+${money(sellP)} ₽)`;
    const tb = $('btn-pl-turbo');
    if (tb) { tb.classList.toggle('on', plateTurbo); tb.textContent = plateTurbo ? '⚡ Турбо ВКЛ' : '⚡ Турбо'; }

    // Состояние слот-кабинета (если не крутится прямо сейчас)
    if (!slotTimer) {
      const cab = $('pl-cabinet'), st = $('pl-status'), cmb = $('pl-combo');
      const spinCtrls = $('pl-spin-controls'), dec = $('pl-decision');
      if (u.pending_plate) {
        const info = (lastDropMeta && lastDropMeta.plate === u.pending_plate)
          ? { rarity: lastDropMeta.rarity, bonus_rub: lastDropMeta.bonus_rub, combo: classifyPlateLocal(u.pending_plate).combo }
          : { ...classifyPlateLocal(u.pending_plate), bonus_rub: 0 };
        setCabinetDrums(u.pending_plate, 'locked');
        if (cab) cab.className = `plate-cabinet rar-${info.rarity}`;
        setCabinetLeds('win');
        if (st) {
          const bTxt = info.bonus_rub ? ` · 🎉 +${money(info.bonus_rub)} ₽!` : '';
          st.className = `cab-status ${info.rarity}`;
          st.textContent = `${RARITY_RU[info.rarity] || info.rarity}${bTxt}`;
        }
        if (cmb) { cmb.textContent = info.combo; cmb.classList.remove('hidden'); }
        if (spinCtrls) spinCtrls.classList.add('hidden');
        if (dec) dec.classList.remove('hidden');
        const kb = $('btn-pl-keep');
        if (kb) {
          const full = owned.length >= maxP;
          kb.textContent = full ? `Слоты ${maxP}/${maxP} (продай старый)` : '✅ Оставить в гараж';
          kb.disabled = full;
        }
      } else {
        setCabinetDrums(u.plate || 'А777АА 77', 'idle');
        if (cab) cab.className = 'plate-cabinet';
        setCabinetLeds('idle');
        if (st) {
          st.className = 'cab-status';
          st.textContent = (u.crystals || 0) >= price
            ? `Готов к прокрутке! У тебя ${money(u.crystals || 0)} 💎`
            : `Нужно ${price} 💎 · забери кристаллы в Заданиях или нажми +`;
        }
        if (cmb) cmb.classList.add('hidden');
        if (spinCtrls) spinCtrls.classList.remove('hidden');
        if (dec) dec.classList.add('hidden');
      }
    }

    // Слоты коллекции номеров (при большом хранилище показываем все занятые + компактный остаток)
    const slotsEl = $('pl-slots');
    if (slotsEl) {
      slotsEl.innerHTML = '';
      const emptyLeft = Math.max(0, maxP - owned.length);
      const showRows = maxP <= 3 ? maxP : Math.min(maxP, owned.length + (emptyLeft > 0 ? 1 : 0));
      for (let i = 0; i < showRows; i++) {
        const pl = owned[i];
        const row = document.createElement('div');
        if (!pl) {
          row.className = 'pl-slot-row empty';
          row.textContent = emptyLeft > 1
            ? `Свободно ещё ${emptyLeft} слотов (до ${maxP}) · крути бокс или купи на рынке`
            : `Слот #${i + 1} — свободен · крути бокс или купи номер на рынке`;
          slotsEl.append(row);
          continue;
        }
        const isActive = u.plate === pl;
        const loc = classifyPlateLocal(pl);
        row.className = 'pl-slot-row' + (isActive ? ' active' : '');
        const left = document.createElement('div'); left.className = 'pl-slot-left';
        left.append(renderPlateEl(pl, true));
        const rTag = document.createElement('span');
        rTag.className = `mkt-rar ${loc.rarity}`;
        rTag.textContent = RARITY_RU[loc.rarity] || loc.rarity;
        left.append(rTag);

        const acts = document.createElement('div'); acts.className = 'pl-slot-acts';
        const eq = document.createElement('button');
        eq.className = 'pl-act-btn' + (isActive ? ' on' : '');
        eq.textContent = isActive ? '✓ На авто' : 'Надеть';
        eq.disabled = isActive;
        eq.onclick = async () => {
          try {
            const r = await API.selectPlate(pl);
            state.user = r.user; renderUser(); renderProfilePlates(r.user); renderPlatesScreen();
            TG.haptic('select');
          } catch (e) { toast(e.message); }
        };
        const mkt = document.createElement('button');
        mkt.className = 'pl-act-btn mkt'; mkt.textContent = '🏪'; mkt.title = 'Выставить на рынок';
        mkt.onclick = () => openListPlateModal(pl);

        const sell = document.createElement('button');
        sell.className = 'pl-act-btn sell'; sell.textContent = `${sellP}₽ ✕`;
        sell.onclick = async () => {
          try {
            const r = await API.sellPlate(pl);
            state.user = r.user; renderUser();
            if ($('prof-balance')) $('prof-balance').textContent = `${money(r.user.balance)} ₽`;
            renderProfilePlates(r.user); renderPlatesScreen();
            toast(`💰 Номер продан за +${r.rub_added} ₽`);
          } catch (e) { toast(e.message); }
        };
        acts.append(eq, mkt, sell);
        row.append(left, acts);
        slotsEl.append(row);
      }
    }

    // История круток текущей сессии
    const hCard = $('pl-history-card'), hEl = $('pl-history');
    if (hCard && hEl) {
      hCard.classList.toggle('hidden', !rollHistory.length);
      hEl.innerHTML = '';
      rollHistory.slice(0, 8).forEach((it) => {
        const chip = document.createElement('span');
        chip.className = `pl-hist-chip rar-${it.rarity}`;
        chip.textContent = `${it.plate}${it.bonus_rub ? ` (+${money(it.bonus_rub)}₽)` : ''}`;
        hEl.append(chip);
      });
    }
  }

  function playPlateSlot(r) {
    lastDropMeta = r;
    const { chars: targets } = parsePlateParts(r.plate);
    const reels = targets.map((_, i) => $('pl-reel-' + i));
    const dots = targets.map((_, i) => $('pl-dot-' + i));
    const cab = $('pl-cabinet'), st = $('pl-status'), cmb = $('pl-combo');
    const spinCtrls = $('pl-spin-controls'), dec = $('pl-decision');

    if (cab) cab.className = 'plate-cabinet spinning';
    if (st) { st.className = 'cab-status'; st.textContent = '🎰 Крутим барабан… 0/7'; }
    if (cmb) cmb.classList.add('hidden');
    if (spinCtrls) spinCtrls.classList.add('hidden');
    if (dec) dec.classList.add('hidden');
    reels.forEach((el) => { if (el) { el.classList.remove('locked'); el.classList.add('spinning'); } });
    dots.forEach((el) => { if (el) { el.classList.remove('locked'); el.classList.add('spin'); } });

    const stopAt = plateTurbo
      ? [160, 300, 440, 580, 720, 860, 1080]
      : [460, 860, 1260, 1660, 2060, 2460, 3080];
    const locked = [false, false, false, false, false, false, false];
    const t0 = performance.now();
    let tick = 0;

    if (slotTimer) clearInterval(slotTimer);
    slotTimer = setInterval(() => {
      const elapsed = performance.now() - t0;
      tick++;
      setCabinetLeds('chase', tick);
      let lockedCount = 0;
      for (let i = 0; i < 7; i++) {
        if (locked[i]) { lockedCount++; continue; }
        if (elapsed >= stopAt[i]) {
          locked[i] = true; lockedCount++;
          if (reels[i]) {
            reels[i].textContent = targets[i];
            reels[i].classList.remove('spinning');
            reels[i].classList.add('locked');
          }
          if (dots[i]) { dots[i].classList.remove('spin'); dots[i].classList.add('locked'); }
          EngineAudio.slotTick(560 + i * 75);
          TG.haptic('impact', i === 6 ? 'heavy' : 'light');
        } else if (reels[i]) {
          if (i === 6) reels[i].textContent = SLOT_REGS[Math.floor(Math.random() * SLOT_REGS.length)];
          else if (i >= 1 && i <= 3) reels[i].textContent = String(Math.floor(Math.random() * 10));
          else reels[i].textContent = SLOT_LETTERS[Math.floor(Math.random() * SLOT_LETTERS.length)];
        }
      }
      if (st && lockedCount < 7) st.textContent = `🎰 Крутим барабан… ${lockedCount}/7`;
      if (locked.every(Boolean)) {
        clearInterval(slotTimer); slotTimer = null;
        rollHistory.unshift({ plate: r.plate, rarity: r.rarity, bonus_rub: r.bonus_rub || 0 });
        if (rollHistory.length > 12) rollHistory.pop();
        EngineAudio.slotWin(r.rarity);
        TG.haptic('notify', 'success');
        renderPlatesScreen();
      }
    }, 50);
  }

  async function openPlateBox() {
    if (state.busy || slotTimer) return;
    if (state.screen !== 'plates') show('plates');
    state.busy = true;
    try {
      EngineAudio.ensure();
      const r = await API.openPlateBox();
      state.user = r.user;
      renderUser();
      if ($('prof-balance')) $('prof-balance').textContent = `${money(r.user.balance)} ₽`;
      if ($('prof-crystals')) $('prof-crystals').textContent = `${money(r.user.crystals || 0)} 💎`;
      renderProfilePlates(r.user, r);
      playPlateSlot(r);
    } catch (e) {
      TG.haptic('notify', 'error');
      toast(e.message);
    } finally { state.busy = false; }
  }

  async function resolvePendingPlate(action) {
    if (state.busy || slotTimer) return;
    state.busy = true;
    try {
      const r = await API.resolvePlate(action);
      state.user = r.user;
      lastDropMeta = null;
      renderUser();
      if ($('prof-balance')) $('prof-balance').textContent = `${money(r.user.balance)} ₽`;
      renderProfilePlates(r.user);
      renderPlatesScreen();
      $('plate-roll-modal').classList.add('hidden');
      TG.haptic('notify', 'success');
      toast(action === 'keep' ? `✅ Номер ${r.plate} установлен!` : `💰 Продано за +${r.rub_added} ₽`);
    } catch (e) {
      TG.haptic('notify', 'error');
      toast(e.message);
    } finally { state.busy = false; }
  }

  async function loadProfile() {
    try {
      const data = await API.profile();
      const u = data.user;
      state.user = u;
      renderUser();
      const tgu = TG.user;
      setAvatar($('prof-avatar'), u.photo_url || (tgu && tgu.photo_url), u.first_name);
      $('prof-name').textContent = u.first_name || 'Гонщик';
      $('prof-username').textContent = u.username ? `@${u.username}` : '';
      $('prof-rank').textContent = `Место #${data.place} из ${data.total_players}`;
      if ($('prof-level-txt')) $('prof-level-txt').textContent = `⭐ Уровень ${u.level || 1}${u.level >= (u.max_level || 30) ? ' (MAX)' : ''}`;
      if ($('prof-lvl-mult')) $('prof-lvl-mult').textContent = `Награда в гонках: ×${(u.level_mult || 1).toFixed(2)}`;
      const xpPct = u.xp_to_next ? Math.min(100, (u.xp_in_level / u.xp_to_next) * 100) : 100;
      if ($('prof-xp-bar')) $('prof-xp-bar').style.width = xpPct + '%';
      if ($('prof-xp-txt')) $('prof-xp-txt').textContent = u.level >= (u.max_level || 30) ? 'Максимальный уровень!' : `${money(u.xp_in_level)} / ${money(u.xp_to_next)} XP`;
      const pTag = $('prof-xp-boost-tag');
      if (pTag) {
        pTag.textContent = u.xp_boost_x2 ? '⚡ ×2 XP АКТИВЕН' : '⚡ Бустер ×2 XP (50 ⭐) ›';
        pTag.classList.toggle('on', Boolean(u.xp_boost_x2));
      }
      $('prof-balance').textContent = `${money(u.balance)} ₽`;
      $('prof-crystals').textContent = `${money(u.crystals || 0)} 💎`;
      $('prof-rating').textContent = `${u.rating} 🏆`;
      $('prof-streak').textContent = `🔥 ${u.win_streak || 0} (макс ${u.best_streak || 0})`;
      $('prof-races').textContent = `${u.wins} / ${u.races}`;
      $('prof-winrate').textContent = u.races ? `${Math.round(u.wins / u.races * 100)}%` : '—';
      $('prof-best').textContent = data.best_time ? `${data.best_time.toFixed(3)} с` : '—';
      if ($('prof-offroad')) $('prof-offroad').textContent = (u.best_offroad_m || 0) > 0 ? `${money(u.best_offroad_m)} м` : '—';
      $('prof-refs').textContent = u.referrals_count || 0;
      if ($('btn-admin-open')) $('btn-admin-open').classList.toggle('hidden', !u.is_admin);
      renderProfilePlates(u);

      const wrap = $('prof-cars');
      wrap.innerHTML = '';
      data.owned_cars.forEach((c) => {
        const el = document.createElement('div');
        el.className = 'owned-item' + (c.selected ? ' selected' : '');
        const left = document.createElement('div');
        left.className = 'owned-left';
        const nm = document.createElement('b'); nm.textContent = c.name;
        const meta = document.createElement('span'); meta.textContent = `${c.power} л.с. · класс ${c.car_class}`;
        left.append(nm, meta);
        const right = document.createElement('div');
        right.className = 'owned-right';
        if (c.selected) {
          const tag = document.createElement('span'); tag.className = 'tag sel'; tag.textContent = 'Выбрана';
          right.append(tag);
        }
        const bt = document.createElement('span'); bt.className = 'bt';
        bt.textContent = c.best_time ? `⏱ ${c.best_time.toFixed(3)} с` : 'Нет заездов';
        right.append(bt);
        el.append(left, right);
        el.onclick = () => {
          const idx = ownedCars().findIndex((x) => x.id === c.id);
          if (idx >= 0) { state.idx = idx; renderCar(); }
          TG.haptic('select');
          show('garage');
        };
        wrap.append(el);
      });
    } catch (e) {
      toast('Не удалось загрузить профиль: ' + e.message);
    }
  }

  function openXpBoosterModal() {
    const u = state.user; if (!u) return;
    const hasX2 = Boolean(u.xp_boost_x2);
    const starsCost = u.xp_booster_stars || 50;
    if ($('boost-lvl-txt')) $('boost-lvl-txt').textContent = `⭐ Уровень ${u.level || 1}${u.level >= (u.max_level || 30) ? ' (MAX)' : ''}`;
    if ($('boost-status-txt')) {
      $('boost-status-txt').textContent = hasX2 ? '✅ Бустер ×2 XP активен навсегда!' : 'Обычный опыт (×1 XP)';
      $('boost-status-txt').classList.toggle('on', hasX2);
    }
    const pct = u.xp_to_next ? Math.min(100, (u.xp_in_level / u.xp_to_next) * 100) : 100;
    if ($('boost-xp-bar')) $('boost-xp-bar').style.width = pct + '%';
    if ($('boost-xp-txt')) {
      $('boost-xp-txt').textContent = u.level >= (u.max_level || 30)
        ? 'Максимальный уровень достигнут!'
        : `${money(u.xp_in_level)} / ${money(u.xp_to_next)} XP до уровня ${(u.level || 1) + 1}`;
    }
    const btn = $('btn-xp-booster-buy');
    if (btn) {
      btn.disabled = hasX2;
      btn.textContent = hasX2 ? '✅ Бустер ×2 XP уже активен!' : `⭐ Купить ×2 XP навсегда · ${starsCost} ⭐`;
    }
    $('xp-booster-modal').classList.remove('hidden');
    TG.haptic('select');
  }

  function renderPlateStorageUpgrades(maxP, upgrades) {
    const row = $('pl-upgrade-row');
    if (!row) return;
    const list = (upgrades && upgrades.length) ? upgrades : [
      { id: 's10', slots: 10, stars: 100 },
      { id: 's50', slots: 50, stars: 200 },
    ];
    row.innerHTML = '';
    const maxCap = Math.max(...list.map((u) => u.slots));
    if (maxP >= maxCap) {
      const done = document.createElement('div');
      done.className = 'pl-upg-max';
      done.textContent = `✓ Максимальное хранилище: ${maxP} слотов`;
      row.append(done);
      return;
    }
    list.forEach((up) => {
      const btn = document.createElement('button');
      const unlocked = maxP >= up.slots;
      btn.className = 'pl-upg-btn' + (unlocked ? ' done' : '');
      btn.disabled = unlocked;
      btn.innerHTML = unlocked
        ? `<b>✓ До ${up.slots} слотов</b><span>Уже открыто</span>`
        : `<b>📦 До ${up.slots} слотов</b><span>${up.stars} ⭐</span>`;
      if (!unlocked) btn.onclick = () => buyPlateStorage(up.id, up.slots);
      row.append(btn);
    });
  }

  async function buyPlateStorage(tier, slots) {
    if (state.busy) return;
    state.busy = true;
    try {
      const r = await API.starsPlateStorage(tier);
      if (TG.wa && TG.wa.openInvoice) {
        TG.wa.openInvoice(r.invoice_link, async (status) => {
          if (status === 'paid') {
            toast(`📦 Хранилище расширено до ${slots} слотов!`, 4000);
            TG.haptic('notify', 'success');
            await sleep(700);
            API.garage().then((g) => { applyGarage(g); renderPlatesScreen(); renderProfilePlates(g.user); }).catch(() => {});
          } else if (status === 'failed') {
            toast('Оплата не прошла');
          }
        });
      } else {
        window.open(r.invoice_link, '_blank');
      }
    } catch (e) {
      toast(e.message, 3500);
    } finally { state.busy = false; }
  }

  async function buyXpBooster() {
    if (state.busy || (state.user && state.user.xp_boost_x2)) return;
    state.busy = true;
    try {
      const r = await API.starsXpBooster();
      if (TG.wa && TG.wa.openInvoice) {
        TG.wa.openInvoice(r.invoice_link, async (status) => {
          if (status === 'paid') {
            toast('⚡ Бустер ×2 XP активирован навсегда!', 4000);
            TG.haptic('notify', 'success');
            await sleep(700);
            API.garage().then((g) => { applyGarage(g); openXpBoosterModal(); }).catch(() => {});
          } else if (status === 'failed') {
            toast('Оплата не прошла');
          }
        });
      } else {
        window.open(r.invoice_link, '_blank');
      }
    } catch (e) {
      toast(e.message, 3500);
    } finally { state.busy = false; }
  }

  // ---------- Ежедневное Колесо Удачи ----------
  let wheelSegs = [];
  let wheelAngle = 0;
  let wheelSpinning = false;
  let wheelReady = false;

  function drawWheel(rot = 0) {
    const cv = $('wheel-canvas');
    if (!cv || !wheelSegs.length) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const sz = 260;
    if (cv.width !== sz * dpr) { cv.width = sz * dpr; cv.height = sz * dpr; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, sz, sz);
    const cx = sz / 2, cy = sz / 2, r = sz / 2 - 8;
    const n = wheelSegs.length;
    const step = (Math.PI * 2) / n;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    for (let i = 0; i < n; i++) {
      const seg = wheelSegs[i];
      const a0 = -Math.PI / 2 + i * step;
      const a1 = a0 + step;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, r, a0, a1);
      ctx.closePath();
      ctx.fillStyle = seg.color || (i % 2 ? '#2563eb' : '#ea580c');
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Подпись сектора
      ctx.save();
      ctx.rotate(a0 + step / 2);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff';
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = 4;
      ctx.font = '900 12.5px Arial';
      const txt = seg.kind === 'rub'
        ? (seg.amount >= 1000 ? `${Math.round(seg.amount / 100) / 10}к ₽` : `${seg.amount} ₽`)
        : (seg.short || seg.label);
      ctx.fillText(txt, r - 12, 0);
      ctx.restore();
    }
    ctx.restore();

    // Внешнее кольцо и лампочки
    ctx.strokeStyle = '#ffd54a';
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(cx, cy, r + 2, 0, Math.PI * 2); ctx.stroke();
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + rot * 0.5;
      ctx.fillStyle = i % 2 === 0 ? '#fffbeb' : '#fbbf24';
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * (r + 2), cy + Math.sin(a) * (r + 2), 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    // Центральная кнопка-ступица
    ctx.fillStyle = '#181826';
    ctx.beginPath(); ctx.arc(cx, cy, 24, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#ffd54a'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#ffd54a'; ctx.font = '900 16px Arial';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('🎡', cx, cy + 1);
  }

  async function openWheelModal() {
    if (wheelSpinning) return;
    $('wheel-modal').classList.remove('hidden');
    if ($('wheel-result')) $('wheel-result').classList.add('hidden');
    TG.haptic('select');
    try {
      const d = await API.wheel();
      wheelSegs = d.segments || [];
      wheelReady = Boolean(d.ready);
      state.user = d.user; renderUser();
      drawWheel(wheelAngle);
      const btn = $('btn-wheel-spin');
      if (btn) {
        btn.disabled = !wheelReady;
        btn.textContent = wheelReady ? '🎡 КРУТИТЬ БЕСПЛАТНО!' : '⏳ Уже крутил сегодня — приходи завтра!';
      }
      if ($('wheel-sub')) {
        $('wheel-sub').textContent = `До 5 💎, энергия ⚡ или до ${money(Math.round((d.max_car_price || 8000) * 0.05))} ₽ (5% от лучшего авто)!`;
      }
    } catch (e) { toast(e.message); }
  }

  async function spinDailyWheel() {
    if (wheelSpinning || !wheelReady || state.busy) return;
    EngineAudio.ensure();
    wheelSpinning = true;
    const btn = $('btn-wheel-spin');
    if (btn) { btn.disabled = true; btn.textContent = '🎡 Крутим колесо…'; }
    if ($('wheel-result')) $('wheel-result').classList.add('hidden');
    try {
      const res = await API.wheelSpin();
      wheelSegs = res.segments || wheelSegs;
      const n = wheelSegs.length || 8;
      const step = (Math.PI * 2) / n;
      // Сектор i находится под верхним указателем (-PI/2), когда rot = -(i + 0.5) * step (mod 2*PI)
      const jitter = (Math.random() - 0.5) * step * 0.55;
      const desiredMod = ((-(res.index + 0.5) * step + jitter) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      const curMod = ((wheelAngle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      let deltaMod = desiredMod - curMod;
      if (deltaMod < 0) deltaMod += Math.PI * 2;
      const startAngle = wheelAngle;
      const targetAngle = startAngle + Math.PI * 2 * 6 + deltaMod;
      const t0 = performance.now();
      const dur = 4100;
      let lastTickIdx = -1;

      await new Promise((resolve) => {
        const anim = (now) => {
          const p = Math.min(1, (now - t0) / dur);
          const ease = 1 - Math.pow(1 - p, 3.6);
          wheelAngle = startAngle + (targetAngle - startAngle) * ease;
          drawWheel(wheelAngle);
          const tickIdx = Math.floor(wheelAngle / step);
          if (tickIdx !== lastTickIdx) {
            lastTickIdx = tickIdx;
            EngineAudio.slotTick(540 + (tickIdx % 4) * 55);
          }
          if (p < 1) requestAnimationFrame(anim);
          else resolve();
        };
        requestAnimationFrame(anim);
      });

      wheelReady = false;
      state.user = res.user;
      energyAnchorMs = Date.now();
      renderUser();
      refreshEnergyUI();
      EngineAudio.flipFanfare();
      TG.haptic('notify', 'success');
      if ($('wheel-result')) {
        $('wheel-result').textContent = `🎉 Твой приз: ${res.segment.label}!`;
        $('wheel-result').classList.remove('hidden');
      }
      if (btn) btn.textContent = '✅ Приз получен! Приходи завтра';
      toast(`🎡 Выигрыш: ${res.segment.label}!`, 3500);
    } catch (e) {
      TG.haptic('notify', 'error');
      toast(e.message);
      if (btn) { btn.disabled = !wheelReady; btn.textContent = wheelReady ? '🎡 КРУТИТЬ БЕСПЛАТНО!' : '⏳ Приходи завтра'; }
    } finally {
      wheelSpinning = false;
    }
  }

  // ---------- Telegram Stars, Ежедневные задания, Рынок номеров ----------
  function openStarsModal() {
    const list = $('stars-list');
    list.innerHTML = '';
    const packs = (state.user && state.user.star_packs) || [];
    packs.forEach((p) => {
      const btn = document.createElement('button');
      btn.className = 'star-pack';
      const left = document.createElement('div'); left.className = 'sp-left';
      const cr = document.createElement('span'); cr.className = 'sp-cryst'; cr.textContent = `${p.crystals} 💎`;
      left.append(cr);
      if (p.badge) {
        const bg = document.createElement('span'); bg.className = 'sp-badge'; bg.textContent = p.badge;
        left.append(bg);
      }
      const pr = document.createElement('div'); pr.className = 'sp-price'; pr.textContent = `⭐ ${p.stars}`;
      btn.append(left, pr);
      btn.onclick = () => buyStarsPack(p.id);
      list.append(btn);
    });
    refreshAdsUI();
    $('stars-modal').classList.remove('hidden');
    TG.haptic('select');
  }

  async function buyStarsPack(packId) {
    if (state.busy) return;
    state.busy = true;
    try {
      const r = await API.starsInvoice(packId);
      if (TG.wa && TG.wa.openInvoice) {
        TG.wa.openInvoice(r.invoice_link, async (status) => {
          if (status === 'paid') {
            toast(`⭐ Оплачено! +${r.pack.crystals} 💎 начислено!`, 3500);
            TG.haptic('notify', 'success');
            await sleep(700);
            API.garage().then(applyGarage).catch(() => {});
            $('stars-modal').classList.add('hidden');
          } else if (status === 'failed') {
            toast('Оплата не прошла');
          }
        });
      } else {
        window.open(r.invoice_link, '_blank');
      }
    } catch (e) {
      toast(e.message, 3500);
    } finally { state.busy = false; }
  }

  let questsTab = 'daily';

  async function openQuestsModal(tab = null) {
    if (tab) questsTab = tab;
    $('quests-modal').classList.remove('hidden');
    document.querySelectorAll('.q-tab').forEach((b) => b.classList.toggle('active', b.dataset.qtab === questsTab));
    const list = $('quests-list');
    list.innerHTML = '<div class="empty-msg">Загрузка…</div>';
    try {
      if (questsTab === 'ach') {
        if ($('quests-subtitle')) $('quests-subtitle').textContent = 'Ачивки · 1–2 💎 за обычные/редкие и 5 💎 за супер-редкие';
        const data = await API.achievements();
        state.user = data.user; renderUser();
        renderAchievementsList(data.achievements || []);
      } else {
        if ($('quests-subtitle')) $('quests-subtitle').textContent = 'Обновляются каждый день · награда 1, 2 и 3 💎';
        const data = await API.quests();
        state.user = data.user; renderUser();
        renderQuestsList(data.quests || []);
      }
    } catch (e) { toast(e.message); }
  }

  function renderAchievementsList(items) {
    const list = $('quests-list');
    list.innerHTML = '';
    const sorted = [...items].sort((a, b) => {
      const rank = (x) => (x.unlocked && !x.claimed ? 0 : !x.unlocked ? 1 : 2);
      return rank(a) - rank(b);
    });
    sorted.forEach((a) => {
      const card = document.createElement('div');
      card.className = `ach-card tier-${a.tier}` + (!a.unlocked ? ' locked' : '');
      const left = document.createElement('div'); left.className = 'ach-left';
      const ico = document.createElement('div'); ico.className = 'ach-ico'; ico.textContent = a.icon;
      const inf = document.createElement('div');
      const tl = document.createElement('div'); tl.className = 'ach-title'; tl.textContent = a.title;
      const ds = document.createElement('div'); ds.className = 'ach-desc'; ds.textContent = a.desc;
      inf.append(tl, ds);
      left.append(ico, inf);
      const right = document.createElement('div'); right.className = 'ach-right';
      const btn = document.createElement('button'); btn.className = 'tune-buy cryst-btn';
      if (a.claimed) { btn.textContent = '✓ Получено'; btn.disabled = true; }
      else if (a.unlocked) {
        btn.textContent = `+${a.reward} 💎`;
        btn.onclick = async () => {
          try {
            const r = await API.claimAchievement(a.id);
            state.user = r.user; renderUser();
            renderAchievementsList(r.achievements);
            TG.haptic('notify', 'success');
            toast(`🏅 +${r.reward} 💎 за ачивку «${a.title}»!`);
          } catch (e) { toast(e.message); }
        };
      } else {
        btn.textContent = `🔒 ${a.reward} 💎`;
        btn.disabled = true;
      }
      right.append(btn);
      card.append(left, right);
      list.append(card);
    });
  }

  function renderQuestsList(quests) {
    const list = $('quests-list');
    list.innerHTML = '';
    quests.forEach((q) => {
      const card = document.createElement('div'); card.className = 'quest-card';
      const top = document.createElement('div'); top.className = 'quest-top';
      const t = document.createElement('div'); t.className = 'quest-title'; t.textContent = q.title;
      const rew = document.createElement('div'); rew.className = 'quest-rew'; rew.textContent = `+${q.reward} 💎`;
      top.append(t, rew);
      const bar = document.createElement('div'); bar.className = 'bar';
      const fill = document.createElement('i');
      fill.style.width = `${Math.min(100, (q.progress / q.target) * 100)}%`;
      bar.append(fill);
      const foot = document.createElement('div'); foot.className = 'quest-foot';
      const prog = document.createElement('span'); prog.textContent = `${q.progress} / ${q.target}`;
      const btn = document.createElement('button'); btn.className = 'tune-buy cryst-btn';
      if (q.claimed) { btn.textContent = 'Получено ✓'; btn.disabled = true; }
      else if (q.progress >= q.target) {
        btn.textContent = `Забрать +${q.reward} 💎`;
        btn.onclick = async () => {
          try {
            const r = await API.claimQuest(q.id);
            state.user = r.user; renderUser();
            renderQuestsList(r.quests);
            TG.haptic('notify', 'success');
            toast(`💎 +${r.reward} за ежедневное задание!`);
          } catch (e) { toast(e.message); }
        };
      } else { btn.textContent = 'В процессе'; btn.disabled = true; }
      foot.append(prog, btn);
      card.append(top, bar, foot);
      list.append(card);
    });
  }

  // ---------- Битва с боссами (10 боссов · 5 💎 за каждого) ----------
  async function openBossesModal() {
    $('bosses-modal').classList.remove('hidden');
    TG.haptic('select');
    const list = $('bosses-list');
    list.innerHTML = '<div class="empty-msg">Загрузка боссов…</div>';
    try {
      const data = await API.bosses();
      if ($('bosses-counter')) $('bosses-counter').textContent = `${data.defeated_count || 0}/${data.total || 10}`;
      renderBossesList(data.bosses || []);
    } catch (e) { toast(e.message); }
  }

  function renderBossesList(bosses) {
    const list = $('bosses-list');
    list.innerHTML = '';
    bosses.forEach((b) => {
      const card = document.createElement('div');
      card.className = 'boss-card' + (b.defeated ? ' done' : (b.is_next ? ' next' : (!b.unlocked ? ' locked' : '')));

      const top = document.createElement('div'); top.className = 'boss-top';
      const idBox = document.createElement('div'); idBox.className = 'boss-id';
      const ava = document.createElement('div'); ava.className = 'boss-ava'; ava.textContent = b.emoji || '👑';
      const info = document.createElement('div');
      const nm = document.createElement('div'); nm.className = 'boss-name'; nm.textContent = `#${b.id} ${b.name}`;
      const ttl = document.createElement('div'); ttl.className = 'boss-title'; ttl.textContent = `${b.title} · ${b.car_name} (${b.car_power} л.с.)`;
      info.append(nm, ttl);
      idBox.append(ava, info);

      const rew = document.createElement('div'); rew.className = 'boss-rew';
      const rCr = document.createElement('b');
      rCr.textContent = b.defeated ? '✅ 5 💎' : `+${b.reward_crystals} 💎`;
      const rMn = document.createElement('span');
      rMn.textContent = b.defeated ? 'Побеждён' : `+${money(b.reward_money)} ₽`;
      rew.append(rCr, rMn);
      top.append(idBox, rew);

      const quote = document.createElement('div'); quote.className = 'boss-quote';
      quote.textContent = `«${b.quote}»`;

      const foot = document.createElement('div'); foot.className = 'boss-foot';
      const meta = document.createElement('div'); meta.className = 'boss-meta';
      meta.textContent = `${ENV_LABELS[b.env] || b.env} · ${b.distance} м · ⏱ ${b.target_time ? b.target_time.toFixed(2) : '—'} с`;

      const btn = document.createElement('button');
      btn.className = 'boss-btn' + (b.defeated ? ' replay' : '');
      if (!b.unlocked) {
        btn.textContent = `🔒 Босс #${b.id - 1}`;
        btn.disabled = true;
      } else if (b.defeated) {
        btn.textContent = '⚔️ Реванш';
        btn.onclick = () => startBossBattle(b.id);
      } else {
        btn.textContent = '⚔️ Вызвать';
        btn.onclick = () => startBossBattle(b.id);
      }
      foot.append(meta, btn);
      card.append(top, quote, foot);
      list.append(card);
    });
  }

  async function startBossBattle(bossId) {
    if (state.busy) return;
    state.busy = true;
    try {
      const car = curCar();
      if (car && car.owned && car.id !== state.user.selected_car_id) applyGarage(await API.selectCar(car.id));
    } catch (e) { toast(e.message); state.busy = false; return; }
    state.busy = false;
    $('bosses-modal').classList.add('hidden');
    EngineAudio.ensure();
    show('match');
    $('match-setup').classList.add('hidden');
    $('match-searching').classList.remove('hidden');
    $('match-found').classList.add('hidden');
    state.match = null;
    state.raceStarted = false;
    TG.backButton(backToGarage);
    try {
      const [m] = await Promise.all([API.challengeBoss(bossId), sleep(450)]);
      state.match = m;
      renderMatch(m);
      TG.haptic('notify', 'success');
    } catch (e) {
      toast(e.message);
      backToGarage();
    }
  }

  const LAT_TO_CYR = { A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х' };
  const RAR_RANK = { common: 1, rare: 2, epic: 3, legendary: 4 };
  const mktState = { items: [], tab: 'all', q: '', rarity: 'all', cur: 'all', sort: 'new' };

  function normPlateQuery(s) {
    return String(s || '').toUpperCase().replace(/\s+/g, '').replace(/[ABEKMHOPCTYX]/g, (ch) => LAT_TO_CYR[ch] || ch);
  }

  async function openMarketModal() {
    $('market-modal').classList.remove('hidden');
    const list = $('market-list');
    list.innerHTML = '<div class="empty-msg">Загрузка лотов…</div>';
    try {
      const data = await API.market();
      state.user = data.user; renderUser();
      mktState.items = data.items || [];
      renderMarketList();
    } catch (e) { toast(e.message); }
  }

  function renderMarketList() {
    const list = $('market-list');
    const q = normPlateQuery(mktState.q);
    let items = mktState.items.filter((it) => {
      if (mktState.tab === 'mine' && !it.is_mine) return false;
      if (mktState.rarity !== 'all' && it.rarity !== mktState.rarity) return false;
      if (mktState.cur !== 'all' && it.currency !== mktState.cur) return false;
      if (q) {
        const hay = normPlateQuery(it.plate) + ' ' + String(it.seller_name || '').toUpperCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const toRubEq = (it) => (it.currency === 'crystals' ? it.price * 200 : it.price);
    if (mktState.sort === 'cheap') items.sort((a, b) => toRubEq(a) - toRubEq(b));
    else if (mktState.sort === 'expensive') items.sort((a, b) => toRubEq(b) - toRubEq(a));
    else if (mktState.sort === 'rare') items.sort((a, b) => (RAR_RANK[b.rarity] || 0) - (RAR_RANK[a.rarity] || 0) || b.id - a.id);
    else items.sort((a, b) => b.id - a.id);

    if ($('mkt-found-cnt')) $('mkt-found-cnt').textContent = `Найдено: ${items.length}`;
    list.innerHTML = '';
    if (!items.length) {
      const em = document.createElement('div'); em.className = 'empty-msg';
      em.textContent = mktState.tab === 'mine'
        ? 'У тебя нет выставленных номеров. Жми «+ Выставить»!'
        : (q || mktState.rarity !== 'all' || mktState.cur !== 'all'
          ? 'По этим фильтрам номеров не найдено'
          : 'На рынке пока пусто. Выстави свой номер первым!');
      list.append(em);
      return;
    }
    items.forEach((it) => {
      const row = document.createElement('div'); row.className = `mkt-row rar-${it.rarity}`;
      const left = document.createElement('div'); left.className = 'mkt-left';
      const headLine = document.createElement('div'); headLine.className = 'mkt-head-line';
      const pl = renderPlateEl(it.plate, false);
      const rar = document.createElement('span'); rar.className = `mkt-rar ${it.rarity}`;
      rar.textContent = RARITY_RU[it.rarity] || it.rarity;
      headLine.append(pl, rar);
      const sel = document.createElement('div'); sel.className = 'mkt-seller';
      const rem = it.expires_in_sec != null ? it.expires_in_sec : 0;
      const d = Math.floor(rem / 86400), h = Math.floor((rem % 86400) / 3600), m = Math.floor((rem % 3600) / 60);
      const ttlTxt = d > 0 ? `${d}д ${h}ч` : (h > 0 ? `${h}ч ${m}м` : `${Math.max(1, m)}м`);
      sel.innerHTML = `Продавец: ${it.seller_name}${it.is_mine ? ' (ты)' : ''} · <span class="mkt-ttl">⏳ ${ttlTxt}</span>`;
      left.append(headLine, sel);
      const btn = document.createElement('button');
      const priceTxt = it.currency === 'crystals' ? `${money(it.price)} 💎` : `${money(it.price)} ₽`;
      if (it.is_mine) {
        btn.className = 'tune-buy market-btn';
        btn.textContent = `Снять (${priceTxt})`;
        btn.onclick = async () => {
          try {
            const r = await API.marketCancel(it.id);
            state.user = r.user; renderUser();
            if (state.screen === 'profile') renderProfilePlates(r.user);
            if (state.screen === 'plates') renderPlatesScreen();
            openMarketModal();
            toast('Номер снят с продажи');
          } catch (e) { toast(e.message); }
        };
      } else {
        btn.className = 'tune-buy' + (it.currency === 'crystals' ? ' cryst-btn' : '');
        btn.textContent = `Купить · ${priceTxt}`;
        btn.onclick = async () => {
          try {
            const r = await API.marketBuy(it.id);
            state.user = r.user; renderUser();
            if (state.screen === 'profile') renderProfilePlates(r.user);
            if (state.screen === 'plates') renderPlatesScreen();
            openMarketModal();
            TG.haptic('notify', 'success');
            toast(`🎉 Номер ${r.plate} куплен и установлен!`);
          } catch (e) { TG.haptic('notify', 'error'); toast(e.message); }
        };
      }
      row.append(left, btn);
      list.append(row);
    });
  }

  let listingPlate = null, listingCur = 'rub';
  function openListPlateModal(plateStr) {
    listingPlate = plateStr;
    listingCur = 'rub';
    const prev = $('list-plate-preview'); prev.innerHTML = '';
    prev.append(renderPlateEl(plateStr, false));
    document.querySelectorAll('#list-cur-opts .setup-opt').forEach((b) =>
      b.classList.toggle('active', b.dataset.cur === 'rub'));
    $('list-plate-price').value = '5000';
    $('list-plate-modal').classList.remove('hidden');
  }

  async function confirmListPlate() {
    if (!listingPlate || state.busy) return;
    const price = parseInt($('list-plate-price').value, 10);
    if (!price || price <= 0) { toast('Введите корректную цену'); return; }
    state.busy = true;
    try {
      const r = await API.marketList(listingPlate, listingCur, price);
      state.user = r.user; renderUser(); renderProfilePlates(r.user);
      if (state.screen === 'plates') renderPlatesScreen();
      $('list-plate-modal').classList.add('hidden');
      if (!$('market-modal').classList.contains('hidden')) openMarketModal();
      TG.haptic('notify', 'success');
      toast(`🏪 Номер ${listingPlate} выставлен на рынок!`);
    } catch (e) { toast(e.message); }
    finally { state.busy = false; }
  }

  // ---------- init ----------
  async function init() {
    TG.init();
    document.querySelectorAll('#bottom-nav .nav-btn').forEach((btn) => {
      btn.onclick = () => { TG.haptic('select'); show(btn.dataset.tab); };
    });
    document.querySelectorAll('.tune-tab').forEach((btn) => {
      btn.onclick = () => {
        state.tuneSub = btn.dataset.sub;
        document.querySelectorAll('.tune-tab').forEach((b) => b.classList.toggle('active', b === btn));
        TG.haptic('select');
        renderTuning();
      };
    });
    document.querySelectorAll('#setup-mode .setup-opt').forEach((btn) => {
      btn.onclick = () => {
        state.freeRace = btn.dataset.free === '1';
        localStorage.setItem('drag_free', state.freeRace ? '1' : '0');
        TG.haptic('select'); syncSetupUI();
      };
    });
    document.querySelectorAll('#setup-dist .setup-opt').forEach((btn) => {
      btn.onclick = () => {
        state.distance = Number(btn.dataset.dist);
        localStorage.setItem('drag_dist', String(state.distance));
        TG.haptic('select'); syncSetupUI();
      };
    });
    document.querySelectorAll('#setup-env .setup-opt').forEach((btn) => {
      btn.onclick = () => {
        if (btn.disabled || !ACTIVE_ENVS.has(btn.dataset.env)) return;
        state.env = btn.dataset.env;
        localStorage.setItem('drag_env', state.env);
        TG.haptic('select'); syncSetupUI();
      };
    });
    if ($('btn-setup-back')) $('btn-setup-back').onclick = backToGarage;
    if ($('btn-setup-go')) $('btn-setup-go').onclick = () => goMatch();
    if ($('btn-drag-settings')) $('btn-drag-settings').onclick = () => {
      const p = $('drag-settings-panel');
      const b = $('btn-drag-settings');
      if (!p || !b) return;
      const open = p.classList.toggle('hidden');
      b.classList.toggle('active', !open);
      TG.haptic('select');
    };
    if ($('btn-buy-coins')) $('btn-buy-coins').onclick = openCoinsModal;
    if ($('tune-buy-coins')) $('tune-buy-coins').onclick = openCoinsModal;
    if ($('btn-buy-stars')) $('btn-buy-stars').onclick = openStarsModal;
    if ($('btn-quests-open')) $('btn-quests-open').onclick = () => openQuestsModal();
    document.querySelectorAll('.q-tab').forEach((btn) => {
      btn.onclick = () => { TG.haptic('select'); openQuestsModal(btn.dataset.qtab); };
    });
    if ($('btn-market-open')) $('btn-market-open').onclick = openMarketModal;
    if ($('btn-bosses-open')) $('btn-bosses-open').onclick = openBossesModal;
    if ($('bosses-close')) $('bosses-close').onclick = () => $('bosses-modal').classList.add('hidden');
    if ($('btn-chase-open')) $('btn-chase-open').onclick = openChaseSetup;
    if ($('chase-setup-close')) $('chase-setup-close').onclick = () => $('chase-setup-modal').classList.add('hidden');
    if ($('btn-chase-go')) $('btn-chase-go').onclick = startChaseGame;
    if ($('btn-chres-garage')) $('btn-chres-garage').onclick = () => $('chase-result-modal').classList.add('hidden');
    if ($('btn-chres-again')) $('btn-chres-again').onclick = () => { $('chase-result-modal').classList.add('hidden'); openChaseSetup(); };

    // Энергия и Бездорожье
    if ($('btn-energy-open')) $('btn-energy-open').onclick = openEnergyModal;
    if ($('energy-close')) $('energy-close').onclick = () => $('energy-modal').classList.add('hidden');
    if ($('btn-energy-refill')) $('btn-energy-refill').onclick = refillEnergyNow;
    if ($('btn-offroad-open')) $('btn-offroad-open').onclick = openOffroadSetup;
    if ($('offroad-setup-close')) $('offroad-setup-close').onclick = () => $('offroad-setup-modal').classList.add('hidden');
    if ($('btn-offroad-go')) $('btn-offroad-go').onclick = startOffroadGame;
    if ($('btn-offres-garage')) $('btn-offres-garage').onclick = () => $('offroad-result-modal').classList.add('hidden');
    if ($('btn-offres-again')) $('btn-offres-again').onclick = () => { $('offroad-result-modal').classList.add('hidden'); openOffroadSetup(); };
    if ($('btn-offroad-exit')) $('btn-offroad-exit').onclick = () => { if (offroad) offroad.finishRun('exit'); };
    document.querySelectorAll('#offroad-biome-opts .setup-opt').forEach((btn) => {
      btn.onclick = () => {
        offroadBiome = btn.dataset.biome;
        localStorage.setItem('drag_off_biome', offroadBiome);
        document.querySelectorAll('#offroad-biome-opts .setup-opt').forEach((b) => b.classList.toggle('active', b === btn));
        TG.haptic('select');
      };
    });
    const bindOffPedal = (el, prop) => {
      if (!el) return;
      const set = (v) => {
        el.classList.toggle('pressed', v);
        if (offroad) offroad[prop] = v;
      };
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); EngineAudio.ensure(); set(true); });
      el.addEventListener('pointerup', () => set(false));
      el.addEventListener('pointercancel', () => set(false));
      el.addEventListener('pointerleave', () => set(false));
    };
    bindOffPedal($('btn-off-gas'), 'gas');
    bindOffPedal($('btn-off-brake'), 'brake');
    window.addEventListener('keydown', (e) => {
      if (state.screen !== 'offroad' || !offroad) return;
      if (e.code === 'ArrowRight' || e.code === 'KeyD' || e.code === 'Space') { EngineAudio.ensure(); offroad.gas = true; if ($('btn-off-gas')) $('btn-off-gas').classList.add('pressed'); }
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') { EngineAudio.ensure(); offroad.brake = true; if ($('btn-off-brake')) $('btn-off-brake').classList.add('pressed'); }
    });
    window.addEventListener('keyup', (e) => {
      if (!offroad) return;
      if (e.code === 'ArrowRight' || e.code === 'KeyD' || e.code === 'Space') { offroad.gas = false; if ($('btn-off-gas')) $('btn-off-gas').classList.remove('pressed'); }
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') { offroad.brake = false; if ($('btn-off-brake')) $('btn-off-brake').classList.remove('pressed'); }
    });
    setInterval(refreshEnergyUI, 1000);
    if ($('btn-prof-market')) $('btn-prof-market').onclick = openMarketModal;
    if ($('coins-close')) $('coins-close').onclick = closeCoinsModal;
    if ($('stars-close')) $('stars-close').onclick = () => $('stars-modal').classList.add('hidden');
    if ($('quests-close')) $('quests-close').onclick = () => $('quests-modal').classList.add('hidden');
    if ($('market-close')) $('market-close').onclick = () => $('market-modal').classList.add('hidden');
    if ($('list-plate-close')) $('list-plate-close').onclick = () => $('list-plate-modal').classList.add('hidden');
    if ($('btn-list-plate-confirm')) $('btn-list-plate-confirm').onclick = confirmListPlate;
    document.querySelectorAll('#list-cur-opts .setup-opt').forEach((btn) => {
      btn.onclick = () => {
        listingCur = btn.dataset.cur;
        document.querySelectorAll('#list-cur-opts .setup-opt').forEach((b) => b.classList.toggle('active', b === btn));
        $('list-plate-price').value = listingCur === 'crystals' ? '15' : '5000';
      };
    });
    ['coins-modal', 'stars-modal', 'quests-modal', 'market-modal', 'list-plate-modal', 'bosses-modal', 'chase-setup-modal', 'chase-result-modal', 'energy-modal', 'xp-booster-modal', 'repair-modal', 'wheel-modal', 'offroad-setup-modal', 'offroad-result-modal', 'duel-setup-modal', 'promo-modal'].forEach((id) => {
      const m = $(id);
      if (m) m.onclick = (e) => { if (e.target === m && !wheelSpinning) m.classList.add('hidden'); };
    });
    if ($('btn-promo-open')) $('btn-promo-open').onclick = openPromoModal;
    if ($('btn-promo-profile')) $('btn-promo-profile').onclick = openPromoModal;
    if ($('promo-close')) $('promo-close').onclick = () => $('promo-modal').classList.add('hidden');
    if ($('btn-promo-redeem')) $('btn-promo-redeem').onclick = redeemPromoCode;
    if ($('promo-input')) $('promo-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') redeemPromoCode(); });
    if ($('player-level')) $('player-level').onclick = (e) => { e.stopPropagation(); openXpBoosterModal(); };
    if ($('prof-level-card')) $('prof-level-card').onclick = openXpBoosterModal;
    if ($('xp-booster-close')) $('xp-booster-close').onclick = () => $('xp-booster-modal').classList.add('hidden');
    if ($('btn-xp-booster-buy')) $('btn-xp-booster-buy').onclick = buyXpBooster;
    if ($('repair-close')) $('repair-close').onclick = () => $('repair-modal').classList.add('hidden');
    if ($('btn-repair-rub')) $('btn-repair-rub').onclick = () => doRepairCar('rub');
    if ($('btn-repair-cryst')) $('btn-repair-cryst').onclick = () => doRepairCar('crystals');
    if ($('btn-ad-repair')) $('btn-ad-repair').onclick = () => watchRewardedAd('repair', repairCarObj ? repairCarObj.id : null);
    if ($('btn-ad-energy')) $('btn-ad-energy').onclick = () => watchRewardedAd('energy');
    if ($('btn-ad-coins')) $('btn-ad-coins').onclick = () => watchRewardedAd('coins');
    if ($('btn-ad-rubx2')) $('btn-ad-rubx2').onclick = () => watchRewardedAd('rub_x2');
    if ($('btn-ad-crystals')) $('btn-ad-crystals').onclick = () => watchRewardedAd('crystals');
    if ($('btn-ad-trophy-shield')) $('btn-ad-trophy-shield').onclick = doTrophyShieldAd;
    if ($('btn-offrev-ad')) $('btn-offrev-ad').onclick = doOffroadRevive;
    if ($('btn-offrev-stop')) $('btn-offrev-stop').onclick = declineOffroadRevive;
    if ($('btn-wheel-open')) $('btn-wheel-open').onclick = openWheelModal;
    if ($('wheel-close')) $('wheel-close').onclick = () => { if (!wheelSpinning) $('wheel-modal').classList.add('hidden'); };
    if ($('btn-wheel-spin')) $('btn-wheel-spin').onclick = spinDailyWheel;
    document.querySelectorAll('.coin-pack').forEach((btn) => {
      btn.onclick = () => buyCoinsPack(Number(btn.dataset.c));
    });
    const gp = $('garage-profile-btn');
    if (gp) gp.onclick = () => { TG.haptic('select'); show('profile'); };
    $('prev-car').onclick = () => switchCar(-1);
    $('next-car').onclick = () => switchCar(1);
    $('btn-car-action').onclick = onCarAction;
    if ($('btn-showroom-open')) $('btn-showroom-open').onclick = () => openShowroom();
    if ($('btn-showroom-back')) $('btn-showroom-back').onclick = closeShowroom;
    if ($('sr-prev')) $('sr-prev').onclick = () => switchShowroom(-1);
    if ($('sr-next')) $('sr-next').onclick = () => switchShowroom(1);
    if ($('btn-sr-buy')) $('btn-sr-buy').onclick = onShowroomAction;
    document.querySelectorAll('#showroom-tabs .tune-tab').forEach((btn) => {
      btn.onclick = () => {
        showroomState.cat = btn.dataset.cat;
        const list = showroomCars();
        const firstUnowned = list.findIndex((c) => !c.owned);
        showroomState.idx = firstUnowned >= 0 ? firstUnowned : 0;
        TG.haptic('select');
        renderShowroom();
      };
    });
    $('btn-race').onclick = openRaceSetup;
    $('btn-match-back').onclick = cancelMatchAndBack;
    $('btn-start-race').onclick = startRace;
    $('btn-to-garage').onclick = backToGarage;
    $('btn-again').onclick = () => {
      if (duelState.lastResultMode) { duelState.lastResultMode = false; show('garage'); openDuelSetupModal(); }
      else if (state.match && state.match.is_boss) { show('garage'); openBossesModal(); }
      else openRaceSetup();
    };
    if ($('btn-plate-box')) $('btn-plate-box').onclick = () => { TG.haptic('select'); show('plates'); };
    if ($('btn-pl-spin')) $('btn-pl-spin').onclick = openPlateBox;
    if ($('btn-pl-keep')) $('btn-pl-keep').onclick = () => resolvePendingPlate('keep');
    if ($('btn-pl-sell')) $('btn-pl-sell').onclick = () => resolvePendingPlate('sell');
    if ($('btn-pl-crystals')) $('btn-pl-crystals').onclick = openStarsModal;
    if ($('btn-pl-market')) $('btn-pl-market').onclick = openMarketModal;
    if ($('btn-pl-turbo')) $('btn-pl-turbo').onclick = () => {
      plateTurbo = !plateTurbo;
      localStorage.setItem('drag_pl_turbo', plateTurbo ? '1' : '0');
      TG.haptic('select');
      renderPlatesScreen();
    };
    if ($('btn-plate-keep')) $('btn-plate-keep').onclick = () => resolvePendingPlate('keep');
    if ($('btn-plate-sell')) $('btn-plate-sell').onclick = () => resolvePendingPlate('sell');
    if ($('btn-slot-keep')) $('btn-slot-keep').onclick = () => resolvePendingPlate('keep');
    if ($('btn-slot-sell')) $('btn-slot-sell').onclick = () => resolvePendingPlate('sell');
    if ($('btn-slot-close')) $('btn-slot-close').onclick = () => $('plate-roll-modal').classList.add('hidden');
    document.querySelectorAll('.mkt-tab').forEach((btn) => {
      btn.onclick = () => {
        mktState.tab = btn.dataset.mtab;
        document.querySelectorAll('.mkt-tab').forEach((b) => b.classList.toggle('active', b === btn));
        TG.haptic('select'); renderMarketList();
      };
    });
    if ($('mkt-search')) $('mkt-search').oninput = (e) => { mktState.q = e.target.value; renderMarketList(); };
    if ($('mkt-sort')) $('mkt-sort').onchange = (e) => { mktState.sort = e.target.value; renderMarketList(); };
    document.querySelectorAll('#mkt-rarity-filters .f-chip').forEach((btn) => {
      btn.onclick = () => {
        mktState.rarity = btn.dataset.rar;
        document.querySelectorAll('#mkt-rarity-filters .f-chip').forEach((b) => b.classList.toggle('active', b === btn));
        TG.haptic('select'); renderMarketList();
      };
    });
    document.querySelectorAll('#mkt-cur-filters .f-chip').forEach((btn) => {
      btn.onclick = () => {
        mktState.cur = btn.dataset.cur;
        document.querySelectorAll('#mkt-cur-filters .f-chip').forEach((b) => b.classList.toggle('active', b === btn));
        TG.haptic('select'); renderMarketList();
      };
    });
    if ($('btn-mkt-add')) $('btn-mkt-add').onclick = () => {
      const owned = (state.user && state.user.owned_plates) || [];
      if (!owned.length) { toast('У тебя пока нет номеров. Крути бокс во вкладке «Номера»!'); return; }
      const target = (state.user.plate && owned.includes(state.user.plate)) ? state.user.plate : owned[0];
      openListPlateModal(target);
    };
    if ($('btn-res-duel')) $('btn-res-duel').onclick = openDuelSetupModal;
    if ($('btn-duel-profile')) $('btn-duel-profile').onclick = openDuelSetupModal;
    if ($('btn-admin-open')) $('btn-admin-open').onclick = () => { location.href = '/admin'; };
    if ($('duel-setup-close')) $('duel-setup-close').onclick = () => $('duel-setup-modal').classList.add('hidden');
    if ($('btn-dl-create')) $('btn-dl-create').onclick = () => createDuelRoom('crystals');
    if ($('btn-dl-create-ad')) $('btn-dl-create-ad').onclick = () => createDuelRoom('ad');
    if ($('btn-dl-ready')) $('btn-dl-ready').onclick = toggleDuelReady;
    if ($('btn-dl-leave')) $('btn-dl-leave').onclick = leaveDuelRoom;
    if ($('btn-dl-share')) $('btn-dl-share').onclick = () => {
      if (!duelState.token) return;
      const r = duelState.room || duelSetup;
      const fmtD = r.distance >= 4000 ? '4 км' : `${r.distance || 402} м`;
      shareTelegramLink(duelRoomLink(duelState.token), `⚔️ Залетай на живую онлайн-дуэль 1×1 (${fmtD}) в «Драг на районе»! Одноразовая ссылка:`);
    };
    if ($('btn-dl-copy')) $('btn-dl-copy').onclick = () => {
      if (!duelState.token) return;
      copyText(duelRoomLink(duelState.token), 'Одноразовая ссылка на дуэль скопирована!');
    };
    document.querySelectorAll('#dl-setup-dist .setup-opt').forEach((btn) => {
      btn.onclick = () => {
        duelSetup.distance = Number(btn.dataset.dist);
        document.querySelectorAll('#dl-setup-dist .setup-opt').forEach((b) => b.classList.toggle('active', b === btn));
        TG.haptic('select');
      };
    });
    document.querySelectorAll('#dl-setup-env .setup-opt').forEach((btn) => {
      btn.onclick = () => {
        if (btn.disabled || !ACTIVE_ENVS.has(btn.dataset.env)) return;
        duelSetup.env = btn.dataset.env;
        if (typeof RaceScene !== 'undefined' && RaceScene.preload) RaceScene.preload(duelSetup.env);
        document.querySelectorAll('#dl-setup-env .setup-opt').forEach((b) => b.classList.toggle('active', b === btn));
        TG.haptic('select');
      };
    });
    document.querySelectorAll('#dl-setup-weather .setup-opt').forEach((btn) => {
      btn.onclick = () => {
        duelSetup.weather = btn.dataset.w;
        document.querySelectorAll('#dl-setup-weather .setup-opt').forEach((b) => b.classList.toggle('active', b === btn));
        TG.haptic('select');
      };
    });
    document.querySelectorAll('#dl-setup-tod .setup-opt').forEach((btn) => {
      btn.onclick = () => {
        duelSetup.tod = btn.dataset.tod;
        document.querySelectorAll('#dl-setup-tod .setup-opt').forEach((b) => b.classList.toggle('active', b === btn));
        TG.haptic('select');
      };
    });
    const getRefLink = () => `https://t.me/${(state.user && state.user.bot_username) || 'ColodkaProductionRacebot'}?start=ref_${state.user ? state.user.telegram_id : 0}`;
    if ($('btn-ref-share')) $('btn-ref-share').onclick = () => shareTelegramLink(getRefLink(), '🚗 Гоняйся на Жигулях, Приоре и КАМАЗе в «Драг на районе»! Заходи по моей ссылке и получи +5 💎 и +1 000 ₽!');
    if ($('btn-ref-copy')) $('btn-ref-copy').onclick = () => copyText(getRefLink(), 'Реферальная ссылка скопирована!');

    // Скрытый жест разработчика: 7 быстрых тапов по месту в профиле
    let secretTaps = 0, secretTimer = null;
    const rankEl = $('prof-rank');
    if (rankEl) rankEl.onclick = async () => {
      secretTaps++;
      clearTimeout(secretTimer);
      secretTimer = setTimeout(() => { secretTaps = 0; }, 1400);
      if (secretTaps >= 7) {
        secretTaps = 0;
        const code = prompt('Ключ:');
        if (!code) return;
        try {
          const r = await API.claimDev(code, 100);
          state.user = r.user; renderUser();
          loadProfile();
          API.garage().then(applyGarage).catch(() => {});
          toast('🔥 Промокод активирован! Макс. уровень, монеты и кристаллы!', 4000);
        } catch (_) {}
      }
    };

    const st = $('sound-toggle');
    st.textContent = EngineAudio.enabled ? '🔊' : '🔇';
    st.onclick = () => { st.textContent = EngineAudio.toggle() ? '🔊' : '🔇'; };
    // Переключатель топов (Топ-20 гонщиков ↔ Топ-20 бездорожья)
    if ($('btn-top-prev')) $('btn-top-prev').onclick = () => switchTopMode(-1);
    if ($('btn-top-next')) $('btn-top-next').onclick = () => switchTopMode(1);

    // свайп по гаражу (перелистывание машин на сцене)
    let sx = null;
    const stage = $('garage-canvas');
    stage.addEventListener('pointerdown', (e) => { sx = e.clientX; });
    stage.addEventListener('pointerup', (e) => { if (sx != null && Math.abs(e.clientX - sx) > 40) switchCar(e.clientX < sx ? 1 : -1); sx = null; });

    // Горизонтальный свайп между основными вкладками (Гараж ↔ Тюнинг ↔ Номера ↔ Топ ↔ Профиль)
    const TAB_ORDER = ['garage', 'tuning', 'plates', 'top', 'profile'];
    const appEl = $('app');
    if (appEl) {
      let tStartX = 0, tStartY = 0, tStartT = 0, tValid = false;
      const shouldIgnoreSwipe = (target) => {
        if (!target || !target.closest) return true;
        if (!NAV_SCREENS.has(state.screen) || state.busy || slotTimer) return true;
        if (document.querySelector('.modal:not(.hidden)')) return true;
        return Boolean(target.closest('#garage-canvas, .garage-stage, input, select, textarea, canvas, .mkt-filters, .tune-slider-wrap'));
      };
      const finishTabSwipe = (endX, endY) => {
        if (!tValid) return;
        tValid = false;
        const dx = endX - tStartX;
        const dy = endY - tStartY;
        const dt = Date.now() - tStartT;
        if (dt > 650 || Math.abs(dx) < 62 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        const curIdx = TAB_ORDER.indexOf(state.screen);
        if (curIdx < 0) return;
        const nextIdx = curIdx + (dx < 0 ? 1 : -1);
        if (nextIdx >= 0 && nextIdx < TAB_ORDER.length) {
          TG.haptic('select');
          show(TAB_ORDER[nextIdx]);
        }
      };
      appEl.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1 || shouldIgnoreSwipe(e.target)) { tValid = false; return; }
        tStartX = e.touches[0].clientX;
        tStartY = e.touches[0].clientY;
        tStartT = Date.now();
        tValid = true;
      }, { passive: true });
      appEl.addEventListener('touchend', (e) => {
        if (!tValid || !e.changedTouches.length) return;
        finishTabSwipe(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
      }, { passive: true });
      appEl.addEventListener('touchcancel', () => { tValid = false; }, { passive: true });
      appEl.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'mouse' || e.button !== 0 || shouldIgnoreSwipe(e.target)) return;
        tStartX = e.clientX; tStartY = e.clientY; tStartT = Date.now(); tValid = true;
      });
      appEl.addEventListener('pointerup', (e) => {
        if (e.pointerType !== 'mouse') return;
        finishTabSwipe(e.clientX, e.clientY);
      });
    }
    window.addEventListener('resize', () => requestAnimationFrame(() => {
      if (state.screen === 'showroom') drawShowroom();
      else drawGarage();
    }));
    window.addEventListener('car-sprite-loaded', () => requestAnimationFrame(() => {
      if (state.screen === 'showroom') drawShowroom();
      else if (state.screen === 'match' && state.match && !$('match-found').classList.contains('hidden')) renderMatch(state.match);
      else if (state.screen === 'duel-lobby' && duelState.room) renderDuelLobby();
      else drawGarage();
    }));

    const qs = new URLSearchParams(window.location.search);
    const tgStart = (TG.wa && TG.wa.initDataUnsafe && TG.wa.initDataUnsafe.start_param) || '';
    const startParam = tgStart || (qs.get('room') ? `room_${qs.get('room')}` : (qs.get('ref') ? `ref_${qs.get('ref')}` : ''));

    let duelRoomToken = qs.get('room') || null;
    try {
      const authRes = await API.auth(startParam);
      if (authRes.ref_awarded) toast('🎁 Бонус по приглашению: +5 💎 и +1 000 ₽!', 4000);
      if (authRes.duel_room_token) duelRoomToken = authRes.duel_room_token;
      applyGarage(await API.garage());
    } catch (e) {
      toast('Нет связи с сервером: ' + e.message, 6000);
    }
    show('garage');
    if (duelRoomToken) enterDuelRoom(duelRoomToken);
    // Фоновая авто-синхронизация с сервером/админкой каждые 15 сек + при возврате в окно
    setInterval(syncGarage, 15000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) syncGarage(); });
    window.addEventListener('focus', syncGarage);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
