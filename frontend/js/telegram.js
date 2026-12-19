/* Обёртка над Telegram WebApp SDK: безопасно работает и в обычном браузере. */
'use strict';
const TG = {
  wa: (window.Telegram && window.Telegram.WebApp) || null,

  init() {
    const wa = this.wa;
    if (!wa) return;
    wa.ready();
    wa.expand();
    if (wa.isVersionAtLeast('6.1')) {
      try { wa.setHeaderColor('#12121c'); wa.setBackgroundColor('#12121c'); } catch (e) {}
    }
    if (wa.isVersionAtLeast('7.7')) { try { wa.disableVerticalSwipes(); } catch (e) {} }
    if (wa.isVersionAtLeast('8.0') && typeof wa.lockOrientation === 'function') {
      try { wa.lockOrientation(); } catch (e) {}
    }
    if (wa.isVersionAtLeast('6.2')) { try { wa.enableClosingConfirmation(); } catch (e) {} }
    try {
      if (screen.orientation && screen.orientation.lock) screen.orientation.lock('portrait').catch(() => {});
    } catch (e) {}
  },

  get initData() { return (this.wa && this.wa.initData) || ''; },
  get user() { return this.wa && this.wa.initDataUnsafe && this.wa.initDataUnsafe.user; },
  get inTelegram() { return !!this.initData; },

  /** type: 'impact' (light|medium|heavy|rigid|soft) | 'notify' (success|warning|error) | 'select' */
  haptic(type, style) {
    try {
      const h = this.wa && this.wa.isVersionAtLeast('6.1') && this.wa.HapticFeedback;
      if (!h) return;
      if (type === 'impact') h.impactOccurred(style || 'light');
      else if (type === 'notify') h.notificationOccurred(style || 'success');
      else h.selectionChanged();
    } catch (e) {}
  },

  _backCb: null,
  backButton(cb) {
    const wa = this.wa;
    if (!wa || !wa.isVersionAtLeast('6.1')) return;
    if (this._backCb) wa.BackButton.offClick(this._backCb);
    this._backCb = cb || null;
    if (cb) { wa.BackButton.onClick(cb); wa.BackButton.show(); } else wa.BackButton.hide();
  },
};
window.TG = TG;
