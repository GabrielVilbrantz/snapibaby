// ============================================================
// NETLIFY FUNCTION: admin-auth
// URL: /.netlify/functions/admin-auth  (POST login / GET check)
// ============================================================

const { verifyPassword, createAdminToken, verifyAdminRequest } = require('./lib/auth');

const HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json',
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };

  if (event.httpMethod === 'GET') {
    const check = verifyAdminRequest(event);
    if (!check.ok) {
      return { statusCode: check.statusCode, headers: HEADERS, body: JSON.stringify({ authenticated: false, error: check.error }) };
    }
    return { statusCode: 200, headers: HEADERS, body: JSON.stringify({ authenticated: true }) };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: HEADERS, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  let body;
  try { body = JSON.parse(event.body || '{}'); }
  catch { return { statusCode: 400, headers: HEADERS, body: JSON.stringify({ error: 'Invalid JSON' }) }; }

  const check = verifyPassword(body.password);
  if (!check.ok) {
    const status = check.error.includes('não configurada') ? 500 : 401;
    return { statusCode: status, headers: HEADERS, body: JSON.stringify({ ok: false, error: check.error }) };
  }

  const { token, expiresAt } = createAdminToken();
  return {
    statusCode: 200,
    headers: HEADERS,
    body: JSON.stringify({ ok: true, token, expiresAt }),
  };
};
