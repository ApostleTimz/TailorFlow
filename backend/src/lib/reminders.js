const { Op } = require('sequelize');
const { Business, Customer, Order, OrderItem, Payment, AuditLog } = require('../models');
const { sendLifecycleNotification, normalizePhone } = require('./whatsapp');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEDUP_ACTION = 'whatsapp.due_soon';
const include = [
  { model: Customer, as: 'customer', attributes: ['id', 'name', 'phone'] },
  { model: OrderItem, as: 'items', separate: true, order: [['createdAt', 'ASC']] },
  { model: Payment, as: 'payments', separate: true, order: [['paidAt', 'ASC'], ['createdAt', 'ASC']] },
];

const isoDate = (date) => date.toISOString().slice(0, 10);

function shape(o) {
  const j = o.toJSON();
  const paidMinor = (j.payments || []).reduce((s, p) => s + p.amountMinor, 0);
  return { ...j, paidMinor, balanceMinor: j.totalMinor - paidMinor };
}

async function sendDueSoonReminders() {
  const now = new Date();
  const windowDays = Math.max(1, Number(process.env.WHATSAPP_DUE_WINDOW_DAYS || 7));
  const today = isoDate(now);
  const until = isoDate(new Date(now.getTime() + windowDays * DAY_MS));
  const orders = await Order.findAll({
    where: { status: { [Op.notIn]: ['delivered', 'cancelled'] }, dueDate: { [Op.between]: [today, until] } },
    include,
    order: [['dueDate', 'ASC']],
    limit: 500,
  });
  if (!orders.length) return { eligible: 0, sent: 0, skipped: 0, failed: 0 };

  const businesses = await Business.findAll({ where: { id: [...new Set(orders.map((o) => o.businessId))] }, attributes: ['id', 'currency'] });
  const businessById = new Map(businesses.map((b) => [b.id, b]));
  const recent = await AuditLog.findAll({
    where: { action: DEDUP_ACTION, createdAt: { [Op.gte]: new Date(now.getTime() - 3 * DAY_MS) } },
    attributes: ['businessId', 'entityId', 'meta'],
    limit: 2000,
  });
  const alreadySent = new Set(recent.filter((l) => l.meta?.dueDate).map((l) => `${l.businessId}:${l.entityId}:${l.meta.dueDate}`));

  const eligible = orders.map(shape).filter((o) => normalizePhone(o.customer?.phone, process.env.WHATSAPP_DEFAULT_COUNTRY_CODE));
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  for (const order of eligible) {
    const key = `${order.businessId}:${order.id}:${order.dueDate}`;
    if (alreadySent.has(key)) { skipped += 1; continue; }
    try {
      const result = await sendLifecycleNotification('due_soon', order, businessById.get(order.businessId));
      if (result.sent) {
        sent += 1;
        alreadySent.add(key);
        await AuditLog.create({
          businessId: order.businessId, userId: null, action: DEDUP_ACTION, entity: 'order', entityId: order.id,
          meta: { orderId: order.id, reference: order.reference, dueDate: order.dueDate, messageId: result.messageId || null },
        });
      } else if (result.reason === 'template-not-configured' || result.reason === 'not-configured') skipped += 1;
      else failed += 1;
    } catch (err) {
      failed += 1;
      console.error(`[whatsapp] due-date reminder failed for order ${order.reference}: ${err.message}`);
    }
  }
  return { eligible: eligible.length, sent, skipped, failed };
}

let running = false;
async function runReminderPass() {
  if (running) return null;
  running = true;
  try {
    const result = await sendDueSoonReminders();
    if (result.sent || result.failed) console.info(`[whatsapp] due-date reminders: ${result.sent} sent, ${result.failed} failed`);
    return result;
  } catch (err) {
    console.error(`[whatsapp] due-date reminder pass failed: ${err.message}`);
    return null;
  } finally {
    running = false;
  }
}

function startReminderScheduler() {
  if (process.env.WHATSAPP_REMINDERS_ENABLED === 'false') return;
  const interval = Math.max(DAY_MS / 4, Number(process.env.WHATSAPP_REMINDER_INTERVAL_MS || 6 * 60 * 60 * 1000));
  const first = setTimeout(runReminderPass, 60 * 1000);
  const timer = setInterval(runReminderPass, interval);
  if (first.unref) first.unref();
  if (timer.unref) timer.unref();
}

module.exports = { sendDueSoonReminders, runReminderPass, startReminderScheduler };
