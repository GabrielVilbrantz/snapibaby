// ============================================================
// NETLIFY FUNCTION: validate-coupon
// URL: /.netlify/functions/validate-coupon  (POST)
// Valida cupom de influencer server-side e calcula preview do desconto.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { resolveCountry, getPricingForCountry } = require('./lib/pricing');
const { validateCoupon, calculateOrderTotals } = require('./lib/coupons');

const HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };
  if (event.httpMethod !== 'POST')    return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Invalid JSON' }) }; }

  const {
    code,
    plan = 'premium',
    hasBump = false,
    country: bodyCountry,
    timezone: bodyTimezone,
  } = body;

  const SUPABASE_URL     = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SUPABASE_SERVICE) {
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ valid: false, error: 'Database not configured.' }) };
  }

  const db = createClient(SUPABASE_URL, SUPABASE_SERVICE);
  const result = await validateCoupon(db, code);

  if (!result.valid) {
    return {
      statusCode: 200,
      headers: HEADERS,
      body: JSON.stringify({ valid: false, error: result.reason }),
    };
  }

  const country = resolveCountry(event.headers, bodyCountry, bodyTimezone);
  const pricing = getPricingForCountry(country);
  const cur     = pricing.currency;
  const planAmount = pricing.plans[plan] ?? pricing.plans.premium;
  const bumpAmount = pricing.bump;

  const totals = calculateOrderTotals({
    planAmount,
    bumpAmount,
    hasBump: !!hasBump,
    currency: cur,
    influencer: result.influencer,
    exitDiscount: false,
  });

  const label = `${totals.couponApplied.discountValue}% OFF`;

  return {
    statusCode: 200,
    headers: HEADERS,
    body: JSON.stringify({
      valid:           true,
      code:            result.influencer.coupon_code,
      discountType:    'percent',
      discountValue:   totals.couponApplied.discountValue,
      discountLabel:   label,
      currency:        cur,
      symbol:          pricing.symbol,
      planDisplay:     totals.planDisplay,
      bumpDisplay:     totals.bumpDisplay,
      discountDisplay: totals.discountDisplay,
      totalDisplay:    totals.totalDisplay,
    }),
  };
};
