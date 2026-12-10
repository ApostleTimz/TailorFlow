const path = require('path');
const fs = require('fs');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const { sequelize } = require('./models');
const { config } = require('./lib/config');
const { HttpError, errorHandler, clientKey } = require('./middleware');

const app = express();
app.set('query parser', 'simple');
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');
app.use(helmet());
app.use(cookieParser());
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const MAX_URL_BYTES = 4096;
const MAX_QUERY_KEYS = 20;
const MAX_QUERY_KEY_CHARS = 64;
const MAX_QUERY_VALUE_CHARS = 200;
const bodyLimitFor = (requestPath) => {
  if (requestPath.startsWith('/api/auth')) return 16 * 1024;
  if (requestPath.endsWith('/designs')) return 10 * 1024 * 1024;
  return 64 * 1024;
};
const authJson = express.json({ limit: '16kb', strict: true });
const uploadJson = express.json({ limit: '10mb', strict: true });
const standardJson = express.json({ limit: '64kb', strict: true });

app.use((req, _res, next) => {
  if (Buffer.byteLength(req.originalUrl) > MAX_URL_BYTES) return next(new HttpError(414, 'Request URL is too long.'));
  const query = req.query || {};
  const keys = Object.keys(query);
  if (keys.length > MAX_QUERY_KEYS) return next(new HttpError(400, 'Too many query parameters.'));
  if (keys.some((key) => key.length > MAX_QUERY_KEY_CHARS || String(query[key]).length > MAX_QUERY_VALUE_CHARS)) return next(new HttpError(400, 'A query parameter is too long.'));
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > bodyLimitFor(req.path)) return next(new HttpError(413, 'Request body is too large.'));
  return next();
});

app.use((req, res, next) => {
  if (req.path.startsWith('/api/auth')) return authJson(req, res, next);
  if (req.path.endsWith('/designs')) return uploadJson(req, res, next);
  return standardJson(req, res, next);
});
app.use(express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 20 }));

const allowedOrigin = (value) => {
  try {
    const origin = new URL(value).origin;
    return config.allowedOrigins.has(origin) ? origin : null;
  } catch { return null; }
};
app.use('/api', (req, res, next) => {
  const origin = allowedOrigin(req.get('origin'));
  if (origin) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Credentials', 'true');
    res.set('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.set('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(204).end();
  }
  return next();
});

app.use('/api', (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) {
    if (req.headers.cookie) {
      const fetchSite = req.get('sec-fetch-site');
      if (!fetchSite || !['same-origin', 'none'].includes(fetchSite)) return next(new HttpError(403, 'Missing or invalid request origin.'));
    }
    return next();
  }
  try {
    if (!config.allowedOrigins.has(new URL(origin).origin)) return next(new HttpError(403, 'Cross-site request blocked.'));
  } catch {
    return next(new HttpError(400, 'Invalid origin.'));
  }
  return next();
});

const rateMessage = { error: 'Too many attempts. Please try again in a few minutes.' };
const apiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.API_RATE_LIMIT || 300), standardHeaders: true, legacyHeaders: false, message: rateMessage, keyGenerator: (req) => clientKey(req, 'api') });
const authIpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.AUTH_IP_RATE_LIMIT || 60), standardHeaders: true, legacyHeaders: false, message: rateMessage, keyGenerator: (req) => clientKey(req, 'auth_ip') });
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.AUTH_RATE_LIMIT || 10), standardHeaders: true, legacyHeaders: false, message: rateMessage, keyGenerator: (req) => `${clientKey(req, 'auth')}:${String(req.body && req.body.email || '').trim().toLowerCase()}` });
const healthLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: rateMessage, keyGenerator: (req) => clientKey(req, 'health') });

app.use('/api', apiLimiter);
app.get('/api/health', healthLimiter, async (_req, res) => {
  try { await sequelize.query('SELECT 1'); res.json({ status: 'ok' }); } catch { res.status(503).json({ status: 'unavailable' }); }
});
app.use('/api/auth', authIpLimiter);
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/forgot-password', authLimiter);
app.use('/api/auth/reset-password', authLimiter);
app.use('/api/auth/verify-email', authLimiter);
app.use('/api/auth/resend-verification', authLimiter);
const { uploadRouter, designRouter } = require('./routes/designs');
app.use('/api/measurements', uploadRouter);
app.use('/api/designs', designRouter);
app.use('/api/auth', require('./routes/auth'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/customers', require('./routes/customers'));
app.use('/api/orders', require('./routes/orders'));
app.use('/api/measurement-templates', require('./measurement-routes'));
app.use('/api/business', require('./routes/business-tools'));
app.use('/api/ai', require('./routes/ai'));
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

const dist = path.join(__dirname, '..', '..', 'frontend', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { maxAge: '1h', index: false }));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}
app.use(errorHandler);
module.exports = app;
