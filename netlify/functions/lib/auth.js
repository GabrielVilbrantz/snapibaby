// ============================================================
// SHARED LIB: auth.js
// Autenticação segura do Painel Admin e do Portal da Parceira via HMAC-SHA256.
// Senhas do portal usam scrypt com salt aleatório (nunca texto puro).
// ============================================================

const crypto = require('crypto');

const ADMIN_TOKEN_TTL_MS   = 24 * 60 * 60 * 1000;      // 24 horas
const PARTNER_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;  // 7 dias

function getSecret() {
  return process.env.ADMIN_TOKEN_SECRET || process.env.ADMIN_PASSWORD || '';
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ── Admin Auth ────────────────────────────────────────────────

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
  const expiresAt = Date.now() + ADMIN_TOKEN_TTL_MS;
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

// ── Partner Portal Auth (cupom + senha individual) ───────────

function hashPortalPassword(password) {
  const raw = String(password || '');
  if (raw.length < 4) {
    throw new Error('A senha do portal deve ter pelo menos 4 caracteres.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPortalPassword(inputPassword, storedHash) {
  if (!inputPassword || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(String(inputPassword), salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function createPartnerToken(influencerId, couponCode) {
  const secret = getSecret();
  if (!secret) throw new Error('ADMIN_PASSWORD não configurada no servidor.');
  const expiresAt = Date.now() + PARTNER_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({
    role: 'partner',
    infId: String(influencerId),
    code: String(couponCode || '').toUpperCase(),
    exp: expiresAt,
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt };
}

function verifyPartnerRequest(event) {
  const secret = getSecret();
  if (!secret) {
    return { ok: false, statusCode: 500, error: 'Servidor de autenticação não configurado.' };
  }

  const headers = event.headers || {};
  const authHeader = headers.authorization || headers.Authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, statusCode: 401, error: 'Não autorizado. Faça login no portal.' };
  }

  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 2) {
    return { ok: false, statusCode: 401, error: 'Token inválido.' };
  }

  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqual(sig, expectedSig)) {
    return { ok: false, statusCode: 401, error: 'Sessão inválida.' };
  }

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.role !== 'partner' || !data.infId || !data.exp || Date.now() > data.exp) {
      return { ok: false, statusCode: 401, error: 'Sessão expirada. Faça login novamente.' };
    }
    return { ok: true, influencerId: data.infId, couponCode: data.code };
  } catch {
    return { ok: false, statusCode: 401, error: 'Token malformado.' };
  }
}

module.exports = {
  verifyPassword,
  createAdminToken,
  verifyAdminRequest,
  hashPortalPassword,
  verifyPortalPassword,
  createPartnerToken,
  verifyPartnerRequest,
};
