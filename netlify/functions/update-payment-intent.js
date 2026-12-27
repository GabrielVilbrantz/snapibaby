// ============================================================
// NETLIFY FUNCTION: update-payment-intent
// URL: /.netlify/functions/update-payment-intent (POST)
//
// Atualiza o amount de um PaymentIntent já criado — quando a cliente
// adiciona/remove order bump, aplica/remove cupom de influencer,
// ou usa o exit-intent discount.
// ============================================================

const Stripe = require('stripe');
const { createClient } = require('@supabase/supabase-js');
const { resolveCountry, getPricingForCountry } = require('./lib/pricing');
const { normalizeCouponCode, validateCoupon, calculateOrderTotals } = require('./lib/coupons');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

function getDb() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };
  if (event.httpMethod !== 'POST')    return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };

  let body;
  try { body = JSON.parse(event.body); }
  catch { return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Invalid JSON' }) }; }

  const {
    intentId,
    plan         = 'premium',
    hasBump      = false,
    exitDiscount = false,
    couponCode   = '',
    country: bodyCountry,
    timezone: bodyTimezone,
    utmSource,
    utmCampaign,
    utmContent,
  } = body;

  if (!intentId) {
    return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'intentId is required' }) };
  }

  const country  = resolveCountry(event.headers, bodyCountry, bodyTimezone);
  const pricing  = getPricingForCountry(country);
  const cur      = pricing.currency;
  const planKey  = pricing.plans[plan] !== undefined ? plan : 'premium';
  const planAmount = pricing.plans[planKey];
  const bumpAmount = pricing.bump;

  let validInfluencer = null;
  let couponError = null;
  const cleanedCoupon = normalizeCouponCode(couponCode);

  if (cleanedCoupon) {
    const db = getDb();
    if (!db) {
      return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ error: 'Database not configured.' }) };
    }
    const check = await validateCoupon(db, cleanedCoupon);
    if (check.valid) {
      validInfluencer = check.influencer;
    } else {
      couponError = check.reason;
    }
  }

  const totals = calculateOrderTotals({
    planAmount,
    bumpAmount,
    hasBump: Boolean(hasBump),
    currency: cur,
    influencer: validInfluencer,
    exitDiscount: exitDiscount === true,
  });

  try {
    const existingPi = await stripe.paymentIntents.retrieve(intentId);
    if (['succeeded', 'canceled'].includes(existingPi.status)) {
      return { statusCode: 409, headers: HEADERS, body: JSON.stringify({ error: `PaymentIntent is already ${existingPi.status}.` }) };
    }

    const updatedMetadata = {
      ...(existingPi.metadata || {}),
      plan:            planKey,
      country,
      hasBump:         String(Boolean(hasBump)),
      exitDiscount:    String(totals.exitDiscountUsed),
      original_amount: String(totals.subtotalAmount),
      discount_amount: String(totals.discountAmount),
      coupon_code:     totals.couponApplied?.code || '',
      influencer_id:   totals.couponApplied?.influencerId || '',
    };

    if (utmSource !== undefined)   updatedMetadata.utm_source   = String(utmSource || '').slice(0, 100);
    if (utmCampaign !== undefined) updatedMetadata.utm_campaign = String(utmCampaign || '').slice(0, 100);
    if (utmContent !== undefined)  updatedMetadata.utm_content  = String(utmContent || '').slice(0, 100);

    await stripe.paymentIntents.update(intentId, {
      amount: totals.totalAmount,
      metadata: updatedMetadata,
      description: `SnapiBaby – ${planKey.charAt(0).toUpperCase() + planKey.slice(1)} Plan`
        + (totals.couponApplied ? ` (${totals.couponApplied.code})` : ''),
    });

    console.log(
      `update-payment-intent: ${intentId} → ${totals.totalDisplay} ${cur} ` +
      `(bump=${hasBump}, coupon=${totals.couponApplied?.code || 'none'}, exit=${totals.exitDiscountUsed})`
    );

    return {
      statusCode: 200,
      headers: HEADERS,
      body: JSON.stringify({
        amount:          totals.totalAmount,
        planAmount:      totals.planAmount,
        bumpAmount:      totals.bumpAmount,
        discountAmount:  totals.discountAmount,
        planDisplay:     totals.planDisplay,
        bumpDisplay:     totals.bumpDisplay,
        discountDisplay: totals.discountDisplay,
        totalDisplay:    totals.totalDisplay,
        currency:        cur,
        symbol:          pricing.symbol,
        couponApplied:   totals.couponApplied ? {
          code:            totals.couponApplied.code,
          discountType:    totals.couponApplied.discountType,
          discountValue:   totals.couponApplied.discountValue,
          discountDisplay: totals.couponApplied.discountDisplay,
          discountLabel:   totals.couponApplied.discountType === 'fixed'
            ? `${pricing.symbol}${Number(totals.couponApplied.discountValue).toFixed(2)} OFF`
            : `${Number(totals.couponApplied.discountValue)}% OFF`,
        } : null,
        couponError,
      }),
    };

  } catch (err) {
    console.error('update-payment-intent error:', err.message);
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ error: err.message }) };
  }
};
