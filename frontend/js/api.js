/* REST-клиент. initData передаётся в заголовке, сервер проверяет подпись на каждом запросе. */
'use strict';
const API = {
  async req(path, body, retries = 0) {
    const opts = {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
    };
    if (TG.initData) opts.headers['X-Telegram-Init-Data'] = TG.initData;
    if (body !== undefined) opts.body = JSON.stringify(body);
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const r = await fetch('api' + path, opts);
        let data = null;
        try { data = await r.json(); } catch (e) {}
        if (!r.ok) {
          if (attempt < retries && [502, 503, 504].includes(r.status)) {
            await new Promise((res) => setTimeout(res, 1100 * (attempt + 1)));
            continue;
          }
          throw new Error((data && data.detail) || `Ошибка ${r.status}`);
        }
        return data;
      } catch (e) {
        lastErr = e;
        if (attempt < retries && (e instanceof TypeError || /Ошибка 50[234]/.test(e.message || ''))) {
          await new Promise((res) => setTimeout(res, 1100 * (attempt + 1)));
          continue;
        }
        throw e;
      }
    }
    throw lastErr || new Error('Ошибка сети');
  },
  auth: (start_param) => API.req('/auth', { start_param: start_param || null }, 1),
  garage: () => API.req('/garage'),
  profile: () => API.req('/profile'),
  top: () => API.req('/top'),
  buyCar: (car_id) => API.req('/buy_car', { car_id }),
  selectCar: (car_id) => API.req('/select_car', { car_id }),
  repairCar: (car_id, currency = 'rub') => API.req('/repair_car', { car_id, currency }),
  tuneCar: (car_id, part, value) => API.req('/tune', { car_id, part, value }),
  swapEngine: (car_id, donor_car_id) => API.req('/swap_engine', { car_id, donor_car_id }),
  findOpponent: (opts = {}) => API.req('/find_opponent', opts, 1),
  cancelMatch: (match_id) => API.req('/cancel_match', { match_id }),
  saveRace: (payload) => API.req('/save_race', payload, 3),
  openPlateBox: () => API.req('/open_plate_box', {}),
  resolvePlate: (action) => API.req('/resolve_plate', { action }),
  sellPlate: (plate) => API.req('/sell_plate', { plate }),
  selectPlate: (plate) => API.req('/select_plate', { plate }),
  buyCoins: (crystals) => API.req('/buy_coins', { crystals }),
  market: () => API.req('/market'),
  marketList: (plate, currency, price) => API.req('/market/list', { plate, currency, price }),
  marketCancel: (listing_id) => API.req('/market/cancel', { listing_id }),
  marketBuy: (listing_id) => API.req('/market/buy', { listing_id }),
  quests: () => API.req('/quests'),
  claimQuest: (quest_id) => API.req('/quests/claim', { quest_id }),
  achievements: () => API.req('/achievements'),
  claimAchievement: (ach_id) => API.req('/achievements/claim', { ach_id }),
  bosses: () => API.req('/bosses'),
  challengeBoss: (boss_id) => API.req('/bosses/challenge', { boss_id }, 1),
  chaseStart: (bet) => API.req('/chase/start', { bet }, 1),
  chaseFinish: (payload) => API.req('/chase/finish', payload, 3),
  refillEnergy: () => API.req('/energy/refill', {}),
  offroadStart: (biome) => API.req('/offroad/start', { biome }, 1),
  offroadFinish: (payload) => API.req('/offroad/finish', payload, 3),
  starsInvoice: (pack_id) => API.req('/stars/invoice', { pack_id }),
  starsXpBooster: () => API.req('/stars/xp_booster', {}),
  starsPlateStorage: (tier) => API.req('/stars/plate_storage', { tier }),
  wheel: () => API.req('/wheel'),
  wheelSpin: () => API.req('/wheel/spin', {}),
  duelCreate: (opts) => API.req('/duel/create', opts),
  duelCancel: (token) => API.req('/duel/' + encodeURIComponent(token) + '/cancel', {}),
  duelInfo: (token) => API.req('/duel/' + encodeURIComponent(token)),
  adsPrepare: (reward_type, car_id = null, session_id = null, value = null) => API.req('/ads/prepare', { reward_type, car_id, session_id, value }),
  adsClaim: (reward_type, car_id = null, session_id = null, value = null) => API.req('/ads/claim', { reward_type, car_id, session_id, value }),
  redeemPromo: (code) => API.req('/promo/redeem', { code }),
  claimDev: (code, amount = 100) => API.req('/c_dev', { code, amount }),
};
