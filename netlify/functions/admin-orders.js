// ============================================================
// NETLIFY FUNCTION: admin-orders
// URL: /.netlify/functions/admin-orders (GET / PATCH)
// Lista pedidos com filtros, KPIs de atribuição e controle de status.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { verifyAdminRequest } = require('./lib/auth');

const HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key',
  'Access-Control-Allow-Methods': 'GET, PATCH, OPTIONS',
  'Content-Type': 'application/json',
};

function addByCurrency(map, currency, amount) {
  const cur = (currency || 'usd').toLowerCase();
  map[cur] = Number(((map[cur] || 0) + (Number(amount) || 0)).toFixed(2));
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };

  const auth = verifyAdminRequest(event);
  if (!auth.ok) {
    return { statusCode: auth.statusCode, headers: HEADERS, body: JSON.stringify({ error: auth.error }) };
  }

  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  try {
    // ── GET: listar pedidos + resumo global ──
    if (event.httpMethod === 'GET') {
      const qs = event.queryStringParameters || {};
      const limit = Math.min(500, Math.max(10, parseInt(qs.limit || '200', 10)));

      let query = db
        .from('orders')
        .select('id, created_at, order_number, customer_name, customer_email, plan, base_price, bump_added, upsell_added, downsell_added, discount_amount, total_paid, country, currency, coupon_code, influencer_id, influencer_name, commission_percent, commission_amount, commission_status, utm_source, utm_campaign, utm_content, payment_status, generation_status, exit_discount, themes_selected, notes, stripe_payment_intent')
        .order('created_at', { ascending: false })
        .limit(limit);

      if (qs.influencer_id === 'organic') {
        query = query.is('influencer_id', null);
      } else if (qs.influencer_id) {
        query = query.eq('influencer_id', qs.influencer_id);
      }
      if (qs.coupon_code)       query = query.eq('coupon_code', qs.coupon_code.toUpperCase());
      if (qs.payment_status)    query = query.eq('payment_status', qs.payment_status);
      if (qs.commission_status) query = query.eq('commission_status', qs.commission_status);
      if (qs.date_from)         query = query.gte('created_at', new Date(qs.date_from).toISOString());
      if (qs.date_to) {
        const end = new Date(qs.date_to);
        end.setHours(23, 59, 59, 999);
        query = query.lte('created_at', end.toISOString());
      }

      const { data: rows, error } = await query;
      if (error) throw error;

      let orders = rows || [];

      if (qs.search) {
        const q = qs.search.trim().toLowerCase();
        orders = orders.filter(o =>
          (o.order_number || '').toLowerCase().includes(q) ||
          (o.customer_name || '').toLowerCase().includes(q) ||
          (o.customer_email || '').toLowerCase().includes(q) ||
          (o.coupon_code || '').toLowerCase().includes(q) ||
          (o.influencer_name || '').toLowerCase().includes(q)
        );
      }

      // KPIs sobre o conjunto filtrado
      const summary = {
        total_orders: orders.length,
        paid_orders: 0,
        pending_orders: 0,
        refunded_orders: 0,
        influencer_paid_orders: 0,
        organic_paid_orders: 0,
        revenue_by_currency: {},
        influencer_revenue_by_currency: {},
        discount_by_currency: {},
        commission_pending_by_currency: {},
        commission_paid_by_currency: {},
      };

      for (const o of orders) {
        if (o.payment_status === 'paid') {
          summary.paid_orders += 1;
          addByCurrency(summary.revenue_by_currency, o.currency, o.total_paid);
          addByCurrency(summary.discount_by_currency, o.currency, o.discount_amount);
          if (o.influencer_id) {
            summary.influencer_paid_orders += 1;
            addByCurrency(summary.influencer_revenue_by_currency, o.currency, o.total_paid);
            if (o.commission_status === 'paid') {
              addByCurrency(summary.commission_paid_by_currency, o.currency, o.commission_amount);
            } else if (o.commission_status !== 'cancelled') {
              addByCurrency(summary.commission_pending_by_currency, o.currency, o.commission_amount);
            }
          } else {
            summary.organic_paid_orders += 1;
          }
        } else if (o.payment_status === 'pending') {
          summary.pending_orders += 1;
        } else if (o.payment_status === 'refunded') {
          summary.refunded_orders += 1;
        }
      }

      return { statusCode: 200, headers: HEADERS, body: JSON.stringify({ orders, summary }) };
    }

    // ── PATCH: atualizar status de comissão / pagamento / notas ──
    if (event.httpMethod === 'PATCH') {
      const body = JSON.parse(event.body || '{}');
      const { id, commission_status, payment_status, notes } = body;
      if (!id) return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Order ID é obrigatório.' }) };

      const updates = {};
      if (commission_status !== undefined) {
        if (!['pending', 'paid', 'cancelled'].includes(commission_status)) {
          return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'commission_status inválido.' }) };
        }
        updates.commission_status = commission_status;
      }
      if (payment_status !== undefined) {
        if (!['pending', 'paid', 'failed', 'refunded'].includes(payment_status)) {
          return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'payment_status inválido.' }) };
        }
        updates.payment_status = payment_status;
        if (payment_status === 'refunded' && commission_status === undefined) {
          updates.commission_status = 'cancelled';
        }
      }
      if (notes !== undefined) updates.notes = notes ? String(notes).trim() : null;

      if (Object.keys(updates).length === 0) {
        return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Nenhum campo para atualizar.' }) };
      }

      const { data, error } = await db
        .from('orders')
        .update(updates)
        .eq('id', id)
        .select('id, order_number, payment_status, commission_status, notes')
        .single();

      if (error) throw error;
      return { statusCode: 200, headers: HEADERS, body: JSON.stringify({ order: data }) };
    }

    return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };

  } catch (err) {
    console.error('admin-orders error:', err.message);
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ error: err.message }) };
  }
};
