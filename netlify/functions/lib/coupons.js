// ============================================================
// SHARED LIB: coupons.js
// Validação server-side de cupons de influencers + cálculo de desconto/comissão
// ============================================================

const { isZeroDecimal, toDisplay, minStripeAmount } = require('./pricing');

const FIXED_INFLUENCER_DISCOUNT_PERCENT = 10;

function normalizeCouponCode(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
}

/**
 * Busca e valida um cupom na tabela `influencers` do Supabase.
 * Retorna { valid: true, influencer } ou { valid: false, reason }.
 */
async function validateCoupon(db, rawCode) {
  const code = normalizeCouponCode(rawCode);
  if (!code) {
    return { valid: false, reason: 'Please enter a coupon code.' };
  }

  if (!db) {
    return { valid: false, reason: 'Coupon service unavailable.' };
  }

  const { data: influencer, error } = await db
    .from('influencers')
    .select('*')
    .eq('coupon_code', code)
    .maybeSingle();

  if (error) {
    console.error('validateCoupon DB error:', error.message);
    return { valid: false, reason: 'Could not validate coupon right now.' };
  }

  if (!influencer) {
    return { valid: false, reason: 'Coupon code not found.' };
  }

  if (!influencer.active) {
    return { valid: false, reason: 'This coupon is no longer active.' };
  }

  if (influencer.expires_at && new Date(influencer.expires_at).getTime() < Date.now()) {
    return { valid: false, reason: 'This coupon has expired.' };
  }

  if (influencer.max_uses !== null && influencer.max_uses !== undefined && influencer.uses_count >= influencer.max_uses) {
    return { valid: false, reason: 'This coupon has reached its usage limit.' };
  }

  return { valid: true, influencer };
}

/**
 * Calcula desconto e total final em unidade mínima do Stripe.
 * Se cupom válido for aplicado, ele tem prioridade sobre o exitDiscount (não acumula).
 */
function calculateOrderTotals({ planAmount, bumpAmount, hasBump, currency, influencer, exitDiscount }) {
  const zeroDec = isZeroDecimal(currency);
  const subtotalAmount = planAmount + (hasBump ? bumpAmount : 0);
  const minAmount = minStripeAmount(currency);

  let discountAmount = 0;
  let couponApplied = null;
  let exitDiscountUsed = false;

  if (influencer) {
    const pct = FIXED_INFLUENCER_DISCOUNT_PERCENT;
    discountAmount = Math.round(subtotalAmount * (pct / 100));

    if (subtotalAmount - discountAmount < minAmount) {
      discountAmount = Math.max(0, subtotalAmount - minAmount);
    }

    couponApplied = {
      code: influencer.coupon_code,
      influencerId: influencer.id,
      influencerName: influencer.name,
      discountType: 'percent',
      discountValue: pct,
      commissionPercent: Number(influencer.commission_percent) || 0,
      discountAmount,
      discountDisplay: toDisplay(discountAmount, currency),
    };
  } else if (exitDiscount === true) {
    discountAmount = Math.round(subtotalAmount * 0.1);
    if (subtotalAmount - discountAmount < minAmount) {
      discountAmount = Math.max(0, subtotalAmount - minAmount);
    }
    exitDiscountUsed = true;
  }

  const totalAmount = Math.max(minAmount, subtotalAmount - discountAmount);

  return {
    planAmount,
    bumpAmount,
    subtotalAmount,
    discountAmount,
    totalAmount,
    planDisplay: toDisplay(planAmount, currency),
    bumpDisplay: toDisplay(bumpAmount, currency),
    subtotalDisplay: toDisplay(subtotalAmount, currency),
    discountDisplay: toDisplay(discountAmount, currency),
    totalDisplay: toDisplay(totalAmount, currency),
    couponApplied,
    exitDiscountUsed,
  };
}

function calculateCommission(totalDisplay, commissionPercent) {
  const pct = Number(commissionPercent) || 0;
  const total = Number(totalDisplay) || 0;
  if (pct <= 0 || total <= 0) return 0;
  return Number(((total * pct) / 100).toFixed(2));
}

module.exports = {
  FIXED_INFLUENCER_DISCOUNT_PERCENT,
  normalizeCouponCode,
  validateCoupon,
  calculateOrderTotals,
  calculateCommission,
};
