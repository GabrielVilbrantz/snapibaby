// ============================================================
// NETLIFY FUNCTION: admin-influencers
// URL: /.netlify/functions/admin-influencers (GET / POST / PUT / DELETE)
// Protegida por verifyAdminRequest (Bearer token ou x-admin-key).
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { verifyAdminRequest, hashPortalPassword } = require('./lib/auth');
const { FIXED_INFLUENCER_DISCOUNT_PERCENT, normalizeCouponCode } = require('./lib/coupons');

function sanitizeInfluencer(inf) {
  if (!inf) return inf;
  const { portal_password_hash, ...rest } = inf;
  return {
    ...rest,
    has_portal_password: Boolean(portal_password_hash),
  };
}

function formatDbError(error, couponCode) {
  if (error.code === '23505') {
    return { status: 409, message: couponCode ? `O cupom "${couponCode}" já existe. Escolha outro código.` : 'Esse código de cupom já está em uso por outra mãe.' };
  }
  if (String(error.message || '').includes('portal_password_hash')) {
    return { status: 500, message: 'Coluna portal_password_hash ainda não existe no Supabase. Rode snapibaby/supabase_portal_migration.sql no SQL Editor.' };
  }
  return { status: 500, message: error.message };
}

const HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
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
    // ── GET: lista influencers + métricas reais agregadas ──
    if (event.httpMethod === 'GET') {
      const [{ data: influencers, error: infErr }, { data: orders, error: ordErr }, { data: payouts, error: payErr }] = await Promise.all([
        db.from('influencers').select('*').order('created_at', { ascending: false }),
        db.from('orders').select('id, influencer_id, coupon_code, total_paid, discount_amount, currency, payment_status, commission_amount, commission_status, created_at'),
        db.from('commission_payouts').select('influencer_id, amount, currency, paid_at'),
      ]);

      if (infErr) throw infErr;
      if (ordErr) throw ordErr;
      if (payErr) throw payErr;

      const statsByInf = {};
      for (const inf of (influencers || [])) {
        statsByInf[inf.id] = {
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
      }

      for (const o of (orders || [])) {
        if (!o.influencer_id || !statsByInf[o.influencer_id]) continue;
        const st = statsByInf[o.influencer_id];
        if (o.payment_status === 'paid') {
          st.paid_orders += 1;
          addByCurrency(st.revenue_by_currency, o.currency, o.total_paid);
          addByCurrency(st.discount_by_currency, o.currency, o.discount_amount);
          if (o.commission_status === 'paid') {
            addByCurrency(st.commission_paid_by_currency, o.currency, o.commission_amount);
            addByCurrency(st.commission_total_by_currency, o.currency, o.commission_amount);
          } else if (o.commission_status !== 'cancelled') {
            addByCurrency(st.commission_pending_by_currency, o.currency, o.commission_amount);
            addByCurrency(st.commission_total_by_currency, o.currency, o.commission_amount);
          }
          if (!st.last_sale_at || new Date(o.created_at) > new Date(st.last_sale_at)) {
            st.last_sale_at = o.created_at;
          }
        } else if (o.payment_status === 'pending') {
          st.pending_orders += 1;
        } else if (o.payment_status === 'refunded') {
          st.refunded_orders += 1;
        }
      }

      for (const p of (payouts || [])) {
        if (!p.influencer_id || !statsByInf[p.influencer_id]) continue;
        addByCurrency(statsByInf[p.influencer_id].payouts_by_currency, p.currency, p.amount);
      }

      const enriched = (influencers || []).map(inf => ({
        ...sanitizeInfluencer(inf),
        stats: statsByInf[inf.id],
      }));

      return { statusCode: 200, headers: HEADERS, body: JSON.stringify({ influencers: enriched }) };
    }

    // ── POST: criar nova mãe/influencer + cupom ──
    if (event.httpMethod === 'POST') {
      const body = JSON.parse(event.body || '{}');
      const name = String(body.name || '').trim();
      const coupon_code = normalizeCouponCode(body.coupon_code);
      const platform = ['tiktok', 'instagram', 'youtube', 'other'].includes(body.platform) ? body.platform : 'tiktok';
      const discount_type = 'percent';
      const discount_value = FIXED_INFLUENCER_DISCOUNT_PERCENT;
      const commission_percent = Number(body.commission_percent);

      if (!name) return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Nome da mãe/influencer é obrigatório.' }) };
      if (!coupon_code || coupon_code.length < 2) {
        return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Código do cupom inválido (mínimo 2 caracteres, apenas letras/números/-/_).' }) };
      }
      if (Number.isNaN(commission_percent) || commission_percent < 0 || commission_percent > 100) {
        return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Comissão deve estar entre 0% e 100%.' }) };
      }

      const max_uses = body.max_uses === '' || body.max_uses === null || body.max_uses === undefined
        ? null
        : Math.max(1, parseInt(body.max_uses, 10));

      const expires_at = body.expires_at ? new Date(body.expires_at).toISOString() : null;

      let portal_password_hash = null;
      if (body.portal_password !== undefined && String(body.portal_password).trim() !== '') {
        try {
          portal_password_hash = hashPortalPassword(String(body.portal_password));
        } catch (pwErr) {
          return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: pwErr.message }) };
        }
      }

      const insertPayload = {
        name,
        handle:            body.handle ? String(body.handle).trim() : null,
        platform,
        email:             body.email ? String(body.email).trim() : null,
        whatsapp_or_phone: body.whatsapp_or_phone ? String(body.whatsapp_or_phone).trim() : null,
        coupon_code,
        discount_type,
        discount_value,
        commission_percent,
        active:            body.active !== false,
        max_uses,
        expires_at,
        notes:             body.notes ? String(body.notes).trim() : null,
      };
      if (portal_password_hash) insertPayload.portal_password_hash = portal_password_hash;

      const { data, error } = await db
        .from('influencers')
        .insert(insertPayload)
        .select('*')
        .single();

      if (error) {
        const formatted = formatDbError(error, coupon_code);
        return { statusCode: formatted.status, headers: HEADERS, body: JSON.stringify({ error: formatted.message }) };
      }

      return { statusCode: 201, headers: HEADERS, body: JSON.stringify({ influencer: sanitizeInfluencer(data) }) };
    }

    // ── PUT: atualizar influencer / cupom ──
    if (event.httpMethod === 'PUT') {
      const body = JSON.parse(event.body || '{}');
      const { id } = body;
      if (!id) return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'ID é obrigatório.' }) };

      const updates = {};
      if (body.name !== undefined) updates.name = String(body.name).trim();
      if (body.handle !== undefined) updates.handle = body.handle ? String(body.handle).trim() : null;
      if (body.platform !== undefined && ['tiktok', 'instagram', 'youtube', 'other'].includes(body.platform)) {
        updates.platform = body.platform;
      }
      if (body.email !== undefined) updates.email = body.email ? String(body.email).trim() : null;
      if (body.whatsapp_or_phone !== undefined) updates.whatsapp_or_phone = body.whatsapp_or_phone ? String(body.whatsapp_or_phone).trim() : null;
      if (body.coupon_code !== undefined) {
        const code = normalizeCouponCode(body.coupon_code);
        if (!code || code.length < 2) {
          return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Código do cupom inválido.' }) };
        }
        updates.coupon_code = code;
      }
      // Desconto para seguidoras é sempre fixo em 10%
      updates.discount_type = 'percent';
      updates.discount_value = FIXED_INFLUENCER_DISCOUNT_PERCENT;
      if (body.commission_percent !== undefined) {
        const cp = Number(body.commission_percent);
        if (Number.isNaN(cp) || cp < 0 || cp > 100) return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Comissão inválida.' }) };
        updates.commission_percent = cp;
      }
      if (body.active !== undefined) updates.active = Boolean(body.active);
      if (body.max_uses !== undefined) {
        updates.max_uses = (body.max_uses === '' || body.max_uses === null) ? null : Math.max(1, parseInt(body.max_uses, 10));
      }
      if (body.expires_at !== undefined) {
        updates.expires_at = body.expires_at ? new Date(body.expires_at).toISOString() : null;
      }
      if (body.notes !== undefined) updates.notes = body.notes ? String(body.notes).trim() : null;
      if (body.clear_portal_password === true) {
        updates.portal_password_hash = null;
      } else if (body.portal_password !== undefined && String(body.portal_password).trim() !== '') {
        try {
          updates.portal_password_hash = hashPortalPassword(String(body.portal_password));
        } catch (pwErr) {
          return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: pwErr.message }) };
        }
      }

      const { data, error } = await db
        .from('influencers')
        .update(updates)
        .eq('id', id)
        .select('*')
        .single();

      if (error) {
        const formatted = formatDbError(error, null);
        return { statusCode: formatted.status, headers: HEADERS, body: JSON.stringify({ error: formatted.message }) };
      }

      return { statusCode: 200, headers: HEADERS, body: JSON.stringify({ influencer: sanitizeInfluencer(data) }) };
    }

    // ── DELETE: excluir influencer ──
    if (event.httpMethod === 'DELETE') {
      const id = event.queryStringParameters?.id;
      if (!id) return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'ID é obrigatório.' }) };

      const { error } = await db.from('influencers').delete().eq('id', id);
      if (error) throw error;

      return { statusCode: 200, headers: HEADERS, body: JSON.stringify({ deleted: true }) };
    }

    return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };

  } catch (err) {
    console.error('admin-influencers error:', err.message);
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ error: err.message }) };
  }
};
