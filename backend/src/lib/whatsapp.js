const DEFAULT_COUNTRY_CODE = '234';
const LIFECYCLE_ENV = {
  fitting: 'WHATSAPP_FITTING_TEMPLATE_NAME',
  ready: 'WHATSAPP_READY_TEMPLATE_NAME',
  due_soon: 'WHATSAPP_DUE_SOON_TEMPLATE_NAME',
  balance: 'WHATSAPP_BALANCE_TEMPLATE_NAME',
  delivered: 'WHATSAPP_DELIVERED_TEMPLATE_NAME',
};

function normalizePhone(value, countryCode) {
  if (value == null) return null;
  const code = String(countryCode || DEFAULT_COUNTRY_CODE).replace(/\D/g, '') || DEFAULT_COUNTRY_CODE;
  let raw = String(value).trim();
  if (raw.startsWith('00')) raw = `+${raw.slice(2)}`;
  const cleaned = raw.replace(/[^\d+]/g, '');
  let national;
  if (cleaned.startsWith('+')) national = cleaned.slice(1);
  else if (cleaned.startsWith('0')) national = `${code}${cleaned.slice(1)}`;
  else national = `${code}${cleaned}`;
  if (!/^\d{8,15}$/.test(national)) return null;
  return national;
}

function formatMoney(minor, currency) {
  const amount = (Number(minor) || 0) / 100;
  const code = currency || 'NGN';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }).format(amount);
  } catch {
    return `${code} ${amount.toFixed(2)}`;
  }
}

function formatDueDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return 'To be confirmed';
  const d = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return 'To be confirmed';
  return new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
}

const customerName = (order) => String(order.customer?.name || 'there').slice(0, 120);
const reference = (order) => String(order.reference || '');
const balanceText = (order, business) => (Number(order.balanceMinor) > 0
  ? formatMoney(order.balanceMinor, business?.currency)
  : 'Paid in full');

function buildOrderMessage(order, business) {
  const name = customerName(order);
  const garments = (order.items || [])
    .map((i) => (Number(i.quantity) > 1 ? `${i.quantity} x ${i.garment}` : i.garment))
    .join(', ')
    .slice(0, 1024) || 'your garments';
  const due = formatDueDate(order.dueDate);
  const ref = reference(order);
  const balanceMinor = Number(order.balanceMinor) || 0;
  if (balanceMinor > 0) {
    const balance = formatMoney(balanceMinor, business?.currency);
    return {
      template: process.env.WHATSAPP_TEMPLATE_NAME || 'order_confirmation',
      parameters: [name, ref, garments, balance, due],
      text: `Hi ${name}, your order ${ref} is confirmed. Garments: ${garments}. Balance: ${balance}. Delivery date: ${due}.`,
    };
  }
  return {
    template: process.env.WHATSAPP_PAID_TEMPLATE_NAME || 'order_paid_confirmation',
    parameters: [name, ref, garments, due],
    text: `Hi ${name}, your order ${ref} is confirmed. Garments: ${garments}. Delivery date: ${due}.`,
  };
}

function buildLifecycleMessage(event, order, business) {
  const name = customerName(order);
  const ref = reference(order);
  const due = formatDueDate(order.dueDate);
  const balance = balanceText(order, business);
  switch (event) {
    case 'fitting':
      return { parameters: [name, ref, due], text: `Hi ${name}, order ${ref} is ready for fitting. Delivery date: ${due}.` };
    case 'ready':
      return { parameters: [name, ref, balance, due], text: `Hi ${name}, order ${ref} is ready for collection. Balance: ${balance}. Delivery date: ${due}.` };
    case 'due_soon':
      return { parameters: [name, ref, due, balance], text: `Hi ${name}, order ${ref} is due on ${due}. Balance: ${balance}.` };
    case 'balance':
      return { parameters: [name, ref, balance, due], text: `Hi ${name}, order ${ref} still has a balance of ${balance}. Delivery date: ${due}.` };
    case 'delivered':
      return { parameters: [name, ref], text: `Hi ${name}, order ${ref} has been delivered. Thank you for choosing TailorFlow.` };
    default:
      return null;
  }
}

async function sendTemplate({ to, template, parameters, text, ref }) {
  if (!to) {
    console.info(`[whatsapp] no usable WhatsApp number for order ${ref}; message not sent`);
    return { sent: false, reason: 'no-phone' };
  }
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    if (process.env.NODE_ENV === 'production') console.error(`[whatsapp] delivery is not configured; order ${ref} was not notified`);
    else console.info(`[whatsapp] development preview for ${to}: ${text}`);
    return { sent: false, reason: 'not-configured' };
  }
  const version = process.env.WHATSAPP_API_VERSION || 'v21.0';
  const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(phoneNumberId)}/messages`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: template,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US' },
        components: [{ type: 'body', parameters: parameters.map((p) => ({ type: 'text', text: p })) }],
      },
    }),
    signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(10000) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`WhatsApp API ${res.status}: ${data.error?.message || JSON.stringify(data)}`);
  return { sent: true, messageId: data.messages?.[0]?.id };
}

async function sendOrderNotification(order, business) {
  const { parameters, text, template } = buildOrderMessage(order, business);
  return sendTemplate({ to: normalizePhone(order.customer?.phone, process.env.WHATSAPP_DEFAULT_COUNTRY_CODE), template, parameters, text, ref: reference(order) });
}

async function sendLifecycleNotification(event, order, business) {
  const built = buildLifecycleMessage(event, order, business);
  if (!built) return { sent: false, reason: 'unknown-event' };
  const template = process.env[LIFECYCLE_ENV[event]];
  if (!template) {
    if (process.env.NODE_ENV === 'production') console.error(`[whatsapp] template for ${event} is not configured; order ${reference(order)} was not notified`);
    else console.info(`[whatsapp] development preview (${event}) for ${order.reference}: ${built.text}`);
    return { sent: false, reason: 'template-not-configured' };
  }
  return sendTemplate({
    to: normalizePhone(order.customer?.phone, process.env.WHATSAPP_DEFAULT_COUNTRY_CODE),
    template,
    parameters: built.parameters,
    text: built.text,
    ref: reference(order),
  });
}

module.exports = {
  sendOrderNotification, sendLifecycleNotification, normalizePhone, buildOrderMessage, buildLifecycleMessage, formatMoney, formatDueDate,
};
