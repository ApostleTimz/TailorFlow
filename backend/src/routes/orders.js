const { Router } = require('express');
const { z } = require('zod');
const rateLimit = require('express-rate-limit');
const { Op } = require('sequelize');
const { sequelize, STAGES, METHODS, Business, Customer, Measurement, Order, OrderItem, Payment } = require('../models');
const { HttpError, wrap, parse, requireAuth, audit, uuidParams, clientKey } = require('../middleware');
const { optionalDate, escapeLike, orderListQuery } = require('../lib/validation');
const { sendOrderNotification, sendLifecycleNotification, normalizePhone } = require('../lib/whatsapp');

const r = Router();
r.use(requireAuth);
uuidParams(r, 'id', 'itemId', 'paymentId');

const include = [
  { model: Customer, as: 'customer', attributes: ['id', 'name', 'phone'] },
  { model: OrderItem, as: 'items', separate: true, order: [['createdAt', 'ASC']] },
  { model: Payment, as: 'payments', separate: true, order: [['paidAt', 'ASC'], ['createdAt', 'ASC']] },
];
const measurementInclude = (businessId) => ({ model: Measurement, as: 'measurement', where: { businessId }, required: false });

function shape(o) {
  const j = o.toJSON();
  const paidMinor = (j.payments || []).reduce((s, p) => s + p.amountMinor, 0);
  return { ...j, paidMinor, balanceMinor: j.totalMinor - paidMinor };
}

const load = async (req, id, extra = {}) => {
  const o = await Order.findOne({ where: { id, businessId: req.businessId }, include: [...include, ...(extra.include || [])] });
  if (!o) throw new HttpError(404, 'Order not found.');
  return o;
};

const deriveStatus = (items) => {
  const idx = items.map((i) => STAGES.indexOf(i.stage));
  return STAGES[Math.min(...idx)];
};

async function notify(event, order, business, req, meta = {}) {
  let result;
  try {
    result = await sendLifecycleNotification(event, order, business);
  } catch (err) {
    console.error(`[whatsapp] failed to send ${event} for order ${order.reference}: ${err.message}`);
    result = { sent: false, reason: 'failed' };
  }
  try {
    await audit(req, `whatsapp.${event}`, 'order', order.id, { reference: order.reference, ...meta, ...result });
  } catch (err) {
    console.error(`[whatsapp] failed to audit ${event} for order ${order.reference}: ${err.message}`);
  }
  return result;
}

r.get('/', wrap(async (req, res) => {
  const query = parse(orderListQuery, req.query);
  const where = { businessId: req.businessId };
  const f = query.filter;
  if (f === 'active') where.status = { [Op.notIn]: ['delivered', 'cancelled'] };
  else if (f === 'delivered' || f === 'cancelled') where.status = f;
  const q = escapeLike(query.q);
  if (q) where[Op.or] = [{ reference: { [Op.iLike]: `%${q}%` } }, { '$customer.name$': { [Op.iLike]: `%${q}%` } }];
  const limit = query.limit || 30;
  if (query.cursor) where.createdAt = { ...(where.createdAt || {}), [Op.lt]: new Date(query.cursor) };
  const rows = await Order.findAll({ where, include, order: [['createdAt', 'DESC']], limit: limit + 1 });
  const hasMore = rows.length > limit;
  const orders = (hasMore ? rows.slice(0, limit) : rows).map(shape);
  res.json({ orders, nextCursor: hasMore ? orders[orders.length - 1].createdAt : null });
}));

const orderItemSchema = z.object({
  id: z.string().uuid().optional(),
  garment: z.string().trim().min(2, 'Enter the garment.').max(80),
  description: z.string().trim().max(500).optional().nullable().transform((v) => v || null),
  priceMinor: z.number().int().min(0).max(1_000_000_000),
  quantity: z.number().int().min(1).max(100).default(1),
}).strict();
const orderSchema = z.object({
  customerId: z.string().uuid('Choose a customer.'),
  measurementId: z.string().uuid().nullable().optional(),
  dueDate: optionalDate,
  notes: z.string().trim().max(2000).optional().nullable().transform((v) => v || null),
  items: z.array(orderItemSchema.omit({ id: true })).min(1, 'Add at least one garment.').max(30),
  deposit: z.object({ amountMinor: z.number().int().min(1).max(1_000_000_000), method: z.enum(METHODS) }).strict().nullable().optional(),
}).strict();
const orderEditSchema = z.object({
  measurementId: z.string().uuid().nullable().optional(),
  dueDate: optionalDate.optional(),
  notes: z.string().trim().max(2000).optional().nullable().transform((v) => v || null),
  items: z.array(orderItemSchema).min(1, 'Add at least one garment.').max(30).optional(),
}).strict().refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

r.post('/', wrap(async (req, res) => {
  const d = parse(orderSchema, req.body);
  const customer = await Customer.findOne({ where: { id: d.customerId, businessId: req.businessId } });
  if (!customer) throw new HttpError(400, 'Customer not found.', { customerId: 'Choose a customer.' });
  if (d.measurementId) {
    const m = await Measurement.findOne({ where: { id: d.measurementId, customerId: customer.id, businessId: req.businessId } });
    if (!m) throw new HttpError(400, 'Those measurements do not belong to this customer.', { measurementId: 'Choose a valid measurement record.' });
  }
  const total = d.items.reduce((s, i) => s + i.priceMinor * i.quantity, 0);
  if (total > 2_000_000_000) throw new HttpError(400, 'The order total is too large.');
  if (d.deposit && d.deposit.amountMinor > total) throw new HttpError(400, 'The deposit cannot be more than the order total.', { 'deposit.amountMinor': 'Cannot exceed the total.' });
  const stage = d.measurementId ? 'measurement_confirmed' : 'new';

  const id = await sequelize.transaction(async (transaction) => {
    const biz = await Business.findByPk(req.businessId, { transaction, lock: transaction.LOCK.UPDATE });
    biz.orderSeq += 1;
    await biz.save({ transaction });
    const order = await Order.create({
      businessId: req.businessId, customerId: customer.id, measurementId: d.measurementId || null,
      reference: `TF-${String(biz.orderSeq).padStart(4, '0')}`, status: stage, dueDate: d.dueDate, notes: d.notes, totalMinor: total,
    }, { transaction });
    await OrderItem.bulkCreate(d.items.map((i) => ({ ...i, orderId: order.id, stage })), { transaction });
    if (d.deposit) {
      await Payment.create({ businessId: req.businessId, orderId: order.id, amountMinor: d.deposit.amountMinor, method: d.deposit.method, note: 'Deposit' }, { transaction });
    }
    await audit(req, 'order.create', 'order', order.id, { reference: order.reference, totalMinor: total }, transaction);
    return order.id;
  });
  const order = shape(await load(req, id, { include: [measurementInclude(req.businessId)] }));
  res.status(201).json({ order });
  sendOrderNotification(order, req.business).catch((err) => console.error(`[whatsapp] failed to notify order ${order.reference}:`, err));
}));

r.get('/:id', wrap(async (req, res) => {
  const o = await load(req, req.params.id, { include: [measurementInclude(req.businessId)] });
  res.json({ order: shape(o) });
}));

r.put('/:id', wrap(async (req, res) => {
  const d = parse(orderEditSchema, req.body);
  const o = await load(req, req.params.id, { include: [measurementInclude(req.businessId)] });
  if (o.status === 'cancelled' || o.status === 'delivered') throw new HttpError(409, 'This order can no longer be changed.');
  if (d.measurementId !== undefined && d.measurementId) {
    const m = await Measurement.findOne({ where: { id: d.measurementId, customerId: o.customerId, businessId: req.businessId } });
    if (!m) throw new HttpError(400, 'Those measurements do not belong to this customer.', { measurementId: 'Choose a valid measurement record.' });
  }
  const nextItems = d.items;
  if (nextItems) {
    const existing = new Map(o.items.map((i) => [i.id, i]));
    for (const it of nextItems) {
      if (it.id && !existing.has(it.id)) throw new HttpError(400, 'An item in this order could not be found.', { items: 'Refresh and try again.' });
    }
    const total = nextItems.reduce((s, i) => s + i.priceMinor * i.quantity, 0);
    if (total > 2_000_000_000) throw new HttpError(400, 'The order total is too large.');
  }
  await sequelize.transaction(async (transaction) => {
    if (nextItems) {
      const total = nextItems.reduce((s, i) => s + i.priceMinor * i.quantity, 0);
      const paid = (await Payment.sum('amountMinor', { where: { orderId: o.id }, transaction })) || 0;
      if (total < paid) throw new HttpError(400, 'The order total cannot be less than the amount already paid.', { items: `Total must be at least ${paid} minor units already paid.` });
    }
    const patch = {};
    if (d.dueDate !== undefined) patch.dueDate = d.dueDate;
    if (d.notes !== undefined) patch.notes = d.notes;
    if (d.measurementId !== undefined) patch.measurementId = d.measurementId || null;
    if (nextItems) {
      const existing = new Map(o.items.map((i) => [i.id, i]));
      const kept = new Set();
      const stageItems = [];
      for (const it of nextItems) {
        const prev = it.id ? existing.get(it.id) : null;
        const stage = prev ? prev.stage : (patch.measurementId !== undefined ? (patch.measurementId ? 'measurement_confirmed' : 'new') : (o.measurementId ? 'measurement_confirmed' : 'new'));
        if (prev) {
          await prev.update({ garment: it.garment, description: it.description, priceMinor: it.priceMinor, quantity: it.quantity, stage }, { transaction });
          kept.add(prev.id);
          stageItems.push(prev);
        } else {
          const created = await OrderItem.create({ orderId: o.id, garment: it.garment, description: it.description, priceMinor: it.priceMinor, quantity: it.quantity, stage }, { transaction });
          stageItems.push(created);
        }
      }
      for (const prev of o.items) {
        if (!kept.has(prev.id)) await prev.destroy({ transaction });
      }
      patch.totalMinor = nextItems.reduce((s, i) => s + i.priceMinor * i.quantity, 0);
      patch.status = deriveStatus(stageItems);
    }
    if (Object.keys(patch).length) await o.update(patch, { transaction });
    await audit(req, 'order.edit', 'order', o.id, { fields: Object.keys(patch), totalMinor: patch.totalMinor }, transaction);
  });
  res.json({ order: shape(await load(req, o.id, { include: [measurementInclude(req.businessId)] })) });
}));

const reminderSchema = z.object({
  customerId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(20).default(10),
}).strict();
const reminderLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: Number(process.env.WHATSAPP_NOTIFICATION_LIMIT || 20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reminders. Please try again later.' },
  keyGenerator: (req) => clientKey(req, 'notify'),
});

r.post('/reminders/balance', reminderLimiter, wrap(async (req, res) => {
  const d = parse(reminderSchema, req.body || {});
  const where = { businessId: req.businessId, status: { [Op.notIn]: ['delivered', 'cancelled'] } };
  if (d.customerId) where.customerId = d.customerId;
  const orders = await Order.findAll({ where, include, order: [['dueDate', 'ASC NULLS LAST']], limit: 200 });
  const eligible = orders.map(shape).filter((o) => o.balanceMinor > 0 && normalizePhone(o.customer?.phone, process.env.WHATSAPP_DEFAULT_COUNTRY_CODE));
  const selected = eligible.slice(0, d.limit);
  const results = [];
  for (let i = 0; i < selected.length; i += 5) {
    const chunk = selected.slice(i, i + 5);
    const settled = await Promise.allSettled(chunk.map((o) => notify('balance', o, req.business, req)));
    settled.forEach((item, idx) => results.push({
      reference: chunk[idx].reference,
      sent: item.status === 'fulfilled' && item.value.sent === true,
      reason: item.status === 'fulfilled' ? item.value.reason || null : 'failed',
    }));
  }
  const sent = results.filter((r) => r.sent).length;
  await audit(req, 'whatsapp.balance_reminders', 'order', null, { requested: selected.length, sent, failed: results.length - sent });
  res.json({ eligible: eligible.length, sent, failed: results.length - sent, results });
}));

r.post('/:id/reminders/balance', reminderLimiter, wrap(async (req, res) => {
  const o = shape(await load(req, req.params.id));
  if (o.status === 'cancelled' || o.status === 'delivered') throw new HttpError(409, 'This order is closed.');
  if (o.balanceMinor <= 0) return res.json({ sent: false, reason: 'no-balance' });
  res.json(await notify('balance', o, req.business, req));
}));

r.patch('/:id', wrap(async (req, res) => {
  const d = parse(z.object({
    dueDate: orderSchema.shape.dueDate.optional(),
    notes: orderSchema.shape.notes.optional(),
    cancel: z.literal(true).optional(),
  }).strict().refine((v) => Object.keys(v).length > 0, 'Nothing to update.'), req.body);
  const o = await load(req, req.params.id);
  if (o.status === 'cancelled') throw new HttpError(409, 'This order is cancelled.');
  if (d.cancel && o.status === 'delivered') throw new HttpError(409, 'A delivered order cannot be cancelled.');
  const patch = {};
  if (d.dueDate !== undefined) patch.dueDate = d.dueDate;
  if (d.notes !== undefined) patch.notes = d.notes;
  if (d.cancel) patch.status = 'cancelled';
  await o.update(patch);
  await audit(req, d.cancel ? 'order.cancel' : 'order.update', 'order', o.id, patch);
  res.json({ order: shape(await load(req, o.id, { include: [measurementInclude(req.businessId)] })) });
}));

r.patch('/:id/items/:itemId', wrap(async (req, res) => {
  const { stage } = parse(z.object({ stage: z.enum(STAGES) }).strict(), req.body);
  const o = await load(req, req.params.id);
  if (o.status === 'cancelled' || o.status === 'delivered') throw new HttpError(409, 'This order can no longer be changed.');
  const item = o.items.find((i) => i.id === req.params.itemId);
  if (!item) throw new HttpError(404, 'Garment not found.');
  if (STAGES.indexOf(stage) < STAGES.indexOf(item.stage)) throw new HttpError(409, 'A garment cannot move backwards.');
  const from = item.stage;
  await sequelize.transaction(async (transaction) => {
    if (stage === 'delivered' && o.items.every((i) => i.id === item.id || i.stage === 'delivered')) {
      const paid = (await Payment.sum('amountMinor', { where: { orderId: o.id }, transaction })) || 0;
      if (o.totalMinor - paid > 0) throw new HttpError(400, 'Settle the balance before marking the order delivered.', { stage: 'Balance is still due.' });
    }
    await item.update({ stage }, { transaction });
    await o.update({ status: deriveStatus(o.items) }, { transaction });
    await audit(req, 'order.stage', 'order', o.id, { itemId: item.id, from, to: stage }, transaction);
  });
  const updated = shape(await load(req, o.id, { include: [measurementInclude(req.businessId)] }));
  const event = stage === 'delivered' && updated.status === 'delivered' ? 'delivered'
    : stage === 'fitting' ? 'fitting'
      : stage === 'ready' ? 'ready' : null;
  if (event && from !== stage) notify(event, updated, req.business, req, { from, to: stage });
  res.json({ order: updated });
}));

const paymentSchema = z.object({
  amountMinor: z.number({ invalid_type_error: 'Enter an amount.' }).int().min(1, 'Enter an amount above 0.').max(1_000_000_000),
  method: z.enum(METHODS, { errorMap: () => ({ message: 'Choose a payment method.' }) }),
  note: z.string().trim().max(300).optional().nullable().transform((v) => v || null),
}).strict();

r.post('/:id/payments', wrap(async (req, res) => {
  const d = parse(paymentSchema, req.body);
  await sequelize.transaction(async (transaction) => {
    const o = await Order.findOne({ where: { id: req.params.id, businessId: req.businessId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!o) throw new HttpError(404, 'Order not found.');
    if (o.status === 'cancelled') throw new HttpError(409, 'This order is cancelled.');
    const paid = (await Payment.sum('amountMinor', { where: { orderId: o.id }, transaction })) || 0;
    if (d.amountMinor > o.totalMinor - paid) throw new HttpError(400, 'That is more than the balance due.', { amountMinor: 'More than the balance due.' });
    const p = await Payment.create({ ...d, businessId: req.businessId, orderId: o.id }, { transaction });
    await audit(req, 'payment.create', 'payment', p.id, { orderId: o.id, amountMinor: d.amountMinor }, transaction);
  });
  res.status(201).json({ order: shape(await load(req, req.params.id, { include: [measurementInclude(req.businessId)] })) });
}));

r.post('/:id/payments/:paymentId/reverse', wrap(async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'Give a short reason.').max(290) }).strict(), req.body);
  await sequelize.transaction(async (transaction) => {
    const o = await Order.findOne({ where: { id: req.params.id, businessId: req.businessId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!o) throw new HttpError(404, 'Order not found.');
    const p = await Payment.findOne({ where: { id: req.params.paymentId, orderId: o.id, businessId: req.businessId }, transaction });
    if (!p || p.amountMinor <= 0) throw new HttpError(404, 'Payment not found.');
    if (await Payment.findOne({ where: { reversesId: p.id }, transaction })) throw new HttpError(409, 'This payment was already reversed.');
    const rev = await Payment.create({ businessId: req.businessId, orderId: o.id, amountMinor: -p.amountMinor, method: p.method, note: `Reversal: ${reason}`, reversesId: p.id }, { transaction });
    await audit(req, 'payment.reverse', 'payment', rev.id, { reverses: p.id, reason }, transaction);
  });
  res.json({ order: shape(await load(req, req.params.id, { include: [measurementInclude(req.businessId)] })) });
}));

module.exports = r;
