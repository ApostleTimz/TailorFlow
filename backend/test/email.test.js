const test = require('node:test');
const assert = require('node:assert/strict');
const { deliver } = require('../src/lib/email');

const keys = ['BREVO_API_KEY', 'SMTP_KEY', 'SMTP_HOST', 'EMAIL_FROM'];

function saveEnv() {
  return Object.fromEntries(keys.map((k) => [k, process.env[k]]));
}

function restoreEnv(saved) {
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
}

test('sends signup mail through the Brevo API with a parsed verified sender', async () => {
  const saved = saveEnv();
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return { ok: true, status: 202, json: async () => ({ messageId: 'abc' }) };
  };
  process.env.BREVO_API_KEY = 'test-api-key';
  process.env.EMAIL_FROM = 'TailorFlow <no-reply@example.com>';
  try {
    const result = await deliver('owner@example.com', 'Your TailorFlow verification code', 'Use 123456');
    assert.equal(result.messageId, 'abc');
    assert.equal(request.url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['api-key'], 'test-api-key');
    assert.deepEqual(JSON.parse(request.options.body), {
      sender: { name: 'TailorFlow', email: 'no-reply@example.com' },
      to: [{ email: 'owner@example.com' }],
      subject: 'Your TailorFlow verification code',
      textContent: 'Use 123456',
    });
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv(saved);
  }
});

test('Brevo IP rejection explains how to allowlist the server', async () => {
  const saved = saveEnv();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ message: 'We have detected you are using an unrecognised IP address' }),
  });
  process.env.SMTP_KEY = 'test-api-key';
  process.env.EMAIL_FROM = 'no-reply@example.com';
  try {
    await assert.rejects(deliver('owner@example.com', 'Subject', 'Body'), /Authorised IPs/);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv(saved);
  }
});

test('Brevo IP rejection names the exact address to authorize', async () => {
  const saved = saveEnv();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ message: 'We have detected you are using an unrecognised IP address 98.97.77.184.' }),
  });
  process.env.SMTP_KEY = 'test-api-key';
  process.env.EMAIL_FROM = 'no-reply@example.com';
  try {
    await assert.rejects(
      deliver('owner@example.com', 'Subject', 'Body'),
      /Authorize 98\.97\.77\.184 in Brevo/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv(saved);
  }
});

test('retries transient Brevo rate limits', async () => {
  const saved = saveEnv();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return { ok: false, status: 429, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    }
    return { ok: true, status: 202, json: async () => ({}) };
  };
  process.env.BREVO_API_KEY = 'test-api-key';
  process.env.EMAIL_FROM = 'no-reply@example.com';
  try {
    await deliver('owner@example.com', 'Subject', 'Body');
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv(saved);
  }
});

test('retries transient Brevo connection timeouts', async () => {
  const saved = saveEnv();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls < 3) {
      const err = new Error('fetch failed');
      err.cause = { code: 'ETIMEDOUT' };
      throw err;
    }
    return { ok: true, status: 202, json: async () => ({}) };
  };
  process.env.BREVO_API_KEY = 'test-api-key';
  process.env.EMAIL_FROM = 'no-reply@example.com';
  try {
    await deliver('owner@example.com', 'Subject', 'Body');
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv(saved);
  }
});

test('delivery fails with a clear error when no email provider is configured', async () => {
  const saved = saveEnv();
  delete process.env.BREVO_API_KEY;
  delete process.env.SMTP_KEY;
  delete process.env.SMTP_HOST;
  try {
    await assert.rejects(deliver('owner@example.com', 'Subject', 'Body'), /Email delivery is not configured/);
  } finally {
    restoreEnv(saved);
  }
});
