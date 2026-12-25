/* Процедурная векторная отрисовка автомобилей (cartoon-стиль, вид сбоку).
 * Координаты в спецификациях — метры: x от заднего бампера вперёд, y от земли вверх.
 * Для перехода на PNG-спрайты: добавьте в spec поле sprite: 'img/cars/vaz2107.png' —
 * draw() нарисует картинку вместо вектора (колёса продолжат вращаться процедурно). */
'use strict';
const CarArt = (() => {
  const TAU = Math.PI * 2;
  const OUT = '#14141c';
  const CHROME = '#e3e8ee';
  const spriteCache = {};
  const tintedSpriteCache = new Map();
  const winMaskCache = new Map();
  const maskDataCache = new Map();
  const wellMaskCache = new Map();
  const fenderOverlayCache = new Map();

  function getSpriteKey(sp) {
    if (!sp || !sp.sprite) return '';
    const file = sp.sprite.split('/').pop() || '';
    const dot = file.lastIndexOf('.');
    return dot > 0 ? file.slice(0, dot) : file;
  }

  function getWindowPolys(sp) {
    if (typeof CAR_WINDOWS === 'undefined') return null;
    const k = getSpriteKey(sp);
    const p = k && CAR_WINDOWS[k];
    return (Array.isArray(p) && p.length) ? p : null;
  }

  function getWindowMask(w, h, sp, winPolys) {
    if (!winPolys || !winPolys.length) return null;
    const ck = `${sp.sprite}|${w}x${h}`;
    if (winMaskCache.has(ck)) return winMaskCache.get(ck);
    const mcv = document.createElement('canvas');
    mcv.width = w; mcv.height = h;
    const mctx = mcv.getContext('2d', { willReadFrequently: true });
    mctx.fillStyle = '#fff';
    mctx.beginPath();
    for (let pi = 0; pi < winPolys.length; pi++) {
      const p = winPolys[pi];
      for (let i = 0; i < p.length; i += 2) {
        const px = p[i] * w * 0.001;
        const py = p[i + 1] * h * 0.001;
        if (i === 0) mctx.moveTo(px, py);
        else mctx.lineTo(px, py);
      }
      mctx.closePath();
    }
    mctx.fill();
    let mask = null;
    try {
      const md = mctx.getImageData(0, 0, w, h).data;
      mask = new Uint8Array(w * h);
      for (let i = 0, len = w * h; i < len; i++) mask[i] = md[i * 4 + 3];
    } catch (_) {
      mask = null;
    }
    winMaskCache.set(ck, mask);
    return mask;
  }

  function applyWindowTintOverlay(cctx, w, h, winPolys, tint) {
    cctx.save();
    cctx.beginPath();
    let minX = w, maxX = 0, minY = h, maxY = 0;
    for (let pi = 0; pi < winPolys.length; pi++) {
      const p = winPolys[pi];
      for (let i = 0; i < p.length; i += 2) {
        const px = p[i] * w * 0.001;
        const py = p[i + 1] * h * 0.001;
        if (i === 0) cctx.moveTo(px, py);
        else cctx.lineTo(px, py);
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      cctx.closePath();
    }
    cctx.clip();
    // Строго по альфе спрайта — тонировка никогда не выйдет за силуэт машины
    cctx.globalCompositeOperation = 'source-atop';

    const spanW = Math.max(40, maxX - minX);
    const spanH = Math.max(16, maxY - minY);

    // 1) Ровная плёнка тонировки без пятен и непрокрашенных бликов
    const tg = cctx.createLinearGradient(0, minY, 0, maxY);
    if (tint === 'bunker') {
      tg.addColorStop(0, 'rgba(20, 25, 34, 0.90)');
      tg.addColorStop(0.45, 'rgba(9, 12, 18, 0.93)');
      tg.addColorStop(1, 'rgba(5, 7, 11, 0.96)');
    } else {
      tg.addColorStop(0, 'rgba(22, 30, 42, 0.56)');
      tg.addColorStop(0.5, 'rgba(12, 17, 26, 0.62)');
      tg.addColorStop(1, 'rgba(7, 10, 16, 0.68)');
    }
    cctx.fillStyle = tg;
    cctx.fillRect(minX - 2, minY - 2, spanW + 4, spanH + 4);

    // 2) Аккуратные диагональные блики глянцевого тонированного стекла
    const sheenAlpha = tint === 'bunker' ? 0.13 : 0.15;
    cctx.fillStyle = `rgba(255, 255, 255, ${sheenAlpha})`;
    const streaks = [
      [minX + spanW * 0.22, spanW * 0.055],
      [minX + spanW * 0.30, spanW * 0.022],
      [minX + spanW * 0.66, spanW * 0.048],
    ];
    const slant = spanH * 0.48;
    for (let si = 0; si < streaks.length; si++) {
      const sx = streaks[si][0], sw = streaks[si][1];
      cctx.beginPath();
      cctx.moveTo(sx + slant, minY - 4);
      cctx.lineTo(sx + slant + sw, minY - 4);
      cctx.lineTo(sx + sw, maxY + 4);
      cctx.lineTo(sx, maxY + 4);
      cctx.closePath();
      cctx.fill();
    }

    // 3) Мягкая тень у верхнего уплотнителя для объёма
    const rimH = Math.max(6, spanH * 0.18);
    const rim = cctx.createLinearGradient(0, minY, 0, minY + rimH);
    rim.addColorStop(0, 'rgba(0, 0, 0, 0.36)');
    rim.addColorStop(1, 'rgba(0, 0, 0, 0)');
    cctx.fillStyle = rim;
    cctx.fillRect(minX - 2, minY - 2, spanW + 4, rimH + 2);

    cctx.restore();
  }

  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d > 1e-6) {
      if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      else if (mx === g) h = ((b - r) / d + 2) / 6;
      else h = ((r - g) / d + 4) / 6;
    }
    return [h * 360, mx > 1e-6 ? d / mx : 0, mx];
  }

  function hsvToRgb(hDeg, s, v) {
    const h = (((hDeg % 360) + 360) % 360) / 60;
    const c = v * s, x = c * (1 - Math.abs((h % 2) - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 1) { r = c; g = x; }
    else if (h < 2) { r = x; g = c; }
    else if (h < 3) { g = c; b = x; }
    else if (h < 4) { g = x; b = c; }
    else if (h < 5) { r = x; b = c; }
    else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }

  function parseHexRgb(hex) {
    let c = (hex || '#c8362b').replace('#', '');
    if (c.length === 3) c = c.split('').map((ch) => ch + ch).join('');
    if (c.length !== 6) return [200, 54, 43];
    return [parseInt(c.slice(0, 2), 16) || 0, parseInt(c.slice(2, 4), 16) || 0, parseInt(c.slice(4, 6), 16) || 0];
  }

  function getCustomMaskData(sp, w, h, overrideMaskCanvas) {
    if (overrideMaskCanvas) {
      try {
        const octx = overrideMaskCanvas.getContext('2d', { willReadFrequently: true });
        if (overrideMaskCanvas.width === w && overrideMaskCanvas.height === h) {
          return octx.getImageData(0, 0, w, h).data;
        }
        const tmp = document.createElement('canvas');
        tmp.width = w; tmp.height = h;
        const tctx = tmp.getContext('2d', { willReadFrequently: true });
        tctx.imageSmoothingEnabled = false;
        tctx.drawImage(overrideMaskCanvas, 0, 0, w, h);
        return tctx.getImageData(0, 0, w, h).data;
      } catch (_) { return null; }
    }
    if (!sp || !sp.mask) return null;
    const ck = `${sp.mask}|${w}x${h}`;
    if (maskDataCache.has(ck)) return maskDataCache.get(ck);
    const mim = loadSprite(sp.mask);
    if (!mim || !mim.complete || !mim.naturalWidth) return null;
    try {
      const mc = document.createElement('canvas');
      mc.width = w; mc.height = h;
      const mctx = mc.getContext('2d', { willReadFrequently: true });
      mctx.imageSmoothingEnabled = false;
      mctx.drawImage(mim, 0, 0, w, h);
      const data = mctx.getImageData(0, 0, w, h).data;
      maskDataCache.set(ck, data);
      return data;
    } catch (_) { return null; }
  }

  function clearTintCache() {
    tintedSpriteCache.clear();
    maskDataCache.clear();
  }

  function getTintedSprite(img, sp, hexColor, adminPaint, tint, now, overrideMaskCanvas = null) {
    const ap = adminPaint && adminPaint !== 'none' ? adminPaint : '';
    const hasHue = Array.isArray(sp.spriteHue) && sp.spriteHue.length === 2;
    const needTint = tint === 'bunker' || tint === 'dark';
    const hasCustomMask = Boolean(overrideMaskCanvas || sp.mask);
    if (!hasHue && !needTint && !hasCustomMask) return img;

    let targetHex = hexColor || sp.color;
    let extraMode = ap;
    let rbStep = 0;
    if (ap === 'gold') targetHex = '#f5be2e';
    else if (ap === 'chrome') targetHex = '#dce4f0';
    else if (ap === 'carbon') targetHex = '#1f232c';
    else if (ap === 'galaxy') targetHex = '#48249c';
    else if (ap === 'rainbow') rbStep = Math.floor(((now || 0) * 90) % 360 / 15) * 15;

    const w = img.naturalWidth, h = img.naturalHeight;
    const cm = getCustomMaskData(sp, w, h, overrideMaskCanvas);
    const key = `${sp.sprite}|${sp.mask || ''}|${cm ? 'm1' : 'm0'}|${targetHex}|${extraMode}|${rbStep}|${needTint ? tint : ''}`;
    if (!overrideMaskCanvas && tintedSpriteCache.has(key)) return tintedSpriteCache.get(key);

    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cctx = cv.getContext('2d', { willReadFrequently: true });
    cctx.drawImage(img, 0, 0);

    const winPolys = getWindowPolys(sp);
    const needPixelLoop = hasHue || Boolean(cm) || (needTint && !winPolys);
    let customTintMask = null;
    let tMinY = h, tMaxY = 0, tMinX = w, tMaxX = 0;

    if (needPixelLoop) {
      let id;
      try {
        id = cctx.getImageData(0, 0, w, h);
      } catch (_) {
        if (needTint && winPolys) applyWindowTintOverlay(cctx, w, h, winPolys, tint);
        return cv;
      }
      const d = id.data;
      const winMask = winPolys ? getWindowMask(w, h, sp, winPolys) : null;
      const [tr, tg, tb] = parseHexRgb(targetHex);
      const [tHueBase, tSat, tVal] = rgbToHsv(tr, tg, tb);
      const [hLo, hHi] = hasHue ? sp.spriteHue : [0, -1];
      const winCutY = Math.floor(h * 0.48);
      if (needTint && cm) customTintMask = new Uint8Array(w * h);

      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const pi = row + x;
          const idx = pi * 4;
          const a = d[idx + 3];
          if (a < 12) continue;

          // Пользовательская попиксельная маска-коррекция (из редактора кистей)
          let forcePaint = false, blockPaint = false, forceTint = false, blockTint = false;
          if (cm && cm[idx + 3] > 40) {
            const mR = cm[idx], mG = cm[idx + 1];
            if (mR >= 180) forcePaint = true;
            else if (mR >= 60) blockPaint = true;
            if (mG >= 180) forceTint = true;
            else if (mG >= 60) blockTint = true;
          }

          const inWinPoly = Boolean(winMask && winMask[pi] >= 128);
          const isEffWindow = (inWinPoly || forceTint) && !blockTint;
          if (customTintMask && isEffWindow) {
            customTintMask[pi] = 1;
            if (x < tMinX) tMinX = x;
            if (x > tMaxX) tMaxX = x;
            if (y < tMinY) tMinY = y;
            if (y > tMaxY) tMaxY = y;
          }

          // Защищаем стёкла от покраски кузова (если только пользователь явно не пометил пиксель «+ Красить кузов»)
          if (isEffWindow && !forcePaint) continue;

          const r = d[idx], g = d[idx + 1], b = d[idx + 2];
          const [h0, s0, v0] = rgbToHsv(r, g, b);

          // 1) Покраска кузова (авто или принудительно кистью forcePaint)
          const autoPaint = hasHue && !blockPaint && h0 >= hLo && h0 <= hHi && v0 > 0.32 && (
            s0 > 0.44 ||
            (y >= winCutY && s0 > 0.28) ||
            (v0 > 0.70 && s0 > 0.24)
          );
          if (forcePaint || autoPaint) {
            const sBase = (y >= winCutY || v0 > 0.70) ? 0.24 : 0.44;
            const k = forcePaint ? 1.0 : Math.min(1, (s0 - sBase) / 0.16);
            const relV = v0 / 0.84;
            let th = tHueBase, ns = tSat, nv = tVal;
            if (extraMode === 'rainbow') {
              th = (rbStep + (x / w) * 260) % 360;
              ns = 0.88;
              nv = Math.max(0.18, Math.min(1, 0.92 * (0.28 + 0.72 * relV)));
            } else if (extraMode === 'chrome') {
              ns = 0.08;
              nv = Math.max(0.18, Math.min(1, 0.30 + 0.82 * Math.pow(relV, 1.35)));
            } else if (extraMode === 'gold') {
              th = 43;
              ns = Math.max(0.35, 0.84 - Math.max(0, relV - 0.95) * 1.1);
              nv = Math.max(0.15, Math.min(1, 0.22 + 0.86 * Math.pow(relV, 1.2)));
            } else if (tSat < 0.12) {
              ns = tSat;
              nv = Math.max(0.04, Math.min(1, tVal * (0.26 + 0.74 * relV) + Math.max(0, v0 - 0.86) * 0.55));
            } else {
              ns = Math.min(1, tSat * (forcePaint ? 0.92 : (0.65 + 0.35 * s0)));
              nv = Math.max(0.06, Math.min(1, tVal * (0.22 + 0.78 * relV)));
            }
            const [nr, ng, nb] = hsvToRgb(th, ns, nv);
            d[idx] = Math.round(r * (1 - k) + nr * k);
            d[idx + 1] = Math.round(g * (1 - k) + ng * k);
            d[idx + 2] = Math.round(b * (1 - k) + nb * k);
          } else if (!winPolys && !cm && needTint && y < winCutY && s0 >= 0.06 && s0 <= 0.43 && h0 >= 180 && h0 <= 238 && v0 > 0.14 && v0 < 0.86) {
            // Запасной вариант тонировки для будущих спрайтов без CAR_WINDOWS
            const mult = tint === 'bunker' ? 0.16 : 0.52;
            d[idx] = Math.round(r * mult);
            d[idx + 1] = Math.round(g * mult);
            d[idx + 2] = Math.round(b * mult);
          }
        }
      }

      // 2a) Если есть пользовательская маска тонировки — накладываем плёнку с глянцем строго по customTintMask!
      if (customTintMask && tMaxY > tMinY && tMaxX > tMinX) {
        const spanW = Math.max(40, tMaxX - tMinX);
        const spanH = Math.max(16, tMaxY - tMinY);
        const slant = spanH * 0.48;
        const baseA = tint === 'bunker' ? 0.93 : 0.62;
        const sheenA = tint === 'bunker' ? 0.13 : 0.15;
        for (let y = tMinY; y <= tMaxY; y++) {
          const row = y * w;
          const yf = (y - tMinY) / spanH;
          const filmR = tint === 'bunker' ? (20 - 15 * yf) : (22 - 15 * yf);
          const filmG = tint === 'bunker' ? (25 - 18 * yf) : (30 - 20 * yf);
          const filmB = tint === 'bunker' ? (34 - 23 * yf) : (42 - 26 * yf);
          const fa = Math.min(0.97, baseA + yf * 0.05);
          const rimDark = yf < 0.18 ? (1 - yf / 0.18) * 0.34 : 0;
          const sxShift = (1 - yf) * slant;
          const s1a = tMinX + spanW * 0.22 + sxShift, s1b = s1a + spanW * 0.055;
          const s2a = tMinX + spanW * 0.30 + sxShift, s2b = s2a + spanW * 0.022;
          const s3a = tMinX + spanW * 0.66 + sxShift, s3b = s3a + spanW * 0.048;
          for (let x = tMinX; x <= tMaxX; x++) {
            const pi = row + x;
            if (!customTintMask[pi]) continue;
            const idx = pi * 4;
            let rr = d[idx] * (1 - fa) + filmR * fa;
            let gg = d[idx + 1] * (1 - fa) + filmG * fa;
            let bb = d[idx + 2] * (1 - fa) + filmB * fa;
            if ((x >= s1a && x <= s1b) || (x >= s2a && x <= s2b) || (x >= s3a && x <= s3b)) {
              rr = rr * (1 - sheenA) + 255 * sheenA;
              gg = gg * (1 - sheenA) + 255 * sheenA;
              bb = bb * (1 - sheenA) + 255 * sheenA;
            }
            if (rimDark > 0) {
              const rd = 1 - rimDark;
              rr *= rd; gg *= rd; bb *= rd;
            }
            d[idx] = Math.round(rr);
            d[idx + 1] = Math.round(gg);
            d[idx + 2] = Math.round(bb);
          }
        }
      }
      cctx.putImageData(id, 0, 0);
    }

    // 2b) Стандартная векторная тонировка стёкол по полигонам CAR_WINDOWS (если нет пользовательской маски)
    if (needTint && winPolys && !customTintMask) {
      applyWindowTintOverlay(cctx, w, h, winPolys, tint);
    }
    if (!overrideMaskCanvas) {
      if (tintedSpriteCache.size >= 28) {
        const oldest = tintedSpriteCache.keys().next().value;
        tintedSpriteCache.delete(oldest);
      }
      tintedSpriteCache.set(key, cv);
    }
    return cv;
  }

  function getWheelWellMask(img, sp) {
    if (wellMaskCache.has(sp.sprite)) return wellMaskCache.get(sp.sprite);
    const w = img.naturalWidth, h = img.naturalHeight;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cctx = cv.getContext('2d', { willReadFrequently: true });
    cctx.drawImage(img, 0, 0);
    let data;
    try {
      data = cctx.getImageData(0, 0, w, h).data;
    } catch (_) {
      return null;
    }
    const box = sp.spriteBox || { x: 0, y: 0, w: sp.length };
    const mask = new Uint8Array(w * h);
    const yMin = Math.max(0, Math.floor(h * (sp.wheelR > 0.45 ? 0.28 : 0.42)));
    const sy0 = Math.max(yMin, Math.floor(h * (sp.wheelR > 0.45 ? 0.58 : 0.68)));
    const qx = new Int32Array(w * h);
    const qy = new Int32Array(w * h);

    for (let wi = 0; wi < sp.wheels.length; wi++) {
      const wx = sp.wheels[wi];
      const wxPx = ((wx - box.x) / box.w) * w;
      const wrPx = (sp.wheelR / box.w) * w;
      const xMin = Math.max(0, Math.floor(wxPx - wrPx * 1.24));
      const xMax = Math.min(w - 1, Math.ceil(wxPx + wrPx * 1.24));
      const sx0 = Math.max(xMin, Math.floor(wxPx - wrPx * 0.60));
      const sx1 = Math.min(xMax, Math.ceil(wxPx + wrPx * 0.60));
      let head = 0, tail = 0;

      for (let y = h - 1; y >= sy0; y--) {
        const row = y * w;
        for (let x = sx0; x <= sx1; x++) {
          const i = row + x;
          if (mask[i]) continue;
          const idx = i * 4;
          const a = data[idx + 3];
          if (a >= 180) {
            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
            const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
            if (mx <= 62 && (mx - mn) <= 52) {
              mask[i] = 1;
              qx[tail] = x; qy[tail] = y; tail++;
            }
          }
        }
      }
      while (head < tail) {
        const cx = qx[head], cy = qy[head]; head++;
        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (let di = 0; di < 4; di++) {
          const nx = cx + dirs[di][0], ny = cy + dirs[di][1];
          if (nx < xMin || nx > xMax || ny < yMin || ny >= h) continue;
          const ni = ny * w + nx;
          if (mask[ni]) continue;
          const idx = ni * 4;
          if (data[idx + 3] < 16) continue;
          const r = data[idx], g = data[idx + 1], b = data[idx + 2];
          const mx = Math.max(r, g, b), mn = min3(r, g, b);
          if (mx <= 64 && (mx - mn) <= 54) {
            mask[ni] = 1;
            qx[tail] = nx; qy[tail] = ny; tail++;
          }
        }
      }
    }

    // Сохраняем 1px чёрный контур арки только там, где он граничит с покрашенным/хромированным кузовом
    const eroded = new Uint8Array(mask);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        if (mask[i] !== 1) continue;
        const nbs = [i - 1, i + 1, i - w, i + w];
        for (let k = 0; k < 4; k++) {
          const ni = nbs[k];
          if (mask[ni] === 0) {
            const idx = ni * 4;
            if (data[idx + 3] >= 120) {
              const r = data[idx], g = data[idx + 1], b = data[idx + 2];
              const mx = Math.max(r, g, b), mn = min3(r, g, b);
              if (mx > 56 || (mx - mn) > 24) {
                eroded[i] = 0;
                break;
              }
            }
          }
        }
      }
    }
    wellMaskCache.set(sp.sprite, eroded);
    return eroded;
  }

  function min3(a, b, c) { return a < b ? (a < c ? a : c) : (b < c ? b : c); }

  function getFenderOverlay(img, drawImg, sp, cacheKey) {
    if (fenderOverlayCache.has(cacheKey)) return fenderOverlayCache.get(cacheKey);
    const mask = getWheelWellMask(img, sp);
    if (!mask) return null;
    const w = drawImg.naturalWidth || drawImg.width;
    const h = drawImg.naturalHeight || drawImg.height;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cctx = cv.getContext('2d', { willReadFrequently: true });
    cctx.drawImage(drawImg, 0, 0);
    let id;
    try {
      id = cctx.getImageData(0, 0, w, h);
    } catch (_) {
      return null;
    }
    const d = id.data;
    const len = w * h;
    for (let i = 0; i < len; i++) {
      if (mask[i]) d[i * 4 + 3] = 0;
    }
    cctx.putImageData(id, 0, 0);
    if (fenderOverlayCache.size >= 28) {
      const oldest = fenderOverlayCache.keys().next().value;
      fenderOverlayCache.delete(oldest);
    }
    fenderOverlayCache.set(cacheKey, cv);
    return cv;
  }

  function shade(hex, amt) {
    let c = hex.replace('#', '');
    if (c.length === 3) c = c.split('').map((x) => x + x).join('');
    let r = parseInt(c.substr(0, 2), 16), g = parseInt(c.substr(2, 2), 16), b = parseInt(c.substr(4, 2), 16);
    const t = amt < 0 ? 0 : 255, p = Math.abs(amt);
    r = Math.round((t - r) * p + r); g = Math.round((t - g) * p + g); b = Math.round((t - b) * p + b);
    return `rgb(${r},${g},${b})`;
  }

  /** Набор хелперов рисования в метрах */
  function makeH(ctx, s, lw) {
    const H = {
      ctx, s, lw,
      path(pts) {
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(p[0] * s, -p[1] * s) : ctx.moveTo(p[0] * s, -p[1] * s)));
        ctx.closePath();
      },
      poly(pts, fill, stroke = true) {
        H.path(pts);
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = OUT; ctx.lineWidth = lw; ctx.stroke(); }
      },
      rect(x1, y1, x2, y2, fill, stroke = true) { H.poly([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], fill, stroke); },
      line(pts, color = OUT, w = lw) {
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(p[0] * s, -p[1] * s) : ctx.moveTo(p[0] * s, -p[1] * s)));
        ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke();
      },
      circle(x, y, r, fill, stroke = true) {
        ctx.beginPath(); ctx.arc(x * s, -y * s, r * s, 0, TAU);
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = OUT; ctx.lineWidth = lw * 0.8; ctx.stroke(); }
      },
      text(str, x, y, size, color, weight = '900') {
        ctx.font = `${weight} ${size * s}px Arial, sans-serif`;
        ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(str, x * s, -y * s);
      },
    };
    return H;
  }

  /** Общие детали классических седанов ВАЗ/ГАЗ */
  function classic(H, c, o) {
    const L = o.len, dark = shade(c, -0.45);
    o.doors.forEach((x) => H.line([[x, 0.33], [x, o.doorTop]], dark, H.lw * 0.6));
    o.handles.forEach((x) => H.rect(x - 0.16, 0.73, x, 0.77, CHROME, false));
    H.line([[0.12, o.molding], [L - 0.12, o.molding]], CHROME, H.lw * 0.9);
    const bump = o.plasticBumper ? '#2b2b2f' : CHROME;
    H.rect(-0.04, 0.33, 0.32, 0.46, bump);
    H.rect(L - 0.32, 0.33, L + 0.04, 0.46, bump);
    if (o.plasticBumper) { H.line([[-0.02, 0.43], [0.3, 0.43]], CHROME, H.lw * 0.6); H.line([[L - 0.3, 0.43], [L + 0.02, 0.43]], CHROME, H.lw * 0.6); }
    if (o.roundLights) H.circle(L - 0.03, o.lightY, 0.075, '#fff4c2');
    else H.rect(L - 0.07, o.lightY - 0.07, L + 0.01, o.lightY + 0.08, '#fff4c2');
    H.rect(L - 0.09, 0.48, L, 0.54, '#ffa726', false);            // поворотник
    H.rect(-0.02, 0.56, 0.06, 0.76, '#e0262b');                    // фонарь
    H.rect(-0.18, 0.22, 0.22, 0.27, '#5a5a5a');                    // выхлоп
    H.poly(o.mirror, c);                                           // зеркало
    H.circle(0.42, 0.74, 0.035, shade(c, -0.25), false);           // лючок бензобака
  }

  const SPECS = {
    vaz2101: {
      length: 4.07, wheelR: 0.315, wheels: [0.94, 3.51], rim: 'steel', color: '#c8362b', exhaustY: 0.24,
      sprite: 'img/cars/vaz2101.webp',
      mask: 'img/masks/vaz2101.png?v=1',
      spriteBox: { x: -0.08, y: 0.24, w: 4.23 },
      spriteHue: [185, 236],
      headlight: [4.02, 0.72], taillight: [-0.01, 0.72], roof: [2.25, 1.47], spoilerPt: [0.24, 0.93], roofRackScale: 0.80, roofRackAng: -4.0, spoilerAng: 7.0, roofRackPt: [3.55, 0.93], snorkelPt: [2.83, 1.38],
      body: [[0.06, 0.3], [0, 0.42], [0, 0.72], [0.05, 0.82], [0.9, 0.86], [1.3, 1.36], [2.55, 1.38], [3.05, 0.93], [3.95, 0.87], [4.07, 0.76], [4.07, 0.4], [4.0, 0.3]],
      windows: [[[1.0, 0.9], [1.36, 1.3], [1.95, 1.31], [1.95, 0.9]], [[2.03, 0.9], [2.03, 1.31], [2.5, 1.32], [2.93, 0.92]]],
      extras(H, c) {
        classic(H, c, { len: 4.07, doors: [1.0, 1.99, 2.98], doorTop: 0.88, handles: [1.85, 2.85], molding: 0.62,
          roundLights: true, lightY: 0.65, mirror: [[2.95, 0.94], [3.04, 1.05], [3.12, 1.03], [3.08, 0.94]] });
      },
    },
    vaz2107: {
      length: 4.15, wheelR: 0.295, wheels: [1.02, 3.48], rim: 'steel', color: '#7a1f2b', exhaustY: 0.25,
      sprite: 'img/cars/vaz2107.webp',
      spriteBox: { x: -0.05, y: 0.22, w: 4.25 },
      spriteHue: [185, 236],
      headlight: [4.08, 0.65], taillight: [0.02, 0.73], roof: [2.29, 1.45], spoilerPt: [0.17, 0.93], roofRackScale: 0.80, roofRackAng: -7.0, spoilerAng: 7.0, roofRackPt: [3.65, 0.90],
      body: [[0.05, 0.3], [0, 0.42], [0, 0.8], [0.9, 0.86], [1.25, 1.38], [2.55, 1.4], [3.05, 0.93], [4.0, 0.88], [4.13, 0.8], [4.13, 0.4], [4.05, 0.3]],
      windows: [[[0.98, 0.9], [1.3, 1.32], [1.95, 1.33], [1.95, 0.9]], [[2.03, 0.9], [2.03, 1.33], [2.5, 1.34], [2.93, 0.92]]],
      extras(H, c) {
        classic(H, c, { len: 4.13, doors: [0.98, 1.99, 2.98], doorTop: 0.88, handles: [1.85, 2.85], molding: 0.6,
          roundLights: false, lightY: 0.68, plasticBumper: true, mirror: [[2.95, 0.94], [3.04, 1.05], [3.12, 1.03], [3.08, 0.94]] });
        H.rect(4.06, 0.58, 4.15, 0.84, null);                       // решётка радиатора
      },
    },
    volga24: {
      length: 4.735, wheelR: 0.355, wheels: [1.07, 4.01], rim: 'chrome', color: '#15171b', exhaustY: 0.27,
      sprite: 'img/cars/volga24.webp',
      spriteBox: { x: -0.08, y: 0.24, w: 4.89 },
      spriteHue: [185, 236],
      headlight: [4.72, 0.75], taillight: [0.00, 0.83], roof: [2.60, 1.56], spoilerPt: [0.28, 1.00], roofRackScale: 0.85, roofRackAng: -4.0, roofRackPt: [4.11, 1.06],
      body: [[0.06, 0.34], [0, 0.5], [0, 0.84], [1.05, 0.92], [1.5, 1.45], [2.95, 1.47], [3.45, 0.96], [4.62, 0.9], [4.735, 0.78], [4.735, 0.42], [4.65, 0.32]],
      windows: [[[1.15, 0.96], [1.55, 1.39], [2.2, 1.41], [2.2, 0.96]], [[2.28, 0.96], [2.28, 1.41], [2.9, 1.42], [3.33, 0.98]]],
      extras(H, c) {
        classic(H, c, { len: 4.735, doors: [1.12, 2.24, 3.38], doorTop: 0.94, handles: [2.08, 3.22], molding: 0.66,
          roundLights: true, lightY: 0.7, mirror: [[3.35, 0.97], [3.44, 1.08], [3.52, 1.06], [3.48, 0.97]] });
        H.line([[1.15, 0.96], [3.33, 0.98]], CHROME, H.lw * 0.7);   // хромированный молдинг окон
        H.poly([[4.42, 0.9], [4.55, 0.97], [4.6, 1.07], [4.63, 0.98], [4.72, 0.95], [4.62, 0.9]], CHROME); // олень
      },
    },
    niva: {
      length: 3.74, wheelR: 0.37, wheels: [0.80, 3.07], rim: 'steel', color: '#5a6b2e', exhaustY: 0.33,
      sprite: 'img/cars/niva.webp',
      spriteBox: { x: -0.06, y: 0.30, w: 3.86 },
      spriteHue: [185, 236],
      headlight: [3.64, 0.71], taillight: [0.09, 0.80], roof: [1.76, 1.63], spoilerPt: [0.56, 1.58], roofRackScale: 0.80, roofRackAng: -6.0, spoilerAng: 4.0, roofRackPt: [3.18, 1.05],
      body: [[0.04, 0.42], [0, 0.55], [0, 1.05], [0.06, 1.58], [2.05, 1.62], [2.62, 1.06], [3.62, 1.0], [3.74, 0.86], [3.74, 0.5], [3.66, 0.42]],
      windows: [[[0.15, 1.12], [0.2, 1.52], [1.2, 1.54], [1.2, 1.12]], [[1.28, 1.12], [1.28, 1.54], [2.0, 1.55], [2.5, 1.1]]],
      extras(H, c) {
        const dark = shade(c, -0.45);
        H.rect(0.1, 0.62, 3.62, 0.69, '#222', false);                // защитный молдинг
        [1.22, 2.6].forEach((x) => H.line([[x, 0.45], [x, 1.1]], dark, H.lw * 0.6));
        H.rect(1.38, 0.97, 1.56, 1.01, CHROME, false);
        H.rect(-0.04, 0.42, 0.24, 0.57, '#232326');
        H.rect(3.5, 0.42, 3.78, 0.57, '#232326');
        H.circle(3.71, 0.84, 0.085, '#fff4c2');
        H.rect(-0.02, 0.78, 0.06, 1.0, '#e0262b');
        H.line([[0.25, 1.7], [1.95, 1.72]], '#2b2b2b', H.lw * 1.6);   // рейлинги
        [0.35, 1.0, 1.8].forEach((x) => H.line([[x, 1.6], [x, 1.71]], '#2b2b2b', H.lw));
        H.rect(0.25, 0.22, 0.31, 0.5, '#111', false);                 // брызговик
        H.rect(-0.16, 0.3, 0.2, 0.35, '#5a5a5a');
        H.text('НИВА', 3.1, 0.8, 0.13, '#f0f0f0');
        H.poly([[2.52, 1.12], [2.6, 1.23], [2.68, 1.21], [2.64, 1.12]], '#222');
      },
    },
    vaz2104: {
      length: 4.11, wheelR: 0.315, wheels: [1.00, 3.48], rim: 'steel', color: '#6b7d52', exhaustY: 0.25,
      sprite: 'img/cars/vaz2104.webp',
      spriteBox: { x: -0.06, y: 0.23, w: 4.23 },
      spriteHue: [185, 236],
      headlight: [4.07, 0.67], taillight: [0.14, 0.79], roof: [2.34, 1.47], spoilerPt: [0.64, 1.45], roofRackScale: 0.75, roofRackAng: -8.0, roofRackPt: [3.64, 0.90],
      body: [[0.04, 0.30], [0, 0.44], [0, 1.36], [2.52, 1.40], [3.05, 0.93], [4.00, 0.88], [4.11, 0.80], [4.11, 0.40], [4.04, 0.30]],
      windows: [
        [[0.16, 0.92], [0.18, 1.31], [0.95, 1.32], [0.95, 0.92]],
        [[1.04, 0.92], [1.04, 1.32], [1.92, 1.33], [1.92, 0.92]],
        [[2.00, 0.92], [2.00, 1.33], [2.48, 1.34], [2.92, 0.92]],
      ],
      extras(H, c) {
        classic(H, c, { len: 4.11, doors: [1.0, 1.96, 2.96], doorTop: 0.90, handles: [1.82, 2.82], molding: 0.60,
          roundLights: false, lightY: 0.68, plasticBumper: true, mirror: [[2.94, 0.94], [3.02, 1.05], [3.10, 1.03], [3.06, 0.94]] });
      },
    },
    volga21: {
      length: 4.81, wheelR: 0.355, wheels: [1.12, 4.02], rim: 'chrome', color: '#69a69b', exhaustY: 0.27,
      sprite: 'img/cars/volga21.webp',
      spriteBox: { x: -0.08, y: 0.27, w: 4.97 },
      spriteHue: [185, 236],
      headlight: [4.81, 0.91], taillight: [0.13, 0.92], roof: [2.63, 1.73], spoilerPt: [0.43, 1.08], roofRackScale: 0.85, roofRackAng: -5.0, spoilerAng: 12.0, roofRackPt: [4.08, 1.15],
      body: [[0.06, 0.34], [0, 0.56], [0.06, 0.88], [1.05, 0.98], [1.55, 1.50], [2.95, 1.52], [3.48, 1.02], [4.55, 0.98], [4.81, 0.78], [4.80, 0.42], [4.68, 0.32]],
      windows: [[[1.18, 1.02], [1.60, 1.44], [2.22, 1.45], [2.22, 1.02]], [[2.30, 1.02], [2.30, 1.45], [2.90, 1.46], [3.34, 1.03]]],
      extras(H, c) {
        classic(H, c, { len: 4.81, doors: [1.14, 2.26, 3.40], doorTop: 0.98, handles: [2.08, 3.22], molding: 0.72,
          roundLights: true, lightY: 0.78, mirror: [[3.36, 1.03], [3.45, 1.14], [3.53, 1.12], [3.49, 1.03]] });
        H.poly([[4.46, 0.97], [4.58, 1.04], [4.64, 1.14], [4.67, 1.04], [4.75, 1.00], [4.65, 0.96]], CHROME);
      },
    },
    volga_wagon: {
      length: 4.74, wheelR: 0.33, wheels: [1.12, 4.00], rim: 'chrome', color: '#213654', exhaustY: 0.27,
      sprite: 'img/cars/volga_wagon.webp',
      spriteBox: { x: -0.06, y: 0.24, w: 4.86 },
      spriteHue: [185, 236],
      headlight: [4.71, 0.77], taillight: [0.02, 0.85], roof: [2.60, 1.57], spoilerPt: [0.50, 1.56], roofRackAng: -5.0, roofRackPt: [4.15, 1.04],
      body: [[0.04, 0.34], [0, 0.50], [0.03, 1.42], [2.94, 1.47], [3.45, 0.96], [4.62, 0.90], [4.74, 0.78], [4.74, 0.42], [4.65, 0.32]],
      windows: [
        [[0.18, 0.96], [0.22, 1.36], [1.08, 1.38], [1.08, 0.96]],
        [[1.16, 0.96], [1.16, 1.38], [2.20, 1.41], [2.20, 0.96]],
        [[2.28, 0.96], [2.28, 1.41], [2.90, 1.42], [3.33, 0.98]],
      ],
      extras(H, c) {
        classic(H, c, { len: 4.74, doors: [1.12, 2.24, 3.38], doorTop: 0.94, handles: [2.08, 3.22], molding: 0.66,
          roundLights: true, lightY: 0.70, mirror: [[3.35, 0.97], [3.44, 1.08], [3.52, 1.06], [3.48, 0.97]] });
      },
    },
    volga3110: {
      length: 4.87, wheelR: 0.33, wheels: [1.10, 4.01], rim: 'steel', color: '#4d5766', exhaustY: 0.28,
      sprite: 'img/cars/volga3110.webp',
      spriteBox: { x: -0.06, y: 0.20, w: 4.99 },
      spriteHue: [185, 236],
      headlight: [4.75, 0.72], taillight: [0.09, 0.82], roof: [2.67, 1.52], spoilerPt: [0.20, 1.04], roofRackAng: -7.0, roofRackPt: [4.21, 0.99],
      body: [[0.06, 0.32], [0, 0.50], [0.03, 0.88], [1.08, 0.95], [1.54, 1.44], [2.98, 1.46], [3.54, 0.96], [4.68, 0.86], [4.87, 0.70], [4.86, 0.38], [4.74, 0.30]],
      windows: [[[1.18, 0.98], [1.58, 1.38], [2.24, 1.40], [2.24, 0.98]], [[2.32, 0.98], [2.32, 1.40], [2.92, 1.41], [3.42, 0.98]]],
      extras(H, c) {
        const dark = shade(c, -0.45);
        [1.15, 2.28, 3.44].forEach((x) => H.line([[x, 0.36], [x, 0.94]], dark, H.lw * 0.55));
        H.line([[0.18, 0.62], [4.65, 0.62]], '#222', H.lw * 0.8);
        [2.10, 3.24].forEach((x) => H.rect(x - 0.16, 0.80, x, 0.84, '#222', false));
        H.poly([[4.60, 0.78], [4.84, 0.72], [4.85, 0.64], [4.64, 0.66]], '#fff4c2');
        H.rect(-0.02, 0.68, 0.10, 0.84, '#e0242b');
        H.rect(-0.14, 0.24, 0.16, 0.29, '#666');
        H.poly([[3.42, 0.99], [3.50, 1.10], [3.60, 1.08], [3.56, 0.99]], '#1a1a1f');
      },
    },
    vaz2113: {
      length: 4.12, wheelR: 0.301, wheels: [0.76, 3.32], rim: 'steel', color: '#3d424b', exhaustY: 0.25,
      sprite: 'img/cars/vaz2113.webp',
      spriteBox: { x: -0.05, y: 0.21, w: 4.22 },
      spriteHue: [185, 236],
      headlight: [4.00, 0.72], taillight: [0.06, 0.76], roof: [2.10, 1.47], spoilerPt: [0.16, 1.08], roofRackScale: 0.85, noSpoiler: true, roofRackAng: -11.0, roofRackPt: [3.54, 0.92],
      body: [[0.06, 0.30], [0, 0.46], [0.05, 0.86], [0.58, 1.36], [2.38, 1.40], [2.98, 0.92], [3.98, 0.82], [4.12, 0.66], [4.11, 0.34], [3.98, 0.28]],
      windows: [[[0.38, 0.94], [0.66, 1.31], [1.62, 1.33], [1.62, 0.93]], [[1.70, 0.93], [1.70, 1.33], [2.34, 1.34], [2.86, 0.93]]],
      extras(H, c) {
        const dark = shade(c, -0.45);
        [1.66, 2.86].forEach((x) => H.line([[x, 0.34], [x, 0.92]], dark, H.lw * 0.6));     // 3-дверный кузов
        H.rect(0.06, 0.32, 4.02, 0.42, '#1c1c22', false);
        H.line([[0.22, 0.62], [3.85, 0.62]], '#222', H.lw * 0.85);
        H.rect(1.74, 0.80, 1.90, 0.84, '#222', false);
        H.poly([[3.86, 0.72], [4.10, 0.66], [4.10, 0.58], [3.88, 0.60]], '#fff4c2');
        H.rect(0.01, 0.66, 0.14, 0.84, '#e0242b');
        H.rect(-0.14, 0.22, 0.16, 0.28, '#777');
        H.poly([[2.86, 0.94], [2.94, 1.04], [3.04, 1.02], [3.00, 0.94]], '#1a1a1f');
      },
    },
    vaz2114: {
      length: 4.12, wheelR: 0.325, wheels: [0.76, 3.33], rim: 'steel', color: '#c4ccd6', exhaustY: 0.25,
      sprite: 'img/cars/vaz2114.webp',
      spriteBox: { x: -0.05, y: 0.22, w: 4.22 },
      spriteHue: [185, 236],
      headlight: [4.01, 0.70], taillight: [0.06, 0.76], roof: [2.03, 1.46], spoilerPt: [0.58, 1.44], noSpoiler: true, roofRackScale: 0.85, roofRackAng: -11.0, roofRackPt: [3.54, 0.92],
      body: [[0.06, 0.30], [0, 0.46], [0.05, 0.86], [0.58, 1.36], [2.38, 1.40], [2.98, 0.92], [3.98, 0.82], [4.12, 0.66], [4.11, 0.34], [3.98, 0.28]],
      windows: [
        [[0.36, 0.94], [0.64, 1.30], [1.14, 1.31], [1.14, 0.93]],
        [[1.22, 0.93], [1.22, 1.31], [1.92, 1.33], [1.92, 0.93]],
        [[2.00, 0.93], [2.00, 1.33], [2.35, 1.34], [2.86, 0.93]],
      ],
      extras(H, c) {
        const dark = shade(c, -0.45);
        [1.18, 1.96, 2.86].forEach((x) => H.line([[x, 0.34], [x, 0.92]], dark, H.lw * 0.55));
        H.rect(0.06, 0.32, 4.02, 0.41, '#1e1e24', false);
        H.line([[0.22, 0.62], [3.85, 0.62]], '#222', H.lw * 0.85);
        [1.76, 2.66].forEach((x) => H.rect(x - 0.14, 0.80, x, 0.84, '#222', false));
        H.poly([[3.86, 0.72], [4.10, 0.66], [4.10, 0.58], [3.88, 0.60]], '#fff4c2');
        H.rect(0.01, 0.66, 0.14, 0.84, '#e0242b');
        H.rect(-0.14, 0.22, 0.16, 0.28, '#777');
        H.poly([[2.86, 0.94], [2.94, 1.04], [3.04, 1.02], [3.00, 0.94]], '#1a1a1f');
      },
    },
    vaz2115: {
      length: 4.33, wheelR: 0.325, wheels: [0.96, 3.53], rim: 'steel', color: '#6b1d2e', exhaustY: 0.25,
      sprite: 'img/cars/vaz2115.webp',
      spriteBox: { x: -0.05, y: 0.22, w: 4.43 },
      spriteHue: [185, 236],
      headlight: [4.21, 0.71], taillight: [0.08, 0.79], roof: [2.22, 1.46], spoilerPt: [0.26, 1.00], noSpoiler: true, roofRackScale: 0.80, roofRackAng: -10.0, roofRackPt: [3.74, 0.93],
      body: [[0.06, 0.30], [0, 0.46], [0.04, 0.86], [0.82, 0.92], [1.26, 1.38], [2.52, 1.40], [3.14, 0.92], [4.18, 0.82], [4.33, 0.66], [4.32, 0.34], [4.18, 0.28]],
      windows: [[[0.98, 0.94], [1.32, 1.32], [1.98, 1.33], [1.98, 0.93]], [[2.06, 0.93], [2.06, 1.33], [2.48, 1.34], [3.02, 0.93]]],
      extras(H, c) {
        const dark = shade(c, -0.45);
        [0.98, 2.02, 3.02].forEach((x) => H.line([[x, 0.34], [x, 0.92]], dark, H.lw * 0.55));
        H.line([[0.22, 0.62], [4.05, 0.62]], '#222', H.lw * 0.85);
        [1.82, 2.82].forEach((x) => H.rect(x - 0.14, 0.80, x, 0.84, '#222', false));
        H.poly([[4.06, 0.72], [4.30, 0.66], [4.30, 0.58], [4.08, 0.60]], '#fff4c2');
        H.rect(0.01, 0.68, 0.16, 0.84, '#e0242b');
        H.rect(-0.14, 0.22, 0.16, 0.28, '#777');
        H.poly([[3.02, 0.94], [3.10, 1.04], [3.20, 1.02], [3.16, 0.94]], '#1a1a1f');
      },
    },
    vaz2110: {
      length: 4.26, wheelR: 0.295, wheels: [0.92, 3.47], rim: 'steel', color: '#1f6c76', exhaustY: 0.26,
      sprite: 'img/cars/vaz2110.webp',
      spriteBox: { x: -0.05, y: 0.20, w: 4.36 },
      spriteHue: [185, 236],
      headlight: [4.14, 0.68], taillight: [0.12, 0.78], roof: [2.07, 1.45], spoilerPt: [0.29, 1.05], roofRackScale: 0.75, roofRackAng: -13.0, roofRackPt: [3.75, 0.90],
      body: [[0.06, 0.30], [0, 0.46], [0.04, 0.88], [0.78, 0.96], [1.26, 1.40], [2.52, 1.42], [3.12, 0.94], [4.10, 0.82], [4.26, 0.66], [4.25, 0.34], [4.12, 0.28]],
      windows: [[[0.96, 0.98], [1.32, 1.34], [1.96, 1.36], [1.96, 0.97]], [[2.04, 0.97], [2.04, 1.36], [2.48, 1.36], [3.00, 0.96]]],
      extras(H, c) {
        const dark = shade(c, -0.45);
        [0.96, 2.00, 3.00].forEach((x) => H.line([[x, 0.35], [x, 0.95]], dark, H.lw * 0.55));
        H.line([[0.28, 0.62], [3.90, 0.62]], '#222', H.lw * 0.7);
        [1.80, 2.80].forEach((x) => H.rect(x - 0.14, 0.82, x, 0.86, '#222', false));
        H.poly([[3.98, 0.74], [4.22, 0.66], [4.24, 0.73], [4.04, 0.79]], '#fff4c2');
        H.poly([[0.02, 0.72], [0.24, 0.78], [0.24, 0.87], [0.03, 0.86]], '#e0242b');
        H.rect(-0.12, 0.23, 0.14, 0.28, '#777');
        H.poly([[2.98, 0.97], [3.06, 1.07], [3.16, 1.05], [3.12, 0.97]], c);
      },
    },
    vaz2112: {
      length: 4.17, wheelR: 0.3, wheels: [0.80, 3.38], rim: 'sport', color: '#1b3f8c', exhaustY: 0.26,
      sprite: 'img/cars/vaz2112.webp',
      spriteBox: { x: -0.05, y: 0.18, w: 4.27 },
      spriteHue: [185, 236],
      headlight: [4.00, 0.68], taillight: [0.16, 0.80], roof: [2.03, 1.44], spoilerPt: [0.21, 1.12], noSpoiler: true, roofRackScale: 0.80, roofRackAng: -13.0, roofRackPt: [3.68, 0.89],
      body: [[0.06, 0.30], [0, 0.46], [0.05, 0.88], [0.45, 1.18], [1.10, 1.40], [2.46, 1.42], [3.06, 0.94], [4.02, 0.82], [4.17, 0.66], [4.16, 0.34], [4.04, 0.28]],
      windows: [
        [[0.46, 1.02], [0.80, 1.32], [1.14, 1.34], [1.14, 0.97]],
        [[1.22, 0.97], [1.22, 1.34], [1.92, 1.36], [1.92, 0.97]],
        [[2.00, 0.97], [2.00, 1.36], [2.42, 1.36], [2.94, 0.96]],
      ],
      extras(H, c) {
        const dark = shade(c, -0.45);
        [1.18, 1.96, 2.94].forEach((x) => H.line([[x, 0.35], [x, 0.95]], dark, H.lw * 0.55));
        [1.76, 2.74].forEach((x) => H.rect(x - 0.14, 0.82, x, 0.86, '#222', false));
        H.poly([[3.90, 0.74], [4.13, 0.66], [4.15, 0.73], [3.96, 0.79]], '#eef7ff');
        H.poly([[0.02, 0.74], [0.26, 0.80], [0.26, 0.88], [0.03, 0.87]], '#e01e28');
        H.rect(-0.14, 0.23, 0.14, 0.29, '#888');
        H.poly([[2.92, 0.97], [3.00, 1.07], [3.10, 1.05], [3.06, 0.97]], c);
      },
    },
    iskra: {
      length: 4.33, wheelR: 0.36, wheels: [0.77, 3.63], rim: 'sport', color: '#d42626', exhaustY: 0.28,
      sprite: 'img/cars/iskra.webp',
      spriteBox: { x: -0.04, y: 0.22, w: 4.41 },
      spriteHue: [185, 236],
      headlight: [4.18, 0.89], taillight: [0.12, 1.05], roof: [2.15, 1.62], spoilerPt: [0.17, 1.28], roofRackScale: 0.80, roofRackAng: -13.0, roofAng: -4.0, roofRackPt: [3.83, 1.08],
      body: [[0.06, 0.32], [0, 0.50], [0.03, 0.94], [0.72, 1.00], [1.24, 1.45], [2.56, 1.48], [3.22, 1.02], [4.14, 0.88], [4.33, 0.68], [4.32, 0.36], [4.18, 0.29]],
      windows: [[[0.95, 1.03], [1.30, 1.38], [2.00, 1.41], [2.00, 1.02]], [[2.08, 1.02], [2.08, 1.41], [2.52, 1.41], [3.10, 1.02]]],
      extras(H, c) {
        H.line([[0.90, 0.44], [1.90, 0.62], [3.20, 0.66]], shade(c, -0.35), H.lw * 0.7);
        [0.96, 2.04, 3.08].forEach((x) => H.line([[x, 0.38], [x, 1.00]], shade(c, -0.45), H.lw * 0.55));
        H.poly([[4.04, 0.78], [4.30, 0.70], [4.32, 0.76], [4.12, 0.84]], '#eef9ff');
        H.poly([[0.02, 0.80], [0.30, 0.88], [0.30, 0.94], [0.03, 0.92]], '#e01e2b');
        H.rect(-0.10, 0.26, 0.12, 0.32, '#888');
        H.poly([[3.08, 1.04], [3.16, 1.14], [3.26, 1.12], [3.22, 1.04]], '#18181c');
      },
    },
    azimut: {
      length: 4.46, wheelR: 0.355, wheels: [0.80, 3.66], rim: 'sport', color: '#d95c22', exhaustY: 0.34,
      sprite: 'img/cars/azimut.webp',
      spriteBox: { x: -0.05, y: 0.22, w: 4.56 },
      spriteHue: [185, 236],
      headlight: [4.31, 0.86], taillight: [0.13, 1.07], roof: [2.14, 1.64], spoilerPt: [0.57, 1.59], roofRackScale: 0.80, roofRackAng: -8.0, roofRackPt: [3.86, 1.12],
      body: [[0.06, 0.40], [0, 0.58], [0.04, 1.12], [0.38, 1.58], [2.54, 1.64], [3.24, 1.14], [4.26, 1.04], [4.46, 0.80], [4.44, 0.44], [4.28, 0.36]],
      windows: [
        [[0.36, 1.18], [0.54, 1.52], [1.06, 1.54], [1.06, 1.16]],
        [[1.14, 1.16], [1.14, 1.54], [2.04, 1.56], [2.04, 1.15]],
        [[2.12, 1.15], [2.12, 1.56], [2.50, 1.56], [3.12, 1.15]],
      ],
      extras(H, c) {
        H.poly([[0.08, 0.38], [4.30, 0.38], [4.36, 0.50], [0.06, 0.50]], '#1a1a20', false); // кроссовер-обвес
        H.line([[0.90, 0.56], [1.95, 0.76], [3.25, 0.82]], shade(c, -0.35), H.lw * 0.7);
        [1.10, 2.08, 3.12].forEach((x) => H.line([[x, 0.50], [x, 1.14]], shade(c, -0.45), H.lw * 0.55));
        H.line([[0.50, 1.66], [2.42, 1.68]], '#222', H.lw * 1.6);                           // рейлинги
        H.poly([[4.14, 0.94], [4.42, 0.86], [4.44, 0.93], [4.22, 1.00]], '#eefaff');        // LED-фара
        H.poly([[0.02, 0.98], [0.36, 1.06], [0.36, 1.12], [0.04, 1.10]], '#e01e2b');
        H.rect(-0.10, 0.32, 0.14, 0.38, '#999');
        H.poly([[3.10, 1.16], [3.18, 1.28], [3.28, 1.26], [3.24, 1.16]], '#18181c');
      },
    },
    chaika: {
      length: 5.63, wheelR: 0.405, wheels: [1.37, 4.82], rim: 'chrome', color: '#111318', exhaustY: 0.30, slamCap: 0.10,
      sprite: 'img/cars/chaika.webp',
      spriteBox: { x: -0.06, y: 0.24, w: 5.75 },
      spriteHue: [185, 236],
      headlight: [5.61, 0.99], taillight: [0.02, 1.03], roof: [3.29, 1.65], spoilerPt: [0.55, 1.17], roofRackScale: 0.80, roofRackAng: -3.0, roofRackPt: [4.78, 1.18],
      body: [[0.06, 0.36], [0, 0.58], [0.02, 1.00], [1.22, 0.98], [1.72, 1.52], [3.55, 1.55], [4.10, 1.02], [5.46, 0.96], [5.63, 0.78], [5.62, 0.44], [5.48, 0.34]],
      windows: [[[1.36, 1.02], [1.80, 1.46], [2.62, 1.48], [2.62, 1.02]], [[2.72, 1.02], [2.72, 1.48], [3.50, 1.49], [3.98, 1.03]]],
      extras(H, c) {
        classic(H, c, { len: 5.63, doors: [1.30, 2.66, 4.02], doorTop: 0.98, handles: [2.46, 3.82], molding: 0.70,
          roundLights: true, lightY: 0.82, mirror: [[3.98, 1.03], [4.08, 1.14], [4.16, 1.12], [4.12, 1.03]] });
        H.line([[0.05, 0.98], [1.15, 0.95]], CHROME, H.lw * 1.1);                           // плавники
        H.line([[1.36, 1.02], [3.98, 1.03]], CHROME, H.lw * 0.8);
      },
    },
    kamaz_old: {
      length: 6.40, wheelR: 0.54, wheels: [1.15, 2.45, 5.15], rim: 'truck', color: '#d96b1f', exhaustY: 0.58,
      headlight: [6.36, 0.98], taillight: [0.04, 0.88], roof: [5.95, 2.71], spoilerPt: [0.15, 0.96], spoilerScale: 1.80, roofRackPt: [5.16, 2.69],
      body: [[4.30, 0.76], [4.30, 2.68], [6.18, 2.70], [6.36, 1.88], [6.40, 1.15], [6.40, 0.76]],
      windows: [[[4.96, 1.84], [4.96, 2.52], [6.10, 2.54], [6.28, 1.92]]],
      pre(H) {
        H.rect(0.0, 0.68, 6.20, 0.94, '#24272e');                                           // рама тягача
        H.poly([[1.25, 0.94], [1.50, 1.12], [2.15, 1.12], [2.35, 0.94]], '#3d424d');        // седло
        H.rect(3.05, 0.56, 4.10, 0.92, '#4a4f5a');                                          // топливный бак
        H.rect(0.65, 0.94, 2.95, 1.06, '#333', false);                                      // крылья
        H.rect(4.15, 0.94, 4.26, 2.95, '#8c929c');                                          // труба за кабиной
        H.rect(-0.02, 0.76, 0.12, 0.94, '#d92626');
      },
      extras(H, c) {
        H.line([[4.88, 0.86], [4.88, 2.58]], shade(c, -0.45), H.lw * 0.7);
        H.rect(5.65, 1.66, 5.84, 1.72, '#222', false);
        H.rect(6.15, 0.86, 6.42, 1.10, '#fff4c2');                                          // фара
        H.rect(6.05, 0.62, 6.48, 0.86, '#2b2b30');                                          // бампер
        H.rect(4.65, 0.52, 5.15, 0.60, '#666');                                             // подножка
        H.text('КАМАЗ', 5.55, 1.38, 0.22, '#ffffff');
      },
    },
    kamaz_new: {
      length: 6.50, wheelR: 0.56, wheels: [1.35, 5.20], rim: 'truck', color: '#e6ecf5', exhaustY: 0.60,
      headlight: [6.45, 1.08], taillight: [0.04, 0.90], roof: [5.30, 3.45], spoilerPt: [4.25, 3.40], spoilerScale: 1.80, roofRackPt: [5.05, 3.47],
      body: [[4.10, 0.78], [4.10, 3.38], [5.85, 3.42], [6.28, 2.95], [6.44, 1.95], [6.50, 1.18], [6.48, 0.78]],
      windows: [[[4.90, 2.02], [4.90, 2.86], [6.12, 2.88], [6.36, 2.08]]],
      pre(H) {
        H.rect(0.0, 0.70, 6.30, 0.98, '#1e222b');                                           // рама K5
        H.poly([[1.05, 0.98], [1.28, 1.16], [1.95, 1.16], [2.15, 0.98]], '#3b404c');        // седло
        H.rect(2.40, 0.58, 3.92, 0.98, '#9aa3b2');                                          // алюм. бак
        H.rect(0.70, 0.98, 2.05, 1.12, '#222630');                                          // крыло
        H.rect(-0.02, 0.78, 0.14, 0.96, '#e01e28');
      },
      extras(H, c) {
        H.rect(4.10, 0.78, 6.48, 1.32, '#1d5fd0', false);                                   // синий низ K5
        H.poly(SPECS.kamaz_new.body, null);
        H.line([[4.82, 0.88], [4.82, 2.92]], shade(c, -0.4), H.lw * 0.7);
        H.poly([[6.16, 1.04], [6.46, 0.98], [6.48, 1.14], [6.22, 1.18]], '#eefaff');        // LED-фара
        H.rect(6.05, 0.64, 6.54, 0.92, '#20242c');
        H.text('K5', 5.50, 1.65, 0.34, '#1d5fd0');
      },
    },
    granta: {
      length: 4.26, wheelR: 0.299, wheels: [0.90, 3.49], rim: 'steel', color: '#6b7582', exhaustY: 0.27,
      sprite: 'img/cars/granta.webp',
      mask: 'img/masks/granta.png?v=1',
      spriteBox: { x: -0.05, y: 0.19, w: 4.36 },
      spriteHue: [185, 236],
      headlight: [4.07, 0.79], taillight: [0.12, 0.88], roof: [2.07, 1.57], spoilerPt: [0.15, 1.18], roofRackScale: 0.80, spoilerScale: 0.95, roofRackAng: -11.0, roofAng: -3.0, spoilerAng: 6.0, roofRackPt: [3.77, 0.98],
      body: [[0.06, 0.32], [0, 0.48], [0.03, 0.92], [0.74, 0.99], [1.22, 1.45], [2.48, 1.47], [3.12, 1.00], [4.08, 0.88], [4.26, 0.68], [4.25, 0.36], [4.12, 0.29]],
      windows: [[[0.94, 1.02], [1.28, 1.39], [1.94, 1.41], [1.94, 1.01]], [[2.02, 1.01], [2.02, 1.41], [2.44, 1.41], [3.00, 1.01]]],
      extras(H, c) {
        const dark = shade(c, -0.45);
        [0.95, 1.98, 2.98].forEach((x) => H.line([[x, 0.38], [x, 0.99]], dark, H.lw * 0.55));
        [1.78, 2.78].forEach((x) => H.rect(x - 0.14, 0.86, x, 0.90, '#222', false));
        H.poly([[3.98, 0.78], [4.22, 0.70], [4.24, 0.78], [4.05, 0.84]], '#fff4c2');      // фара
        H.poly([[0.02, 0.76], [0.22, 0.82], [0.22, 0.92], [0.03, 0.90]], '#e0242b');      // фонарь
        H.rect(-0.12, 0.24, 0.14, 0.29, '#666');
        H.poly([[2.98, 1.02], [3.06, 1.12], [3.15, 1.10], [3.11, 1.02]], c);
      },
    },
    priora: {
      length: 4.35, wheelR: 0.3, wheels: [0.95, 3.54], rim: 'sport', color: '#b8c0cb', exhaustY: 0.26,
      sprite: 'img/cars/priora.webp',
      spriteBox: { x: -0.05, y: 0.20, w: 4.45 },
      spriteHue: [185, 236],
      headlight: [4.12, 0.73], taillight: [0.17, 0.87], roof: [2.16, 1.51], spoilerPt: [0.17, 1.13], roofRackScale: 0.80, roofRackAng: -13.0, roofRackPt: [3.77, 0.96],
      body: [[0.06, 0.30], [0, 0.45], [0.03, 0.88], [0.80, 0.95], [1.28, 1.40], [2.56, 1.42], [3.18, 0.95], [4.16, 0.83], [4.35, 0.66], [4.34, 0.34], [4.20, 0.28]],
      windows: [[[0.98, 0.98], [1.34, 1.34], [2.00, 1.36], [2.00, 0.97]], [[2.08, 0.97], [2.08, 1.36], [2.52, 1.36], [3.06, 0.97]]],
      extras(H, c) {
        const dark = shade(c, -0.45);
        [0.98, 2.04, 3.05].forEach((x) => H.line([[x, 0.36], [x, 0.95]], dark, H.lw * 0.55));
        H.line([[0.30, 0.64], [3.95, 0.64]], '#222', H.lw * 0.75);                        // молдинг
        [1.82, 2.84].forEach((x) => H.rect(x - 0.14, 0.83, x, 0.87, c, true));
        H.poly([[4.04, 0.74], [4.31, 0.66], [4.33, 0.73], [4.12, 0.80]], '#eef7ff');      // узкая фара
        H.poly([[0.02, 0.72], [0.28, 0.78], [0.28, 0.87], [0.03, 0.86]], '#df1e28');
        H.rect(-0.14, 0.23, 0.15, 0.29, '#8a8a8a');                                       // банка
        H.poly([[3.04, 0.98], [3.12, 1.09], [3.22, 1.07], [3.18, 0.98]], '#1a1a1f');
      },
    },
    gazelle: {
      length: 5.65, wheelR: 0.405, wheels: [1.46, 4.62], rim: 'truck', color: '#e6ebf2', exhaustY: 0.36,
      sprite: 'img/cars/gazelle.webp',
      spriteBox: { x: -0.06, y: 0.25, w: 5.77 },
      spriteHue: [185, 236],
      headlight: [5.47, 1.09], taillight: [0.31, 0.73], roof: [3.67, 2.36], spoilerPt: [2.54, 2.76], noSpoiler: true, roofRackPt: [2.76, 2.83],
      body: [[3.55, 0.48], [3.55, 2.12], [4.62, 2.14], [5.12, 1.38], [5.56, 1.24], [5.65, 0.95], [5.64, 0.50], [5.48, 0.44]],
      windows: [[[4.06, 1.38], [4.10, 2.00], [4.60, 2.02], [5.00, 1.40]]],
      pre(H) {
        // рама и тентованный кузов
        H.rect(0.05, 0.46, 5.30, 0.74, '#252830');
        H.rect(0.0, 0.74, 3.50, 1.22, '#cfd6df');                                         // металлический борт
        H.poly([[0.04, 1.22], [0.04, 2.66], [0.20, 2.78], [3.34, 2.78], [3.50, 2.66], [3.50, 1.22]], '#476899'); // тент
        H.line([[0.04, 1.22], [3.50, 1.22]], '#2c3d59', H.lw * 1.1);
        for (let tx = 0.55; tx < 3.4; tx += 0.55) {
          H.line([[tx, 1.24], [tx, 2.74]], 'rgba(0,0,0,0.22)', H.lw * 0.7);
          H.line([[tx, 1.16], [tx, 1.26]], '#222', H.lw * 0.9);                           // люверсы/шнуровка
        }
        H.text('ГРУЗОПЕРЕВОЗКИ', 1.77, 1.98, 0.24, '#eaf2ff');
        H.rect(-0.02, 0.62, 0.10, 0.80, '#d92626');                                       // задний фонарь
        H.rect(0.75, 0.25, 0.82, 0.52, '#111', false);                                    // брызговик
      },
      extras(H, c) {
        H.line([[4.00, 0.52], [4.00, 2.06]], shade(c, -0.4), H.lw * 0.65);
        H.line([[4.95, 0.52], [4.95, 1.38]], shade(c, -0.4), H.lw * 0.65);
        H.rect(4.12, 1.20, 4.30, 1.26, '#222', false);                                    // ручка двери
        H.rect(5.36, 0.44, 5.68, 0.66, '#2b2d34');                                        // передний бампер
        H.poly([[5.42, 0.80], [5.63, 0.82], [5.63, 1.02], [5.46, 1.02]], '#fff4c2');      // фара
        H.rect(5.46, 0.72, 5.62, 0.80, '#ff9800', false);                                 // поворотник
        H.poly([[4.88, 1.44], [4.94, 1.74], [5.04, 1.72], [5.00, 1.44]], '#222');         // зеркало на кронштейне
      },
    },
    vesta: {
      length: 4.41, wheelR: 0.335, wheels: [0.87, 3.60], rim: 'sport', color: '#dce2ea', exhaustY: 0.29,
      sprite: 'img/cars/vesta.webp',
      spriteBox: { x: -0.05, y: 0.20, w: 4.51 },
      spriteHue: [185, 236],
      headlight: [4.24, 0.78], taillight: [0.18, 0.95], roof: [1.89, 1.58], spoilerPt: [0.12, 1.19], roofRackScale: 0.80, roofRackAng: -13.0, spoilerAng: 7.0, roofRackPt: [3.94, 1.00],
      body: [[0.06, 0.33], [0, 0.5], [0.03, 0.92], [0.58, 0.99], [1.25, 1.42], [2.6, 1.46], [3.3, 1.02], [4.2, 0.84], [4.41, 0.66], [4.4, 0.36], [4.25, 0.29]],
      windows: [[[0.95, 1.04], [1.32, 1.36], [2.05, 1.39], [2.05, 1.02]], [[2.13, 1.02], [2.13, 1.39], [2.55, 1.4], [3.15, 1.02]]],
      extras(H, c) {
        H.line([[0.95, 0.43], [1.9, 0.6], [3.25, 0.66]], shade(c, -0.35), H.lw * 0.7);    // X-штамповки
        H.line([[0.35, 0.86], [1.9, 0.74], [3.05, 0.6]], shade(c, -0.22), H.lw * 0.7);
        [0.98, 2.09, 3.12].forEach((x) => H.line([[x, 0.40], [x, 1.0]], shade(c, -0.45), H.lw * 0.55));
        H.poly([[4.1, 0.79], [4.36, 0.7], [4.39, 0.75], [4.2, 0.83]], '#eef8ff');
        H.poly([[0.02, 0.82], [0.36, 0.9], [0.36, 0.95], [0.03, 0.92]], '#e01e2b');
        H.rect(-0.1, 0.27, 0.12, 0.33, '#888');
        H.poly([[3.12, 1.04], [3.2, 1.14], [3.3, 1.12], [3.26, 1.04]], c);
      },
    },
    vesta_sport: {
      length: 4.41, wheelR: 0.321, wheels: [0.93, 3.60], rim: 'sport', color: '#1d5fd0', exhaustY: 0.30,
      sprite: 'img/cars/vesta_sport.webp',
      spriteBox: { x: -0.05, y: 0.20, w: 4.51 },
      spriteHue: [185, 236],
      headlight: [4.22, 0.76], taillight: [0.18, 0.91], roof: [1.84, 1.55], spoilerPt: [0.09, 1.14], noSpoiler: true, roofRackScale: 0.80, roofRackAng: -13.0, roofRackPt: [3.93, 0.99],
      body: [[0.06, 0.33], [0, 0.5], [0.03, 0.92], [0.5, 0.99], [0.72, 1.06], [1.25, 1.42], [2.6, 1.46], [3.3, 1.02], [4.2, 0.84], [4.41, 0.66], [4.4, 0.36], [4.25, 0.28]],
      windows: [[[0.95, 1.04], [1.32, 1.36], [2.05, 1.39], [2.05, 1.02]], [[2.13, 1.02], [2.13, 1.39], [2.55, 1.4], [3.15, 1.02]]],
      extras(H, c) {
        H.poly([[0.1, 0.3], [4.25, 0.3], [4.32, 0.41], [0.06, 0.41]], '#18181c', false); // юбка
        H.line([[0.95, 0.43], [1.9, 0.6], [3.25, 0.66]], shade(c, -0.45), H.lw * 0.7);   // X-штамповки
        H.line([[0.35, 0.86], [1.9, 0.74], [3.05, 0.6]], shade(c, 0.35), H.lw * 0.7);
        [0.98, 2.09, 3.12].forEach((x) => H.line([[x, 0.42], [x, 1.0]], shade(c, -0.5), H.lw * 0.55));
        H.line([[0.2, 0.52], [4.15, 0.52]], '#ffffff', H.lw * 0.9);
        H.line([[0.2, 0.47], [4.15, 0.47]], '#e53935', H.lw * 0.9);
        H.text('SPORT', 2.6, 0.82, 0.13, '#ffffff');
        H.poly([[0.36, 0.99], [0.8, 1.07], [0.78, 1.12], [0.38, 1.05]], '#111');          // спойлер
        H.poly([[4.1, 0.79], [4.36, 0.7], [4.39, 0.75], [4.2, 0.83]], '#e6f6ff');        // LED-фара
        H.line([[4.12, 0.76], [4.34, 0.71]], '#ffffff', H.lw * 0.6);
        H.poly([[0.02, 0.82], [0.36, 0.9], [0.36, 0.95], [0.03, 0.92]], '#e01e2b');      // фонарь
        H.rect(-0.1, 0.27, 0.12, 0.33, '#9a9a9a');
        H.rect(-0.1, 0.34, 0.12, 0.39, '#9a9a9a');
        H.poly([[3.12, 1.04], [3.2, 1.14], [3.3, 1.12], [3.26, 1.04]], '#111');          // зеркало
      },
    },
    kamaz: {
      length: 7.3, wheelR: 0.62, wheels: [1.65, 5.75], rim: 'truck', color: '#1d4fa3', exhaustY: 3.55, exhaustX: 4.66,
      headlight: [7.28, 1.25], taillight: [0.04, 1.15], roof: [2.81, 2.97], spoilerPt: [0.10, 2.95], spoilerScale: 1.80, roofRackPt: [6.13, 3.42],
      body: [[4.75, 0.85], [4.75, 3.25], [6.85, 3.32], [7.2, 2.5], [7.3, 1.6], [7.3, 0.85]],
      windows: [[[5.55, 2.25], [5.55, 3.08], [6.78, 3.12], [7.08, 2.38]]],
      pre(H, c) {
        H.rect(0.0, 0.72, 7.1, 0.98, '#222');                        // рама
        H.poly([[0, 1.05], [0, 2.95], [4.55, 2.95], [4.55, 1.05]], '#f1f1f1');
        H.rect(0, 1.62, 4.55, 2.2, c, false);
        H.rect(0, 1.45, 4.55, 1.62, '#d32f2f', false);
        H.poly([[0, 1.05], [0, 2.95], [4.55, 2.95], [4.55, 1.05]], null);
        H.text('КАМАЗ-мастер', 2.27, 1.91, 0.34, '#ffffff');
        H.poly([[0.85, 1.0], [0.97, 1.42], [2.33, 1.42], [2.45, 1.0]], '#151519'); // арка
        H.rect(4.6, 1.0, 4.72, 3.62, '#c2c7cf');                     // выхлопная труба
      },
      extras(H, c) {
        H.rect(4.75, 0.85, 7.3, 1.42, '#f1f1f1', false);
        H.rect(4.75, 1.42, 7.3, 1.6, '#d32f2f', false);
        H.poly(SPECS.kamaz.body, null);
        H.line([[5.45, 0.95], [5.45, 3.1]], shade(c, -0.5), H.lw * 0.7);
        H.rect(6.4, 2.0, 6.62, 2.06, CHROME, false);
        H.circle(6.05, 2.2, 0.3, '#ffffff');
        H.text('500', 6.05, 2.2, 0.26, '#111');
        H.rect(7.12, 1.12, 7.33, 1.38, '#fff4c2');
        H.rect(6.9, 0.72, 7.42, 1.02, '#333');
        H.rect(5.35, 3.3, 6.7, 3.44, '#222');
        [5.55, 5.9, 6.25, 6.6].forEach((x) => H.circle(x, 3.52, 0.08, '#fff4c2'));
        H.line([[6.95, 2.4], [7.02, 3.38]], '#222', H.lw * 2.4);      // шноркель
        H.rect(5.2, 0.6, 5.7, 0.68, '#555');                          // ступенька
      },
    },
    bmw_e34: {
      length: 4.72, wheelR: 0.36, wheels: [1.05, 3.90], rim: 'bbs_gold', color: '#15171e', exhaustY: 0.26,
      sprite: 'img/cars/bmw_e34.webp',
      mask: 'img/masks/bmw_e34.png?v=1',
      spriteBox: { x: -0.05, y: 0.22, w: 4.82 },
      spriteHue: [185, 236],
      headlight: [4.62, 0.71], taillight: [0.08, 0.84], roof: [1.99, 1.55], spoilerPt: [0.20, 1.11], roofRackScale: 0.85, spoilerScale: 0.95, roofRackAng: -8.0, spoilerAng: 5.0, roofRackPt: [4.04, 1.00],
      body: [[0.06, 0.30], [0, 0.48], [0.02, 0.88], [0.96, 0.92], [1.42, 1.39], [2.78, 1.41], [3.35, 0.92], [4.58, 0.84], [4.72, 0.72], [4.66, 0.36], [4.56, 0.28]],
      windows: [[[1.10, 0.96], [1.48, 1.33], [2.12, 1.35], [2.12, 0.96]], [[2.20, 0.96], [2.20, 1.35], [2.74, 1.35], [3.22, 0.96]]],
      extras(H, c) {
        [1.10, 2.16, 3.24].forEach((x) => H.line([[x, 0.34], [x, 0.92]], shade(c, -0.5), H.lw * 0.55));
        H.line([[0.12, 0.56], [4.56, 0.56]], '#262830', H.lw * 0.9);
        H.rect(4.56, 0.60, 4.71, 0.74, '#fff6cc');
        H.rect(4.52, 0.56, 4.62, 0.62, '#ff9800', false);
        H.rect(0.0, 0.68, 0.14, 0.84, '#e0242b');
        H.rect(-0.16, 0.22, 0.14, 0.28, '#9aa1ab');
        H.poly([[3.22, 0.96], [3.30, 1.07], [3.40, 1.05], [3.36, 0.96]], c);
      },
    },
    merc_w140: {
      length: 5.11, wheelR: 0.375, wheels: [1.10, 4.29], rim: 'chrome_deep', color: '#181b22', exhaustY: 0.28,
      sprite: 'img/cars/merc_w140.webp',
      spriteBox: { x: -0.05, y: 0.23, w: 5.21 },
      spriteHue: [185, 236],
      headlight: [4.94, 0.81], taillight: [0.09, 0.90], roof: [2.53, 1.64], spoilerPt: [0.21, 1.16], roofRackScale: 0.80, roofRackAng: -9.0, spoilerAng: 8.0, roofRackPt: [4.38, 1.09],
      body: [[0.06, 0.32], [0, 0.52], [0.03, 0.94], [1.06, 0.98], [1.56, 1.47], [3.14, 1.49], [3.74, 0.98], [4.98, 0.90], [5.11, 0.74], [5.08, 0.38], [4.95, 0.30]],
      windows: [[[1.20, 1.02], [1.62, 1.41], [2.36, 1.43], [2.36, 1.02]], [[2.44, 1.02], [2.44, 1.43], [3.08, 1.43], [3.62, 1.02]]],
      extras(H, c) {
        H.rect(0.08, 0.34, 4.98, 0.56, '#363a44', false);                                 // «листва» W140
        [1.18, 2.40, 3.64].forEach((x) => H.line([[x, 0.36], [x, 0.96]], '#0c0d12', H.lw * 0.55));
        H.line([[0.12, 0.58], [4.96, 0.58]], CHROME, H.lw * 0.8);
        H.rect(4.92, 0.66, 5.10, 0.84, '#fff4cc');
        H.line([[5.02, 0.88], [5.05, 1.00]], CHROME, H.lw * 0.9);                         // звезда на капоте
        H.circle(5.05, 1.02, 0.04, CHROME, false);
        H.rect(0.0, 0.72, 0.16, 0.90, '#d9242b');
        H.rect(-0.14, 0.24, 0.14, 0.30, CHROME);
        H.poly([[3.60, 1.02], [3.70, 1.13], [3.80, 1.11], [3.75, 1.02]], c);
      },
    },
    mark2: {
      length: 4.76, wheelR: 0.346, wheels: [1.07, 3.89], rim: 'sport', color: '#eef2f7', exhaustY: 0.33,
      sprite: 'img/cars/mark2.webp',
      spriteBox: { x: -0.06, y: 0.20, w: 4.88 },
      spriteHue: [185, 236],
      headlight: [4.62, 0.78], taillight: [0.09, 0.88], roof: [2.34, 1.54], spoilerPt: [0.18, 1.19], noSpoiler: true, roofRackScale: 0.85, roofRackAng: -11.0, roofRackPt: [4.17, 1.02],
      body: [[0.06, 0.28], [0, 0.44], [0.04, 0.86], [0.96, 0.92], [1.46, 1.36], [2.82, 1.38], [3.44, 0.90], [4.58, 0.78], [4.76, 0.62], [4.72, 0.32], [4.58, 0.26]],
      windows: [[[1.12, 0.95], [1.52, 1.31], [2.16, 1.33], [2.16, 0.95]], [[2.24, 0.95], [2.24, 1.33], [2.78, 1.33], [3.32, 0.94]]],
      extras(H, c) {
        [1.10, 2.20, 3.32].forEach((x) => H.line([[x, 0.32], [x, 0.90]], shade(c, -0.35), H.lw * 0.55));
        H.poly([[4.44, 0.70], [4.74, 0.62], [4.75, 0.68], [4.52, 0.75]], '#eef8ff');
        H.rect(0.0, 0.70, 0.20, 0.82, '#e0242b');
        H.rect(-0.18, 0.21, 0.16, 0.30, '#adb5bd');                                       // JDM-банка
        H.poly([[3.30, 0.94], [3.38, 1.04], [3.48, 1.02], [3.44, 0.94]], c);
      },
    },
    subaru_sti: {
      length: 4.46, wheelR: 0.365, wheels: [0.88, 3.55], rim: 'bbs_gold', color: '#1248b8', exhaustY: 0.26,
      sprite: 'img/cars/subaru_sti.webp',
      spriteBox: { x: -0.05, y: 0.22, w: 4.56 },
      spriteHue: [185, 236],
      headlight: [4.29, 0.77], taillight: [0.13, 0.89], roof: [0.26, 1.45], spoilerPt: [0.24, 1.04], noSpoiler: true, roofRackScale: 0.80, roofRackPt: [1.85, 1.60],
      body: [[0.06, 0.29], [0, 0.46], [0.04, 0.90], [0.76, 0.96], [1.26, 1.41], [2.56, 1.43], [3.18, 0.96], [4.26, 0.84], [4.46, 0.64], [4.42, 0.32], [4.26, 0.27]],
      windows: [[[0.94, 1.00], [1.32, 1.35], [1.98, 1.37], [1.98, 0.99]], [[2.06, 0.99], [2.06, 1.37], [2.52, 1.37], [3.06, 0.99]]],
      extras(H, c) {
        H.poly([[3.58, 0.91], [3.98, 0.87], [3.95, 0.98], [3.62, 0.99]], c);              // ноздря интеркулера
        H.poly([[0.10, 0.92], [0.16, 1.24], [0.46, 1.24], [0.40, 0.94]], c);              // раллийное антикрыло STI
        H.rect(0.10, 1.22, 0.50, 1.28, shade(c, -0.25));
        [0.95, 2.02, 3.06].forEach((x) => H.line([[x, 0.34], [x, 0.96]], shade(c, -0.45), H.lw * 0.55));
        H.poly([[4.16, 0.76], [4.44, 0.68], [4.45, 0.74], [4.22, 0.82]], '#eefaff');
        H.rect(0.01, 0.74, 0.18, 0.88, '#e01e2b');
        H.rect(-0.18, 0.22, 0.16, 0.30, '#adb5bd');
      },
    },
    skyline_r34: {
      length: 4.60, wheelR: 0.345, wheels: [0.91, 3.72], rim: 'sport', color: '#1760d4', exhaustY: 0.25,
      sprite: 'img/cars/skyline_r34.webp',
      spriteBox: { x: -0.05, y: 0.18, w: 4.70 },
      spriteHue: [185, 236],
      headlight: [4.47, 0.76], taillight: [0.07, 0.96], roof: [2.02, 1.50], spoilerPt: [0.23, 1.23], noSpoiler: true, roofRackScale: 0.80, roofRackAng: -10.0, roofRackPt: [3.88, 1.04],
      body: [[0.06, 0.27], [0, 0.44], [0.02, 0.90], [0.76, 0.94], [1.32, 1.34], [2.62, 1.36], [3.26, 0.90], [4.46, 0.80], [4.60, 0.62], [4.58, 0.30], [4.42, 0.25]],
      windows: [[[0.98, 0.97], [1.38, 1.29], [2.04, 1.31], [2.04, 0.96]], [[2.12, 0.96], [2.12, 1.31], [2.58, 1.31], [3.16, 0.95]]],
      extras(H, c) {
        H.poly([[0.06, 0.90], [0.12, 1.16], [0.44, 1.16], [0.38, 0.92]], c);              // заводское крыло R34
        H.rect(0.04, 1.14, 0.48, 1.20, '#18181f');
        H.line([[1.30, 0.32], [1.30, 0.93]], shade(c, -0.45), H.lw * 0.55);
        H.line([[3.12, 0.32], [3.12, 0.92]], shade(c, -0.45), H.lw * 0.55);
        H.poly([[4.28, 0.72], [4.58, 0.66], [4.59, 0.73], [4.34, 0.78]], '#eefaff');
        H.circle(0.06, 0.78, 0.065, '#e01e2b');                                           // круглые фонари Skyline
        H.rect(-0.18, 0.21, 0.16, 0.30, '#c0c7d0');
        H.text('GT-R', 3.45, 0.72, 0.11, '#ffffff');
      },
    },
    supra_mk4: {
      length: 4.52, wheelR: 0.345, wheels: [0.98, 3.64], rim: 'sport_red', color: '#f05a1a', exhaustY: 0.24,
      sprite: 'img/cars/supra_mk4.webp',
      spriteBox: { x: -0.05, y: 0.17, w: 4.62 },
      spriteHue: [185, 236],
      headlight: [4.38, 0.70], taillight: [0.07, 0.92], roof: [1.98, 1.42], spoilerPt: [0.32, 1.21], noSpoiler: true, roofRackScale: 0.80, roofRackAng: -8.0, roofRackPt: [3.71, 0.98],
      body: [[0.06, 0.25], [0, 0.44], [0.04, 0.84], [0.68, 0.88], [1.30, 1.25], [2.42, 1.27], [3.12, 0.86], [4.32, 0.72], [4.52, 0.54], [4.48, 0.28], [4.32, 0.23]],
      windows: [[[0.95, 0.90], [1.36, 1.20], [2.38, 1.22], [3.02, 0.88]]],
      extras(H, c) {
        H.poly([[0.08, 0.84], [0.16, 1.12], [0.54, 1.10], [0.46, 0.86]], c);              // фирменная дуга Supra
        H.line([[1.42, 0.28], [1.42, 0.87]], shade(c, -0.45), H.lw * 0.55);
        H.line([[2.98, 0.28], [2.98, 0.86]], shade(c, -0.45), H.lw * 0.55);
        H.poly([[4.16, 0.66], [4.48, 0.56], [4.50, 0.63], [4.24, 0.71]], '#eefaff');
        H.rect(0.01, 0.68, 0.22, 0.78, '#e01e28');
        H.rect(-0.18, 0.20, 0.16, 0.29, '#c0c7d0');
      },
    },
    bmw_m5f90: {
      length: 4.96, wheelR: 0.355, wheels: [1.05, 4.13], rim: 'sport', color: '#1a4799', exhaustY: 0.26,
      sprite: 'img/cars/bmw_m5f90.webp',
      spriteBox: { x: -0.06, y: 0.17, w: 5.08 },
      spriteHue: [185, 236],
      headlight: [4.72, 0.77], taillight: [0.15, 0.96], roof: [2.18, 1.59], spoilerPt: [0.14, 1.13], roofRackScale: 0.90, roofRackAng: -9.0, roofRackPt: [4.24, 1.05],
      body: [[0.06, 0.28], [0, 0.48], [0.04, 0.92], [0.84, 0.98], [1.44, 1.44], [2.92, 1.46], [3.62, 0.98], [4.76, 0.84], [4.96, 0.64], [4.92, 0.32], [4.76, 0.26]],
      windows: [[[1.08, 1.02], [1.50, 1.38], [2.24, 1.40], [2.24, 1.01]], [[2.32, 1.01], [2.32, 1.40], [2.88, 1.40], [3.50, 1.00]]],
      extras(H, c) {
        H.poly([[1.44, 1.44], [2.92, 1.46], [2.86, 1.41], [1.50, 1.39]], '#16171d', false); // карбоновая крыша
        H.rect(3.40, 0.66, 3.60, 0.74, '#14151a', false);                                 // M-жабры
        [1.10, 2.28, 3.48].forEach((x) => H.line([[x, 0.34], [x, 0.98]], shade(c, -0.45), H.lw * 0.55));
        H.poly([[4.64, 0.76], [4.94, 0.66], [4.95, 0.73], [4.72, 0.82]], '#e8f7ff');
        H.poly([[0.02, 0.78], [0.34, 0.84], [0.34, 0.90], [0.04, 0.89]], '#e01e2b');
        H.rect(-0.14, 0.23, 0.14, 0.31, '#999');
        H.text('M5', 3.50, 0.82, 0.11, '#ffffff');
      },
    },
    g63_amg: {
      length: 4.87, wheelR: 0.4, wheels: [0.98, 3.84], rim: 'sport_red', color: '#18191e', exhaustY: 0.38, exhaustX: 1.85,
      headlight: [4.84, 1.06], taillight: [0.04, 0.96], roof: [2.20, 1.97], spoilerPt: [0.22, 1.94], roofRackPt: [2.65, 1.84],
      body: [[0.14, 0.46], [0.12, 1.92], [3.12, 1.95], [3.44, 1.24], [4.74, 1.20], [4.87, 1.04], [4.87, 0.50], [4.76, 0.44]],
      windows: [
        [[0.26, 1.26], [0.26, 1.82], [1.14, 1.83], [1.14, 1.26]],
        [[1.24, 1.26], [1.24, 1.83], [2.14, 1.84], [2.14, 1.26]],
        [[2.24, 1.26], [2.24, 1.84], [3.06, 1.85], [3.34, 1.26]],
      ],
      pre(H) {
        H.rect(-0.14, 0.78, 0.14, 1.48, '#20222a');                                       // кофр запаски сзади
      },
      extras(H, c) {
        H.line([[0.18, 1.04], [4.76, 1.04]], '#323540', H.lw * 1.1);                      // молдинг Гелика
        [1.18, 2.18, 3.34].forEach((x) => H.line([[x, 0.50], [x, 1.24]], '#0a0a0e', H.lw * 0.6));
        H.rect(1.50, 0.36, 2.05, 0.44, CHROME);                                           // боковой выхлоп AMG
        H.circle(4.82, 1.04, 0.095, '#eefaff');                                           // круглая LED-фара
        H.rect(4.56, 1.20, 4.72, 1.28, '#ffa726');                                        // поворотник на крыле
        H.rect(0.10, 0.84, 0.18, 1.00, '#e01e2b');
      },
    },
    gtr_r35: {
      length: 4.71, wheelR: 0.385, wheels: [0.94, 3.82], rim: 'sport_red', color: '#d4dae4', exhaustY: 0.25,
      sprite: 'img/cars/gtr_r35.webp',
      spriteBox: { x: -0.05, y: 0.21, w: 4.81 },
      spriteHue: [185, 236],
      headlight: [4.57, 0.78], taillight: [0.18, 1.00], roof: [2.05, 1.57], spoilerPt: [0.20, 1.06], noSpoiler: true, roofRackScale: 0.80, roofRackAng: -11.0, roofRackPt: [3.91, 1.08],
      body: [[0.06, 0.26], [0, 0.46], [0.04, 0.90], [0.68, 0.94], [1.34, 1.35], [2.56, 1.37], [3.28, 0.90], [4.50, 0.78], [4.71, 0.58], [4.68, 0.30], [4.50, 0.24]],
      windows: [[[0.94, 0.96], [1.38, 1.29], [2.52, 1.31], [3.18, 0.93]]],
      extras(H, c) {
        H.poly([[0.06, 0.26], [4.52, 0.26], [4.60, 0.36], [0.04, 0.36]], '#16171d', false);
        H.line([[0.08, 0.30], [4.52, 0.30]], '#e53935', H.lw * 0.9);                      // красный акцент Nismo
        H.poly([[0.08, 0.90], [0.12, 1.08], [0.46, 1.08], [0.42, 0.92]], '#18181f');      // карбон-крыло
        H.line([[1.36, 0.34], [1.36, 0.92]], shade(c, -0.35), H.lw * 0.55);
        H.line([[3.12, 0.34], [3.12, 0.90]], shade(c, -0.35), H.lw * 0.55);
        H.poly([[4.36, 0.72], [4.68, 0.62], [4.69, 0.69], [4.42, 0.78]], '#eefaff');
        H.circle(0.08, 0.80, 0.07, '#e01e2b');
        H.rect(-0.16, 0.22, 0.14, 0.30, '#adb5bd');
      },
    },
    bugatti: {
      length: 4.54, wheelR: 0.355, wheels: [0.87, 3.64], rim: 'chrome_deep', color: '#1148c4', exhaustY: 0.26,
      sprite: 'img/cars/bugatti.webp',
      spriteBox: { x: -0.05, y: 0.15, w: 4.64 },
      spriteHue: [185, 236],
      headlight: [4.26, 0.68], taillight: [0.14, 0.85], roof: [2.08, 1.34], spoilerPt: [0.12, 0.93], roofRackScale: 0.50, roofRackAng: -16.0, roofRackPt: [4.16, 0.86],
      body: [[0.06, 0.24], [0, 0.48], [0.04, 0.82], [0.95, 0.92], [1.62, 1.20], [2.66, 1.21], [3.38, 0.82], [4.38, 0.68], [4.54, 0.46], [4.48, 0.26], [4.32, 0.22]],
      windows: [[[1.56, 0.88], [1.80, 1.15], [2.62, 1.16], [3.28, 0.83]]],
      extras(H, c) {
        // двухцветная задняя часть Chiron + фирменная С-дуга
        H.poly([[0.04, 0.24], [1.85, 0.24], [1.55, 1.18], [0.95, 0.92], [0.04, 0.82], [0, 0.48]], '#14161e', false);
        H.poly(SPECS.bugatti.body, null);
        H.line([[1.55, 1.16], [2.15, 0.96], [2.25, 0.62], [1.95, 0.34], [1.42, 0.34]], CHROME, H.lw * 1.4); // С-дуга
        H.poly([[4.22, 0.60], [4.52, 0.52], [4.53, 0.58], [4.28, 0.65]], '#eefaff');
        H.line([[0.02, 0.72], [0.28, 0.74]], '#ff2430', H.lw * 1.6);                      // задняя LED-полоса
        H.rect(-0.14, 0.22, 0.12, 0.30, '#888');
      },
    },

    // --- 👑🤡 АДМИНСКИЕ РОФЛ-МАШИНЫ ---
    potato: {
      length: 3.35, wheelR: 0.25, wheels: [0.85, 2.55], rim: 'wood', color: '#c8914b', exhaustY: 0.38,
      headlight: [3.26, 0.72], taillight: [0.08, 0.74], roof: [1.68, 1.48], spoilerPt: [0.48, 1.24],
      body: [
        [0.42, 0.28], [0.16, 0.44], [0.05, 0.68], [0.08, 0.96], [0.28, 1.22],
        [0.68, 1.38], [1.18, 1.46], [1.72, 1.48], [2.28, 1.41], [2.76, 1.28],
        [3.12, 1.06], [3.29, 0.80], [3.26, 0.54], [3.04, 0.35], [2.62, 0.26],
        [1.82, 0.24], [1.05, 0.26],
      ],
      windows: [[[1.66, 0.86], [1.86, 1.22], [2.36, 1.20], [2.62, 0.88]]],
      extras(H, c, o, now) {
        const dark = shade(c, -0.42), light = shade(c, 0.32);
        // бугорки и глазки картошки
        [[0.46, 0.92, 0.09], [0.88, 0.66, 0.11], [1.34, 1.12, 0.08], [1.42, 0.54, 0.07],
         [2.12, 0.60, 0.09], [2.84, 0.96, 0.08], [0.64, 1.16, 0.06], [2.68, 0.58, 0.07]].forEach(([px, py, r]) => {
          H.circle(px, py, r, dark, false);
          H.circle(px + r * 0.22, py - r * 0.18, r * 0.42, '#5a3a18', false);
        });
        // блик на бочке картошки
        H.line([[0.72, 1.30], [1.35, 1.38], [2.15, 1.33]], light, H.lw * 1.4);
        // зелёный росток сверху (качается!)
        const sw = Math.sin(now * 4.2) * 0.05;
        H.line([[1.18, 1.45], [1.16 + sw, 1.72]], '#38a832', H.lw * 1.5);
        H.poly([[1.16 + sw, 1.66], [0.92 + sw, 1.82], [0.98 + sw, 1.64], [1.14 + sw, 1.60]], '#4cd943');
        H.poly([[1.16 + sw, 1.68], [1.44 + sw, 1.84], [1.38 + sw, 1.66], [1.18 + sw, 1.62]], '#36c230');
        // примотанная скотчем фара-фонарик спереди
        H.rect(3.04, 0.64, 3.24, 0.80, '#444');
        H.line([[3.08, 0.62], [3.16, 0.82]], '#b5bcc6', H.lw * 1.1);
        H.circle(3.26, 0.72, 0.08, '#fff4c2');
        // задний фонарь и жестяная выхлопная труба
        H.circle(0.09, 0.74, 0.065, '#e52b2b');
        H.rect(-0.18, 0.34, 0.14, 0.43, '#6e655c');
        H.rect(-0.20, 0.32, -0.14, 0.45, '#47403a');
      },
    },

    chariot_bull: {
      length: 4.55, wheelR: 0.44, wheels: [0.95], rim: 'wood', color: '#8e5122', exhaustY: 0.50,
      headlight: [4.38, 1.06], taillight: [0.16, 0.84], roof: [0.87, 1.77], spoilerPt: [0.30, 1.24], roofRackPt: [3.16, 1.26],
      body: [
        [0.16, 0.42], [0.18, 1.18], [0.46, 1.24], [1.12, 1.22],
        [1.46, 1.38], [1.68, 1.24], [1.74, 0.72], [1.56, 0.42],
      ],
      windows: [],
      pre(H, c, o, now) {
        // возничий в римском шлеме с красным гребнем стоит в колеснице
        const bob = Math.sin((o.rot || 0) * 1.4) * 0.03;
        H.rect(0.76, 1.12 + bob, 1.04, 1.48 + bob, '#c62828');           // плащ/туника
        H.circle(0.92, 1.60 + bob, 0.13, '#f0c49a');                      // голова
        H.poly([[0.78, 1.64 + bob], [0.92, 1.76 + bob], [1.08, 1.64 + bob], [1.04, 1.56 + bob], [0.80, 1.58 + bob]], '#e5b832'); // шлем
        H.poly([[0.68, 1.72 + bob], [0.88, 1.88 + bob], [1.06, 1.76 + bob], [0.96, 1.70 + bob]], '#e52222'); // гребень
        // дальние (тёмные) ноги быка в галопе
        const ph = (o.rot || 0) * 1.35;
        const moving = Math.abs(o.rot || 0) > 0.01 ? 1 : 0;
        const a1 = moving ? Math.sin(ph) * 0.34 : 0.06;
        const a2 = moving ? Math.sin(ph + 2.4) * 0.34 : -0.06;
        const leg = (hx, hy, ang, col) => {
          const kx = hx + Math.sin(ang) * 0.34, ky = hy - Math.cos(ang) * 0.34;
          const fx = kx + Math.sin(ang - 0.25) * 0.34, fy = Math.max(0.03, ky - Math.cos(ang - 0.25) * 0.34);
          H.line([[hx, hy], [kx, ky], [fx, fy]], col, H.lw * 2.5);
          H.circle(fx, fy, 0.055, '#19191f');
        };
        leg(2.74, 0.68, a1, '#3b2112');
        leg(3.74, 0.70, a2, '#3b2112');
      },
      extras(H, c, o, now) {
        const ph = (o.rot || 0) * 1.35;
        const moving = Math.abs(o.rot || 0) > 0.01 ? 1 : 0;
        const bounce = moving ? Math.abs(Math.sin(ph)) * 0.055 : 0;
        // золотая отделка и щит на колеснице
        H.line([[0.22, 1.16], [1.46, 1.34]], '#f2c138', H.lw * 1.4);
        H.line([[0.24, 0.60], [1.66, 0.60]], '#f2c138', H.lw * 1.1);
        H.circle(1.18, 0.90, 0.20, '#d4a024');
        H.circle(1.18, 0.90, 0.12, '#a81d1d', false);
        // оглобли (упряжь) и вожжи к быку
        H.line([[1.58, 0.66], [3.55, 0.98 + bounce]], '#6b3e19', H.lw * 1.5);
        H.line([[1.02, 1.42], [2.45, 1.24], [3.95, 1.12 + bounce]], '#3a2210', H.lw * 0.7);
        // ближние ноги быка (анимация галопа!)
        const a3 = moving ? Math.sin(ph + Math.PI) * 0.38 : -0.05;
        const a4 = moving ? Math.sin(ph + Math.PI + 2.4) * 0.38 : 0.05;
        const leg = (hx, hy, ang, col) => {
          const kx = hx + Math.sin(ang) * 0.34, ky = hy - Math.cos(ang) * 0.34;
          const fx = kx + Math.sin(ang - 0.22) * 0.34, fy = Math.max(0.03, ky - Math.cos(ang - 0.22) * 0.34);
          H.line([[hx, hy], [kx, ky], [fx, fy]], col, H.lw * 2.7);
          H.circle(fx, fy, 0.06, '#1a1a22');
        };
        leg(2.68, 0.70 + bounce, a3, '#5c3118');
        leg(3.80, 0.72 + bounce, a4, '#5c3118');
        // хвост быка
        const tw = Math.sin(now * 5.5) * 0.07;
        H.line([[2.50, 1.10 + bounce], [2.26, 0.94 + bounce + tw], [2.20, 0.76 + bounce + tw]], '#3b2010', H.lw * 1.1);
        H.circle(2.20, 0.74 + bounce + tw, 0.055, '#1d120a');
        // мускулистое туловище быка
        H.poly([
          [2.52, 0.72 + bounce], [2.48, 1.06 + bounce], [2.72, 1.24 + bounce],
          [3.28, 1.26 + bounce], [3.62, 1.40 + bounce], [3.98, 1.32 + bounce],
          [4.06, 0.94 + bounce], [3.92, 0.66 + bounce], [3.22, 0.64 + bounce],
        ], '#6d3a1c');
        // тёмная холка и ярмо на шее
        H.poly([[3.34, 1.25 + bounce], [3.64, 1.42 + bounce], [4.00, 1.32 + bounce], [3.96, 1.04 + bounce], [3.50, 1.06 + bounce]], '#452310', false);
        H.rect(3.52, 0.86 + bounce, 3.66, 1.36 + bounce, '#c99330'); // золотое ярмо
        // голова быка + рога + кольцо в носу + злобный глаз
        H.poly([
          [3.92, 1.28 + bounce], [4.24, 1.30 + bounce], [4.48, 1.06 + bounce],
          [4.42, 0.88 + bounce], [4.16, 0.86 + bounce], [3.90, 0.96 + bounce],
        ], '#522a13');
        // ноздря и золотое кольцо
        H.poly([[4.34, 0.88 + bounce], [4.48, 0.96 + bounce], [4.46, 1.05 + bounce], [4.34, 1.02 + bounce]], '#d99a7e', false);
        H.circle(4.48, 0.88 + bounce, 0.065, null, false);
        H.ctx.save();
        H.ctx.strokeStyle = '#ffd54a'; H.ctx.lineWidth = H.lw * 1.1;
        H.ctx.beginPath(); H.ctx.arc(4.47 * H.s, -(0.87 + bounce) * H.s, 0.065 * H.s, 0, TAU); H.ctx.stroke();
        H.ctx.restore();
        // изогнутые белые рога!
        H.poly([[4.04, 1.28 + bounce], [4.18, 1.54 + bounce], [4.38, 1.56 + bounce], [4.22, 1.44 + bounce], [4.16, 1.26 + bounce]], '#f4eedc');
        H.poly([[4.16, 1.26 + bounce], [4.30, 1.48 + bounce], [4.52, 1.46 + bounce], [4.34, 1.38 + bounce], [4.24, 1.24 + bounce]], '#fff9ea');
        // глаз быка
        H.circle(4.18, 1.13 + bounce, 0.042, '#fff');
        H.circle(4.19, 1.13 + bounce, 0.022, '#ff2a2a', false);
        // пар из ноздрей (анимация)
        const spuff = (now * 2.2) % 1;
        H.ctx.save();
        H.ctx.fillStyle = `rgba(255,255,255,${(1 - spuff) * 0.55})`;
        H.ctx.beginPath();
        H.ctx.arc((4.52 + spuff * 0.28) * H.s, -(0.96 + bounce + spuff * 0.14) * H.s, (0.04 + spuff * 0.08) * H.s, 0, TAU);
        H.ctx.fill();
        H.ctx.restore();
      },
    },

    ufo: {
      length: 4.20, wheelR: 0.29, wheels: [1.06, 3.13], rim: 'neon_rim', color: '#8ea0b8', exhaustY: 0.62,
      sprite: 'img/cars/ufo.webp',
      mask: 'img/masks/ufo.png?v=2',
      spriteBox: { x: -0.05, y: 0.24, w: 4.30 },
      spriteHue: [185, 236],
      headlight: [3.81, 0.88], taillight: [0.26, 0.86], roof: [2.09, 1.60], spoilerPt: [0.77, 1.08], spoilerAng: 13.0, roofRackPt: [2.72, 0.80],
      body: [
        [0.02, 0.72], [0.34, 0.90], [1.05, 1.04], [3.15, 1.04], [3.86, 0.90], [4.18, 0.72],
        [3.80, 0.52], [3.00, 0.42], [1.20, 0.42], [0.40, 0.52],
      ],
      windows: [[[1.20, 1.02], [1.46, 1.40], [1.85, 1.54], [2.35, 1.54], [2.74, 1.40], [3.00, 1.02]]],
      pre(H, c, o, now) {
        // антигравитационный луч снизу тарелки на дорогу!
        const pulse = 0.75 + 0.25 * Math.sin(now * 5.2);
        H.ctx.save();
        H.ctx.globalCompositeOperation = 'lighter';
        const g = H.ctx.createLinearGradient(0, -0.45 * H.s, 0, 0.15 * H.s);
        g.addColorStop(0, `rgba(60, 255, 190, ${0.55 * pulse})`);
        g.addColorStop(1, 'rgba(0, 220, 255, 0)');
        H.ctx.fillStyle = g;
        H.ctx.beginPath();
        H.ctx.moveTo(1.25 * H.s, -0.44 * H.s);
        H.ctx.lineTo(2.95 * H.s, -0.44 * H.s);
        H.ctx.lineTo(3.45 * H.s, 0.06 * H.s);
        H.ctx.lineTo(0.75 * H.s, 0.06 * H.s);
        H.ctx.closePath();
        H.ctx.fill();
        H.ctx.restore();
      },
      extras(H, c, o, now) {
        // зелёный пришелец внутри купола!
        const bob = Math.sin(now * 3.2) * 0.02;
        H.poly([[1.92, 1.02], [1.96, 1.20 + bob], [2.24, 1.20 + bob], [2.28, 1.02]], '#2ecc71', false);
        H.circle(2.12, 1.32 + bob, 0.13, '#4ef28a');
        H.circle(2.18, 1.33 + bob, 0.042, '#0a0b10', false);   // большой чёрный глаз
        H.circle(2.19, 1.34 + bob, 0.014, '#ffffff', false);
        H.line([[2.08, 1.43 + bob], [2.02, 1.51 + bob]], '#4ef28a', H.lw * 0.9);
        H.circle(2.02, 1.51 + bob, 0.025, '#00f5d4', false);
        // металлический пояс тарелки + бегущие неоновые огни
        H.line([[0.06, 0.72], [4.14, 0.72]], '#2b3446', H.lw * 1.4);
        const cols = ['#00f0ff', '#38ff7a', '#ff3eb5', '#ffe14d'];
        const shift = Math.floor(now * 8);
        for (let i = 0; i < 9; i++) {
          const lx = 0.36 + i * 0.435;
          const col = cols[(i + shift) % cols.length];
          H.circle(lx, 0.72, 0.062, col);
        }
        // нижние плазменные кольца
        H.rect(1.38, 0.38, 2.82, 0.46, '#233044');
        H.line([[1.48, 0.42], [2.72, 0.42]], '#38ff9c', H.lw * 1.2);
      },
    },

    delorean: {
      length: 4.27, wheelR: 0.32, wheels: [0.88, 3.40], rim: 'vossen', color: '#bfc8d4', exhaustY: 0.24,
      headlight: [4.24, 0.56], taillight: [0.03, 0.58], roof: [1.96, 1.15], spoilerPt: [0.22, 0.88],
      body: [
        [0.06, 0.26], [0.00, 0.46], [0.03, 0.74], [0.16, 0.80],
        [1.36, 1.13], [2.24, 1.15], [3.08, 0.78], [4.16, 0.64],
        [4.27, 0.52], [4.25, 0.32], [4.14, 0.24],
      ],
      windows: [
        [[1.46, 0.82], [1.66, 1.08], [2.20, 1.09], [2.96, 0.80]],
      ],
      extras(H, c, o, now) {
        const dark = shade(c, -0.45);
        // фирменный чёрный молдинг и линии нержавейки
        H.rect(0.02, 0.42, 4.25, 0.49, '#1b1d24', false);
        H.line([[1.50, 0.48], [1.50, 0.82]], dark, H.lw * 0.7);
        H.line([[2.86, 0.48], [2.92, 0.80]], dark, H.lw * 0.7);
        // маленькая форточка DeLorean на стекле
        H.line([[2.04, 0.81], [2.10, 1.08]], '#14161e', H.lw * 0.8);
        // задние чёрные жалюзи (louvers)
        for (let i = 0; i < 6; i++) {
          const lx = 0.34 + i * 0.16, ly = 0.82 + i * 0.044;
          H.line([[lx, ly], [lx + 0.16, ly + 0.045]], '#181a22', H.lw * 1.4);
        }
        // реактор машины времени (двойные турбины сзади + Mr. Fusion!)
        H.poly([[-0.10, 0.74], [0.58, 0.84], [0.68, 1.02], [-0.08, 0.94]], '#39404d');
        H.poly([[-0.12, 0.76], [0.02, 0.76], [0.02, 0.94], [-0.12, 0.94]], '#181c24');
        H.rect(0.60, 0.88, 0.84, 1.18, '#eef3f8');             // Mr. Fusion
        H.rect(0.62, 1.12, 0.82, 1.22, '#222630');             // крышка Mr. Fusion
        H.line([[0.64, 1.02], [0.80, 1.02]], '#e53935', H.lw * 0.8);
        // неоновые синие трубки потокового накопителя вдоль кузова!
        const glow = 0.65 + 0.35 * Math.sin(now * 6.5);
        H.ctx.save();
        H.ctx.shadowColor = '#00e5ff'; H.ctx.shadowBlur = 10 * glow;
        H.line([[0.06, 0.56], [4.16, 0.54]], `rgba(60,235,255,${glow})`, H.lw * 1.25);
        H.line([[0.08, 0.74], [1.34, 1.06]], `rgba(90,220,255,${glow})`, H.lw * 0.95);
        // электрические дуги при разгоне!
        if ((o.blur || 0) > 0.05 || (o.lights || 0) > 0.3) {
          H.ctx.strokeStyle = '#9ff5ff'; H.ctx.lineWidth = H.lw * 0.9;
          const seed = Math.floor(now * 18);
          H.ctx.beginPath();
          let ax = 0.5 * H.s, ay = -0.62 * H.s;
          H.ctx.moveTo(ax, ay);
          for (let k = 1; k <= 6; k++) {
            ax += 0.55 * H.s;
            ay = -(0.52 + Math.sin(seed * 2.7 + k * 4.1) * 0.24) * H.s;
            H.ctx.lineTo(ax, ay);
          }
          H.ctx.stroke();
        }
        H.ctx.restore();
        // передние сдвоенные фары и задние фонари
        H.rect(4.14, 0.48, 4.26, 0.60, '#fff7cc');
        H.rect(0.00, 0.50, 0.08, 0.66, '#e52b2b');
        H.rect(0.00, 0.58, 0.08, 0.62, '#ffa726', false);
      },
    },

    // --- 💎 КРИСТАЛЬНЫЕ ЭКСКЛЮЗИВЫ (500 / 1000 / 2000 💎) ---
    pyramid: {
      length: 4.10, wheelR: 0.28, wheels: [0.95, 3.15], rim: 'bbs_gold', color: '#ddb464', exhaustY: 0.34,
      headlight: [3.90, 0.52], taillight: [0.20, 0.52], roof: [2.05, 2.24], spoilerPt: [0.46, 0.62], roofRackAng: -45.0, roofRackPt: [2.94, 1.33],
      body: [[0.10, 0.26], [2.05, 2.22], [4.00, 0.26]],
      windows: [],
      extras(H, c, o, now) {
        const dark = shade(c, -0.34);
        // 3D затенённая грань справа
        H.poly([[2.05, 2.22], [2.42, 0.26], [4.00, 0.26]], 'rgba(92,58,16,0.28)', false);
        // горизонтальные ряды каменных блоков
        for (let row = 1; row <= 7; row++) {
          const y = 0.26 + row * 0.24;
          const k = (y - 0.26) / (2.22 - 0.26);
          const xL = 0.10 + k * 1.95, xR = 4.00 - k * 1.95;
          H.line([[xL, y], [xR, y]], dark, H.lw * 0.7);
          const step = 0.44;
          for (let bx = xL + (row % 2 ? 0.22 : 0.42); bx < xR - 0.12; bx += step) {
            H.line([[bx, y - 0.24], [bx, y]], dark, H.lw * 0.55);
          }
        }
        // золотая вершина (пирамидион) со свечением
        const pulse = 0.7 + 0.3 * Math.sin(now * 4.2);
        H.ctx.save();
        H.ctx.shadowColor = '#ffd54a'; H.ctx.shadowBlur = 14 * pulse;
        H.poly([[1.62, 1.78], [2.05, 2.22], [2.48, 1.78]], '#ffd54a');
        H.ctx.restore();
        // всевидящее око Ра в центре пирамиды!
        H.ctx.save();
        H.ctx.shadowColor = '#ffe46b'; H.ctx.shadowBlur = 12 * pulse;
        H.poly([[1.62, 1.32], [2.05, 1.54], [2.48, 1.32], [2.05, 1.12]], '#fff7d6');
        H.circle(2.05, 1.33, 0.13, '#00c8ff');
        H.circle(2.05, 1.33, 0.06, '#0d1018', false);
        H.circle(2.09, 1.37, 0.025, '#ffffff', false);
        H.ctx.restore();
        // вход в гробницу фараона + золотые колонны
        H.rect(1.76, 0.26, 2.34, 0.74, '#24180c');
        H.rect(1.68, 0.72, 2.42, 0.82, '#e5b832');
        H.rect(1.70, 0.26, 1.80, 0.72, '#c89222');
        H.rect(2.30, 0.26, 2.40, 0.72, '#c89222');
        // факелы на углах (фара и габарит)
        H.circle(3.86, 0.52, 0.085, '#ffdf6b');
        H.circle(0.24, 0.52, 0.075, '#ff4d2e');
      },
    },

    unicorn: {
      length: 4.15, wheelR: 0.3, wheels: [], rim: 'gold_spin', color: '#f4f7ff', exhaustY: 0.94,
      headlight: [3.84, 1.54], taillight: [0.50, 1.06], roof: [2.52, 1.33], spoilerPt: [1.10, 1.24], roofRackPt: [1.88, 1.34],
      body: [
        [0.92, 0.74], [0.86, 1.08], [1.12, 1.30], [2.44, 1.30],
        [2.92, 1.36], [3.08, 1.04], [2.86, 0.72], [1.62, 0.70],
      ],
      windows: [],
      pre(H, c, o, now) {
        const ph = (o.rot || 0) * 1.45;
        const moving = Math.abs(o.rot || 0) > 0.01 ? 1 : 0;
        const bounce = moving ? Math.abs(Math.sin(ph)) * 0.07 : Math.sin(now * 2.5) * 0.015;
        // дальние белые ноги в галопе с золотыми копытами
        const a1 = moving ? Math.sin(ph) * 0.44 : 0.08;
        const a2 = moving ? Math.sin(ph + 2.5) * 0.44 : -0.08;
        const leg = (hx, hy, ang) => {
          const kx = hx + Math.sin(ang) * 0.36, ky = hy - Math.cos(ang) * 0.36;
          const fx = kx + Math.sin(ang - 0.24) * 0.36, fy = Math.max(0.03, ky - Math.cos(ang - 0.24) * 0.36);
          H.line([[hx, hy], [kx, ky], [fx, fy]], '#cfd8eb', H.lw * 2.3);
          H.circle(fx, fy, 0.055, '#e5b832');
        };
        leg(1.22, 0.76 + bounce, a1);
        leg(2.68, 0.78 + bounce, a2);
        // пышный анимированный радужный хвост!
        const rCols = ['#ff3b5c', '#ff9900', '#ffe14d', '#2ee07a', '#00d8ff', '#a855f7'];
        rCols.forEach((col, i) => {
          const wv = Math.sin(now * 7 + i * 0.65) * 0.09;
          const y0 = 1.18 - i * 0.045 + bounce;
          H.line([
            [0.92, y0],
            [0.48, y0 - 0.06 + wv],
            [0.10, y0 - 0.18 - wv * 0.8],
          ], col, H.lw * 1.6);
        });
      },
      extras(H, c, o, now) {
        const ph = (o.rot || 0) * 1.45;
        const moving = Math.abs(o.rot || 0) > 0.01 ? 1 : 0;
        const bounce = moving ? Math.abs(Math.sin(ph)) * 0.07 : Math.sin(now * 2.5) * 0.015;
        // ближние ноги единорога с золотыми копытами
        const a3 = moving ? Math.sin(ph + Math.PI) * 0.46 : -0.06;
        const a4 = moving ? Math.sin(ph + Math.PI + 2.5) * 0.46 : 0.06;
        const leg = (hx, hy, ang) => {
          const kx = hx + Math.sin(ang) * 0.36, ky = hy - Math.cos(ang) * 0.36;
          const fx = kx + Math.sin(ang - 0.22) * 0.36, fy = Math.max(0.03, ky - Math.cos(ang - 0.22) * 0.36);
          H.line([[hx, hy], [kx, ky], [fx, fy]], c, H.lw * 2.5);
          H.circle(fx, fy, 0.06, '#ffd54a');
        };
        leg(1.14, 0.76 + bounce, a3);
        leg(2.76, 0.78 + bounce, a4);
        // королевское фиолетово-золотое седло с кристаллом
        H.poly([[1.54, 1.30], [2.32, 1.30], [2.24, 1.00], [1.62, 1.00]], '#7c3aed');
        H.line([[1.56, 1.02], [2.26, 1.02]], '#ffd54a', H.lw * 1.2);
        H.circle(1.93, 1.15, 0.075, '#00f0ff');
        // изящная шея и радужная грива
        const rCols = ['#ff3b5c', '#ff9900', '#ffe14d', '#2ee07a', '#00d8ff', '#a855f7'];
        rCols.forEach((col, i) => {
          const wv = Math.sin(now * 8 + i * 0.7) * 0.06;
          const nx = 2.74 + i * 0.075, ny = 1.30 + i * 0.085;
          H.line([[nx, ny], [nx - 0.32, ny + 0.04 + wv]], col, H.lw * 1.5);
        });
        H.poly([[2.62, 1.18], [2.98, 1.10], [3.46, 1.66], [3.16, 1.76]], c);
        // голова единорога + ухо + выразительный глаз
        H.poly([
          [3.16, 1.76], [3.52, 1.78], [3.86, 1.56],
          [3.78, 1.40], [3.46, 1.44], [3.20, 1.56],
        ], c);
        H.poly([[3.18, 1.76], [3.14, 1.98], [3.34, 1.80]], '#ffd6f0'); // ухо
        H.circle(3.52, 1.64, 0.055, '#3b1578');
        H.circle(3.54, 1.66, 0.02, '#ffffff', false);
        // сияющий спиральный золотой рог!
        H.ctx.save();
        H.ctx.shadowColor = '#ffd54a'; H.ctx.shadowBlur = 14;
        H.poly([[3.50, 1.74], [4.14, 2.08], [3.62, 1.66]], '#ffe066');
        H.line([[3.66, 1.76], [3.70, 1.86]], '#ff5ec4', H.lw * 0.8);
        H.line([[3.82, 1.86], [3.86, 1.95]], '#00f0ff', H.lw * 0.8);
        // мерцающие звёздочки магии вокруг рога
        for (let k = 0; k < 5; k++) {
          const ang = now * 3.2 + k * TAU / 5;
          const sx = 3.92 + Math.cos(ang) * 0.28, sy = 1.96 + Math.sin(ang) * 0.20;
          const sc = 0.022 + 0.015 * Math.sin(now * 9 + k);
          H.circle(sx, sy, sc, k % 2 ? '#fff4a3' : '#7cf0ff', false);
        }
        H.ctx.restore();
      },
    },

    pazik: {
      length: 6.40, wheelR: 0.5, wheels: [1.86, 5.27], rim: 'truck', color: '#f2f4f8', exhaustY: 0.44,
      sprite: 'img/cars/pazik.webp',
      mask: 'img/masks/pazik.png?v=1',
      spriteBox: { x: -0.06, y: 0.30, w: 6.52 },
      spriteHue: [185, 236],
      headlight: [6.39, 0.83], taillight: [0.02, 0.90], roof: [4.15, 2.73], spoilerPt: [0.52, 2.69], roofRackPt: [5.27, 2.69],
      body: [
        [0.08, 0.42], [0.04, 0.62], [0.04, 2.52], [0.28, 2.72],
        [5.85, 2.72], [6.16, 2.56], [6.36, 1.54], [6.38, 0.62], [6.28, 0.42],
      ],
      windows: [
        [[0.22, 1.48], [0.22, 2.40], [1.14, 2.40], [1.14, 1.48]],
        [[1.26, 1.48], [1.26, 2.40], [2.24, 2.40], [2.24, 1.48]],
        [[2.36, 1.48], [2.36, 2.40], [3.34, 2.40], [3.34, 1.48]],
        [[3.46, 1.48], [3.46, 2.40], [4.44, 2.40], [4.44, 1.48]],
        [[4.62, 1.04], [4.62, 2.38], [5.30, 2.38], [5.30, 1.04]], // складная дверь ПАЗика
        [[5.46, 1.48], [5.46, 2.38], [6.08, 2.38], [6.26, 1.48]], // лобовое окно водителя
      ],
      extras(H, c, o, now) {
        // культовая оранжево-красная полоса и низ ПАЗ-3205!
        H.rect(0.05, 0.56, 6.36, 1.24, '#e64c24', false);
        H.line([[0.06, 1.26], [6.35, 1.26]], '#ffd54a', H.lw * 1.1);
        H.line([[0.06, 1.42], [6.34, 1.42]], '#1e222c', H.lw * 0.9);
        // форточки на всех окнах ПАЗика
        [0.22, 1.26, 2.36, 3.46].forEach((wx) => {
          H.line([[wx, 2.12], [wx + 0.96, 2.12]], '#1e2430', H.lw * 0.8);
        });
        // разделение складной двери и хромированный поручень
        H.line([[4.96, 0.56], [4.96, 2.38]], '#14141c', H.lw * 1.0);
        H.rect(4.56, 0.52, 5.36, 2.42, null);
        // табличка маршрута «777» над лобовым!
        H.rect(5.48, 2.44, 6.14, 2.66, '#141824');
        H.text('777', 5.81, 2.55, 0.19, '#ffd54a');
        // верхние габаритные оранжевые огоньки на крыше
        [0.32, 3.10, 5.95].forEach((mx) => H.circle(mx, 2.74, 0.045, '#ffae19'));
        // массивные бамперы + светящийся интеркулер спереди (1750 л.с.!)
        H.rect(-0.04, 0.42, 0.34, 0.62, '#22252e');
        H.rect(6.02, 0.42, 6.44, 0.62, '#22252e');
        const icGlow = 0.65 + 0.35 * Math.sin(now * 6);
        H.rect(6.24, 0.64, 6.38, 0.96, '#1c2432');
        H.line([[6.27, 0.72], [6.36, 0.72]], `rgba(0,229,255,${icGlow})`, H.lw * 0.9);
        H.line([[6.27, 0.82], [6.36, 0.82]], `rgba(0,229,255,${icGlow})`, H.lw * 0.9);
        // круглые фары ПАЗика + зеркало
        H.circle(6.34, 0.90, 0.10, '#fff4c2');
        H.rect(6.26, 1.04, 6.38, 1.13, '#ffa726', false);
        H.line([[6.16, 2.15], [6.46, 2.24], [6.46, 1.88]], '#222', H.lw * 1.0);
        H.rect(6.40, 1.86, 6.52, 2.14, '#2a2e38');
        // задние фонари и ДВОЙНОЙ ХРОМ-ВЫХЛОП ТУРБО-ПАЗика!
        H.rect(0.02, 0.76, 0.10, 1.06, '#e52b2b');
        H.rect(-0.28, 0.36, 0.12, 0.46, '#cfd6e2');
        H.rect(-0.24, 0.48, 0.12, 0.56, '#9aa4b4');
      },
    },
    buhanka: {
      length: 4.36, wheelR: 0.415, wheels: [1.04, 3.42], rim: 'steel', color: '#586e4a', exhaustY: 0.42,
      sprite: 'img/cars/buhanka.webp',
      spriteBox: { x: -0.05, y: 0.25, w: 4.46 },
      spriteHue: [185, 236],
      headlight: [4.33, 0.99], taillight: [0.04, 0.89], roof: [2.22, 2.05], spoilerPt: [0.52, 2.06], roofRackScale: 0.90, roofRackPt: [3.27, 2.04],
      body: [
        [0.06, 0.48], [0.0, 0.62], [0.02, 1.88], [0.22, 2.04], [3.94, 2.06],
        [4.24, 1.86], [4.34, 1.32], [4.36, 0.62], [4.26, 0.48],
      ],
      windows: [
        [[0.22, 1.30], [0.24, 1.84], [1.14, 1.86], [1.14, 1.30]],
        [[1.28, 1.30], [1.28, 1.86], [2.24, 1.86], [2.24, 1.30]],
        [[2.38, 1.30], [2.38, 1.86], [3.16, 1.86], [3.16, 1.30]],
        [[3.34, 1.30], [3.34, 1.86], [4.02, 1.84], [4.16, 1.30]],
      ],
      extras(H, c) {
        const dark = shade(c, -0.42);
        // фирменная горизонтальная выштамповка Буханки
        H.line([[0.06, 1.14], [4.30, 1.14]], dark, H.lw * 0.9);
        H.line([[0.06, 0.84], [4.30, 0.84]], dark, H.lw * 0.6);
        // двери кабины и салона + ручки
        [1.20, 2.30, 3.24, 4.18].forEach((dx) => H.line([[dx, 0.50], [dx, 1.28]], dark, H.lw * 0.65));
        H.rect(3.38, 1.06, 3.54, 1.11, CHROME, false);
        H.rect(2.38, 1.06, 2.54, 1.11, CHROME, false);
        // экспедиционный багажник на крыше + запаска/лестница сзади
        H.line([[0.36, 2.18], [3.62, 2.18]], '#23262e', H.lw * 1.5);
        [0.48, 1.32, 2.25, 3.45].forEach((rx) => H.line([[rx, 2.04], [rx, 2.18]], '#23262e', H.lw * 0.9));
        H.rect(-0.10, 0.72, 0.02, 1.92, '#2b2e36');
        // стальные бамперы, круглая фара, поворотник, фонарь
        H.rect(-0.08, 0.44, 0.24, 0.60, '#22242a');
        H.rect(4.12, 0.44, 4.42, 0.60, '#22242a');
        H.circle(4.32, 0.92, 0.095, '#fff4c2');
        H.rect(4.24, 1.06, 4.35, 1.14, '#ffa726', false);
        H.rect(0.0, 0.80, 0.08, 1.04, '#e0262b');
        H.line([[4.10, 1.72], [4.36, 1.76], [4.36, 1.48]], '#222', H.lw * 0.9);
        H.rect(4.30, 1.46, 4.40, 1.70, '#2b2f38');
        H.text('УАЗ 4×4', 1.75, 0.98, 0.14, '#f0f0e0');
      },
    },
    shishiga: {
      length: 5.82, wheelR: 0.58, wheels: [1.32, 4.76], rim: 'truck', color: '#465a36', exhaustY: 0.84,
      sprite: 'img/cars/shishiga.webp',
      mask: 'img/masks/shishiga.png?v=1',
      spriteBox: { x: -0.08, y: 0.48, w: 5.98 },
      spriteHue: [185, 236],
      headlight: [5.73, 1.12], taillight: [0.27, 1.17], roof: [3.78, 1.70], spoilerPt: [0.22, 2.66], noSpoiler: true, roofRackScale: 0.90, roofRackPt: [4.67, 2.60],
      body: [
        // армейская кабина ГАЗ-66 бескапотная + стальная рама
        [0.08, 0.82], [0.08, 1.24], [3.64, 1.24], [3.68, 2.42], [4.00, 2.52],
        [5.34, 2.50], [5.66, 2.28], [5.78, 1.56], [5.80, 0.88], [5.68, 0.78], [0.20, 0.78],
      ],
      windows: [
        [[4.04, 1.74], [4.04, 2.32], [5.20, 2.32], [5.38, 1.74]],
        [[5.46, 1.74], [5.30, 2.32], [5.58, 2.24], [5.72, 1.74]],
      ],
      extras(H, c) {
        const dark = shade(c, -0.45);
        // брезентовый тент + деревянные борта кузова ГАЗ-66
        H.poly([[0.06, 1.24], [0.06, 2.56], [0.34, 2.74], [3.34, 2.74], [3.54, 2.56], [3.54, 1.24]], '#5d6b47');
        H.rect(0.06, 1.22, 3.54, 1.78, shade(c, -0.15));
        [0.72, 1.44, 2.16, 2.88].forEach((bx) => H.line([[bx, 1.22], [bx, 1.78]], dark, H.lw * 0.85));
        [1.40, 1.58].forEach((by) => H.line([[0.08, by], [3.52, by]], dark, H.lw * 0.55));
        // складки брезента
        [0.65, 1.45, 2.25, 3.05].forEach((tx) => H.line([[tx, 1.80], [tx, 2.72]], 'rgba(20,24,14,0.38)', H.lw * 0.8));
        // запасное колесо за кабиной!
        H.circle(3.60, 1.46, 0.34, '#1b1d22');
        H.circle(3.60, 1.46, 0.16, '#4a5440');
        // бензобак + подножка + дверь кабины
        H.rect(2.40, 0.74, 3.24, 1.08, '#282d26');
        H.line([[4.00, 0.90], [4.00, 2.36]], dark, H.lw * 0.75);
        H.line([[5.34, 0.90], [5.34, 1.72]], dark, H.lw * 0.75);
        H.rect(4.12, 1.44, 4.30, 1.50, CHROME, false);
        // бампер с лебёдкой, фара, решётка
        H.rect(5.58, 0.76, 5.92, 1.02, '#1f2320');
        H.circle(5.74, 1.18, 0.10, '#fff4c2');
        H.rect(5.68, 1.32, 5.79, 1.40, '#ffa726', false);
        H.rect(0.02, 1.04, 0.10, 1.24, '#e0262b');
        H.text('ГАЗ-66', 1.80, 1.50, 0.22, '#e8ebd5');
      },
    },
    karakat: {
      length: 3.74, wheelR: 0.519, wheels: [0.79, 3.16], rim: 'black_steel', color: '#d96b1f', exhaustY: 0.63,
      sprite: 'img/cars/karakat.webp',
      spriteBox: { x: -0.06, y: 0.47, w: 3.86 },
      spriteHue: [185, 236],
      headlight: [3.65, 1.21], taillight: [0.03, 1.14], roof: [2.10, 2.11], spoilerPt: [0.63, 1.68], noSpoiler: true, roofRackScale: 0.75, roofRackAng: -12.0, roofRackPt: [3.34, 1.45],
      body: [
        // самодельная переломная рама + короткий капот + задний кузов-лавка
        [0.18, 1.02], [0.18, 1.56], [1.46, 1.56], [1.56, 1.16], [2.42, 1.16],
        [2.56, 1.52], [3.54, 1.48], [3.62, 1.16], [3.48, 0.96], [0.32, 0.96],
      ],
      windows: [
        [[2.26, 1.54], [2.46, 2.00], [2.62, 2.00], [2.46, 1.54]],
      ],
      extras(H, c) {
        const dark = shade(c, -0.45);
        // трубчатый каркас безопасности (дуги над кабиной)
        H.line([[1.36, 1.54], [1.48, 2.08], [2.56, 2.08], [2.66, 1.50]], '#23262f', H.lw * 1.9);
        H.line([[1.48, 2.08], [1.98, 1.54]], '#23262f', H.lw * 1.3);
        // сиденье водителя и руль
        H.rect(1.66, 1.18, 1.84, 1.72, '#1f232b');
        H.line([[2.24, 1.24], [2.04, 1.66]], '#333', H.lw * 1.3);
        // узел перелома рамы + мощные мосты
        H.rect(1.50, 0.82, 2.18, 1.02, '#2a2e38');
        H.circle(1.86, 0.92, 0.12, '#64748b');
        // красная канистра и деревянный кузов сзади
        H.rect(0.28, 1.56, 1.36, 1.72, '#7c4d25');
        H.rect(0.36, 1.72, 0.64, 2.04, '#dc2626');
        H.rect(0.46, 2.04, 0.54, 2.12, '#ffd54a');
        // крылья над огромными шинами низкого давления + фара + лебёдка
        H.line([[0.22, 1.54], [1.42, 1.54]], dark, H.lw * 1.6);
        H.line([[2.36, 1.56], [3.56, 1.52]], dark, H.lw * 1.6);
        H.circle(3.56, 1.34, 0.11, '#fff4c2');
        H.rect(3.54, 1.02, 3.74, 1.18, '#23262f');
        H.rect(0.10, 1.22, 0.18, 1.42, '#e0262b');
        H.text('КАРАКАТ', 3.02, 1.28, 0.14, '#fff7ed');
      },
    },
    ural: {
      length: 7.36, wheelR: 0.58, wheels: [1.08, 2.48, 5.82], rim: 'truck', color: '#3f5034', exhaustY: 0.72,
      headlight: [7.24, 1.36], taillight: [0.08, 1.28], roof: [4.75, 2.74], spoilerPt: [0.49, 2.96], roofRackAng: -5.0, roofRackPt: [6.43, 2.07],
      body: [
        // легендарный капотный Урал-4320 6×6
        [0.08, 0.96], [0.08, 1.38], [3.98, 1.38], [4.02, 2.66], [4.26, 2.74],
        [5.38, 2.72], [5.62, 2.12], [7.18, 2.00], [7.30, 1.78], [7.32, 0.98], [7.16, 0.92], [0.22, 0.92],
      ],
      windows: [
        [[4.18, 1.94], [4.22, 2.54], [5.24, 2.54], [5.46, 1.94]],
      ],
      extras(H, c) {
        const dark = shade(c, -0.45);
        // огромный кузов с армейским тентом и деревянными бортами
        H.poly([[0.06, 1.38], [0.06, 2.76], [0.36, 2.94], [3.74, 2.94], [3.94, 2.76], [3.94, 1.38]], '#525f40');
        H.rect(0.06, 1.36, 3.94, 1.96, shade(c, -0.14));
        [0.82, 1.60, 2.38, 3.16].forEach((bx) => H.line([[bx, 1.36], [bx, 1.96]], dark, H.lw * 0.9));
        [1.56, 1.76].forEach((by) => H.line([[0.08, by], [3.92, by]], dark, H.lw * 0.55));
        [0.75, 1.65, 2.55, 3.45].forEach((tx) => H.line([[tx, 1.98], [tx, 2.92]], 'rgba(18,22,12,0.38)', H.lw * 0.85));
        // запасное колесо и топливный бак под кузовом
        H.rect(3.04, 0.86, 3.92, 1.24, '#242922');
        // жабры капота Урала + выхлопная труба за кабиной
        for (let k = 0; k < 5; k++) {
          const lx = 5.88 + k * 0.22;
          H.line([[lx, 1.54], [lx, 1.88]], dark, H.lw * 0.75);
        }
        H.rect(3.96, 1.40, 4.08, 2.86, '#2a2e36'); // вертикальный выхлоп / шноркель!
        // дверь кабины + ручка + зеркало
        H.line([[4.22, 1.06], [4.22, 2.58]], dark, H.lw * 0.8);
        H.line([[5.42, 1.06], [5.42, 1.94]], dark, H.lw * 0.8);
        H.rect(4.36, 1.68, 4.56, 1.74, CHROME, false);
        H.line([[5.36, 2.40], [5.66, 2.44], [5.66, 2.08]], '#222', H.lw * 0.9);
        H.rect(5.58, 2.06, 5.70, 2.36, '#2a2e36');
        // массивный стальной бампер с буксировочными крюками и круглыми фарами
        H.rect(7.10, 0.88, 7.46, 1.18, '#1d201e');
        H.circle(7.24, 1.36, 0.11, '#fff4c2');
        H.rect(7.18, 1.52, 7.30, 1.62, '#ffa726', false);
        H.rect(0.02, 1.14, 0.10, 1.36, '#e0262b');
        H.text('УРАЛ 6×6', 2.00, 1.66, 0.24, '#e8ebd5');
      },
    },

    freightliner: {
      length: 7.80, wheelR: 0.56, wheels: [1.05, 2.42, 6.45], rim: 'truck', color: '#f3f6fb', exhaustY: 3.55,
      headlight: [7.68, 1.18], taillight: [0.06, 0.96], roof: [3.60, 3.38], spoilerPt: [2.25, 3.34],
      body: [
        [0.08, 0.92], [0.08, 1.24], [2.15, 1.24], [2.18, 3.28], [2.42, 3.36],
        [4.05, 3.36], [4.95, 2.75], [5.15, 2.15], [7.52, 2.02], [7.72, 1.85],
        [7.74, 1.00], [7.56, 0.92],
      ],
      windows: [
        [[4.12, 2.06], [4.16, 2.66], [4.88, 2.66], [5.08, 2.10]],
        [[2.56, 2.26], [2.56, 2.64], [3.34, 2.64], [3.34, 2.26]],
      ],
      pre(H) {
        H.rect(0.04, 0.72, 7.60, 1.02, '#1d212b');                                           // длинная рама 6x4
        H.poly([[1.08, 1.00], [1.30, 1.18], [1.98, 1.18], [2.18, 1.00]], '#3b414e');          // седло
        H.rect(0.40, 0.98, 2.98, 1.16, '#232732');                                            // крылья задних осей
        H.rect(2.42, 0.58, 4.02, 1.08, '#c8d0dc');                                            // алюм. топливный бак
        [2.75, 3.65].forEach((bx) => H.line([[bx, 0.58], [bx, 1.08]], '#6e7685', H.lw * 0.9));
        H.rect(-0.02, 0.78, 0.14, 0.98, '#d62828');
      },
      extras(H, c) {
        const dark = shade(c, -0.38);
        // фирменная красно-синяя полоса американского трака
        H.rect(2.18, 1.56, 7.66, 1.66, '#d62828', false);
        H.rect(2.18, 1.48, 7.66, 1.56, '#1b4d9e', false);
        // два вертикальных хромированных глушителя за кабиной!
        H.rect(3.72, 1.18, 3.88, 3.58, CHROME);
        H.rect(3.70, 1.75, 3.90, 2.65, '#8e98a8');
        H.poly([[3.72, 3.58], [3.88, 3.58], [3.78, 3.74], [3.62, 3.70]], CHROME);
        // двери, ручки, подножка и козырёк
        H.line([[4.02, 1.10], [4.02, 2.70]], dark, H.lw * 0.75);
        H.line([[5.02, 1.10], [5.02, 2.08]], dark, H.lw * 0.75);
        H.rect(4.18, 1.68, 4.38, 1.75, CHROME, false);
        H.rect(3.98, 0.78, 5.04, 0.96, CHROME);                                              // хромированная ступенька
        H.poly([[4.82, 2.76], [5.22, 2.72], [5.24, 2.86], [4.76, 2.90]], CHROME);            // солнцезащитный козырёк
        // воздушные гудки и габаритные огни на крыше
        H.rect(3.95, 3.36, 4.40, 3.48, CHROME);
        [2.52, 3.30, 4.02, 4.74].forEach((lx) => H.circle(lx, 3.36, 0.045, '#ff9800'));
        // West-Coast зеркало
        H.line([[4.92, 2.52], [5.26, 2.52], [5.26, 2.02], [4.98, 2.02]], '#222', H.lw * 0.85);
        H.rect(5.18, 2.05, 5.30, 2.50, CHROME);
        // хромированная решётка радиатора, фары и огромный Texas-бампер
        H.rect(7.52, 1.04, 7.78, 1.96, CHROME);
        for (let gy = 1.16; gy <= 1.84; gy += 0.16) {
          H.line([[7.56, gy], [7.76, gy]], '#555e6d', H.lw * 0.7);
        }
        H.rect(7.38, 0.64, 7.88, 1.04, CHROME);                                              // огромный бампер
        H.circle(7.68, 1.18, 0.10, '#fff4c2');                                               // двойная фара
        H.rect(7.54, 1.28, 7.72, 1.38, '#ffa726', false);
        H.rect(0.02, 0.86, 0.12, 1.04, '#e0242b');
        H.text('FREIGHTLINER', 6.32, 1.80, 0.17, '#1b4d9e');
      },
    },

    stels_pilot: {
      length: 1.72, wheelR: 0.295, wheels: [0.38, 1.64], rim: 'bike', color: '#e11d48', exhaustY: 0.25,
      sprite: 'img/cars/stels_pilot.webp',
      spriteBox: { x: 0.03, y: 0.18, w: 1.66 },
      spriteHue: [185, 236],
      spriteOverWheels: true,
      headlight: [1.53, 0.91], taillight: [0.15, 0.68], roof: [0.22, 0.71], spoilerPt: [-0.05, 2.41], noSpoiler: true, roofRackScale: 0.50, roofScale: 0.55, roofRackPt: [1.59, 0.70],
      noBody: true,
      body: [
        [0.10, 0.30], [0.10, 1.16], [1.62, 1.16], [1.62, 0.30],
      ],
      windows: [],
      extras(H, c, o, now) {
        const dark = shade(c, -0.45);
        const pedalRot = (o.rot || 0) * 1.45;
        // крылья над колёсами (серебристые городские)
        H.ctx.save();
        H.ctx.strokeStyle = '#cbd5e1'; H.ctx.lineWidth = H.lw * 1.6;
        H.ctx.beginPath(); H.ctx.arc(0.34 * H.s, -0.30 * H.s, 0.35 * H.s, Math.PI * 0.92, Math.PI * 1.78); H.ctx.stroke();
        H.ctx.beginPath(); H.ctx.arc(1.38 * H.s, -0.30 * H.s, 0.35 * H.s, Math.PI * 1.08, Math.PI * 1.85); H.ctx.stroke();
        H.ctx.restore();
        // задний багажник с пружинкой
        H.line([[0.12, 0.68], [0.62, 0.68]], '#334155', H.lw * 1.6);
        H.line([[0.18, 0.68], [0.34, 0.30]], '#334155', H.lw * 1.2);
        H.line([[0.48, 0.68], [0.62, 0.60]], '#334155', H.lw * 1.1);
        H.rect(0.06, 0.60, 0.14, 0.70, '#ef4444');                                           // задний катафот/фонарь
        // классическая низкая складная рама Stels Pilot!
        H.line([[0.34, 0.30], [0.76, 0.32]], c, H.lw * 2.1);                                 // нижнее перо
        H.line([[0.34, 0.30], [0.68, 0.66]], c, H.lw * 1.7);                                 // верхнее перо
        H.line([[0.76, 0.32], [0.64, 0.86]], c, H.lw * 2.3);                                 // подседельная труба
        // изогнутая главная складная труба + замок-шарнир посередине
        H.line([[0.76, 0.32], [0.98, 0.44], [1.20, 0.78]], c, H.lw * 3.0);
        H.rect(0.93, 0.39, 1.03, 0.50, '#94a3b8');                                           // механизм складывания
        H.line([[1.16, 0.90], [1.24, 0.66], [1.38, 0.30]], CHROME, H.lw * 2.1);              // рулевая колонка + вилка
        // высокий городской руль, грипсы, звонок и передняя корзинка!
        H.line([[1.16, 0.88], [1.14, 1.10], [1.04, 1.14]], CHROME, H.lw * 1.9);
        H.line([[1.02, 1.14], [1.12, 1.14]], '#18181b', H.lw * 2.5);                         // чёрная ручка руля
        const bellGleam = 0.65 + 0.35 * Math.sin(now * 5);
        H.circle(1.13, 1.16, 0.035, `rgba(255,215,80,${bellGleam})`);                        // звонок
        // передняя металлическая корзинка и фара-динамо
        H.poly([[1.24, 0.76], [1.54, 0.76], [1.58, 0.98], [1.22, 0.98]], '#475569');
        H.rect(1.26, 0.80, 1.52, 0.95, 'rgba(203,213,225,0.28)', false);
        H.circle(1.34, 0.66, 0.055, '#fff4c2');
        // подседельный штырь и комфортное седло с пружинами
        H.line([[0.64, 0.82], [0.60, 0.96]], CHROME, H.lw * 1.5);
        H.poly([[0.46, 0.96], [0.74, 0.95], [0.76, 1.02], [0.48, 1.03]], '#18181b');
        // цепь, звёздочка и вращающиеся педали!
        H.line([[0.34, 0.35], [0.76, 0.40]], '#334155', H.lw * 0.9);
        H.line([[0.34, 0.25], [0.76, 0.24]], '#334155', H.lw * 0.9);
        H.circle(0.76, 0.32, 0.085, '#94a3b8');
        const px = 0.76 + Math.cos(pedalRot) * 0.14;
        const py = 0.32 + Math.sin(pedalRot) * 0.14;
        H.line([[0.76, 0.32], [px, py]], CHROME, H.lw * 1.4);
        H.rect(px - 0.045, py - 0.02, px + 0.045, py + 0.02, '#18181b');
        // надпись ЛАЙБА на раме
        H.text('ЛАЙБА', 1.02, 0.60, 0.10, '#ffffff');
      },
    },
  };

  function spec(code) { return SPECS[code] || SPECS.vaz2101; }

  const RIM_SPRITES = {
    stock:       'img/rims/stock.webp?v=2',
    steel:       'img/rims/stock.webp?v=2',
    truck:       'img/rims/stock.webp?v=2',
    black_steel: 'img/rims/black_steel.webp?v=2',
    arbuz:       'img/rims/arbuz.webp?v=2',
    vossen:      'img/rims/vossen.webp?v=2',
    sport:       'img/rims/vossen.webp?v=2',
    bbs_gold:    'img/rims/bbs_gold.webp?v=3',
    te37:        'img/rims/te37.webp?v=2',
    sport_red:   'img/rims/sport_red.webp?v=2',
    amg_mono:    'img/rims/amg_mono.webp?v=2',
    chrome_deep: 'img/rims/chrome_deep.webp?v=2',
    chrome:      'img/rims/chrome_deep.webp?v=2',
    white_wall:  'img/rims/white_wall.webp?v=2',
    beadlock:    'img/rims/beadlock.webp?v=2',
    neon_rim:    'img/rims/neon_rim.webp?v=2',
  };

  function rimRatioFor(style, rimSize) {
    if (rimSize != null && Number.isFinite(Number(rimSize))) {
      const clamped = Math.max(13, Math.min(22, Number(rimSize)));
      return 0.52 + ((clamped - 13) / 9) * 0.33; // R13=0.52 (жирная резина) .. R16=0.63 .. R22=0.85 (изолента)
    }
    return style === 'sport' || style === 'vossen' || style === 'sport_red' || style === 'neon_rim'
      ? 0.70 : (style === 'truck' ? 0.58 : 0.63);
  }

  function wheel(ctx, cx, cy, r, rot, style, lw, blur, rimSize = null) {
    ctx.save();
    ctx.translate(cx, cy);
    if (style === 'bike') {
      ctx.strokeStyle = '#181a20'; ctx.lineWidth = Math.max(2.2, r * 0.15);
      ctx.beginPath(); ctx.arc(0, 0, r * 0.92, 0, TAU); ctx.stroke();
      ctx.strokeStyle = '#d8dfe8'; ctx.lineWidth = Math.max(1.4, r * 0.08);
      ctx.beginPath(); ctx.arc(0, 0, r * 0.82, 0, TAU); ctx.stroke();
      ctx.rotate(rot);
      ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = Math.max(0.8, r * 0.032);
      for (let i = 0; i < 12; i++) {
        const a = i * TAU / 12;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * r * 0.82, Math.sin(a) * r * 0.82); ctx.stroke();
      }
      ctx.fillStyle = '#ff9800';
      ctx.fillRect(r * 0.42, -r * 0.06, r * 0.22, r * 0.12);
      ctx.fillStyle = '#94a3b8'; ctx.beginPath(); ctx.arc(0, 0, r * 0.14, 0, TAU); ctx.fill();
      ctx.restore();
      return;
    }

    // Слой 1: Покрышка (реалистичная боковина резины)
    const tg = ctx.createRadialGradient(-r * 0.12, -r * 0.12, r * 0.45, 0, 0, r);
    tg.addColorStop(0, '#14151a');
    tg.addColorStop(0.76, '#272932');
    tg.addColorStop(0.92, '#1c1e25');
    tg.addColorStop(1, '#101116');
    ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU);
    ctx.fillStyle = tg; ctx.fill();
    ctx.lineWidth = lw; ctx.strokeStyle = OUT; ctx.stroke();

    const rr = r * rimRatioFor(style, rimSize);

    // Белая ретро-полоса на покрышке (вайтволл)
    if (style === 'white_wall' && (r - rr) > 2.5) {
      const wwR = rr + (r - rr) * 0.42;
      const wwW = Math.max(1.8, (r - rr) * 0.36);
      ctx.beginPath(); ctx.arc(0, 0, wwR, 0, TAU);
      ctx.strokeStyle = '#eef1f6'; ctx.lineWidth = wwW; ctx.stroke();
    } else if ((r - rr) > 3) {
      // Лёгкий ободок-кантик боковины резины
      ctx.beginPath(); ctx.arc(0, 0, rr + (r - rr) * 0.48, 0, TAU);
      ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = Math.max(1, (r - rr) * 0.14); ctx.stroke();
    }

    // Слой 2: 2D-спрайт диска + неподвижный тормозной диск и суппорт за спицами!
    const rimSrc = RIM_SPRITES[style];
    const rimImg = rimSrc ? loadSprite(rimSrc) : null;
    if (rimImg && rimImg.complete && rimImg.naturalWidth > 0) {
      // Тёмный внутренний колодец колеса
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.96, 0, TAU);
      ctx.fillStyle = '#111318'; ctx.fill();

      // Неподвижный металлический тормозной диск + суппорт (НЕ вращается с колесом!)
      if (rr >= 8) {
        const rotorR = rr * 0.72;
        const rg = ctx.createRadialGradient(0, 0, rotorR * 0.3, 0, 0, rotorR);
        rg.addColorStop(0, '#505662');
        rg.addColorStop(0.55, '#8c94a3');
        rg.addColorStop(0.88, '#666e7c');
        rg.addColorStop(1, '#3b404a');
        ctx.beginPath(); ctx.arc(0, 0, rotorR, 0, TAU);
        ctx.fillStyle = rg; ctx.fill();
        ctx.strokeStyle = 'rgba(20,22,28,0.65)'; ctx.lineWidth = Math.max(0.8, rr * 0.04); ctx.stroke();

        // Тормозной суппорт (спереди-справа внутри диска — виден сквозь спицы!)
        ctx.beginPath();
        ctx.arc(0, 0, rotorR * 0.84, -0.58, 0.58);
        ctx.strokeStyle = style === 'bbs_gold' ? '#eab308' : '#dc2626';
        ctx.lineWidth = Math.max(2.2, rr * 0.24);
        ctx.lineCap = 'butt';
        ctx.stroke();
      }

      // Слой 3: Вращающийся 2D-диск (идеально отцентрирован!)
      ctx.save();
      ctx.rotate(rot);
      ctx.drawImage(rimImg, -rr, -rr, rr * 2, rr * 2);
      ctx.restore();

      // Для neon_rim: яркое неоновое свечение по внешнему ободу
      if (style === 'neon_rim') {
        ctx.beginPath(); ctx.arc(0, 0, rr * 0.95, 0, TAU);
        ctx.strokeStyle = 'rgba(0,240,255,0.34)'; ctx.lineWidth = Math.max(2.5, rr * 0.20); ctx.stroke();
        ctx.beginPath(); ctx.arc(0, 0, rr * 0.95, 0, TAU);
        ctx.strokeStyle = '#00f0ff'; ctx.lineWidth = Math.max(1.2, rr * 0.08); ctx.stroke();
      }

      // Мягкое размытие спиц на высокой скорости
      if (blur > 0.08) {
        ctx.beginPath(); ctx.arc(0, 0, rr * 0.92, 0, TAU);
        ctx.fillStyle = `rgba(170,178,192,${Math.min(0.42, blur * 0.48)})`; ctx.fill();
      }
      ctx.restore();
      return;
    }

    // Фоллбэк (деревянное колесо телеги или пока 2D-диск ещё не загрузился)
    ctx.rotate(rot);
    ctx.lineCap = 'round';
    if (style === 'sport') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#25282e'; ctx.fill();
      ctx.save(); ctx.rotate(-rot); ctx.beginPath(); ctx.arc(0, 0, rr * 0.72, -2.5, -1.6);
      ctx.strokeStyle = '#e53935'; ctx.lineWidth = rr * 0.22; ctx.stroke(); ctx.restore();       // суппорт
      ctx.strokeStyle = '#dfe4ec'; ctx.lineWidth = rr * 0.13;
      for (let i = 0; i < 5; i++) {
        const a = i * TAU / 5;
        for (const off of [-0.16, 0.16]) {
          ctx.beginPath();
          ctx.moveTo(Math.cos(a + off * 1.6) * rr * 0.24, Math.sin(a + off * 1.6) * rr * 0.24);
          ctx.lineTo(Math.cos(a + off * 0.6) * rr * 0.93, Math.sin(a + off * 0.6) * rr * 0.93);
          ctx.stroke();
        }
      }
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.strokeStyle = '#aeb4bf'; ctx.lineWidth = rr * 0.09; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.2, 0, TAU); ctx.fillStyle = '#c62828'; ctx.fill();
    } else if (style === 'truck') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#e6e6e6'; ctx.fill(); ctx.strokeStyle = OUT; ctx.lineWidth = lw * 0.7; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.7, 0, TAU); ctx.strokeStyle = '#a9a9a9'; ctx.lineWidth = rr * 0.08; ctx.stroke();
      ctx.fillStyle = '#4a4a4a';
      for (let i = 0; i < 8; i++) { const a = i * TAU / 8; ctx.beginPath(); ctx.arc(Math.cos(a) * rr * 0.5, Math.sin(a) * rr * 0.5, rr * 0.07, 0, TAU); ctx.fill(); }
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.27, 0, TAU); ctx.fillStyle = '#c0392b'; ctx.fill();
    } else if (style === 'chrome') {
      const g = ctx.createRadialGradient(-rr * 0.3, -rr * 0.3, rr * 0.1, 0, 0, rr);
      g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#9aa1ab');
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = g; ctx.fill(); ctx.strokeStyle = OUT; ctx.lineWidth = lw * 0.6; ctx.stroke();
      ctx.strokeStyle = '#7d848e'; ctx.lineWidth = rr * 0.06;
      for (let i = 0; i < 10; i++) { const a = i * TAU / 10; ctx.beginPath(); ctx.moveTo(Math.cos(a) * rr * 0.35, Math.sin(a) * rr * 0.35); ctx.lineTo(Math.cos(a) * rr * 0.85, Math.sin(a) * rr * 0.85); ctx.stroke(); }
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.3, 0, TAU); ctx.fillStyle = '#c9ced6'; ctx.fill(); ctx.stroke();
    } else if (style === 'black_steel') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#202229'; ctx.fill(); ctx.strokeStyle = '#444'; ctx.lineWidth = lw * 0.6; ctx.stroke();
      ctx.fillStyle = '#0e0f14';
      for (let i = 0; i < 6; i++) { const a = i * TAU / 6; ctx.beginPath(); ctx.arc(Math.cos(a) * rr * 0.55, Math.sin(a) * rr * 0.55, rr * 0.11, 0, TAU); ctx.fill(); }
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.22, 0, TAU); ctx.fillStyle = '#666'; ctx.fill();
    } else if (style === 'arbuz') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#181a20'; ctx.fill();
      ctx.fillStyle = '#e4e8f0';
      for (let i = 0; i < 6; i++) {
        const a = i * TAU / 6;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, rr * 0.92, a, a + 0.34); ctx.closePath(); ctx.fill();
      }
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.strokeStyle = '#d0d6e0'; ctx.lineWidth = rr * 0.12; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.24, 0, TAU); ctx.fillStyle = '#222'; ctx.fill();
    } else if (style === 'bbs_gold') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#1b1a18'; ctx.fill();
      ctx.strokeStyle = '#e5b832'; ctx.lineWidth = rr * 0.10;
      for (let i = 0; i < 8; i++) {
        const a = i * TAU / 8;
        ctx.beginPath(); ctx.moveTo(Math.cos(a) * rr * 0.2, Math.sin(a) * rr * 0.2);
        ctx.lineTo(Math.cos(a + 0.22) * rr * 0.92, Math.sin(a + 0.22) * rr * 0.92);
        ctx.moveTo(Math.cos(a) * rr * 0.2, Math.sin(a) * rr * 0.2);
        ctx.lineTo(Math.cos(a - 0.22) * rr * 0.92, Math.sin(a - 0.22) * rr * 0.92);
        ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.strokeStyle = '#eef2f6'; ctx.lineWidth = rr * 0.14; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.24, 0, TAU); ctx.fillStyle = '#c89b1e'; ctx.fill();
    } else if (style === 'sport_red') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#18181f'; ctx.fill();
      ctx.strokeStyle = '#2f323d'; ctx.lineWidth = rr * 0.16;
      for (let i = 0; i < 5; i++) { const a = i * TAU / 5; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * rr * 0.92, Math.sin(a) * rr * 0.92); ctx.stroke(); }
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.strokeStyle = '#ff2a3c'; ctx.lineWidth = rr * 0.13; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.22, 0, TAU); ctx.fillStyle = '#ff2a3c'; ctx.fill();
    } else if (style === 'vossen') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#181a22'; ctx.fill();
      ctx.strokeStyle = '#e4e9f2'; ctx.lineWidth = rr * 0.085;
      for (let i = 0; i < 10; i++) {
        const a = i * TAU / 10;
        ctx.beginPath(); ctx.moveTo(Math.cos(a) * rr * 0.22, Math.sin(a) * rr * 0.22);
        ctx.lineTo(Math.cos(a + 0.14) * rr * 0.94, Math.sin(a + 0.14) * rr * 0.94); ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.strokeStyle = '#cfd6e2'; ctx.lineWidth = rr * 0.09; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.2, 0, TAU); ctx.fillStyle = '#d0d5df'; ctx.fill();
    } else if (style === 'te37') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#1a1815'; ctx.fill();
      ctx.strokeStyle = '#b58445'; ctx.lineWidth = rr * 0.18;
      for (let i = 0; i < 6; i++) {
        const a = i * TAU / 6;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * rr * 0.88, Math.sin(a) * rr * 0.88); ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.strokeStyle = '#8c622e'; ctx.lineWidth = rr * 0.12; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.22, 0, TAU); ctx.fillStyle = '#222'; ctx.fill();
    } else if (style === 'amg_mono') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#d2d7e0'; ctx.fill();
      ctx.fillStyle = '#20222a';
      for (let i = 0; i < 5; i++) {
        const a = i * TAU / 5;
        ctx.beginPath(); ctx.arc(Math.cos(a) * rr * 0.62, Math.sin(a) * rr * 0.62, rr * 0.18, 0, TAU); ctx.fill();
      }
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = rr * 0.13; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.22, 0, TAU); ctx.fillStyle = '#aab2bf'; ctx.fill();
    } else if (style === 'white_wall') {
      // белая полоса на резине (вайтволл) + ретро-колпак
      ctx.beginPath(); ctx.arc(0, 0, r * 0.80, 0, TAU); ctx.strokeStyle = '#f4f6fa'; ctx.lineWidth = r * 0.14; ctx.stroke();
      const g = ctx.createRadialGradient(-rr * 0.25, -rr * 0.25, rr * 0.1, 0, 0, rr);
      g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#9ca4b0');
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.95, 0, TAU); ctx.fillStyle = g; ctx.fill();
      ctx.strokeStyle = OUT; ctx.lineWidth = lw * 0.6; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.45, 0, TAU); ctx.strokeStyle = '#c83030'; ctx.lineWidth = rr * 0.1; ctx.stroke();
    } else if (style === 'neon_rim') {
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#11131a'; ctx.fill();
      ctx.strokeStyle = '#232736'; ctx.lineWidth = rr * 0.14;
      for (let i = 0; i < 6; i++) { const a = i * TAU / 6; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * rr * 0.9, Math.sin(a) * rr * 0.9); ctx.stroke(); }
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.strokeStyle = 'rgba(0,240,255,0.28)'; ctx.lineWidth = rr * 0.34; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.strokeStyle = '#00f0ff'; ctx.lineWidth = rr * 0.15; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.22, 0, TAU); ctx.fillStyle = '#ff3eb5'; ctx.fill();
    } else if (style === 'chrome_deep') {
      const g = ctx.createRadialGradient(-rr * 0.25, -rr * 0.25, rr * 0.08, 0, 0, rr);
      g.addColorStop(0, '#ffffff'); g.addColorStop(0.6, '#d0d7e2'); g.addColorStop(1, '#6f7785');
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = g; ctx.fill();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.92, 0, TAU); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = rr * 0.16; ctx.stroke();
      ctx.fillStyle = '#2a2e38';
      for (let i = 0; i < 5; i++) { const a = i * TAU / 5; ctx.beginPath(); ctx.arc(Math.cos(a) * rr * 0.48, Math.sin(a) * rr * 0.48, rr * 0.12, 0, TAU); ctx.fill(); }
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.22, 0, TAU); ctx.fillStyle = '#eef2f6'; ctx.fill();
    } else if (style === 'wood') {
      // деревянное колесо телеги/колесницы с ободом и спицами
      ctx.beginPath(); ctx.arc(0, 0, r * 0.94, 0, TAU); ctx.fillStyle = '#6f3e19'; ctx.fill();
      ctx.strokeStyle = '#2d241e'; ctx.lineWidth = Math.max(2, r * 0.11); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, r * 0.72, 0, TAU); ctx.fillStyle = '#1b1410'; ctx.fill();
      ctx.strokeStyle = '#a4642c'; ctx.lineWidth = Math.max(1.8, r * 0.13);
      for (let i = 0; i < 8; i++) {
        const a = i * TAU / 8;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78); ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(0, 0, r * 0.24, 0, TAU); ctx.fillStyle = '#d4a024'; ctx.fill();
      ctx.strokeStyle = OUT; ctx.lineWidth = lw * 0.6; ctx.stroke();
    } else { // steel — штампованный диск ВАЗ с колпачком
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.fillStyle = '#b9bec7'; ctx.fill(); ctx.strokeStyle = OUT; ctx.lineWidth = lw * 0.6; ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.8, 0, TAU); ctx.strokeStyle = '#8d939c'; ctx.lineWidth = rr * 0.06; ctx.stroke();
      ctx.fillStyle = '#3a3d44';
      for (let i = 0; i < 4; i++) { const a = i * TAU / 4 + 0.78; ctx.beginPath(); ctx.arc(Math.cos(a) * rr * 0.52, Math.sin(a) * rr * 0.52, rr * 0.13, 0, TAU); ctx.fill(); }
      ctx.beginPath(); ctx.arc(0, 0, rr * 0.26, 0, TAU); ctx.fillStyle = '#eef0f3'; ctx.fill(); ctx.strokeStyle = '#777'; ctx.lineWidth = lw * 0.4; ctx.stroke();
    }
    if (blur > 0.05) { // размытие спиц на скорости
      ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU);
      ctx.fillStyle = `rgba(160,165,175,${Math.min(0.75, blur * 0.8)})`; ctx.fill();
    }
    ctx.restore();
  }

  const SUSP_OFF = { low2: -0.09, low1: -0.045, stock: 0, high1: 0.06, high2: 0.12 };
  const NEON_HEX = { pink: '#ff3eb5', cyan: '#00f0ff', red: '#ff2a2a', green: '#2ee07a', purple: '#a855f7' };
  const HEADLIGHT_RGB = {
    stock: '255,244,194', xenon: '215,244,255', yellow: '255,216,60',
    blue: '75,166,255', pink: '255,94,196', green: '56,255,122', red: '255,46,61',
  };

  // Машины, на 2D-спрайтах которых уже есть заводской спойлер
  const NO_SPOILER_CARS = new Set([
    'gtr_r35', 'mark2', 'skyline_r34', 'subaru_sti', 'supra_mk4',
    'vaz2112', 'vaz2113', 'vaz2114', 'vaz2115', 'vesta_sport',
  ]);

  // 2D-спрайты визуального тюнинга (чёрный карбон / мигалки / балки света)
  // w — базовая ширина в метрах, ax/ay — опорная точка крепления (0..1)
  const TUNING_SPRITES = {
    // Спойлеры (привязка к низу крепления на багажнике)
    spoiler_ducktail: { src: 'img/tuning/spoiler_ducktail.webp', w: 0.50, ax: 0.45, ay: 0.88 },
    spoiler_lip:      { src: 'img/tuning/spoiler_lip.webp',      w: 0.54, ax: 0.48, ay: 0.88 },
    spoiler_sport:    { src: 'img/tuning/spoiler_sport.webp',    w: 0.56, ax: 0.52, ay: 0.94 },
    spoiler_gt_mid:   { src: 'img/tuning/spoiler_gt_mid.webp',   w: 0.60, ax: 0.58, ay: 0.96 },
    spoiler_gt_tall:  { src: 'img/tuning/spoiler_gt_tall.webp',  w: 0.64, ax: 0.66, ay: 0.96 },
    // Мигалки (привязка к низу основания по центру)
    siren_dps:        { src: 'img/tuning/siren_dps.webp',        w: 0.56, ax: 0.50, ay: 0.96 },
    siren_blue_dome:  { src: 'img/tuning/siren_blue_dome.webp',  w: 0.24, ax: 0.50, ay: 0.96 },
    siren_amber_bar:  { src: 'img/tuning/siren_amber_bar.webp',  w: 0.54, ax: 0.50, ay: 0.96 },
    siren_amber_dome: { src: 'img/tuning/siren_amber_dome.webp', w: 0.24, ax: 0.50, ay: 0.96 },
    // Балки света (привязка к опорам на крыше)
    lightbar_led:     { src: 'img/tuning/lightbar_led.webp',     w: 0.26, ax: 0.50, ay: 0.95, lensX: 0.92, lensY: 0.42 },
    lightbar_rack:    { src: 'img/tuning/lightbar_rack.webp',    w: 1.18, ax: 0.50, ay: 0.95, lensX: 0.96, lensY: 0.34 },
  };
  const SPOILER_MAP = {
    ducktail: 'spoiler_ducktail',
    lip: 'spoiler_lip',
    sport: 'spoiler_sport',
    gt: 'spoiler_gt_mid',
    gt_mid: 'spoiler_gt_mid',
    gt_tall: 'spoiler_gt_tall',
  };
  const SIREN_MAP = {
    police: 'siren_dps',
    police_dome: 'siren_blue_dome',
    amber: 'siren_amber_bar',
    amber_dome: 'siren_amber_dome',
  };
  const LIGHTBAR_MAP = {
    led: 'lightbar_led',
    rack: 'lightbar_rack',
  };

  function drawTuningSprite(ctx, key, mx, my, s, deg = 0, scale = 1.0) {
    const cfg = TUNING_SPRITES[key];
    if (!cfg) return null;
    const im = loadSprite(cfg.src);
    if (!im || !im.complete || !im.naturalWidth) return null;
    const asp = im.naturalWidth / im.naturalHeight;
    let dw, dh;
    if (cfg.h) {
      dh = cfg.h * scale * s;
      dw = dh * asp;
    } else {
      dw = cfg.w * scale * s;
      dh = dw / asp;
    }
    const px = mx * s, py = -my * s;
    const rad = -(Number(deg) || 0) * Math.PI / 180;
    ctx.save();
    ctx.translate(px, py);
    if (rad) ctx.rotate(rad);
    ctx.drawImage(im, -dw * cfg.ax, -dh * cfg.ay, dw, dh);
    ctx.restore();
    return { cfg, dw, dh, px, py, rad };
  }

  function lightbarBeamOrigin(sp, lbKey) {
    const cfg = TUNING_SPRITES[lbKey];
    if (!cfg) return null;
    const pt = sp.roofRackPt || (sp.roof ? [sp.roof[0] + 0.14, sp.roof[1]] : null);
    if (!pt) return null;
    const scale = sp.roofRackScale != null ? Number(sp.roofRackScale) : 1.0;
    const angDeg = Number(sp.roofRackAng) || 0;
    const rad = -angDeg * Math.PI / 180;
    const im = loadSprite(cfg.src);
    const asp = (im && im.complete && im.naturalWidth) ? (im.naturalWidth / im.naturalHeight) : (lbKey === 'lightbar_rack' ? 2.5 : 1.1);
    const dw = cfg.w * scale;
    const dh = dw / asp;
    const lx = ((cfg.lensX || 0.94) - cfg.ax) * dw;
    const ly = (cfg.ay - (cfg.lensY || 0.38)) * dh; // вверх в метрах
    const rx = lx * Math.cos(-rad) - ly * Math.sin(-rad);
    const ry = lx * Math.sin(-rad) + ly * Math.cos(-rad);
    return { x: pt[0] + rx, y: pt[1] + ry, angDeg };
  }

  function suspOffset(code, tuning, now) {
    const sp = spec(code);
    const t = tuning || {};
    const offLift = (Number(t.off_susp) || 0) * 0.048;
    const tSec = now != null ? now : performance.now() / 1000;
    const hoverY = sp.hoverBase ? sp.hoverBase + Math.sin(tSec * 3.8) * (sp.hoverAmp || 0.06) : 0;
    const bodyBotY = sp.spriteBox ? sp.spriteBox.y : Math.min(...sp.body.map((p) => p[1]));
    const targetClear = sp.wheelR > 0.45 ? 0.08 : 0.025;
    let slamMax = Math.max(0.08, Math.min(sp.wheelR * 0.82, bodyBotY - targetClear));
    if (sp.slamCap != null) slamMax = Math.min(slamMax, sp.slamCap);
    let suspDrop = 0;
    if (t.suspension === 'low2') suspDrop = sp.spriteOverWheels ? -0.04 : -slamMax;
    else if (t.suspension === 'low1') suspDrop = sp.spriteOverWheels ? -0.02 : -slamMax * 0.48;
    else suspDrop = (SUSP_OFF[t.suspension] || 0) * (sp.wheelR > 0.5 ? 1.6 : 1.0);
    return suspDrop + offLift * (sp.wheelR > 0.5 ? 1.6 : 1.0) + hoverY;
  }

  /**
   * x — экранная X заднего бампера, groundY — экранная Y земли, s — пикселей на метр.
   * o: { rot, pitch, alpha, blur, color, shadow, tuning, lights, time }
   */
  function draw(ctx, code, x, groundY, s, o = {}) {
    const sp = spec(code);
    const t = o.tuning || {};
    const color = o.color || (t.color && t.color !== 'stock' ? t.color : sp.color);
    const now = o.time != null ? o.time : performance.now() / 1000;
    const suspY = suspOffset(code, t, now); // смещение кузова в метрах (+ вверх, - вниз)
    const lights = o.lights || 0;
    const lw = Math.max(1.1, s * 0.045);
    const H = makeH(ctx, s, lw);
    ctx.save();
    ctx.globalAlpha = o.alpha == null ? 1 : o.alpha;
    ctx.translate(x, groundY);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';

    if (o.shadow !== false) {
      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      ctx.beginPath(); ctx.ellipse(sp.length * s / 2, 0, sp.length * s * 0.56, Math.max(3, s * 0.12), 0, 0, TAU); ctx.fill();
    }

    // неон под днищем
    const neonCol = NEON_HEX[t.neon];
    if (neonCol) {
      ctx.save();
      const nx = sp.length * s / 2, nw = sp.length * s * 0.44, nh = Math.max(5, s * 0.22);
      const ng = ctx.createRadialGradient(nx, 0, nh * 0.1, nx, 0, nw);
      const a1 = lights > 0 ? 0.65 : 0.35;
      ng.addColorStop(0, neonCol);
      ng.addColorStop(0.55, neonCol + (lights > 0 ? '88' : '44'));
      ng.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha *= a1;
      ctx.fillStyle = ng;
      ctx.beginPath(); ctx.ellipse(nx, 1, nw, nh, 0, 0, TAU); ctx.fill();
      ctx.restore();
    }

    const hlRgb = HEADLIGHT_RGB[t.headlights] || HEADLIGHT_RGB.stock;

    // кузов (с тангажом вокруг задней оси + занижение/завышение)
    ctx.save();
    const px = (sp.wheels.length ? sp.wheels[0] : sp.length * 0.35) * s, py = -sp.wheelR * s;
    ctx.translate(px, py); ctx.rotate(-(o.pitch || 0)); ctx.translate(-px, -py);
    ctx.translate(0, -suspY * s);

    // свет фар (рисуется в системе координат кузова — строго привязан к фарам при БПАН/лифте/тангаже,
    // с поддержкой наклона вверх/вниз и расширения пучка + засветки дороги прямо под бампером!)
    if (lights > 0.05 && sp.headlight && !o.noBeam) {
      const hx = sp.headlight[0] * s, hy = -sp.headlight[1] * s;
      const pitchDeg = (Number(sp.beamPitch) || 0) + (Number(t.hl_pitch) || 0);
      const spreadK = Math.max(0.5, (Number(sp.beamSpread) || 1.0) * (Number(t.hl_spread) || 1.0));
      const downK = sp.beamDown != null ? Number(sp.beamDown) : 0.55;
      const beamLen = (6.4 + lights * 3.0) * s;
      const spread = (1.1 + lights * 0.4) * spreadK * s;
      const angRad = -pitchDeg * Math.PI / 180;
      const groundLocalY = (suspY + 0.14) * s;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      // 1) Основной дальний конус с поворотом по углу наклона
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate(angRad);
      const bg = ctx.createLinearGradient(0, 0, beamLen, 0);
      bg.addColorStop(0, `rgba(${hlRgb}, ${0.56 * lights})`);
      bg.addColorStop(0.45, `rgba(${hlRgb}, ${0.24 * lights})`);
      bg.addColorStop(1, `rgba(${hlRgb}, 0)`);
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.06);
      ctx.lineTo(beamLen, -spread * 0.42);
      ctx.lineTo(beamLen, spread * 0.68);
      ctx.lineTo(0, s * 0.08);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      // 2) Мягкая нижняя засветка на дорогу под бампером и вблизи (усиливается при расширении пучка!)
      const effDown = Math.max(0, downK * (0.55 + 0.55 * spreadK));
      if (effDown > 0.05) {
        const nearLen = (2.6 + spreadK * 1.65) * s;
        const dg = ctx.createRadialGradient(hx + nearLen * 0.28, groundLocalY - s * 0.12, s * 0.08, hx + nearLen * 0.35, groundLocalY - s * 0.10, nearLen * 0.78);
        dg.addColorStop(0, `rgba(${hlRgb}, ${Math.min(0.44, 0.24 * lights * effDown)})`);
        dg.addColorStop(0.55, `rgba(${hlRgb}, ${Math.min(0.20, 0.11 * lights * effDown)})`);
        dg.addColorStop(1, `rgba(${hlRgb}, 0)`);
        ctx.fillStyle = dg;
        ctx.beginPath();
        ctx.moveTo(hx - s * 0.06, hy + s * 0.04);
        ctx.lineTo(hx + nearLen, Math.min(groundLocalY, hy + spread * 0.45));
        ctx.lineTo(hx + nearLen * 0.85, groundLocalY + s * 0.06);
        ctx.lineTo(hx - s * 0.14, groundLocalY + s * 0.04);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // Дополнительный яркий LED-луч с крыши от Балки света (lightbar: led / rack)
    const lbKeyBeam = LIGHTBAR_MAP[t.lightbar];
    if (lights > 0.05 && lbKeyBeam && !o.noBeam) {
      const orig = lightbarBeamOrigin(sp, lbKeyBeam);
      if (orig) {
        const lx = orig.x * s, ly = -orig.y * s;
        const pitchDeg = orig.angDeg + (Number(t.lb_pitch) || 0) - 7;
        const spreadK = Math.max(0.55, Number(t.lb_spread) || 1.0);
        const isRack = t.lightbar === 'rack';
        const beamLen = ((isRack ? 8.8 : 6.8) + lights * 3.4) * s;
        const spread = ((isRack ? 1.50 : 1.08) + lights * 0.45) * spreadK * s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.translate(lx, ly);
        ctx.rotate(-pitchDeg * Math.PI / 180);
        const lg = ctx.createLinearGradient(0, 0, beamLen, 0);
        lg.addColorStop(0, `rgba(225,246,255, ${0.58 * lights})`);
        lg.addColorStop(0.45, `rgba(215,242,255, ${0.24 * lights})`);
        lg.addColorStop(1, 'rgba(215,242,255, 0)');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.moveTo(0, -s * 0.05);
        ctx.lineTo(beamLen, -spread * 0.36);
        ctx.lineTo(beamLen, spread * 0.72);
        ctx.lineTo(0, s * 0.07);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    const img = sp.sprite && loadSprite(sp.sprite);
    const hasSprite = Boolean(img && img.complete && img.naturalWidth);
    const deferSprite = hasSprite && Boolean(sp.spriteOverWheels);
    const tuckSprite = hasSprite && !deferSprite && suspY < -0.015;
    const apNow = t.admin_paint && t.admin_paint !== 'none' ? t.admin_paint : '';
    const rbStepNow = apNow === 'rainbow' ? Math.floor(((now || 0) * 90) % 360 / 15) * 15 : 0;
    const tintKey = `${sp.sprite}|${color}|${apNow}|${rbStepNow}|${(t.tint === 'bunker' || t.tint === 'dark') ? t.tint : ''}`;
    let cachedDrawImg = null;
    if (hasSprite) {
      if (!deferSprite) {
        const box = sp.spriteBox || { x: 0, y: 0, w: sp.length };
        const sw = box.w * s;
        const sh = sw * img.naturalHeight / img.naturalWidth;
        cachedDrawImg = getTintedSprite(img, sp, color, t.admin_paint, t.tint, now, o.overrideMaskCanvas || null);
        ctx.drawImage(cachedDrawImg, box.x * s, -(box.y * s + sh), sw, sh);
      }
    } else {
      if (sp.pre) sp.pre(H, color, o, now);
      if (!sp.noBody) {
        const top = Math.max(...sp.body.map((p) => p[1]));
        const bot = Math.min(...sp.body.map((p) => p[1]));
        const g = ctx.createLinearGradient(0, -top * s, 0, -bot * s);
        const ap = t.admin_paint || 'none';
        if (ap === 'chrome') {
          const sh = 0.5 + 0.35 * Math.sin(now * 2.4);
          g.addColorStop(0, '#ffffff'); g.addColorStop(Math.max(0.08, sh - 0.16), '#b8c4d4');
          g.addColorStop(sh, '#ffffff'); g.addColorStop(Math.min(0.92, sh + 0.18), '#535e70'); g.addColorStop(1, '#dce4f0');
        } else if (ap === 'gold') {
          const sh = 0.45 + 0.3 * Math.sin(now * 2.2);
          g.addColorStop(0, '#fff7c2'); g.addColorStop(Math.max(0.08, sh - 0.15), '#e6a800');
          g.addColorStop(sh, '#fffbe0'); g.addColorStop(Math.min(0.92, sh + 0.2), '#8c5600'); g.addColorStop(1, '#f5c430');
        } else if (ap === 'rainbow') {
          const h0 = (now * 95) % 360;
          const rg = ctx.createLinearGradient(0, -top * s, sp.length * s, -bot * s);
          rg.addColorStop(0, `hsl(${h0}, 95%, 56%)`);
          rg.addColorStop(0.33, `hsl(${(h0 + 110) % 360}, 95%, 56%)`);
          rg.addColorStop(0.66, `hsl(${(h0 + 220) % 360}, 95%, 56%)`);
          rg.addColorStop(1, `hsl(${(h0 + 320) % 360}, 95%, 56%)`);
          H.poly(sp.body, rg);
        } else if (ap === 'carbon') {
          g.addColorStop(0, '#2a2e38'); g.addColorStop(0.5, '#14171f'); g.addColorStop(1, '#0b0d12');
        } else if (ap === 'galaxy') {
          g.addColorStop(0, '#130833'); g.addColorStop(0.45, '#3b1578'); g.addColorStop(0.8, '#17255e'); g.addColorStop(1, '#080b1f');
        } else {
          g.addColorStop(0, shade(color, 0.35)); g.addColorStop(0.45, color); g.addColorStop(1, shade(color, -0.35));
        }
        if (ap !== 'rainbow') H.poly(sp.body, g);
        if (ap === 'carbon' || ap === 'galaxy') {
          ctx.save(); H.path(sp.body); ctx.clip();
          if (ap === 'carbon') {
            ctx.strokeStyle = 'rgba(255,255,255,0.09)'; ctx.lineWidth = Math.max(1, s * 0.04);
            for (let cx = -sp.length * s; cx < sp.length * s * 2; cx += Math.max(4, s * 0.14)) {
              ctx.beginPath(); ctx.moveTo(cx, -top * s); ctx.lineTo(cx + top * s, -bot * s); ctx.stroke();
            }
          } else {
            for (let i = 0; i < 24; i++) {
              const sx = (((i * 73 + 11) % 97) / 97) * sp.length * s;
              const sy = -bot * s - (((i * 41 + 7) % 89) / 89) * (top - bot) * s;
              const tw = 0.4 + 0.6 * Math.abs(Math.sin(now * 3.5 + i));
              ctx.fillStyle = i % 3 === 0 ? `rgba(140,220,255,${tw})` : `rgba(255,245,215,${tw})`;
              ctx.beginPath(); ctx.arc(sx, sy, Math.max(0.8, s * 0.03), 0, TAU); ctx.fill();
            }
          }
          ctx.restore();
        }
        // колёсные арки (с учётом занижения, чтобы колесо красиво заходило в арку)
        ctx.save(); H.path(sp.body); ctx.clip();
        const vecArchY = suspY < -0.015 ? sp.wheelR * 1.02 : (sp.wheelR - suspY);
        sp.wheels.forEach((wx) => H.circle(wx, vecArchY, sp.wheelR * 1.14, '#0b0b10', false));
        ctx.restore();
      }
      // стёкла (с учётом тонировки)
      const tint = t.tint || 'none';
      sp.windows.forEach((w) => {
        const wt = Math.max(...w.map((p) => p[1])), wb = Math.min(...w.map((p) => p[1]));
        const gg = ctx.createLinearGradient(0, -wt * s, 0, -wb * s);
        if (tint === 'bunker') { gg.addColorStop(0, '#1c202a'); gg.addColorStop(1, '#07080d'); }
        else if (tint === 'dark') { gg.addColorStop(0, '#4d6075'); gg.addColorStop(1, '#18212c'); }
        else { gg.addColorStop(0, '#cdeeff'); gg.addColorStop(1, '#3f6f9e'); }
        H.poly(w, gg);
        ctx.save(); H.path(w); ctx.clip();
        const wl = Math.min(...w.map((p) => p[0]));
        ctx.fillStyle = tint === 'bunker' ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.35)';
        ctx.beginPath();
        ctx.moveTo((wl + 0.25) * s, -wt * s); ctx.lineTo((wl + 0.45) * s, -wt * s);
        ctx.lineTo((wl + 0.15) * s, -wb * s); ctx.lineTo((wl - 0.05) * s, -wb * s); ctx.fill();
        ctx.restore();
      });
      if (sp.extras) sp.extras(H, color, o, now);
      if (!sp.noBody) H.poly(sp.body, null);
    }

    const drawBodyAddons = () => {
      const hasBuiltInSpoiler = sp.noSpoiler != null ? Boolean(sp.noSpoiler) : NO_SPOILER_CARS.has(code);

      // 1) Карбоновый спойлер (НЕ рисуем на машинах со встроенным заводским спойлером!)
      const spKey = !hasBuiltInSpoiler ? SPOILER_MAP[t.spoiler] : null;
      if (spKey && sp.spoilerPt) {
        drawTuningSprite(
          ctx, spKey, sp.spoilerPt[0], sp.spoilerPt[1], s,
          sp.spoilerAng || 0, sp.spoilerScale != null ? sp.spoilerScale : 1.0
        );
      }

      // 2) Балка света на крышу (LED-фара / экспедиционная люстра)
      const lbKey = LIGHTBAR_MAP[t.lightbar];
      if (lbKey) {
        const rPt = sp.roofRackPt || (sp.roof ? [sp.roof[0] + 0.14, sp.roof[1]] : null);
        if (rPt) {
          drawTuningSprite(
            ctx, lbKey, rPt[0], rPt[1], s,
            sp.roofRackAng || 0, sp.roofRackScale != null ? sp.roofRackScale : 1.0
          );
          if (lights > 0.05) {
            const orig = lightbarBeamOrigin(sp, lbKey);
            if (orig) {
              const lx = orig.x * s, ly = -orig.y * s, lr = s * (0.26 + lights * 0.24);
              ctx.save();
              ctx.globalCompositeOperation = 'lighter';
              const g = ctx.createRadialGradient(lx, ly, 1, lx, ly, lr);
              g.addColorStop(0, `rgba(235,248,255,${0.95 * lights})`);
              g.addColorStop(1, 'rgba(210,240,255,0)');
              ctx.fillStyle = g; ctx.beginPath(); ctx.arc(lx, ly, lr, 0, TAU); ctx.fill();
              ctx.restore();
            }
          }
        }
      }

      // 4) Мигалки на крыше (2D-спрайты + живые вспышки света)
      const sirKey = SIREN_MAP[t.siren];
      if (sirKey && sp.roof) {
        const [rx, ry] = sp.roof;
        const rAng = sp.roofAng || 0;
        const rScale = sp.roofScale != null ? sp.roofScale : 1.0;
        const info = drawTuningSprite(ctx, sirKey, rx, ry, s, rAng, rScale);
        const phase = Math.floor(now * (o.sirenFast ? 18 : 9)) % 2;
        const barH = info ? info.dh / s : 0.18;
        if (t.siren === 'police') {
          const fx = (phase === 0 ? rx - 0.13 * rScale : rx + 0.13 * rScale) * s;
          const fy = -(ry + barH * 0.62) * s;
          const fcol = phase === 0 ? '30,144,255' : '255,40,60'; // слева синий, справа красный как на спрайте!
          const fr = s * (0.65 + lights * 0.75);
          ctx.save(); ctx.globalCompositeOperation = 'lighter';
          const sg = ctx.createRadialGradient(fx, fy, 1, fx, fy, fr);
          sg.addColorStop(0, `rgba(${fcol}, 0.85)`);
          sg.addColorStop(0.4, `rgba(${fcol}, ${0.35 + lights * 0.25})`);
          sg.addColorStop(1, `rgba(${fcol}, 0)`);
          ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(fx, fy, fr, 0, TAU); ctx.fill();
          ctx.restore();
        } else if (t.siren === 'police_dome') {
          if (phase === 0) {
            const fx = rx * s, fy = -(ry + barH * 0.58) * s, fr = s * (0.62 + lights * 0.7);
            ctx.save(); ctx.globalCompositeOperation = 'lighter';
            const sg = ctx.createRadialGradient(fx, fy, 1, fx, fy, fr);
            sg.addColorStop(0, 'rgba(40,150,255,0.9)'); sg.addColorStop(0.45, 'rgba(30,130,255,0.35)'); sg.addColorStop(1, 'rgba(30,130,255,0)');
            ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(fx, fy, fr, 0, TAU); ctx.fill();
            ctx.restore();
          }
        } else if (t.siren === 'amber' || t.siren === 'amber_dome') {
          if (phase === 0) {
            const fx = rx * s, fy = -(ry + barH * 0.58) * s, fr = s * (0.58 + lights * 0.62);
            ctx.save(); ctx.globalCompositeOperation = 'lighter';
            const sg = ctx.createRadialGradient(fx, fy, 1, fx, fy, fr);
            sg.addColorStop(0, 'rgba(255,185,0,0.88)'); sg.addColorStop(1, 'rgba(255,185,0,0)');
            ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(fx, fy, fr, 0, TAU); ctx.fill();
            ctx.restore();
          }
        }
      }

      // Админ-эксклюзив: VIP-балка ФСО (спрайт ДПС + стробоскопы в решётке)
      if (t.admin_roof === 'vip_siren' && sp.roof) {
        const [rx, ry] = sp.roof;
        const rAng = sp.roofAng || 0;
        const rScale = (sp.roofScale != null ? sp.roofScale : 1.0) * 1.15;
        const info = drawTuningSprite(ctx, 'siren_dps', rx, ry, s, rAng, rScale);
        const barH = info ? info.dh / s : 0.22;
        const ph = Math.floor(now * 16) % 3;
        const cols = ['30,144,255', '255,255,255', '255,40,60'];
        const fx = (ph === 0 ? rx - 0.16 * rScale : ph === 1 ? rx : rx + 0.16 * rScale) * s;
        const fy = -(ry + barH * 0.62) * s;
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        const vg = ctx.createRadialGradient(fx, fy, 1, fx, fy, s * 1.15);
        vg.addColorStop(0, `rgba(${cols[ph]},0.95)`); vg.addColorStop(1, `rgba(${cols[ph]},0)`);
        ctx.fillStyle = vg; ctx.beginPath(); ctx.arc(fx, fy, s * 1.15, 0, TAU); ctx.fill();
        if (sp.headlight && ph !== 1) {
          const gx = (sp.headlight[0] - 0.04) * s, gy = -(sp.headlight[1] - 0.10) * s;
          const fg = ctx.createRadialGradient(gx, gy, 1, gx, gy, s * 0.65);
          fg.addColorStop(0, `rgba(${cols[ph]},0.95)`); fg.addColorStop(1, `rgba(${cols[ph]},0)`);
          ctx.fillStyle = fg; ctx.beginPath(); ctx.arc(gx, gy, s * 0.65, 0, TAU); ctx.fill();
        }
        ctx.restore();
      }

      // свечение фар (с выбранным цветом!) и задних габаритов
      if (lights > 0.05 || (t.headlights && t.headlights !== 'stock')) {
        const lPow = Math.max(lights, t.headlights && t.headlights !== 'stock' ? 0.45 : 0);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        if (sp.headlight) {
          const hx = sp.headlight[0] * s, hy = -sp.headlight[1] * s, hr = s * (0.28 + lPow * 0.24);
          const hg = ctx.createRadialGradient(hx, hy, 1, hx, hy, hr);
          hg.addColorStop(0, `rgba(${hlRgb},${0.95 * lPow})`);
          hg.addColorStop(1, `rgba(${hlRgb},0)`);
          ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(hx, hy, hr, 0, TAU); ctx.fill();
        }
        if (sp.taillight && lights > 0.05) {
          const tx = sp.taillight[0] * s, ty = -sp.taillight[1] * s, tr = s * (0.32 + lights * 0.28);
          const tg = ctx.createRadialGradient(tx, ty, 1, tx, ty, tr);
          tg.addColorStop(0, `rgba(255,35,35,${0.9 * lights})`);
          tg.addColorStop(1, 'rgba(255,20,20,0)');
          ctx.fillStyle = tg; ctx.beginPath(); ctx.arc(tx, ty, tr, 0, TAU); ctx.fill();
        }
        ctx.restore();
      }
    };
    if (!tuckSprite) drawBodyAddons();
    ctx.restore();

    // Админ-эксклюзив: аура вокруг машины (fire / lightning / matrix / royal)
    const aa = t.admin_aura || 'none';
    if (aa !== 'none') {
      const cx = sp.length * s * 0.5, cy = -height(code) * s * 0.48;
      const rx = sp.length * s * 0.58, ry = height(code) * s * 0.68;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      if (aa === 'fire') {
        const fg = ctx.createRadialGradient(cx, cy, ry * 0.2, cx, cy, rx);
        fg.addColorStop(0, 'rgba(255,140,20,0.28)'); fg.addColorStop(0.6, 'rgba(255,55,10,0.20)'); fg.addColorStop(1, 'rgba(255,30,0,0)');
        ctx.fillStyle = fg; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU); ctx.fill();
        for (let i = 0; i < 11; i++) {
          const fx = (0.1 + i * 0.08) * sp.length * s;
          const fl = (0.28 + 0.18 * Math.sin(now * 14 + i * 2.1)) * s;
          const fy = -0.15 * s - ((now * 26 + i * 19) % (height(code) * s * 0.7));
          ctx.fillStyle = i % 2 ? 'rgba(255,215,60,0.8)' : 'rgba(255,75,20,0.75)';
          ctx.beginPath(); ctx.moveTo(fx - fl * 0.35, fy); ctx.lineTo(fx, fy - fl); ctx.lineTo(fx + fl * 0.35, fy); ctx.closePath(); ctx.fill();
        }
      } else if (aa === 'lightning') {
        const lg = ctx.createRadialGradient(cx, cy, ry * 0.2, cx, cy, rx);
        lg.addColorStop(0, 'rgba(60,210,255,0.25)'); lg.addColorStop(1, 'rgba(20,120,255,0)');
        ctx.fillStyle = lg; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU); ctx.fill();
        ctx.strokeStyle = '#7cf0ff'; ctx.lineWidth = Math.max(1.4, s * 0.05);
        for (let b = 0; b < 3; b++) {
          const seed = Math.floor(now * 14) + b * 17;
          ctx.beginPath();
          let lx = (0.1 + b * 0.3) * sp.length * s, ly = -0.25 * s;
          ctx.moveTo(lx, ly);
          for (let k = 1; k <= 4; k++) {
            lx += (Math.sin(seed * 3.1 + k * 7) * 0.25 + 0.14) * s;
            ly -= (0.25 + Math.abs(Math.cos(seed + k * 5)) * 0.18) * s;
            ctx.lineTo(lx, ly);
          }
          ctx.stroke();
        }
      } else if (aa === 'matrix') {
        const pulse = 0.85 + 0.15 * Math.sin(now * 5);
        const mg = ctx.createRadialGradient(cx, cy, ry * 0.2, cx, cy, rx * pulse);
        mg.addColorStop(0, 'rgba(46,224,122,0.30)'); mg.addColorStop(0.65, 'rgba(16,185,129,0.16)'); mg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = mg; ctx.beginPath(); ctx.ellipse(cx, cy, rx * pulse, ry * pulse, 0, 0, TAU); ctx.fill();
        ctx.strokeStyle = 'rgba(46,224,122,0.55)'; ctx.lineWidth = Math.max(1.4, s * 0.045);
        ctx.beginPath(); ctx.ellipse(cx, cy, rx * 0.88 * pulse, ry * 0.85 * pulse, 0, 0, TAU); ctx.stroke();
      } else if (aa === 'royal') {
        const rg = ctx.createRadialGradient(cx, cy, ry * 0.15, cx, cy, rx);
        rg.addColorStop(0, 'rgba(255,220,90,0.34)'); rg.addColorStop(0.6, 'rgba(245,165,10,0.16)'); rg.addColorStop(1, 'rgba(245,158,11,0)');
        ctx.fillStyle = rg; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU); ctx.fill();
        for (let i = 0; i < 8; i++) {
          const ang = now * 1.4 + i * TAU / 8;
          const sx = cx + Math.cos(ang) * rx * 0.78, sy = cy + Math.sin(ang) * ry * 0.72;
          ctx.fillStyle = 'rgba(255,245,175,0.9)';
          ctx.beginPath(); ctx.arc(sx, sy, Math.max(1.5, s * 0.055), 0, TAU); ctx.fill();
        }
      }
      ctx.restore();
    }

    const rimStyle = (t.rims && t.rims !== 'stock') ? t.rims : sp.rim;
    const aw = t.admin_wheels || 'none';
    const mudLvl = Number(t.off_tires) || 0;
    const drivenIdx = o.driveBurnRot ? driveWheelIndices(code, o.driveFactor) : null;
    sp.wheels.forEach((wx, idx) => {
      const wOff = (o.wheelOff && o.wheelOff[idx]) ? o.wheelOff[idx] * s : 0;
      const wcx = wx * s, wcy = -sp.wheelR * s + wOff, wr = sp.wheelR * (1 + mudLvl * 0.035) * s;
      const wRot = (o.rot || 0) + ((drivenIdx && drivenIdx.has(idx)) ? o.driveBurnRot : 0);
      if (mudLvl > 0) {
        // зубастый грязевой протектор боггеров
        ctx.save();
        ctx.translate(wcx, wcy);
        ctx.rotate(wRot);
        const lugs = 12;
        ctx.fillStyle = '#14151a';
        for (let k = 0; k < lugs; k++) {
          const a = k * TAU / lugs;
          ctx.save();
          ctx.rotate(a);
          ctx.fillRect(-wr * 0.11, -wr * 1.07, wr * 0.22, wr * 0.14);
          ctx.restore();
        }
        ctx.restore();
      }
      wheel(ctx, wcx, wcy, wr, wRot, rimStyle, lw, o.blur && (!drivenIdx || drivenIdx.has(idx)) ? o.blur : 0, t.rim_size);
      if (aw !== 'none') {
        ctx.save();
        ctx.translate(wcx, wcy);
        if (aw === 'rgb_rim') {
          const hue = (now * 160) % 360;
          ctx.strokeStyle = `hsla(${hue},100%,55%,0.28)`; ctx.lineWidth = Math.max(4, wr * 0.32);
          ctx.beginPath(); ctx.arc(0, 0, wr * 0.68, 0, TAU); ctx.stroke();
          ctx.strokeStyle = `hsl(${hue},100%,60%)`; ctx.lineWidth = Math.max(2, wr * 0.15);
          ctx.beginPath(); ctx.arc(0, 0, wr * 0.68, 0, TAU); ctx.stroke();
        } else if (aw === 'gold_spin') {
          ctx.strokeStyle = 'rgba(255,213,74,0.28)'; ctx.lineWidth = Math.max(4, wr * 0.30);
          ctx.beginPath(); ctx.arc(0, 0, wr * 0.64, 0, TAU); ctx.stroke();
          ctx.strokeStyle = '#ffe27a'; ctx.lineWidth = Math.max(2, wr * 0.14);
          ctx.beginPath(); ctx.arc(0, 0, wr * 0.64, 0, TAU); ctx.stroke();
          ctx.rotate(now * 6);
          for (let i = 0; i < 5; i++) {
            const a = i * TAU / 5;
            ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * wr * 0.62, Math.sin(a) * wr * 0.62); ctx.stroke();
          }
        } else if (aw === 'fire_wheels') {
          ctx.globalCompositeOperation = 'lighter';
          const fg = ctx.createRadialGradient(0, 0, wr * 0.55, 0, 0, wr * 1.28);
          fg.addColorStop(0, 'rgba(255,230,90,0.85)'); fg.addColorStop(0.55, 'rgba(255,80,15,0.65)'); fg.addColorStop(1, 'rgba(255,30,0,0)');
          ctx.fillStyle = fg; ctx.beginPath(); ctx.arc(0, 0, wr * 1.28, 0, TAU); ctx.fill();
        }
        ctx.restore();
      }
    });
    if (tuckSprite && cachedDrawImg) {
      ctx.save();
      ctx.translate(px, py); ctx.rotate(-(o.pitch || 0)); ctx.translate(-px, -py);
      ctx.translate(0, -suspY * s);
      const fenderOv = getFenderOverlay(img, cachedDrawImg, sp, tintKey);
      if (fenderOv) {
        const box = sp.spriteBox || { x: 0, y: 0, w: sp.length };
        const sw = box.w * s;
        const sh = sw * img.naturalHeight / img.naturalWidth;
        ctx.drawImage(fenderOv, box.x * s, -(box.y * s + sh), sw, sh);
      }
      drawBodyAddons();
      ctx.restore();
    } else if (!hasSprite && !sp.noBody && suspY < -0.015) {
      // Для векторных машин при БПАН-занижении обрезаем верх колёс аркой кузова
      ctx.save();
      ctx.translate(px, py); ctx.rotate(-(o.pitch || 0)); ctx.translate(-px, -py);
      ctx.translate(0, -suspY * s);
      ctx.save();
      ctx.beginPath();
      sp.body.forEach((p, i) => (i ? ctx.lineTo(p[0] * s, -p[1] * s) : ctx.moveTo(p[0] * s, -p[1] * s)));
      ctx.closePath();
      sp.wheels.forEach((wx) => {
        ctx.moveTo((wx + sp.wheelR * 1.12) * s, -sp.wheelR * 1.02 * s);
        ctx.arc(wx * s, -sp.wheelR * 1.02 * s, sp.wheelR * 1.12 * s, 0, TAU, true);
      });
      ctx.clip('evenodd');
      const top = Math.max(...sp.body.map((p) => p[1]));
      const bot = Math.min(...sp.body.map((p) => p[1]));
      const g = ctx.createLinearGradient(0, -top * s, 0, -bot * s);
      g.addColorStop(0, shade(color, 0.35)); g.addColorStop(0.45, color); g.addColorStop(1, shade(color, -0.35));
      H.poly(sp.body, g);
      if (sp.extras) sp.extras(H, color, o, now);
      H.poly(sp.body, null);
      ctx.restore();
      ctx.restore();
    }
    if (deferSprite) {
      ctx.save();
      ctx.translate(px, py); ctx.rotate(-(o.pitch || 0)); ctx.translate(-px, -py);
      ctx.translate(0, -suspY * s);
      const box = sp.spriteBox || { x: 0, y: 0, w: sp.length };
      const sw = box.w * s;
      const sh = sw * img.naturalHeight / img.naturalWidth;
      const drawImg = getTintedSprite(img, sp, color, t.admin_paint, t.tint, now, o.overrideMaskCanvas || null);
      ctx.drawImage(drawImg, box.x * s, -(box.y * s + sh), sw, sh);
      ctx.restore();
    }
    ctx.restore();
  }

  function loadSprite(src) {
    if (!spriteCache[src]) {
      const im = new Image();
      im.onload = () => {
        if (src.includes('/masks/')) { tintedSpriteCache.clear(); maskDataCache.clear(); }
        try { window.dispatchEvent(new CustomEvent('car-sprite-loaded', { detail: src })); } catch (_) {}
      };
      im.src = src;
      spriteCache[src] = im;
    }
    return spriteCache[src];
  }
  // Предзагрузка спрайтов машин, масок и тюнинга, чтобы в гараже/заезде открывались мгновенно
  Object.values(SPECS).forEach((s) => { if (s.sprite) loadSprite(s.sprite); if (s.mask) loadSprite(s.mask); });
  Object.values(TUNING_SPRITES).forEach((ts) => { if (ts.src) loadSprite(ts.src); });
  new Set(Object.values(RIM_SPRITES)).forEach((rs) => loadSprite(rs));
  NO_SPOILER_CARS.forEach((c) => { if (SPECS[c] && SPECS[c].noSpoiler == null) SPECS[c].noSpoiler = true; });

  function height(code) {
    const sp = spec(code);
    const bMax = Math.max(...sp.body.map((p) => p[1]));
    if (code === 'kamaz') return 3.6;
    if (code === 'kamaz_new') return 3.5;
    if (code === 'kamaz_old') return 2.95;
    if (code === 'gazelle') return 2.85;
    if (code === 'chariot_bull') return 1.95;
    if (code === 'ufo') return 1.85;
    if (code === 'potato') return 1.85;
    if (code === 'pyramid') return 2.30;
    if (code === 'unicorn') return 2.15;
    if (code === 'pazik') return 2.85;
    if (code === 'buhanka') return 2.24;
    if (code === 'shishiga') return 2.82;
    if (code === 'karakat') return 2.22;
    if (code === 'ural') return 3.04;
    if (code === 'freightliner') return 3.74;
    if (code === 'stels_pilot') return 1.28;
    return bMax;
  }

  const FWD_CODES = new Set([
    'vaz2113', 'vaz2114', 'vaz2115', 'vaz2110', 'vaz2112',
    'granta', 'priora', 'iskra', 'vesta', 'vesta_sport', 'azimut',
  ]);
  const AWD_CODES = new Set([
    'niva', 'buhanka', 'shishiga', 'karakat', 'ural', 'kamaz',
    'subaru_sti', 'skyline_r34', 'bmw_m5f90', 'g63_amg', 'gtr_r35', 'bugatti',
    'unicorn', 'pazik', 'pyramid', 'ufo',
  ]);

  function driveType(code, driveFactor = 0.55) {
    if (AWD_CODES.has(code)) return 'awd';
    if (FWD_CODES.has(code)) return 'fwd';
    if (driveFactor >= 1.0) return 'awd';
    return 'rwd';
  }

  function driveWheelIndices(code, driveFactor = 0.55) {
    const sp = spec(code);
    const dt = driveType(code, driveFactor);
    const n = sp.wheels.length;
    if (dt === 'awd' || n <= 1) return new Set(sp.wheels.map((_, i) => i));
    if (dt === 'fwd') return new Set([n - 1]);
    // RWD: задняя ось (или обе задние у 3-осных грузовиков)
    return new Set(n > 2 ? Array.from({ length: n - 1 }, (_, i) => i) : [0]);
  }

  function driveWheels(code, driveFactor = 0.55) {
    const sp = spec(code);
    const idxs = driveWheelIndices(code, driveFactor);
    return sp.wheels.filter((_, i) => idxs.has(i));
  }

  function headlightRgb(key) { return HEADLIGHT_RGB[key] || HEADLIGHT_RGB.stock; }

  return { draw, spec, shade, height, headlightRgb, driveType, driveWheels, suspOffset, lightbarBeamOrigin, getTintedSprite, loadSprite, clearTintCache, SPECS, NO_SPOILER_CARS, TUNING_SPRITES, RIM_SPRITES };
})();
