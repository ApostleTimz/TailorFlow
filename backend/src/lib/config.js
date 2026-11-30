const crypto = require('crypto');

const WEAK_SECRET_PATTERNS = [/change-me/i, /dev-only/i, /0000000000/, /your[-_ ]?secret/i];

function isStrongSecret(value) {
  if (typeof value !== 'string' || value.length < 32) return false;
  if (WEAK_SECRET_PATTERNS.some((pattern) => pattern.test(value))) return false;
  return new Set(value).size >= 12;
}

function validateConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const production = nodeEnv === 'production';
  let jwtSecret = env.JWT_SECRET;
  if (!isStrongSecret(jwtSecret)) {
    if (production) throw new Error('JWT_SECRET must be a random string of at least 32 characters and cannot be a placeholder.');
    jwtSecret = crypto.randomBytes(48).toString('hex');
  }
  let appOrigin;
  try {
    appOrigin = new URL(env.APP_URL || 'http://localhost:5173').origin;
  } catch {
    throw new Error('APP_URL must be a valid URL.');
  }
  if (production && !appOrigin.startsWith('https://')) throw new Error('APP_URL must use https in production.');
  const allowedOrigins = new Set([appOrigin]);
  if (env.APP_ALLOWED_ORIGINS) {
    for (const value of String(env.APP_ALLOWED_ORIGINS).split(',')) {
      if (!value.trim()) continue;
      let origin;
      try { origin = new URL(value.trim()).origin; } catch { throw new Error('APP_ALLOWED_ORIGINS must contain valid URLs.'); }
      if (production && !origin.startsWith('https://') && !origin.startsWith('http://localhost:')) throw new Error('APP_ALLOWED_ORIGINS must use https in production.');
      allowedOrigins.add(origin);
    }
  }
  const trustProxy = env.TRUST_PROXY === undefined || env.TRUST_PROXY === '' ? 0 : Number(env.TRUST_PROXY);
  if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 5) throw new Error('TRUST_PROXY must be an integer between 0 and 5.');
  const sessionTtlMs = env.SESSION_TTL_MS === undefined || env.SESSION_TTL_MS === '' ? 24 * 3600 * 1000 : Number(env.SESSION_TTL_MS);
  if (!Number.isFinite(sessionTtlMs) || sessionTtlMs < 5 * 60 * 1000 || sessionTtlMs > 7 * 24 * 3600 * 1000) throw new Error('SESSION_TTL_MS must be between 5 minutes and 7 days.');
  const cookieSameSite = env.COOKIE_SAMESITE || 'strict';
  if (!['strict', 'lax', 'none'].includes(cookieSameSite)) throw new Error('COOKIE_SAMESITE must be strict, lax or none.');
  if (cookieSameSite === 'none' && !production) throw new Error('COOKIE_SAMESITE=none requires NODE_ENV=production so cookies are Secure.');
  const dbSync = env.DB_SYNC === 'true' || (!production && env.DB_SYNC !== 'false');
  return { nodeEnv, production, jwtSecret, appOrigin, allowedOrigins, trustProxy, sessionTtlMs, cookieSameSite, dbSync };
}

const config = validateConfig();
if (!isStrongSecret(process.env.JWT_SECRET)) console.warn('[security] JWT_SECRET is missing or weak; using an ephemeral secret for this process.');

module.exports = { config, validateConfig, isStrongSecret };
