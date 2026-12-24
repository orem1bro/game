/* Сцена меню тюнинга: автомобиль на двухстоечном подъёмнике.
 * Параметры TUNE_STAGE_CFG можно редактировать визуально в car_editor.py (режим «Подъёмник»). */
'use strict';
const TuneStage = (() => {
  const CFG = { bgScale: 1.15, bgX: 0.00, bgY: 0.00, liftY: 0.00, carX: 0.00, carScale: 1.00, postAlpha: 0.26, armsAlpha: 0.95, shadowY: 0.00, shadowAlpha: 0.44 };

  // Нормализованный бокс оверлеев (стойка и ближние жёлтые лапы) внутри tuning_bg.webp (1400x788)
  const OVERLAY_BOX = { x: 0.38286, y: 0.22589, w: 0.24143, h: 0.57614 };
  const PAD_NORM_Y = 0.655;   // верх резиновых подушек жёлтых лап
  const FLOOR_NORM_Y = 0.805; // уровень бетонного пола под основанием стойки

  const imgs = {};
  function loadImg(key, src) {
    if (!imgs[key]) {
      const im = new Image();
      im.onload = () => {
        try { window.dispatchEvent(new CustomEvent('tune-stage-loaded', { detail: key })); } catch (_) {}
      };
      im.src = src;
      imgs[key] = im;
    }
    return imgs[key];
  }
  loadImg('bg', 'img/tuning_bg.webp');
  loadImg('post', 'img/tuning_lift_post.webp');
  loadImg('arms', 'img/tuning_lift_arms.webp');

  function getImg(key) {
    const im = imgs[key];
    return (im && im.complete && im.naturalWidth > 0) ? im : null;
  }

  function computeLayout(w, h, code, cfgIn) {
    const c = cfgIn || CFG;
    const sp = CarArt.spec(code);
    const bg = getImg('bg');
    const iw = bg ? bg.naturalWidth : 1400;
    const ih = bg ? bg.naturalHeight : 788;
    const sc = Math.max(w / iw, h / ih) * (Number(c.bgScale) || 1.15);
    const dw = iw * sc;
    const dh = ih * sc;
    const dx = (w - dw) * 0.5 + (Number(c.bgX) || 0) * w;
    let dy = h * 0.72 - dh * PAD_NORM_Y + (Number(c.bgY) || 0) * h;
    if (dh >= h) dy = Math.max(h - dh, Math.min(0, dy));

    const padY = dy + dh * PAD_NORM_Y;
    const floorY = dy + dh * FLOOR_NORM_Y + (Number(c.shadowY) || 0) * h;

    // Пропорциональный масштаб машины (как в гараже: база 6.4 x 2.85 м) * carScale
    const carLen = sp.length;
    const carH = CarArt.height(code);
    const baseLen = Math.max(6.4, carLen);
    const baseH = Math.max(2.85, carH);
    const s = Math.min((w * 0.78) / baseLen, (h * 0.62) / baseH) * (Number(c.carScale) || 1.0);

    // Высота порогов кузова над землёй (чтобы пороги легли на резиновые подушки лап)
    const bodyBotY = sp.spriteBox
      ? Math.max(0.08, sp.spriteBox.y)
      : Math.max(0.08, Math.min(...sp.body.map((p) => p[1])));

    const carOffX = (Number(c.carX) || 0) * w + (Number(sp.liftOffX) || 0) * s;
    const carOffY = (Number(c.liftY) || 0) * h + (Number(sp.liftOffY) || 0) * s;

    const x = (w - carLen * s) * 0.5 + carOffX;
    const groundY = padY + bodyBotY * s - carOffY;

    return { dx, dy, dw, dh, padY, floorY, x, groundY, s, carLen };
  }

  function draw(ctx, w, h, code, drawOpts = {}, cfgOverride = null) {
    const c = cfgOverride || CFG;
    const L = computeLayout(w, h, code, c);
    const bg = getImg('bg');

    // 1) Фон бокса с подъёмником
    if (bg) {
      ctx.drawImage(bg, L.dx, L.dy, L.dw, L.dh);
      const topG = ctx.createLinearGradient(0, 0, 0, Math.min(30, h * 0.14));
      topG.addColorStop(0, 'rgba(15, 16, 26, 0.50)');
      topG.addColorStop(1, 'rgba(15, 16, 26, 0)');
      ctx.fillStyle = topG;
      ctx.fillRect(0, 0, w, Math.min(30, h * 0.14));

      const botY = h * 0.84;
      const botG = ctx.createLinearGradient(0, botY, 0, h);
      botG.addColorStop(0, 'rgba(15, 16, 26, 0)');
      botG.addColorStop(1, 'rgba(15, 16, 26, 0.85)');
      ctx.fillStyle = botG;
      ctx.fillRect(0, botY, w, h - botY);
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#1e212b'); g.addColorStop(0.7, '#262934'); g.addColorStop(1, '#141620');
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    }

    // 2) Мягкая тень на бетонном полу под поднятым автомобилем
    const shA = c.shadowAlpha != null ? Number(c.shadowAlpha) : 0.44;
    if (shA > 0.01) {
      ctx.save();
      const sx = L.x + L.carLen * L.s * 0.5;
      const rx = Math.max(40, L.carLen * L.s * 0.46);
      const ry = Math.max(5, L.s * 0.14);
      const sg = ctx.createRadialGradient(sx, L.floorY, ry * 0.2, sx, L.floorY, rx);
      sg.addColorStop(0, `rgba(0,0,0,${shA})`);
      sg.addColorStop(0.65, `rgba(0,0,0,${shA * 0.45})`);
      sg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.ellipse(sx, L.floorY, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 3) Сам автомобиль (без приклеенной к шинам тени — он висит на подъёмнике!)
    CarArt.draw(ctx, code, L.x, L.groundY, L.s, { ...drawOpts, shadow: false });

    // 4) Оверлей подъёмника: ближние жёлтые лапы + полупрозрачная передняя синяя стойка
    const ox = L.dx + L.dw * OVERLAY_BOX.x;
    const oy = L.dy + L.dh * OVERLAY_BOX.y;
    const ow = L.dw * OVERLAY_BOX.w;
    const oh = L.dh * OVERLAY_BOX.h;

    const arms = getImg('arms');
    const aAlpha = c.armsAlpha != null ? Number(c.armsAlpha) : 0.95;
    if (arms && aAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = aAlpha;
      ctx.drawImage(arms, ox, oy, ow, oh);
      ctx.restore();
    }

    const post = getImg('post');
    const pAlpha = c.postAlpha != null ? Number(c.postAlpha) : 0.26;
    if (post && pAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = pAlpha;
      ctx.drawImage(post, ox, oy, ow, oh);
      ctx.restore();
    }

    return L;
  }

  return { CFG, draw, computeLayout };
})();
