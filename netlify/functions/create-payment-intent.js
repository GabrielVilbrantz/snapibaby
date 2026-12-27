// ============================================================
// NETLIFY FUNCTION: create-payment-intent
// URL: /.netlify/functions/create-payment-intent  (POST)
// País: header x-country da Netlify (prioridade) ou body (fallback).
// DEFAULT = Tier A — falha pro preço mais caro, nunca pro mais barato.
// Suporta cupom de influencer validado server-side no Supabase.
// ============================================================

const Stripe = require('stripe');
const { createClient } = require('@supabase/supabase-js');
const { resolveCountry, getPricingForCountry, toDisplay } = require('./lib/pricing');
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
    plan = 'premium',
    hasBump = false,
    customerEmail,
    customerName,
    babyPhotoUrls = [],
    themesSelected = [],
    country: bodyCountry,
    timezone: bodyTimezone,
    exitDiscount = false,
    couponCode = '',
    utmSource = '',
    utmCampaign = '',
    utmContent = '',
  } = body;

  const country  = resolveCountry(event.headers, bodyCountry, bodyTimezone);
  const pricing  = getPricingForCountry(country);
  const cur      = pricing.currency;
  const planKey  = pricing.plans[plan] !== undefined ? plan : 'premium';
  const planAmount = pricing.plans[planKey];
  const bumpAmount = pricing.bump;

  // Valida cupom server-side (nunca confia em desconto vindo do frontend)
  let validInfluencer = null;
  let couponError = null;
  const cleanedCoupon = normalizeCouponCode(couponCode);
  if (cleanedCoupon) {
    const db = getDb();
    if (db) {
      const check = await validateCoupon(db, cleanedCoupon);
      if (check.valid) {
        validInfluencer = check.influencer;
      } else {
        couponError = check.reason;
      }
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

  console.log(
    `create-payment-intent: country=${country} plan=${planKey} cur=${cur} ` +
    `total=${totals.totalDisplay} coupon=${totals.couponApplied?.code || 'none'} exit=${totals.exitDiscountUsed}`
  );

  try {
    let customer;
    if (customerEmail) {
      const existing = await stripe.customers.list({ email: customerEmail, limit: 1 });
      customer = existing.data[0] ?? await stripe.customers.create({
        email: customerEmail,
        name:  customerName || '',
        metadata: {
          plan: planKey,
          hasBump: String(Boolean(hasBump)),
          country,
          coupon_code: totals.couponApplied?.code || '',
        },
      });
    }

    const paymentIntent = await stripe.paymentIntents.create({
      amount:   totals.totalAmount,
      currency: cur,
      customer: customer?.id,
      automatic_payment_methods: { enabled: true },
      metadata: {
        plan:             planKey,
        country,
        hasBump:          String(Boolean(hasBump)),
        exitDiscount:     String(totals.exitDiscountUsed),
        original_amount:  String(totals.subtotalAmount),
        discount_amount:  String(totals.discountAmount),
        coupon_code:      totals.couponApplied?.code || '',
        influencer_id:    totals.couponApplied?.influencerId || '',
        utm_source:       String(utmSource || '').slice(0, 100),
        utm_campaign:     String(utmCampaign || '').slice(0, 100),
        utm_content:      String(utmContent || '').slice(0, 100),
        customerEmail:    customerEmail || '',
        customerName:     customerName  || '',
        has_photo:        babyPhotoUrls.length > 0 ? 'true' : 'false',
        themes_count:     String(themesSelected.length),
      },
      description: `SnapiBaby – ${planKey.charAt(0).toUpperCase() + planKey.slice(1)} Plan`
        + (totals.couponApplied ? ` (${totals.couponApplied.code})` : ''),
    });

    return {
      statusCode: 200,
      headers: HEADERS,
      body: JSON.stringify({
        clientSecret:    paymentIntent.client_secret,
        customerId:      customer?.id || null,
        intentId:        paymentIntent.id,
        currency:        cur,
        symbol:          pricing.symbol,
        country,
        amount:          totals.totalAmount,
        planAmount:      totals.planAmount,
        bumpAmount:      totals.bumpAmount,
        discountAmount:  totals.discountAmount,
        planDisplay:     totals.planDisplay,
        bumpDisplay:     totals.bumpDisplay,
        discountDisplay: totals.discountDisplay,
        totalDisplay:    totals.totalDisplay,
        couponApplied:   totals.couponApplied ? {
          code:          totals.couponApplied.code,
          discountType:  totals.couponApplied.discountType,
          discountValue: totals.couponApplied.discountValue,
          discountDisplay: totals.couponApplied.discountDisplay,
          discountLabel: totals.couponApplied.discountType === 'fixed'
            ? `${pricing.symbol}${Number(totals.couponApplied.discountValue).toFixed(2)} OFF`
            : `${Number(totals.couponApplied.discountValue)}% OFF`,
        } : null,
        couponError,
      }),
    };

  } catch (err) {
    console.error('create-payment-intent error:', err.message);
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ error: err.message }) };
  }
};
