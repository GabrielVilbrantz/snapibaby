// ============================================================
// NETLIFY FUNCTION: stripe-webhook
// URL: /.netlify/functions/stripe-webhook (POST)
//
// CRITICAL: Must return 200 to Stripe within 10 seconds.
// Verifies event, updates DB (including influencer attribution,
// commission & coupon usage counter idempotently), sends email,
// and triggers process-order-background async.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');
const { toDisplay } = require('./lib/pricing');
const { calculateCommission } = require('./lib/coupons');

const SUPABASE_URL          = process.env.SUPABASE_URL;
const SUPABASE_SERVICE      = process.env.SUPABASE_SERVICE_ROLE_KEY;
const STRIPE_SECRET         = process.env.STRIPE_SECRET_KEY;
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
const RESEND_API_KEY        = process.env.RESEND_API_KEY;
const SITE_URL              = 'https://snapibaby.netlify.app';

const stripe = new Stripe(STRIPE_SECRET);
const db     = createClient(SUPABASE_URL, SUPABASE_SERVICE);

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  // ── 1. Verify Stripe signature ──────────────────────────────
  let stripeEvent;
  try {
    const rawBody = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;

    stripeEvent = stripe.webhooks.constructEvent(
      rawBody,
      event.headers['stripe-signature'],
      STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('Webhook signature failed:', err.message);
    return { statusCode: 400, body: `Webhook Error: ${err.message}` };
  }

  // ── 2. Only handle payment_intent.succeeded ─────────────────
  if (stripeEvent.type === 'payment_intent.refunded' || stripeEvent.type === 'charge.refunded') {
    // Caso reembolso futuro seja adicionado ao webhook, marca pedido & cancela comissão
    try {
      const obj = stripeEvent.data.object;
      const piId = obj.payment_intent || obj.id;
      if (piId) {
        await db.from('orders')
          .update({ payment_status: 'refunded', commission_status: 'cancelled' })
          .eq('stripe_payment_intent', piId);
      }
    } catch (e) {
      console.error('Refund webhook error:', e.message);
    }
    return { statusCode: 200, body: JSON.stringify({ received: true }) };
  }

  if (stripeEvent.type !== 'payment_intent.succeeded') {
    return { statusCode: 200, body: JSON.stringify({ received: true }) };
  }

  const paymentIntent = stripeEvent.data.object;
  const piId          = paymentIntent.id;
  const meta          = paymentIntent.metadata || {};

  console.log('Payment succeeded:', piId, 'type:', meta.type || 'main');

  // ── UPSELL / DOWNSELL ──────────────────────────────────────
  if (meta.type === 'upsell' || meta.type === 'downsell') {
    const orderId     = meta.order_id;
    const extraThemes = (meta.extra_themes || '').split(',').filter(Boolean);

    if (!orderId || !extraThemes.length) {
      console.warn('Upsell PI missing order_id or extra_themes');
      return { statusCode: 200, body: JSON.stringify({ received: true }) };
    }

    try {
      const { data: existingOrder } = await db
        .from('orders')
        .select('total_paid, currency, influencer_id, commission_percent, upsell_added, downsell_added')
        .eq('id', orderId)
        .maybeSingle();

      const updateFields = {
        upsell_themes:     extraThemes,
        upsell_added:      meta.type === 'upsell',
        downsell_added:    meta.type === 'downsell',
        generation_status: 'processing'
      };

      // Atualiza total_paid e comissão caso o upsell ainda não tenha sido somado
      const alreadyMarked = meta.type === 'upsell' ? existingOrder?.upsell_added : existingOrder?.downsell_added;
      if (existingOrder && !alreadyMarked) {
        const extraDisplay = toDisplay(Number(paymentIntent.amount || 0), paymentIntent.currency || existingOrder.currency || 'usd');
        const newTotal = Number((Number(existingOrder.total_paid || 0) + extraDisplay).toFixed(2));
        updateFields.total_paid = newTotal;
        if (existingOrder.influencer_id && Number(existingOrder.commission_percent) > 0) {
          updateFields.commission_amount = calculateCommission(newTotal, existingOrder.commission_percent);
        }
      }

      await db.from('orders').update(updateFields).eq('id', orderId);
      console.log(`Upsell marked for order ${orderId}, themes: ${extraThemes.join(', ')}`);

      triggerProcessOrder(orderId, 'upsell').catch(e =>
        console.error('Failed to trigger upsell process-order:', e.message)
      );
    } catch (e) {
      console.error('Upsell webhook error:', e.message);
    }

    return { statusCode: 200, body: JSON.stringify({ received: true }) };
  }

  // ── MAIN ORDER ────────────────────────────────────────────
  try {
    let order = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { data, error: fetchErr } = await db
        .from('orders')
        .select('*')
        .eq('stripe_payment_intent', piId)
        .single();

      if (!fetchErr && data) { order = data; break; }

      if (attempt < 3) {
        console.warn(`Order not found (attempt ${attempt}/3) for PI ${piId}. Retrying in 1s...`);
        await new Promise(r => setTimeout(r, 1000));
      } else {
        console.warn('Order not found after 3 attempts for PI:', piId, fetchErr?.message,
          '— Frontend fallback will trigger generation after 90s.');
      }
    }

    if (order) {
      const piCurrency = (paymentIntent.currency || order.currency || 'usd').toLowerCase();
      const verifiedTotal = toDisplay(Number(paymentIntent.amount || 0), piCurrency);
      const updatePayload = {
        payment_status:    'paid',
        generation_status: 'processing',
        currency:          piCurrency,
        total_paid:        verifiedTotal || order.total_paid,
      };

      if (meta.country && !order.country) updatePayload.country = meta.country;
      if (meta.discount_amount && !Number(order.discount_amount)) {
        updatePayload.discount_amount = toDisplay(Number(meta.discount_amount), piCurrency);
      }
      if (meta.utm_source && !order.utm_source)     updatePayload.utm_source = meta.utm_source;
      if (meta.utm_campaign && !order.utm_campaign) updatePayload.utm_campaign = meta.utm_campaign;
      if (meta.utm_content && !order.utm_content)   updatePayload.utm_content = meta.utm_content;

      // Garantir vínculo de cupom/influencer vindo da metadata do Stripe
      let influencerIdToCount = order.influencer_id || meta.influencer_id || null;
      if (influencerIdToCount && (!order.influencer_id || !Number(order.commission_amount))) {
        const { data: inf } = await db
          .from('influencers')
          .select('id, name, coupon_code, commission_percent')
          .eq('id', influencerIdToCount)
          .maybeSingle();

        if (inf) {
          updatePayload.influencer_id      = inf.id;
          updatePayload.influencer_name    = inf.name;
          updatePayload.coupon_code        = inf.coupon_code;
          updatePayload.commission_percent = Number(inf.commission_percent) || 0;
          updatePayload.commission_amount  = calculateCommission(updatePayload.total_paid, inf.commission_percent);
        } else {
          influencerIdToCount = null;
        }
      }

      // Atualiza contador de uso do cupom apenas 1 vez por pedido
      const shouldIncrementCoupon = Boolean(influencerIdToCount && !order.coupon_counted);
      if (shouldIncrementCoupon) {
        updatePayload.coupon_counted = true;
      }

      await db.from('orders').update(updatePayload).eq('id', order.id);

      if (shouldIncrementCoupon) {
        const { error: rpcErr } = await db.rpc('increment_coupon_uses', { p_influencer_id: influencerIdToCount });
        if (rpcErr) console.warn('Webhook increment_coupon_uses failed:', rpcErr.message);
      }

      sendConfirmationEmail(order).catch(err =>
        console.error('Confirmation email failed:', err.message)
      );

      triggerProcessOrder(order.id, 'main').catch(e =>
        console.error('Failed to trigger process-order:', e.message)
      );

      console.log(`Order ${order.order_number} marked paid — generation triggered async`);
    }
  } catch (err) {
    console.error('Webhook handler error (returning 200 anyway):', err.message);
  }

  return { statusCode: 200, body: JSON.stringify({ received: true }) };
};

async function triggerProcessOrder(orderId, type = 'main') {
  const url = `${SITE_URL}/.netlify/functions/process-order-background`;
  try {
    const res = await Promise.race([
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, type })
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000))
    ]);
    console.log(`process-order-background triggered for order ${orderId} (type=${type}), status=${res.status}`);
  } catch (e) {
    console.error('triggerProcessOrder error:', e.message);
  }
}

async function sendConfirmationEmail(order) {
  if (!RESEND_API_KEY) return;

  const name = order.customer_name || 'there';
  const plan = (order.plan || 'starter').charAt(0).toUpperCase() + (order.plan || 'starter').slice(1);

  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="font-family:Inter,Arial,sans-serif;background:#f8f9fa;margin:0;padding:20px;">
  <div style="max-width:600px;margin:0 auto;background:white;border-radius:20px;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,0.08);">
    <div style="background:linear-gradient(135deg,#ff4d6d,#ff8fa3);padding:32px 24px;text-align:center;">
      <h1 style="color:white;margin:0;font-size:24px;">🍼 SnapiBaby</h1>
      <p style="color:rgba(255,255,255,0.9);margin:8px 0 0;font-size:15px;">Payment confirmed — we're creating your portraits!</p>
    </div>
    <div style="padding:32px 24px;">
      <h2 style="color:#2d3142;margin:0 0 12px;">Hi ${name}! 🎉</h2>
      <p style="color:#6b7280;margin:0 0 20px;line-height:1.6;">
        We received your payment and our AI is already working on <strong>${name}'s portraits</strong>.
        You'll receive another email with your photos as soon as they're ready — usually within 15–30 minutes.
      </p>
      <div style="background:#fff8f0;border-radius:12px;padding:20px;margin-bottom:24px;border-left:4px solid #ff4d6d;">
        <p style="margin:0;font-size:14px;color:#7a3800;">
          📦 <strong>Plan:</strong> ${plan}<br>
          🔢 <strong>Order:</strong> ${order.order_number || 'Processing...'}<br>
          ⏱️ <strong>Estimated time:</strong> 15–30 minutes
        </p>
      </div>
      <p style="color:#9ca3af;font-size:13px;line-height:1.5;">
        View your portraits as they're generated:<br>
        <a href="${SITE_URL}/success.html?order_id=${order.id}" style="color:#ff4d6d;font-weight:700;">
          Tap here to open your portrait gallery →
        </a>
      </p>
      <div style="margin-top:24px;text-align:center;padding-top:24px;border-top:1px solid #f0f0f0;">
        <p style="color:#9ca3af;font-size:12px;margin:0;">
          © 2026 SnapiBaby · Made with ❤️ for moms worldwide<br>
          <a href="${SITE_URL}" style="color:#ff4d6d;">snapibaby.netlify.app</a>
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;

  const res = await fetch('https://api.resend.com/emails', {
    method:  'POST',
    headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from:    'SnapiBaby <hello@snapibaby.com>',
      to:      [order.customer_email],
      subject: `✅ We got your order, ${name}! Portraits coming soon`,
      html
    })
  });

  if (!res.ok) throw new Error(`Resend error: ${await res.text()}`);
  console.log('Confirmation email sent to:', order.customer_email);
}
