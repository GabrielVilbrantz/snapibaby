// ============================================================
// SHARED LIB: upsell.js
// Aplicação idempotente e sem race condition de upsell/downsell
// no pedido, somando total_paid e recalculando comissão.
// ============================================================

const { toDisplay } = require('./pricing');
const { calculateCommission } = require('./coupons');

/**
 * Aplica um upsell ou downsell pago ao pedido de forma atômica.
 * Garante que o valor extra e a comissão sejam somados APENAS 1 VEZ,
 * mesmo que charge-upsell.js e stripe-webhook.js rodem juntos.
 */
async function applyUpsellToOrder(db, {
  orderId,
  type,
  extraThemes = [],
  amount = 0,
  currency = null,
  setProcessing = false,
}) {
  if (!db || !orderId) return { applied: false, reason: 'missing_args' };

  const isUpsell = type !== 'downsell';
  const flagCol  = isUpsell ? 'upsell_added' : 'downsell_added';

  const { data: existingOrder, error: readErr } = await db
    .from('orders')
    .select('total_paid, currency, influencer_id, commission_percent, upsell_added, downsell_added, upsell_themes')
    .eq('id', orderId)
    .maybeSingle();

  if (readErr || !existingOrder) {
    return { applied: false, reason: readErr?.message || 'order_not_found' };
  }

  // Se já foi marcado anteriormente, não soma de novo
  if (existingOrder[flagCol] === true) {
    if (setProcessing) {
      await db.from('orders')
        .update({ generation_status: 'processing' })
        .eq('id', orderId);
    }
    return { applied: false, alreadyMarked: true };
  }

  const orderCurrency = (currency || existingOrder.currency || 'usd').toLowerCase();
  const extraDisplay  = toDisplay(Number(amount || 0), orderCurrency);
  const newTotal      = Number((Number(existingOrder.total_paid || 0) + extraDisplay).toFixed(2));
  const currentThemes = Array.isArray(existingOrder.upsell_themes) ? existingOrder.upsell_themes : [];
  const mergedThemes  = Array.from(new Set([...currentThemes, ...extraThemes.filter(Boolean)]));

  const updateFields = {
    [flagCol]:     true,
    upsell_themes: mergedThemes,
    total_paid:    newTotal,
  };

  if (setProcessing) {
    updateFields.generation_status = 'processing';
  }

  if (existingOrder.influencer_id && Number(existingOrder.commission_percent) > 0) {
    updateFields.commission_amount = calculateCommission(newTotal, existingOrder.commission_percent);
  }

  // UPDATE condicional atômico: só vence se flagCol ainda for false ou null
  const { data: updated, error: updErr } = await db
    .from('orders')
    .update(updateFields)
    .eq('id', orderId)
    .or(`${flagCol}.is.null,${flagCol}.eq.false`)
    .select('id, total_paid, commission_amount')
    .maybeSingle();

  if (updErr) {
    return { applied: false, error: updErr.message };
  }

  if (!updated) {
    // Outro processo (webhook ou charge-upsell) aplicou no mesmo instante
    if (setProcessing) {
      await db.from('orders')
        .update({ generation_status: 'processing' })
        .eq('id', orderId);
    }
    return { applied: false, alreadyMarked: true };
  }

  return {
    applied: true,
    total_paid: updated.total_paid,
    commission_amount: updated.commission_amount,
    extra_display: extraDisplay,
  };
}

module.exports = {
  applyUpsellToOrder,
};
