// ============================================================
// NETLIFY FUNCTION: admin-payouts
// URL: /.netlify/functions/admin-payouts (GET / POST)
// Registra pagamentos de comissão feitos às mães/influencers.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { verifyAdminRequest } = require('./lib/auth');

const HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json',
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };

  const auth = verifyAdminRequest(event);
  if (!auth.ok) {
    return { statusCode: auth.statusCode, headers: HEADERS, body: JSON.stringify({ error: auth.error }) };
  }

  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  try {
    if (event.httpMethod === 'GET') {
      const { data: payouts, error } = await db
        .from('commission_payouts')
        .select('*, influencers(name, handle, coupon_code, platform)')
        .order('paid_at', { ascending: false })
        .limit(200);

      if (error) throw error;
      return { statusCode: 200, headers: HEADERS, body: JSON.stringify({ payouts: payouts || [] }) };
    }

    if (event.httpMethod === 'POST') {
      const body = JSON.parse(event.body || '{}');
      const {
        influencer_id,
        amount,
        currency = 'usd',
        method = 'pix',
        reference = '',
        notes = '',
        mark_orders_paid = true,
      } = body;

      const parsedAmount = Number(amount);
      if (!influencer_id) return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Selecione a influencer.' }) };
      if (Number.isNaN(parsedAmount) || parsedAmount <= 0) {
        return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Valor do pagamento inválido.' }) };
      }

      const cur = String(currency || 'usd').toLowerCase();

      const { data: payout, error } = await db
        .from('commission_payouts')
        .insert({
          influencer_id,
          amount:    Number(parsedAmount.toFixed(2)),
          currency:  cur,
          method:    String(method || 'pix').trim().toLowerCase(),
          reference: reference ? String(reference).trim() : null,
          notes:     notes ? String(notes).trim() : null,
        })
        .select('*')
        .single();

      if (error) throw error;

      let markedCount = 0;
      if (mark_orders_paid) {
        const { data: updatedOrders, error: updErr } = await db
          .from('orders')
          .update({ commission_status: 'paid' })
          .eq('influencer_id', influencer_id)
          .eq('payment_status', 'paid')
          .eq('commission_status', 'pending')
          .eq('currency', cur)
          .select('id');

        if (!updErr && updatedOrders) markedCount = updatedOrders.length;
      }

      return {
        statusCode: 201,
        headers: HEADERS,
        body: JSON.stringify({ payout, marked_orders_paid: markedCount }),
      };
    }

    return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };

  } catch (err) {
    console.error('admin-payouts error:', err.message);
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ error: err.message }) };
  }
};
