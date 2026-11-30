const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret-0123456789abcdef';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/tailorflow';
const jwt = require('jsonwebtoken');
const { config, validateConfig, isStrongSecret } = require('../src/lib/config');
const {
  dateString, optionalDate, phoneSchema, passwordSchema, calendarRange, escapeLike,
  customerListQuery, orderListQuery,
} = require('../src/lib/validation');
const { signToken, errorHandler, clientKey } = require('../src/middleware');

const productionEnv = {
  NODE_ENV: 'production', JWT_SECRET: crypto.randomBytes(32).toString('hex'), APP_URL: 'https://app.example.com', TRUST_PROXY: '1', COOKIE_SAMESITE: 'none', DB_SYNC: 'false',
};

test('production configuration fails closed on weak secrets and plain HTTP', () => {
  assert.equal(validateConfig(productionEnv).production, true);
  assert.equal(validateConfig(productionEnv).dbSync, false);
  assert.throws(() => validateConfig({ ...productionEnv, JWT_SECRET: 'change-me-to-a-long-random-string-0000000000' }), /JWT_SECRET/);
  assert.throws(() => validateConfig({ ...productionEnv, JWT_SECRET: 'short' }), /JWT_SECRET/);
  assert.throws(() => validateConfig({ ...productionEnv, APP_URL: 'http://app.example.com' }), /https/);
  assert.throws(() => validateConfig({ ...productionEnv, TRUST_PROXY: 'many' }), /TRUST_PROXY/);
  assert.throws(() => validateConfig({ ...productionEnv, TRUST_PROXY: '6' }), /TRUST_PROXY/);
  assert.throws(() => validateConfig({ ...productionEnv, SESSION_TTL_MS: '60000' }), /SESSION_TTL_MS/);
  assert.equal(validateConfig({ ...productionEnv, SESSION_TTL_MS: '3600000' }).sessionTtlMs, 3600000);
  assert.equal(validateConfig(productionEnv).cookieSameSite, 'none');
  assert.equal(validateConfig({ ...productionEnv, APP_ALLOWED_ORIGINS: 'http://localhost:5173,https://admin.example.com' }).allowedOrigins.size, 3);
  assert.throws(() => validateConfig({ ...productionEnv, APP_ALLOWED_ORIGINS: 'http://admin.example.com' }), /APP_ALLOWED_ORIGINS/);
  assert.throws(() => validateConfig({ ...productionEnv, COOKIE_SAMESITE: 'bogus' }), /COOKIE_SAMESITE/);
  assert.throws(() => validateConfig({ NODE_ENV: 'development', APP_URL: 'http://localhost:5173', COOKIE_SAMESITE: 'none' }), /COOKIE_SAMESITE/);
  const dev = validateConfig({ NODE_ENV: 'development', APP_URL: 'http://localhost:5173' });
  assert.equal(dev.production, false);
  assert.equal(isStrongSecret(dev.jwtSecret), true);
});

test('backend-side validation rejects impossible dates, bad phones and weak passwords', () => {
  assert.equal(dateString.safeParse('2026-02-28').success, true);
  assert.equal(dateString.safeParse('2026-02-30').success, false);
  assert.equal(dateString.safeParse('1800-01-01').success, false);
  assert.equal(optionalDate.parse(''), null);
  assert.equal(phoneSchema.parse(''), null);
  assert.equal(phoneSchema.safeParse('0803 123 4567').success, true);
  assert.equal(phoneSchema.safeParse('080-abc-4567').success, false);
  assert.equal(passwordSchema.safeParse('password123').success, false);
  assert.equal(passwordSchema.safeParse('abcdefghij').success, false);
  assert.equal(passwordSchema.safeParse('abcdefgh1').success, true);
  assert.equal(passwordSchema.safeParse('a'.repeat(73)).success, false);
  assert.equal(passwordSchema.safeParse('é'.repeat(40)).success, false);
  assert.equal(calendarRange.safeParse({ start: '2026-03-10', end: '2026-03-01' }).success, false);
  assert.equal(calendarRange.safeParse({ start: '2026-01-01', end: '2028-01-01' }).success, false);
  assert.equal(escapeLike('50%_\\x'), '50\\%\\_\\\\x');
  assert.equal(customerListQuery.safeParse({ q: 'ada', archived: '1' }).success, true);
  assert.equal(customerListQuery.safeParse({ q: 'ada', unexpected: '1' }).success, false);
  assert.equal(orderListQuery.safeParse({ filter: 'all' }).success, false);
  assert.equal(clientKey({ ip: '2001:db8:1:2:3:4:5:6', socket: {} }, 'auth'), 'auth:2001:db8:1:2::/64');
});

test('session tokens pin the algorithm, issuer, audience and token version', () => {
  const id = '11111111-1111-1111-1111-111111111111';
  const token = signToken({ id, tokenVersion: 3 });
  const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'], issuer: 'tailorflow', audience: 'tailorflow-api' });
  assert.equal(payload.sub, id);
  assert.equal(payload.ver, 3);
  assert.equal(payload.typ, 'access');
  assert.ok(payload.jti);
  assert.ok(payload.exp - payload.iat <= 7 * 24 * 3600);
  assert.throws(() => jwt.verify(token, 'another-secret', { algorithms: ['HS256'] }), /invalid signature/);
});

test('auth responses do not expose provider errors and reset tokens stay in URL fragments', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'auth.js'), 'utf8');
  assert.equal(/new HttpError\([^\n]*err\.message/.test(source), false);
  assert.ok(source.includes('/reset-password#token='));
});

test('database connection failures return 503 with a clear message', () => {
  let status;
  let payload;
  const res = { status(s) { status = s; return this; }, json(p) { payload = p; return this; } };
  const err = Object.assign(new Error('connect ETIMEDOUT'), { name: 'SequelizeConnectionError' });
  errorHandler(err, {}, res, () => {});
  assert.equal(status, 503);
  assert.match(payload.error, /database/i);
});
