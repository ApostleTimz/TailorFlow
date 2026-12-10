const { Router } = require('express');
const { z } = require('zod');
const rateLimit = require('express-rate-limit');
const { Op, QueryTypes } = require('sequelize');
const { sequelize, Customer, Order, Payment, Expense } = require('../models');
const { wrap, parse, requireAuth, clientKey } = require('../middleware');
const { askOpenRouter } = require('../lib/ai');

const r = Router();
r.use(requireAuth);
r.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.AI_RATE_LIMIT || 30), standardHeaders: true, legacyHeaders: false, message: { error: 'Too many AI requests. Please try again in a few minutes.' }, keyGenerator: (req) => clientKey(req, 'ai') }));

const money = (minor, currency) => `${currency} ${(Number(minor || 0) / 100).toFixed(2)}`;

async function businessContext(req) {
  const b = req.businessId;
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const today = now.toISOString().slice(0, 10);
  const soon = new Date(now.getTime() + 7 * 864e5).toISOString().slice(0, 10);
  const openWhere = { businessId: b, status: { [Op.notIn]: ['delivered', 'cancelled'] } };
  const [activeOrders, customers, received, due, overdue, dueSoon, recentExpenses] = await Promise.all([
    Order.count({ where: openWhere }),
    Customer.count({ where: { businessId: b, archived: false } }),
    Payment.sum('amountMinor', { where: { businessId: b, paidAt: { [Op.gte]: monthStart } } }),
    sequelize.query(`SELECT COALESCE(SUM(o.total_minor - COALESCE(p.paid,0)),0)::bigint AS due, COUNT(*)::int AS cnt FROM orders o LEFT JOIN (SELECT order_id, SUM(amount_minor) paid FROM payments GROUP BY order_id) p ON p.order_id = o.id WHERE o.business_id = :b AND o.status <> 'cancelled' AND o.total_minor - COALESCE(p.paid,0) > 0`, { replacements: { b }, type: QueryTypes.SELECT }),
    Order.findAll({ where: { ...openWhere, dueDate: { [Op.lt]: today } }, include: [{ model: Customer, as: 'customer', attributes: ['name'] }], order: [['dueDate', 'ASC']], limit: 5 }),
    Order.findAll({ where: { ...openWhere, dueDate: { [Op.between]: [today, soon] } }, include: [{ model: Customer, as: 'customer', attributes: ['name'] }], order: [['dueDate', 'ASC']], limit: 5 }),
    Expense.findAll({ where: { businessId: b }, order: [['spentAt', 'DESC']], limit: 5 }),
  ]);
  const c = req.business.currency || 'NGN';
  return [
    `Business: ${req.business.name} (${c})`,
    `Active orders: ${activeOrders}`,
    `Customers (not archived): ${customers}`,
    `Received this month: ${money(received, c)}`,
    `Balances due: ${money(due[0]?.due, c)} across ${due[0]?.cnt || 0} unpaid orders`,
    `Overdue orders: ${overdue.map((o) => `${o.reference} ${o.customer?.name || ''} due ${o.dueDate}`).join('; ') || 'none'}`,
    `Due in next 7 days: ${dueSoon.map((o) => `${o.reference} ${o.customer?.name || ''} due ${o.dueDate}`).join('; ') || 'none'}`,
    `Recent expenses: ${recentExpenses.map((e) => `${e.description} ${money(e.amountMinor, c)} on ${e.spentAt}`).join('; ') || 'none'}`,
  ].join('\n');
}

const chatSchema = z.object({
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(2000) }).strict()).min(1).max(10),
}).strict();

r.post('/chat', wrap(async (req, res) => {
  const { messages } = parse(chatSchema, req.body);
  const context = await businessContext(req);
  const system = `You are TailorFlow's helpful assistant for a tailoring business. Answer clearly and practically. Use the business context when relevant. Do not invent records. If asked to take an action in the app, explain the exact steps/clicks. Keep answers concise.\n\nBusiness context:\n${context}`;
  const result = await askOpenRouter({ system, messages });
  res.json({ reply: result.text, model: result.model });
}));

const suggestSchema = z.object({ prompt: z.string().trim().min(3).max(500) }).strict();
r.post('/suggest-note', wrap(async (req, res) => {
  const { prompt } = parse(suggestSchema, req.body);
  const system = `You help a tailor write short, clear order notes. Return only the note text, no quotes, no markdown. Keep it under 280 characters.`;
  const result = await askOpenRouter({ system, messages: [{ role: 'user', content: prompt }] });
  res.json({ note: result.text.replace(/^"|"$/g, '').trim().slice(0, 500) });
}));

module.exports = r;
