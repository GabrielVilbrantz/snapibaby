// ============================================================
// SHARED LIB: auth.js
// Autenticação simples e segura do Painel Admin via HMAC-SHA256.
// Usa ADMIN_PASSWORD (obrigatória no Netlify Environment Variables).
// ============================================================

const crypto = require('crypto');

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 horas

function getSecret() {
  return process.env.ADMIN_TOKEN_SECRET || process.env.ADMIN_PASSWORD || '';
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyPassword(inputPassword) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) {
    return { ok: false, error: 'ADMIN_PASSWORD não configurada nas variáveis de ambiente do Netlify.' };
  }
  if (!inputPassword || !safeEqual(inputPassword, expected)) {
    return { ok: false, error: 'Senha incorreta.' };
  }
  return { ok: true };
}

function createAdminToken() {
  const secret = getSecret();
  if (!secret) throw new Error('ADMIN_PASSWORD não configurada.');
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ role: 'admin', exp: expiresAt })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt };
}

function verifyAdminRequest(event) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) {
    return {
      ok: false,
      statusCode: 500,
      error: 'ADMIN_PASSWORD não configurada nas variáveis de ambiente do Netlify.',
    };
  }

  const headers = event.headers || {};
  const authHeader = headers.authorization || headers.Authorization || '';
  const directKey = headers['x-admin-key'] || headers['X-Admin-Key'] || '';

  // Permite Bearer token assinado
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const parts = token.split('.');
    if (parts.length !== 2) {
      return { ok: false, statusCode: 401, error: 'Token inválido.' };
    }
    const [payload, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
    if (!safeEqual(sig, expectedSig)) {
      return { ok: false, statusCode: 401, error: 'Sessão inválida.' };
    }
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (data.role !== 'admin' || !data.exp || Date.now() > data.exp) {
        return { ok: false, statusCode: 401, error: 'Sessão expirada. Faça login novamente.' };
      }
      return { ok: true };
    } catch {
      return { ok: false, statusCode: 401, error: 'Token malformado.' };
    }
  }

  // Fallback opcional: header x-admin-key com a senha direta
  if (directKey && safeEqual(directKey, expected)) {
    return { ok: true };
  }

  return { ok: false, statusCode: 401, error: 'Não autorizado. Faça login no painel.' };
}

module.exports = {
  verifyPassword,
  createAdminToken,
  verifyAdminRequest,
};
