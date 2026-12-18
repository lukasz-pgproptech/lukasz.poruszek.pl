/**
 * ANALYTICS & COOKIE CONSENT (Google Consent Mode v2 + GA4 / Google Ads Funnel)
 * Replace G-XXXXXXXXXX / AW-XXXXXXXXXX in LP_ANALYTICS_CONFIG when IDs are created.
 */
(function () {
  'use strict';

  const CONSENT_STORAGE_KEY = 'lp_cookie_consent_v1';

  window.LP_ANALYTICS_CONFIG = window.LP_ANALYTICS_CONFIG || {
    ga4Id: 'G-XXXXXXXXXX',
    gadsId: 'AW-XXXXXXXXXX',
    gadsPurchaseLabel: ''
  };

  window.dataLayer = window.dataLayer || [];
  function gtag() {
    window.dataLayer.push(arguments);
  }
  window.gtag = gtag;

  function isRealId(id) {
    return typeof id === 'string' && id.trim().length > 4 && !id.includes('XXXXXXXXXX');
  }

  let gtagLoaded = false;

  function ensureGtagLoaded() {
    if (gtagLoaded) return;
    const cfg = window.LP_ANALYTICS_CONFIG;
    const primaryId = isRealId(cfg.ga4Id) ? cfg.ga4Id : (isRealId(cfg.gadsId) ? cfg.gadsId : null);
    if (!primaryId) return;

    gtagLoaded = true;
    const s = document.createElement('script');
    s.async = true;
    s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(primaryId)}`;
    document.head.appendChild(s);

    gtag('js', new Date());
    if (isRealId(cfg.ga4Id)) {
      gtag('config', cfg.ga4Id, { send_page_view: true });
    }
    if (isRealId(cfg.gadsId)) {
      gtag('config', cfg.gadsId);
    }
  }

  // Default Consent Mode v2: denied until explicit user choice
  gtag('consent', 'default', {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: 'denied',
    wait_for_update: 500
  });

  function applyConsent(granted) {
    const state = granted ? 'granted' : 'denied';
    gtag('consent', 'update', {
      ad_storage: state,
      ad_user_data: state,
      ad_personalization: state,
      analytics_storage: state
    });
    if (granted) {
      ensureGtagLoaded();
    }
  }

  function getSavedConsent() {
    try {
      const raw = localStorage.getItem(CONSENT_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function saveConsent(granted) {
    try {
      localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({
        analytics: Boolean(granted),
        marketing: Boolean(granted),
        updatedAt: new Date().toISOString()
      }));
    } catch (e) {}
  }

  window.trackFunnelEvent = function (eventName, params) {
    try {
      const payload = Object.assign({ event_category: 'booking_funnel' }, params || {});
      gtag('event', eventName, payload);

      const cfg = window.LP_ANALYTICS_CONFIG;
      if (eventName === 'purchase' && isRealId(cfg.gadsId) && cfg.gadsPurchaseLabel) {
        gtag('event', 'conversion', {
          send_to: `${cfg.gadsId}/${cfg.gadsPurchaseLabel}`,
          value: payload.value || 0,
          currency: payload.currency || 'PLN',
          transaction_id: payload.transaction_id || ''
        });
      }
    } catch (e) {}
  };

  function hideBanner() {
    const banner = document.getElementById('lp-cookie-banner');
    if (banner) banner.classList.remove('is-visible');
  }

  function showBanner() {
    const banner = document.getElementById('lp-cookie-banner');
    if (banner) banner.classList.add('is-visible');
  }

  window.openCookieSettings = function () {
    showBanner();
  };

  window.acceptAllCookies = function () {
    saveConsent(true);
    applyConsent(true);
    hideBanner();
  };

  window.rejectOptionalCookies = function () {
    saveConsent(false);
    applyConsent(false);
    hideBanner();
  };

  function initCookieConsent() {
    const saved = getSavedConsent();
    if (saved && typeof saved.analytics === 'boolean') {
      applyConsent(saved.analytics);
    } else {
      setTimeout(showBanner, 900);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCookieConsent);
  } else {
    initCookieConsent();
  }
})();
