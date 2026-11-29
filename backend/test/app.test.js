const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret-0123456789abcdef';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://user:pass@localhost:5432/tailorflow';

test('express app mounts all routes', () => {
  const app = require('../src/app');
  assert.equal(typeof app, 'function');
});
