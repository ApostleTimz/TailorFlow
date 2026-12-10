const { Router } = require('express');
const { z } = require('zod');
const { Op } = require('sequelize');
const { sequelize, Customer, Measurement, MeasurementDesign, Order, OrderItem, Payment } = require('../models');
const { TEMPLATES, UNITS } = require('../measurements');
const { phoneSchema, escapeLike, customerListQuery } = require('../lib/validation');
const { HttpError, wrap, parse, requireAuth, audit, uuidParams } = require('../middleware');

const r = Router();
r.use(requireAuth);
uuidParams(r, 'id');

const opt = (max) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);
const customerSchema = z.object({
  name: z.string().trim().min(2, 'Enter the customer name.').max(120),
  phone: phoneSchema,
  email: z.string().trim().toLowerCase().max(254).email('Enter a valid email.').optional().nullable().or(z.literal('')).transform((v) => v || null),
  address: opt(300),
  notes: opt(2000),
}).strict();

const find = async (req) => {
  const c = await Customer.findOne({ where: { id: req.params.id, businessId: req.businessId } });
  if (!c) throw new HttpError(404, 'Customer not found.');
  return c;
};

r.get('/', wrap(async (req, res) => {
  const query = parse(customerListQuery, req.query);
  const where = { businessId: req.businessId, archived: query.archived === '1' };
  const q = escapeLike(query.q);
  if (q) where[Op.or] = [{ name: { [Op.iLike]: `%${q}%` } }, { phone: { [Op.iLike]: `%${q}%` } }];
  const limit = query.limit || 30;
  if (query.cursor) where.name = { ...(where.name || {}), [Op.gt]: query.cursor };
  const rows = await Customer.findAll({ where, order: [['name', 'ASC']], limit: limit + 1 });
  const hasMore = rows.length > limit;
  const customers = hasMore ? rows.slice(0, limit) : rows;
  res.json({ customers, nextCursor: hasMore ? customers[customers.length - 1].name : null });
}));

const parseCsv = (text) => {
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], next = text[i + 1];
    if (q) { if (ch === '"' && next === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && next === '\n') i++; row.push(cur); if (row.some((c) => c.trim())) rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  row.push(cur); if (row.some((c) => c.trim())) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
};

r.post('/', wrap(async (req, res) => {
  const d = parse(customerSchema, req.body);
  const c = await Customer.create({ ...d, businessId: req.businessId });
  await audit(req, 'customer.create', 'customer', c.id, { name: c.name });
  res.status(201).json({ customer: c });
}));

r.post('/import', wrap(async (req, res) => {
  const { csv, dryRun } = parse(z.object({ csv: z.string().min(1).max(60000), dryRun: z.boolean().optional() }).strict(), req.body);
  const rows = parseCsv(csv).slice(0, 500);
  const errors = []; const prepared = [];
  for (let i = 0; i < rows.length; i++) {
    const src = rows[i];
    const input = { name: src.name || '', phone: src.phone || '', email: src.email || '', address: src.address || '', notes: src.notes || '' };
    const r = customerSchema.safeParse(input);
    if (!r.success) { errors.push({ row: i + 2, name: input.name || '(blank)', message: r.error.issues[0]?.message || 'Invalid row.' }); continue; }
    prepared.push(r.data);
  }
  const existing = await Customer.findAll({ where: { businessId: req.businessId }, attributes: ['name', 'phone', 'email'] });
  const key = (c) => `${String(c.email || '').toLowerCase()}|${String(c.phone || '').replace(/\D/g,'')}|${String(c.name || '').trim().toLowerCase()}`;
  const seen = new Set(existing.map(key));
  let created = 0; let skipped = 0;
  for (const c of prepared) {
    const k = key(c);
    if (seen.has(k)) { skipped++; continue; }
    seen.add(k);
    if (!dryRun) {
      const row = await Customer.create({ ...c, businessId: req.businessId });
      await audit(req, 'customer.import', 'customer', row.id, { name: row.name });
      created++;
    } else created++;
  }
  res.json({ ok: true, dryRun: !!dryRun, total: rows.length, created, skipped, errors: errors.slice(0, 50) });
}));

r.get('/:id', wrap(async (req, res) => {
  const customer = await find(req);
  const [measurements, orders] = await Promise.all([
    Measurement.findAll({ where: { customerId: customer.id, businessId: req.businessId }, include: [{ model: MeasurementDesign, as: 'designs' }], order: [['createdAt', 'DESC'], [{ model: MeasurementDesign, as: 'designs' }, 'position', 'ASC']], limit: 100 }),
    Order.findAll({
      where: { customerId: customer.id, businessId: req.businessId }, order: [['createdAt', 'DESC']],
      include: [{ model: OrderItem, as: 'items', separate: true }, { model: Payment, as: 'payments', separate: true }], limit: 200,
    }),
  ]);
  const summarised = orders.map((o) => {
    const j = o.toJSON();
    const paidMinor = j.payments.reduce((s, p) => s + p.amountMinor, 0);
    delete j.payments;
    return { ...j, paidMinor, balanceMinor: j.totalMinor - paidMinor };
  });
  res.json({ customer, measurements, orders: summarised });
}));

r.patch('/:id', wrap(async (req, res) => {
  const c = await find(req);
  const d = parse(customerSchema, { ...c.toJSON(), ...req.body });
  await c.update(d);
  await audit(req, 'customer.update', 'customer', c.id);
  res.json({ customer: c });
}));

for (const [path, value] of [['archive', true], ['restore', false]]) {
  r.post(`/:id/${path}`, wrap(async (req, res) => {
    const c = await find(req);
    await c.update({ archived: value });
    await audit(req, `customer.${path}`, 'customer', c.id);
    res.json({ customer: c });
  }));
}

const measureSchema = z.object({
  gender: z.enum(['male', 'female'], { errorMap: () => ({ message: 'Choose male or female measurements.' }) }),
  unit: z.enum(UNITS),
  values: z.record(z.number({ invalid_type_error: 'Use numbers only.' }).finite().positive('Must be above 0.'))
    .superRefine((values, ctx) => {
      if (Object.keys(values).length > 60) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter 60 measurements or fewer.' });
    }),
  notes: opt(1000),
}).strict();

r.get('/:id/measurements', wrap(async (req, res) => {
  const c = await find(req);
  res.json({ measurements: await Measurement.findAll({ where: { customerId: c.id, businessId: req.businessId }, include: [{ model: MeasurementDesign, as: 'designs' }], order: [['createdAt', 'DESC'], [{ model: MeasurementDesign, as: 'designs' }, 'position', 'ASC']], limit: 100 }) });
}));

r.post('/:id/measurements', wrap(async (req, res) => {
  const c = await find(req);
  const d = parse(measureSchema, req.body);
  const allowed = new Set(TEMPLATES[d.gender].map((x) => x.key));
  const max = d.unit === 'cm' ? 400 : 160;
  const values = {};
  for (const [k, v] of Object.entries(d.values)) {
    if (!allowed.has(k)) throw new HttpError(400, `"${k}" is not a ${d.gender} measurement.`, { [`values.${k}`]: 'Not a valid field.' });
    if (v > max) throw new HttpError(400, 'A value looks too large. Check the unit.', { [`values.${k}`]: `Must be ${max} ${d.unit} or less.` });
    values[k] = Math.round(v * 10) / 10;
  }
  if (!Object.keys(values).length) throw new HttpError(400, 'Enter at least one measurement.', { _: 'Enter at least one measurement.' });
  const m = await sequelize.transaction(async (transaction) => {
    const last = await Measurement.max('version', { where: { customerId: c.id, gender: d.gender }, transaction });
    const rec = await Measurement.create({ businessId: req.businessId, customerId: c.id, gender: d.gender, unit: d.unit, values, notes: d.notes, version: (last || 0) + 1 }, { transaction });
    await audit(req, 'measurement.create', 'measurement', rec.id, { customerId: c.id, version: rec.version }, transaction);
    return rec;
  });
  res.status(201).json({ measurement: m });
}));

module.exports = r;
