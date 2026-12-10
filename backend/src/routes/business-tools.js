const { Router } = require('express');
const { z } = require('zod');
const { Op } = require('sequelize');
const { Expense, InventoryItem, Order, Customer, OrderItem, Payment, AuditLog, User } = require('../models');
const { dateString, calendarRange } = require('../lib/validation');
const { wrap, parse, requireAuth, audit, auditEvent, HttpError, uuidParams } = require('../middleware');

const r = Router();
const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (cols, rows) => [cols.join(','), ...rows.map((row) => cols.map((c) => csvCell(row[c])).join(','))].join('\n') + '\n';
const sendCsv = (res, name, cols, rows) => {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${name}"`);
  res.send(toCsv(cols, rows));
};
r.use(requireAuth);
uuidParams(r, 'id');

const expenseSchema = z.object({
  description: z.string().trim().min(2).max(180),
  amountMinor: z.number().int().positive().max(1_000_000_000),
  category: z.string().trim().max(80).optional().nullable(),
  spentAt: dateString,
}).strict();
const expensePatchSchema = expenseSchema.partial().refine((v) => Object.keys(v).length > 0, 'Nothing to update.');
const inventorySchema = z.object({
  name: z.string().trim().min(2).max(120),
  sku: z.string().trim().max(60).optional().nullable(),
  quantity: z.number().min(0).max(1_000_000),
  unit: z.string().trim().min(1).max(30),
  reorderAt: z.number().min(0).max(1_000_000),
  unitCostMinor: z.number().int().min(0).max(1_000_000_000),
}).strict();
const inventoryPatchSchema = inventorySchema.partial().refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

const paged = (keys) => z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
}).strict();

r.get('/expenses', wrap(async (req, res) => {
  const { limit = 30, cursor } = parse(paged(['spentAt', 'createdAt']), req.query);
  const where = { businessId: req.businessId };
  if (cursor) where.createdAt = { [Op.lt]: new Date(cursor) };
  const rows = await Expense.findAll({ where, order: [['spentAt', 'DESC'], ['createdAt', 'DESC']], limit: limit + 1 });
  const hasMore = rows.length > limit;
  const expenses = hasMore ? rows.slice(0, limit) : rows;
  res.json({ expenses, nextCursor: hasMore ? expenses[expenses.length - 1].createdAt.toISOString() : null });
}));

r.post('/expenses', wrap(async (req, res) => {
  const expense = await Expense.create({ ...parse(expenseSchema, req.body), businessId: req.businessId });
  await audit(req, 'expense.create', 'expense', expense.id, { amountMinor: expense.amountMinor });
  res.status(201).json({ expense });
}));

r.patch('/expenses/:id', wrap(async (req, res) => {
  const d = parse(expensePatchSchema, req.body);
  const expense = await Expense.findOne({ where: { id: req.params.id, businessId: req.businessId } });
  if (!expense) throw new HttpError(404, 'Expense not found.');
  await expense.update(d);
  await audit(req, 'expense.update', 'expense', expense.id, d);
  res.json({ expense });
}));

r.delete('/expenses/:id', wrap(async (req, res) => {
  const expense = await Expense.findOne({ where: { id: req.params.id, businessId: req.businessId } });
  if (!expense) throw new HttpError(404, 'Expense not found.');
  await expense.destroy();
  await audit(req, 'expense.delete', 'expense', expense.id);
  res.json({ ok: true });
}));

r.get('/inventory', wrap(async (req, res) => {
  const { limit = 30, cursor } = parse(paged(['name']), req.query);
  const where = { businessId: req.businessId };
  if (cursor) where.name = { [Op.gt]: cursor };
  const rows = await InventoryItem.findAll({ where, order: [['name', 'ASC']], limit: limit + 1 });
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].name : null });
}));

r.post('/inventory', wrap(async (req, res) => {
  const item = await InventoryItem.create({ ...parse(inventorySchema, req.body), businessId: req.businessId });
  await audit(req, 'inventory.create', 'inventory', item.id);
  res.status(201).json({ item });
}));

r.patch('/inventory/:id', wrap(async (req, res) => {
  const d = parse(inventoryPatchSchema, req.body);
  const item = await InventoryItem.findOne({ where: { id: req.params.id, businessId: req.businessId } });
  if (!item) throw new HttpError(404, 'Inventory item not found.');
  await item.update(d);
  await audit(req, 'inventory.update', 'inventory', item.id, d);
  res.json({ item });
}));

r.delete('/inventory/:id', wrap(async (req, res) => {
  const item = await InventoryItem.findOne({ where: { id: req.params.id, businessId: req.businessId } });
  if (!item) throw new HttpError(404, 'Inventory item not found.');
  await item.destroy();
  await audit(req, 'inventory.delete', 'inventory', item.id);
  res.json({ ok: true });
}));

r.get('/calendar', wrap(async (req, res) => {
  const { start, end } = parse(calendarRange, req.query);
  const orders = await Order.findAll({
    where: { businessId: req.businessId, dueDate: { [Op.between]: [start, end] } },
    include: [{ model: Customer, as: 'customer', attributes: ['id', 'name'] }, { model: OrderItem, as: 'items', attributes: ['garment', 'stage'] }],
    order: [['dueDate', 'ASC']], limit: 1000,
  });
  res.json({ orders });
}));

r.get('/receipts/:id', wrap(async (req, res) => {
  const order = await Order.findOne({
    where: { id: req.params.id, businessId: req.businessId },
    include: [
      { model: Customer, as: 'customer', attributes: ['id', 'name', 'phone'] },
      { model: OrderItem, as: 'items' },
      { model: Payment, as: 'payments' },
    ],
  });
  if (!order) throw new HttpError(404, 'Order not found.');
  await auditEvent(req, 'order.receipt_view', { userId: req.user.id, businessId: req.businessId, entity: 'order', entityId: order.id });
  res.json({ order, business: req.business });
}));

r.get('/audit', wrap(async (req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'Only the business owner can view the audit log.');
  const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).optional(), cursor: z.string().datetime().optional() }).strict(), req.query);
  const where = { businessId: req.businessId };
  const limit = q.limit || 50;
  if (q.cursor) where.createdAt = { [Op.lt]: new Date(q.cursor) };
  const rows = await AuditLog.findAll({ where, include: [{ model: User, as: 'user', attributes: ['id', 'name', 'email', 'role'], required: false }], order: [['createdAt', 'DESC']], limit: limit + 1 });
  const hasMore = rows.length > limit;
  const logs = hasMore ? rows.slice(0, limit) : rows;
  res.json({ logs, nextCursor: hasMore ? logs[logs.length - 1].createdAt.toISOString() : null });
}));

r.get('/export/:kind', wrap(async (req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'Only the business owner can export records.');
  const kind = req.params.kind;
  if (kind === 'customers') {
    const rows = await Customer.findAll({ where: { businessId: req.businessId }, order: [['name', 'ASC']], limit: 10000 });
    return sendCsv(res, 'customers.csv', ['name', 'phone', 'email', 'address', 'archived', 'createdAt'], rows.map((r) => r.toJSON()));
  }
  if (kind === 'orders') {
    const rows = await Order.findAll({ where: { businessId: req.businessId }, include: [{ model: Customer, as: 'customer', attributes: ['name', 'phone'] }, { model: OrderItem, as: 'items' }, { model: Payment, as: 'payments' }], order: [['createdAt', 'DESC']], limit: 10000 });
    return sendCsv(res, 'orders.csv', ['reference', 'customer', 'phone', 'status', 'dueDate', 'totalMinor', 'paidMinor', 'balanceMinor', 'items', 'createdAt'], rows.map((o) => {
      const j = o.toJSON(); const paid = (j.payments || []).reduce((s, p) => s + p.amountMinor, 0);
      return { reference: j.reference, customer: j.customer?.name || '', phone: j.customer?.phone || '', status: j.status, dueDate: j.dueDate || '', totalMinor: j.totalMinor, paidMinor: paid, balanceMinor: j.totalMinor - paid, items: (j.items || []).map((i) => `${i.quantity}x ${i.garment}`).join('; '), createdAt: j.createdAt };
    }));
  }
  if (kind === 'expenses') {
    const rows = await Expense.findAll({ where: { businessId: req.businessId }, order: [['spentAt', 'DESC']], limit: 10000 });
    return sendCsv(res, 'expenses.csv', ['spentAt', 'description', 'category', 'amountMinor', 'createdAt'], rows.map((r) => r.toJSON()));
  }
  if (kind === 'inventory') {
    const rows = await InventoryItem.findAll({ where: { businessId: req.businessId }, order: [['name', 'ASC']], limit: 10000 });
    return sendCsv(res, 'inventory.csv', ['name', 'sku', 'quantity', 'unit', 'reorderAt', 'unitCostMinor'], rows.map((r) => r.toJSON()));
  }
  throw new HttpError(404, 'Unknown export.');
}));

module.exports = r;
