// ============================================================
// NETLIFY FUNCTION: create-order
// URL: /.netlify/functions/create-order  (POST)
//
// Creates an order in Supabase using the SERVICE ROLE KEY.
// Busca os dados reais do PaymentIntent no Stripe (preço, moeda,
// cupom, influencer) para evitar manipulação no frontend.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');
const { resolveCountry, getPricingForCountry, toDisplay } = require('./lib/pricing');
const { normalizeCouponCode, validateCoupon, calculateCommission } = require('./lib/coupons');

const SUPABASE_URL     = process.env.SUPABASE_URL;
const SUPABASE_SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const STRIPE_SECRET    = process.env.STRIPE_SECRET_KEY;

const db     = createClient(SUPABASE_URL, SUPABASE_SERVICE);
const stripe = STRIPE_SECRET ? new Stripe(STRIPE_SECRET) : null;

const HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json'
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };
  if (event.httpMethod !== 'POST')    return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };

  let body;
  try { body = JSON.parse(event.body); }
  catch { return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Invalid JSON' }) }; }

  const {
    customerName,
    customerEmail,
    plan,
    basePrice,
    bumpAdded,
    totalPaid,
    stripePaymentIntent,
    stripeCustomerId,
    stripePaymentMethod,
    themesSelected,
    babyPhotoUrls,
    couponCode,
    country: bodyCountry,
    utmSource,
    utmCampaign,
    utmContent,
  } = body;

  if (!plan || !stripePaymentIntent) {
    return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Missing required fields (plan or stripePaymentIntent)' }) };
  }

  // Idempotência: se o pedido para este PaymentIntent já existe, retorna ele
  const { data: existingOrder } = await db
    .from('orders')
    .select('id, order_number')
    .eq('stripe_payment_intent', stripePaymentIntent)
    .maybeSingle();

  if (existingOrder) {
    console.log(`create-order: idempotent hit for PI ${stripePaymentIntent} → ${existingOrder.order_number}`);
    return {
      statusCode: 200,
      headers: HEADERS,
      body: JSON.stringify({ id: existingOrder.id, order_number: existingOrder.order_number, existing: true })
    };
  }

  const finalEmail = customerEmail || `customer_${stripePaymentIntent.slice(-8)}@snapibaby.me`;
  const finalName  = customerName  || 'Valued Customer';

  // Busca PaymentIntent real no Stripe (source of truth para valor/moeda/cupom)
  let pi = null;
  if (stripe) {
    try {
      pi = await stripe.paymentIntents.retrieve(stripePaymentIntent);
    } catch (e) {
      console.warn('create-order: could not retrieve Stripe PI:', e.message);
    }
  }

  const meta = pi?.metadata || {};
  const resolvedCountry = (meta.country || resolveCountry(event.headers, bodyCountry)).toUpperCase();
  const pricing         = getPricingForCountry(resolvedCountry);
  const currency        = (pi?.currency || pricing.currency || 'usd').toLowerCase();
  const resolvedPlan    = ['starter', 'classic', 'premium'].includes(meta.plan || plan) ? (meta.plan || plan) : 'premium';
  const resolvedBump    = meta.hasBump !== undefined ? meta.hasBump === 'true' : Boolean(bumpAdded);
  const exitDiscount    = meta.exitDiscount === 'true';

  const verifiedBasePrice = meta.original_amount
    ? toDisplay(Number(meta.original_amount), currency)
    : (Number(basePrice) || toDisplay(pricing.plans[resolvedPlan] + (resolvedBump ? pricing.bump : 0), currency));

  const verifiedTotalPaid = pi?.amount
    ? toDisplay(Number(pi.amount), currency)
    : (Number(totalPaid) || 0);

  const verifiedDiscountAmount = meta.discount_amount
    ? toDisplay(Number(meta.discount_amount), currency)
    : Math.max(0, Number((verifiedBasePrice - verifiedTotalPaid).toFixed(2)));

  // Resolver influencer/cupom preferindo metadata do Stripe PI (validado server-side)
  const rawCoupon = meta.coupon_code || couponCode || '';
  const cleanedCoupon = normalizeCouponCode(rawCoupon);
  let influencer = null;

  if (meta.influencer_id) {
    const { data: infById } = await db
      .from('influencers')
      .select('id, name, coupon_code, commission_percent')
      .eq('id', meta.influencer_id)
      .maybeSingle();
    influencer = infById || null;
  } else if (cleanedCoupon) {
    // Fallback somente se PI não tinha influencer_id gravado (ex: pedido antigo)
    const check = await validateCoupon(db, cleanedCoupon);
    if (check.valid) influencer = check.influencer;
  }

  const commissionPercent = influencer ? Number(influencer.commission_percent) || 0 : 0;
  const commissionAmount  = influencer ? calculateCommission(verifiedTotalPaid, commissionPercent) : 0;
  const paymentStatus     = pi?.status === 'succeeded' ? 'paid' : 'pending';
  const shouldCountNow    = paymentStatus === 'paid' && Boolean(influencer);

  console.log(
    `create-order: ${finalEmail}, plan=${resolvedPlan}, pi=${stripePaymentIntent}, ` +
    `status=${paymentStatus}, total=${verifiedTotalPaid} ${currency}, coupon=${influencer?.coupon_code || 'none'}`
  );

  try {
    const { data, error } = await db
      .from('orders')
      .insert({
        customer_name:         finalName,
        customer_email:        finalEmail,
        plan:                  resolvedPlan,
        base_price:            verifiedBasePrice,
        bump_added:            resolvedBump,
        total_paid:            verifiedTotalPaid,
        country:               resolvedCountry,
        currency,
        discount_amount:       verifiedDiscountAmount,
        coupon_code:           influencer?.coupon_code || (cleanedCoupon || null),
        influencer_id:         influencer?.id || null,
        influencer_name:       influencer?.name || null,
        commission_percent:    commissionPercent,
        commission_amount:     commissionAmount,
        commission_status:     influencer ? 'pending' : 'pending',
        utm_source:            meta.utm_source   || utmSource   || null,
        utm_campaign:          meta.utm_campaign || utmCampaign || null,
        utm_content:           meta.utm_content  || utmContent  || null,
        exit_discount:         exitDiscount,
        coupon_counted:        shouldCountNow,
        stripe_payment_intent: stripePaymentIntent,
        stripe_customer_id:    pi?.customer || stripeCustomerId || null,
        stripe_payment_method: pi?.payment_method || stripePaymentMethod || null,
        payment_status:        paymentStatus,
        themes_selected:       themesSelected || [],
        baby_photo_urls:       babyPhotoUrls  || [],
        generation_status:     'pending'
      })
      .select('id, order_number')
      .single();

    if (error) {
      console.error('Supabase insert error:', error.message, error.details);
      return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ error: error.message }) };
    }

    if (shouldCountNow) {
      const { error: rpcErr } = await db.rpc('increment_coupon_uses', { p_influencer_id: influencer.id });
      if (rpcErr) console.warn('increment_coupon_uses failed:', rpcErr.message);
    }

    console.log(`Order created: ${data.order_number} (${data.id})`);
    return {
      statusCode: 200,
      headers: HEADERS,
      body: JSON.stringify({ id: data.id, order_number: data.order_number })
    };

  } catch (err) {
    console.error('create-order error:', err.message);
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ error: err.message }) };
  }
};
