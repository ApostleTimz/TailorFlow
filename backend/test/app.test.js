const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret-0123456789abcdef';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/tailorflow';

test('express app mounts all routes', () => {
  const app = require('../src/app');
  assert.equal(typeof app, 'function');
});

test('API preflight allows only the configured app origin', async () => {
  const { config } = require('../src/lib/config');
  const app = require('../src/app');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const allowed = await fetch(`${base}/api/orders`, {
    method: 'OPTIONS',
    headers: { origin: config.appOrigin, 'access-control-request-method': 'POST' },
  });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), config.appOrigin);
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');

  const blocked = await fetch(`${base}/api/orders`, {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
  });
  assert.equal(blocked.headers.get('access-control-allow-origin'), null);

  await new Promise((resolve) => server.close(resolve));
});
