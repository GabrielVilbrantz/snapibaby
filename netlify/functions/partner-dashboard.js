// ============================================================
// NETLIFY FUNCTION: partner-dashboard
// URL: /.netlify/functions/partner-dashboard (GET)
// Retorna apenas os pedidos, comissões e pagamentos da parceira logada.
// Não expõe email ou dados sensíveis das clientes.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { verifyPartnerRequest } = require('./lib/auth');

const HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Content-Type': 'application/json',
};

function addByCurrency(map, currency, amount) {
  const cur = (currency || 'usd').toLowerCase();
  map[cur] = Number(((map[cur] || 0) + (Number(amount) || 0)).toFixed(2));
}

function maskCustomerName(name) {
  const cleaned = String(name || '').trim();
  if (!cleaned || cleaned.toLowerCase() === 'valued customer') return 'Cliente';
  const parts = cleaned.split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };
  if (event.httpMethod !== 'GET')     return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };

  const auth = verifyPartnerRequest(event);
  if (!auth.ok) {
    return { statusCode: auth.statusCode, headers: HEADERS, body: JSON.stringify({ error: auth.error }) };
  }

  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const infId = auth.influencerId;

  try {
    const [
      { data: partner, error: pErr },
      { data: orders,  error: oErr },
      { data: payouts, error: payErr },
    ] = await Promise.all([
      db
        .from('influencers')
        .select('id, name, handle, platform, coupon_code, commission_percent, active, max_uses, uses_count, expires_at, created_at')
        .eq('id', infId)
        .maybeSingle(),
      db
        .from('orders')
        .select('id, order_number, created_at, customer_name, plan, bump_added, upsell_added, total_paid, discount_amount, currency, payment_status, commission_percent, commission_amount, commission_status')
        .eq('influencer_id', infId)
        .order('created_at', { ascending: false })
        .limit(500),
      db
        .from('commission_payouts')
        .select('id, paid_at, amount, currency, method, reference')
        .eq('influencer_id', infId)
        .order('paid_at', { ascending: false })
        .limit(200),
    ]);

    if (pErr) throw pErr;
    if (oErr) throw oErr;
    if (payErr) throw payErr;

    if (!partner) {
      return { statusCode: 401, headers: HEADERS, body: JSON.stringify({ error: 'Conta não encontrada.' }) };
    }

    const summary = {
      paid_orders: 0,
      pending_orders: 0,
      refunded_orders: 0,
      revenue_by_currency: {},
      discount_by_currency: {},
      commission_pending_by_currency: {},
      commission_paid_by_currency: {},
      commission_total_by_currency: {},
      payouts_by_currency: {},
      last_sale_at: null,
    };

    const safeOrders = (orders || []).map(o => {
      if (o.payment_status === 'paid') {
        summary.paid_orders += 1;
        addByCurrency(summary.revenue_by_currency, o.currency, o.total_paid);
        addByCurrency(summary.discount_by_currency, o.currency, o.discount_amount);
        if (o.commission_status === 'paid') {
          addByCurrency(summary.commission_paid_by_currency, o.currency, o.commission_amount);
          addByCurrency(summary.commission_total_by_currency, o.currency, o.commission_amount);
        } else if (o.commission_status !== 'cancelled') {
          addByCurrency(summary.commission_pending_by_currency, o.currency, o.commission_amount);
          addByCurrency(summary.commission_total_by_currency, o.currency, o.commission_amount);
        }
        if (!summary.last_sale_at || new Date(o.created_at) > new Date(summary.last_sale_at)) {
          summary.last_sale_at = o.created_at;
        }
      } else if (o.payment_status === 'pending') {
        summary.pending_orders += 1;
      } else if (o.payment_status === 'refunded') {
        summary.refunded_orders += 1;
      }

      return {
        id: o.id,
        order_number: o.order_number,
        created_at: o.created_at,
        customer_label: maskCustomerName(o.customer_name),
        plan: o.plan,
        bump_added: Boolean(o.bump_added),
        upsell_added: Boolean(o.upsell_added),
        total_paid: o.total_paid,
        discount_amount: o.discount_amount,
        currency: o.currency || 'usd',
        payment_status: o.payment_status,
        commission_percent: o.commission_percent,
        commission_amount: o.commission_amount,
        commission_status: o.commission_status,
      };
    });

    for (const p of (payouts || [])) {
      addByCurrency(summary.payouts_by_currency, p.currency, p.amount);
    }

    return {
      statusCode: 200,
      headers: HEADERS,
      body: JSON.stringify({
        partner,
        summary,
        orders: safeOrders,
        payouts: payouts || [],
      }),
    };
  } catch (err) {
    console.error('partner-dashboard error:', err.message);
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ error: 'Erro ao carregar dados do portal.' }) };
  }
};
