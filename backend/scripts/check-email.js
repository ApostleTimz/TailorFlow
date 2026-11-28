require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const dns = require('dns');
const net = require('net');
if (dns.setDefaultResultOrder) dns.setDefaultResultOrder('ipv4first');
if (net.setDefaultAutoSelectFamily) net.setDefaultAutoSelectFamily(false);
const { deliver } = require('../src/lib/email');

const configured = String(process.env.EMAIL_FROM || process.env.SMTP_USER || '').trim();
const recipient = configured.replace(/.*<([^>]+)>.*/, '$1').trim() || configured;

async function main() {
  if (!recipient) {
    console.error('EMAIL_FROM is not configured. Set it to a sender verified in Brevo.');
    process.exitCode = 1;
    return;
  }
  const apiKey = process.env.BREVO_API_KEY || process.env.SMTP_KEY;
  console.log(`Provider: ${apiKey ? 'Brevo API' : process.env.SMTP_HOST ? 'SMTP relay' : 'not configured'}`);
  console.log(`Sender: ${configured}`);
  try {
    const result = await deliver(recipient, 'TailorFlow email check', 'Brevo delivery is configured correctly.');
    console.log(result && result.messageId ? `Accepted by Brevo. Message ID: ${result.messageId}` : 'Accepted by Brevo.');
  } catch (err) {
    console.error(`Delivery failed: ${err.message}`);
    process.exitCode = 1;
  }
}

main();
