const crypto = require('crypto');
const { config } = require('./config');

const createToken = () => crypto.randomBytes(32).toString('hex');
const createVerificationCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const tokenHash = (token) => crypto.createHmac('sha256', config.jwtSecret).update(String(token)).digest('hex');

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

module.exports = { createToken, createVerificationCode, tokenHash, safeEqual };
