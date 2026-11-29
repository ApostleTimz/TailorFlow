require('dotenv').config();
const dns = require('dns');
const net = require('net');
if (dns.setDefaultResultOrder) dns.setDefaultResultOrder('ipv4first');
if (net.setDefaultAutoSelectFamily) net.setDefaultAutoSelectFamily(false);
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set.'); process.exit(1); }
try { require('./lib/config'); } catch (e) { console.error(`Configuration error: ${e.message}`); process.exit(1); }
const { initDb } = require('./models');
const { runMigrations } = require('./migrations');
const { startReminderScheduler } = require('./lib/reminders');
const app = require('./app');

async function connectWithRetry(attempt = 1) {
  try {
    await initDb();
  } catch (e) {
    if (attempt >= 5) throw e;
    console.error(`Database connection failed (attempt ${attempt}/5): ${e.message}; retrying in 2s.`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return connectWithRetry(attempt + 1);
  }
}

connectWithRetry().then(runMigrations).then(() => {
  const port = process.env.PORT || 4000;
  const server = app.listen(port, () => {
    console.log(`TailorFlow listening on port ${port}`);
    startReminderScheduler();
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 35_000;
  server.keepAliveTimeout = 5_000;
  if ('maxRequestsPerSocket' in server) server.maxRequestsPerSocket = 100;
}).catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
