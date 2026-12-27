// ============================================================
// NETLIFY FUNCTION: partner-auth
// URL: /.netlify/functions/partner-auth (POST login / GET check)
// Autenticação individual de influenciadoras via cupom + senha.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { normalizeCouponCode } = require('./lib/coupons');
const { verifyPortalPassword, createPartnerToken, verifyPartnerRequest } = require('./lib/auth');

const HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json',
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };

  if (event.httpMethod === 'GET') {
    const check = verifyPartnerRequest(event);
    if (!check.ok) {
      return { statusCode: check.statusCode, headers: HEADERS, body: JSON.stringify({ authenticated: false, error: check.error }) };
    }
    return {
      statusCode: 200,
      headers: HEADERS,
      body: JSON.stringify({ authenticated: true, coupon_code: check.couponCode }),
    };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Requisição inválida.' }) }; }

  const couponCode = normalizeCouponCode(body.coupon_code || body.coupon || '');
  const password   = String(body.password || '');

  if (!couponCode || !password) {
    return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ ok: false, error: 'Informe seu cupom e sua senha.' }) };
  }

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ ok: false, error: 'Serviço indisponível no momento.' }) };
  }

  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  const { data: inf, error } = await db
    .from('influencers')
    .select('id, name, handle, platform, coupon_code, commission_percent, active, portal_password_hash')
    .eq('coupon_code', couponCode)
    .maybeSingle();

  if (error) {
    if (String(error.message || '').includes('portal_password_hash')) {
      return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ ok: false, error: 'Portal ainda não ativado no banco de dados. Contate o administrador.' }) };
    }
    console.error('partner-auth DB error:', error.message);
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ ok: false, error: 'Erro ao validar login.' }) };
  }

  if (!inf) {
    return { statusCode: 401, headers: HEADERS, body: JSON.stringify({ ok: false, error: 'Cupom ou senha incorretos.' }) };
  }

  if (!inf.portal_password_hash) {
    return { statusCode: 401, headers: HEADERS, body: JSON.stringify({ ok: false, error: 'Acesso ainda não configurado para este cupom. Solicite sua senha ao administrador.' }) };
  }

  if (!verifyPortalPassword(password, inf.portal_password_hash)) {
    return { statusCode: 401, headers: HEADERS, body: JSON.stringify({ ok: false, error: 'Cupom ou senha incorretos.' }) };
  }

  let tokenObj;
  try {
    tokenObj = createPartnerToken(inf.id, inf.coupon_code);
  } catch (err) {
    console.error('partner-auth token error:', err.message);
    return { statusCode: 500, headers: HEADERS, body: JSON.stringify({ ok: false, error: 'Erro ao gerar sessão.' }) };
  }

  return {
    statusCode: 200,
    headers: HEADERS,
    body: JSON.stringify({
      ok: true,
      token: tokenObj.token,
      expiresAt: tokenObj.expiresAt,
      partner: {
        id: inf.id,
        name: inf.name,
        handle: inf.handle,
        platform: inf.platform,
        coupon_code: inf.coupon_code,
        commission_percent: inf.commission_percent,
        active: inf.active,
      },
    }),
  };
};
