const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { config } = require('./lib/config');
const { Business, User, AuditLog } = require('./models');

const SECRET = config.jwtSecret;
const ISSUER = 'tailorflow';
const AUDIENCE = 'tailorflow-api';
const verifyOptions = { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE };
const clientKey = (req, prefix = '') => {
  const ip = String(req.ip || (req.socket && req.socket.remoteAddress) || 'unknown');
  const subnet = ip.includes(':') ? `${ip.split(':').slice(0, 4).join(':')}::/64` : ip;
  return `${prefix}:${subnet}`;
};

class HttpError extends Error {
  constructor(status, message, fields, code) { super(message); this.status = status; this.fields = fields; this.code = code; }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function parse(schema, data) {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const fields = {};
  for (const i of r.error.issues) { const k = i.path.join('.') || '_'; if (!fields[k]) fields[k] = i.message; }
  throw new HttpError(400, 'Please check the highlighted fields.', fields);
}

async function authenticate(req) {
  const token = req.cookies && req.cookies.tf_token;
  if (!token) throw new HttpError(401, 'Please sign in.');
  let payload;
  try { payload = jwt.verify(token, SECRET, verifyOptions); } catch { throw new HttpError(401, 'Your session has expired. Please sign in again.'); }
  if (payload.typ !== 'access' || !payload.jti || !payload.sub) throw new HttpError(401, 'Your session has expired. Please sign in again.');
  const user = await User.findByPk(payload.sub, { include: [{ model: Business }] });
  if (!user || payload.ver !== user.tokenVersion || !user.active) throw new HttpError(401, 'Your session has expired. Please sign in again.');
  req.user = user; req.businessId = user.businessId; req.business = user.Business;
  return user;
}

const requireAuth = wrap(async (req, _res, next) => { await authenticate(req); next(); });
const optionalAuth = wrap(async (req, _res, next) => { try { await authenticate(req); } catch {} next(); });

const signToken = (user) => jwt.sign({
  sub: user.id, ver: user.tokenVersion || 0, typ: 'access',
}, SECRET, {
  algorithm: 'HS256', issuer: ISSUER, audience: AUDIENCE,
  expiresIn: Math.floor(config.sessionTtlMs / 1000), jwtid: crypto.randomUUID(),
});

const requestMeta = (req) => ({ ip: req.ip, userAgent: String(req.get('user-agent') || '').slice(0, 300) });

const audit = (req, action, entity, entityId, meta, transaction) =>
  AuditLog.create({ businessId: req.businessId, userId: req.user.id, action, entity, entityId, meta: { ...(meta || {}), ...requestMeta(req) } }, { transaction });

const auditEvent = (req, action, { userId = null, businessId = null, entity = 'security', entityId = null, meta = {} } = {}) => {
  if (!businessId) return Promise.resolve(null);
  return AuditLog.create({ businessId, userId, action, entity, entityId, meta: { ...meta, ...requestMeta(req) } });
};

const uuidParams = (router, ...names) => names.forEach((n) =>
  router.param(n, (_req, _res, next, v) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? next() : next(new HttpError(404, 'Not found.')))));

function errorHandler(err, _req, res, _next) {
  if (err instanceof HttpError) {
    const body = { error: err.message, fields: err.fields };
    if (err.code) body.code = err.code;
    return res.status(err.status).json(body);
  }
  if (err.name === 'SequelizeUniqueConstraintError') return res.status(409).json({ error: 'That record already exists.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  if (/^Sequelize(Connection|Host)/.test(err.name || '')) return res.status(503).json({ error: 'The database is temporarily unavailable. Please try again shortly.' });
  console.error(err);
  return res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
}

module.exports = {
  HttpError, wrap, parse, authenticate, requireAuth, optionalAuth, signToken,
  audit, auditEvent, uuidParams, clientKey, errorHandler,
};
