const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const REQUEST_TIMEOUT_MS = 8000;
const MAX_ATTEMPTS = 3;
const RETRYABLE = /ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|socket hang up|fetch failed/i;

function parseSender() {
  const value = String(process.env.EMAIL_FROM || process.env.SMTP_USER || '').trim();
  const named = value.match(/^(?:"?([^"<]+)"?\s*)?<([^>]+)>$/);
  if (named) return { name: named[1].trim(), email: named[2].trim() };
  if (/^[^\s@]+@[^\s@]+$/.test(value)) return { name: 'TailorFlow', email: value };
  throw new Error('EMAIL_FROM must be an email address, optionally formatted as "Name <email>".');
}

function brevoError(status, body) {
  const detail = body && (body.message || body.error);
  let message = `Brevo API ${status}${detail ? `: ${detail}` : ''}`;
  if (/unrecognised IP address/i.test(String(detail))) {
    const ip = String(detail).match(/\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:[a-f\d]{1,4}:){2,}[a-f\d]{0,4}\b/i);
    message += ip
      ? `. Authorize ${ip[0]} in Brevo (Security > Authorised IPs), then use Resend code.`
      : `. Add this server's public IP in Brevo (Security > Authorised IPs), then use Resend code.`;
  }
  if (/sender/i.test(String(detail))) message += '. Verify the sender address in Brevo before sending.';
  return new Error(message);
}

async function postToBrevo(apiKey, body) {
  let last;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(BREVO_API_URL, {
        method: 'POST',
        headers: { 'api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
      });
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_ATTEMPTS - 1) {
        await res.arrayBuffer().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      return res;
    } catch (err) {
      last = err;
      const code = err.cause && err.cause.code;
      if (attempt === MAX_ATTEMPTS - 1 || !RETRYABLE.test(`${err.message} ${code || ''}`)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
    }
  }
  throw last;
}

async function deliverViaBrevo(apiKey, to, subject, text) {
  const res = await postToBrevo(apiKey, { sender: parseSender(), to: [{ email: to }], subject, textContent: text });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw brevoError(res.status, data);
  return data;
}

async function deliverViaSmtp(to, subject, text) {
  if (!process.env.SMTP_HOST) throw new Error('Email delivery is not configured. Set BREVO_API_KEY or SMTP_HOST with SMTP credentials.');
  const nodemailer = require('nodemailer');
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    requireTLS: true,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
  });
  await transport.sendMail({ from: process.env.EMAIL_FROM || process.env.SMTP_USER, to, subject, text });
}

async function deliver(to, subject, text) {
  const apiKey = process.env.BREVO_API_KEY || process.env.SMTP_KEY;
  if (apiKey) return deliverViaBrevo(apiKey, to, subject, text);
  return deliverViaSmtp(to, subject, text);
}

async function sendAccountEmail(to, subject, url) {
  await deliver(to, subject, `Use this link within one hour: ${url}`);
}

async function sendVerificationCode(to, code) {
  await deliver(to, 'Your TailorFlow verification code', `Your TailorFlow verification code is ${code}. It expires in 10 minutes.`);
}

module.exports = { deliver, sendAccountEmail, sendVerificationCode };
