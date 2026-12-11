const { Router } = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { Op } = require('sequelize');
const { sequelize, Business, User } = require('../models');
const { HttpError, wrap, parse, requireAuth, optionalAuth, signToken, auditEvent, uuidParams } = require('../middleware');
const { config } = require('../lib/config');
const { passwordSchema } = require('../lib/validation');
const { createToken, createVerificationCode, tokenHash, safeEqual } = require('../lib/tokens');
const { sendAccountEmail, sendVerificationCode } = require('../lib/email');

const r = Router();
uuidParams(r, 'id');
const CURRENCIES = ['NGN', 'USD', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR', 'CAD', 'AUD'];
const PURPOSES = { verify: 'verify_email', reset: 'password_reset' };
const VERIFICATION_CODE_TTL_MS = 10 * 60 * 1000;
const cookieOpts = { httpOnly: true, sameSite: config.cookieSameSite, secure: config.production, maxAge: config.sessionTtlMs, path: '/' };
const BCRYPT_ROUNDS = 10;
const DUMMY = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);
const strict = (shape) => z.object(shape).strict();
const background = (promise, label) => Promise.resolve(promise).catch((err) => console.error(`[${label}] ${err.message}`));
const ownerOnly = (req) => { if (req.user.role !== 'owner') throw new HttpError(403, 'Only the business owner can manage this.'); };

const me = (u) => ({ user: { id: u.id, name: u.name, email: u.email, role: u.role }, business: { id: u.Business.id, name: u.Business.name, currency: u.Business.currency } });
const webBase = () => config.appOrigin;
const emailVerificationRequired = () => config.production || process.env.REQUIRE_EMAIL_VERIFICATION !== 'false';
const issueToken = async (user, purpose) => {
  const token = createToken();
  await user.update({ tokenHash: tokenHash(token), tokenExpiresAt: new Date(Date.now() + 3600000), tokenPurpose: purpose });
  return token;
};
const sendVerificationEmail = async (user) => {
  const code = createVerificationCode();
  await user.update({ tokenHash: tokenHash(code), tokenExpiresAt: new Date(Date.now() + VERIFICATION_CODE_TTL_MS), tokenPurpose: PURPOSES.verify });
  await sendVerificationCode(user.email, code);
};
const findByToken = (token, purpose) => User.findOne({ where: {
  tokenHash: tokenHash(token), tokenPurpose: purpose, tokenExpiresAt: { [Op.gt]: new Date() },
} });

const registerSchema = strict({
  businessName: z.string().trim().min(2, 'Enter your business name.').max(120),
  name: z.string().trim().min(2, 'Enter your name.').max(100),
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  password: passwordSchema,
  currency: z.enum(CURRENCIES).default('NGN'),
});

r.post('/register', wrap(async (req, res) => {
  const d = parse(registerSchema, req.body);
  if (await User.findOne({ where: { email: d.email } })) throw new HttpError(409, 'An account with this email already exists.', { email: 'This email is already registered.' });
  const passwordHash = await bcrypt.hash(d.password, BCRYPT_ROUNDS);
  const user = await sequelize.transaction(async (transaction) => {
    const business = await Business.create({ name: d.businessName, currency: d.currency }, { transaction });
    return User.create({ businessId: business.id, name: d.name, email: d.email, passwordHash, role: 'owner' }, { transaction });
  });
  background(auditEvent(req, 'auth.register', { userId: user.id, businessId: user.businessId, entity: 'user', entityId: user.id }), 'audit');
  if (!emailVerificationRequired()) {
    await user.update({ emailVerifiedAt: new Date() });
    return res.status(201).json({ message: 'Account created. You can sign in now.', emailVerified: true });
  }
  const code = createVerificationCode();
  await user.update({ tokenHash: tokenHash(code), tokenExpiresAt: new Date(Date.now() + VERIFICATION_CODE_TTL_MS), tokenPurpose: PURPOSES.verify });
  background(sendVerificationCode(user.email, code).catch((err) => {
    console.error(`[email] verification code was not delivered to ${user.email}: ${err.message}`);
  }), 'email');
  res.status(201).json({
    message: 'Check your email for a 6-digit verification code before signing in.',
    emailVerified: false,
    emailSent: true,
  });
}));

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  password: z.string().min(1, 'Enter your password.').max(72).refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'Enter a valid password.'),
});

r.post('/login', wrap(async (req, res) => {
  const d = parse(loginSchema, req.body);
  const user = await User.findOne({ where: { email: d.email }, include: [{ model: Business }] });
  if (!user) throw new HttpError(401, 'No account found with this email.', { email: 'No account found with this email.' });
  const ok = await bcrypt.compare(d.password, user.passwordHash);
  if (!ok) throw new HttpError(401, 'Password is incorrect.', { password: 'Password is incorrect.' });
  if (user.active === false) throw new HttpError(403, 'This account has been deactivated. Contact the business owner.');
  if (emailVerificationRequired() && !user.emailVerifiedAt) throw new HttpError(403, 'Enter the 6-digit code we emailed you before signing in.', undefined, 'EMAIL_NOT_VERIFIED');
  background(auditEvent(req, 'auth.login', { userId: user.id, businessId: user.businessId, entity: 'user', entityId: user.id }), 'audit');
  res.cookie('tf_token', signToken(user), cookieOpts).json(me(user));
}));

const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email address.').max(254);

r.post('/verify-email', wrap(async (req, res) => {
  const { email, code } = parse(strict({ email: emailSchema, code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.') }), req.body);
  const user = await User.findOne({ where: { email } });
  if (!user) throw new HttpError(400, 'That verification code is invalid or has expired. Request a new code and try again.');
  if (user.emailVerifiedAt) return res.json({ message: 'Email is already verified. You can now sign in.' });
  const valid = user.tokenHash && user.tokenPurpose === PURPOSES.verify && user.tokenExpiresAt && user.tokenExpiresAt > new Date() && safeEqual(tokenHash(code), user.tokenHash);
  if (!valid) throw new HttpError(400, 'That verification code is invalid or has expired. Request a new code and try again.');
  await user.update({ emailVerifiedAt: new Date(), tokenHash: null, tokenExpiresAt: null, tokenPurpose: null });
  await auditEvent(req, 'auth.verify_email', { userId: user.id, businessId: user.businessId, entity: 'user', entityId: user.id });
  res.json({ message: 'Email verified. You can now sign in.' });
}));

r.post('/resend-verification', wrap(async (req, res) => {
  const { email } = parse(strict({ email: emailSchema }), req.body);
  const user = await User.findOne({ where: { email } });
  if (user && emailVerificationRequired() && !user.emailVerifiedAt) {
    const code = createVerificationCode();
    await user.update({ tokenHash: tokenHash(code), tokenExpiresAt: new Date(Date.now() + VERIFICATION_CODE_TTL_MS), tokenPurpose: PURPOSES.verify });
    background(sendVerificationCode(user.email, code).catch((err) => {
      console.error(`[email] verification resend failed for user ${user.id}: ${err.message}`);
    }), 'email');
    background(auditEvent(req, 'auth.verification_resent', { userId: user.id, businessId: user.businessId, entity: 'user', entityId: user.id }), 'audit');
  }
  res.json({ message: 'If that email needs verification, a new 6-digit code is on its way.' });
}));

r.post('/forgot-password', wrap(async (req, res) => {
  const { email } = parse(strict({ email: emailSchema }), req.body);
  const user = await User.findOne({ where: { email } });
  if (user) {
    const token = await issueToken(user, PURPOSES.reset);
    background(auditEvent(req, 'auth.password_reset_requested', { userId: user.id, businessId: user.businessId, entity: 'user', entityId: user.id }), 'audit');
    background(sendAccountEmail(email, 'Reset your TailorFlow password', `${webBase()}/reset-password#token=${token}`).catch((err) => {
      console.error(`[email] password reset delivery failed for user ${user.id}: ${err.message}`);
    }), 'email');
  }
  res.json({ message: 'If that email is registered, a password reset link is on its way.' });
}));

r.post('/reset-password', wrap(async (req, res) => {
  const d = parse(z.object({ token: z.string().regex(/^[a-f0-9]{64}$/, 'That reset link is invalid.').max(64), password: passwordSchema }), req.body);
  const user = await findByToken(d.token, PURPOSES.reset);
  if (!user) throw new HttpError(400, 'That reset link is invalid or has expired.');
  await user.update({ passwordHash: await bcrypt.hash(d.password, BCRYPT_ROUNDS), emailVerifiedAt: user.emailVerifiedAt || new Date(), tokenHash: null, tokenExpiresAt: null, tokenPurpose: null });
  await user.increment('tokenVersion');
  await auditEvent(req, 'auth.password_reset', { userId: user.id, businessId: user.businessId, entity: 'user', entityId: user.id });
  res.json({ message: 'Password reset. You can now sign in.' });
}));

r.post('/logout', optionalAuth, wrap(async (req, res) => {
  if (req.user) await req.user.update({ tokenVersion: req.user.tokenVersion + 1 });
  res.clearCookie('tf_token', { ...cookieOpts, maxAge: undefined }).json({ ok: true });
}));
r.get('/me', requireAuth, (req, res) => res.json(me(req.user)));

r.patch('/profile', requireAuth, wrap(async (req, res) => {
  const d = parse(strict({ name: z.string().trim().min(2, 'Enter your name.').max(100) }), req.body);
  await req.user.update({ name: d.name });
  await auditEvent(req, 'auth.profile_update', { userId: req.user.id, businessId: req.businessId, entity: 'user', entityId: req.user.id });
  const user = await User.findByPk(req.user.id, { include: [{ model: Business }] });
  res.json(me(user));
}));

r.post('/change-password', requireAuth, wrap(async (req, res) => {
  const d = parse(strict({ currentPassword: z.string().min(1).max(72), newPassword: passwordSchema }), req.body);
  const ok = await bcrypt.compare(d.currentPassword, req.user.passwordHash);
  if (!ok) throw new HttpError(400, 'Current password is incorrect.', { currentPassword: 'Current password is incorrect.' });
  await req.user.update({ passwordHash: await bcrypt.hash(d.newPassword, BCRYPT_ROUNDS), tokenVersion: req.user.tokenVersion + 1 });
  await auditEvent(req, 'auth.password_change', { userId: req.user.id, businessId: req.businessId, entity: 'user', entityId: req.user.id });
  res.clearCookie('tf_token', { ...cookieOpts, maxAge: undefined }).json({ message: 'Password changed. Please sign in again.' });
}));

r.patch('/business', requireAuth, wrap(async (req, res) => {
  ownerOnly(req);
  const d = parse(strict({ name: z.string().trim().min(2, 'Enter your business name.').max(120), currency: z.enum(CURRENCIES) }), req.body);
  await req.business.update(d);
  await auditEvent(req, 'business.update', { userId: req.user.id, businessId: req.businessId, entity: 'business', entityId: req.businessId, meta: d });
  const user = await User.findByPk(req.user.id, { include: [{ model: Business }] });
  res.json(me(user));
}));

r.post('/staff', requireAuth, wrap(async (req, res) => {
  ownerOnly(req);
  const d = parse(strict({ name: z.string().trim().min(2).max(100), email: emailSchema, password: passwordSchema }), req.body);
  if (await User.findOne({ where: { email: d.email } })) throw new HttpError(409, 'An account with this email already exists.');
  const user = await User.create({ businessId: req.businessId, name: d.name, email: d.email, passwordHash: await bcrypt.hash(d.password, BCRYPT_ROUNDS), role: 'staff', emailVerifiedAt: new Date() });
  await auditEvent(req, 'auth.staff_create', { userId: user.id, businessId: req.businessId, entity: 'user', entityId: user.id, meta: { role: 'staff' } });
  res.status(201).json({ user: { id: user.id, name: user.name, email: user.email, role: user.role, active: user.active } });
}));
r.get('/staff', requireAuth, wrap(async (req, res) => {
  ownerOnly(req);
  const users = await User.findAll({ where: { businessId: req.businessId }, attributes: ['id', 'name', 'email', 'role', 'active', 'emailVerifiedAt'], order: [['createdAt', 'ASC']] });
  res.json({ users });
}));

r.patch('/staff/:id', requireAuth, wrap(async (req, res) => {
  ownerOnly(req);
  const d = parse(strict({ active: z.boolean().optional(), password: passwordSchema.optional() }).refine((v) => v.active !== undefined || v.password, 'Nothing to update.'), req.body);
  const staff = await User.findOne({ where: { id: req.params.id, businessId: req.businessId, role: 'staff' } });
  if (!staff) throw new HttpError(404, 'Staff account not found.');
  const patch = {};
  if (d.active !== undefined) { patch.active = d.active; if (!d.active) patch.tokenVersion = staff.tokenVersion + 1; }
  if (d.password) { patch.passwordHash = await bcrypt.hash(d.password, BCRYPT_ROUNDS); patch.tokenVersion = (patch.tokenVersion ?? staff.tokenVersion) + 1; }
  await staff.update(patch);
  await auditEvent(req, 'auth.staff_update', { userId: staff.id, businessId: req.businessId, entity: 'user', entityId: staff.id, meta: { active: patch.active, passwordReset: !!d.password } });
  res.json({ user: { id: staff.id, name: staff.name, email: staff.email, role: staff.role, active: staff.active } });
}));

r.delete('/staff/:id', requireAuth, wrap(async (req, res) => {
  ownerOnly(req);
  const staff = await User.findOne({ where: { id: req.params.id, businessId: req.businessId, role: 'staff' } });
  if (!staff) throw new HttpError(404, 'Staff account not found.');
  await staff.destroy();
  await auditEvent(req, 'auth.staff_delete', { userId: staff.id, businessId: req.businessId, entity: 'user', entityId: staff.id });
  res.json({ ok: true });
}));

module.exports = r;
