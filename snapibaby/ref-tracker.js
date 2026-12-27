// ============================================================
// SnapiBaby — Influencer Ref / Coupon & UTM Tracker
// Captura ?ref= / ?coupon= / ?cupom= / ?code= e UTMs da URL
// e salva por 30 dias no localStorage para auto-aplicar no checkout.
// ============================================================
(function () {
  var TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias

  function cleanCode(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  }

  function isExpired() {
    var exp = Number(localStorage.getItem('snapi_ref_expires') || '0');
    return exp > 0 && Date.now() > exp;
  }

  try {
    if (isExpired()) {
      localStorage.removeItem('snapi_coupon_code');
      localStorage.removeItem('snapi_utm_source');
      localStorage.removeItem('snapi_utm_campaign');
      localStorage.removeItem('snapi_utm_content');
      localStorage.removeItem('snapi_ref_expires');
    }

    var params = new URLSearchParams(window.location.search);
    var rawCoupon = params.get('coupon') || params.get('cupom') || params.get('ref') || params.get('code') || '';
    var utmSource   = params.get('utm_source') || '';
    var utmCampaign = params.get('utm_campaign') || '';
    var utmContent  = params.get('utm_content') || '';

    var touched = false;
    var cleaned = cleanCode(rawCoupon);
    if (cleaned && cleaned.length >= 2) {
      localStorage.setItem('snapi_coupon_code', cleaned);
      touched = true;
    }
    if (utmSource)   { localStorage.setItem('snapi_utm_source', utmSource.slice(0, 100)); touched = true; }
    if (utmCampaign) { localStorage.setItem('snapi_utm_campaign', utmCampaign.slice(0, 100)); touched = true; }
    if (utmContent)  { localStorage.setItem('snapi_utm_content', utmContent.slice(0, 100)); touched = true; }

    if (touched) {
      localStorage.setItem('snapi_ref_expires', String(Date.now() + TTL_MS));
    }
  } catch (e) {
    // localStorage bloqueado (ex: modo privado restrito) — ignora silenciosamente
  }

  window.SnapiRef = {
    getCoupon: function () {
      try {
        if (isExpired()) return '';
        return cleanCode(localStorage.getItem('snapi_coupon_code') || '');
      } catch (e) { return ''; }
    },
    setCoupon: function (code) {
      try {
        var c = cleanCode(code);
        if (c) {
          localStorage.setItem('snapi_coupon_code', c);
          localStorage.setItem('snapi_ref_expires', String(Date.now() + TTL_MS));
        } else {
          localStorage.removeItem('snapi_coupon_code');
        }
      } catch (e) {}
    },
    getAttribution: function () {
      try {
        if (isExpired()) return { couponCode: '', utmSource: '', utmCampaign: '', utmContent: '' };
        return {
          couponCode:  cleanCode(localStorage.getItem('snapi_coupon_code') || ''),
          utmSource:   localStorage.getItem('snapi_utm_source') || '',
          utmCampaign: localStorage.getItem('snapi_utm_campaign') || '',
          utmContent:  localStorage.getItem('snapi_utm_content') || '',
        };
      } catch (e) {
        return { couponCode: '', utmSource: '', utmCampaign: '', utmContent: '' };
      }
    },
    clearCoupon: function () {
      try { localStorage.removeItem('snapi_coupon_code'); } catch (e) {}
    }
  };
})();
