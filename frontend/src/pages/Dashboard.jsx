import { useState } from 'react';
import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { api, useQuery } from '../api.js';
import { useAuth } from '../auth.jsx';
import { ChartCard, GroupedBarChart, LineChart } from '../charts.jsx';
import { date, money } from '../lib.js';
import { Button, Empty, ErrorNote, LinkButton, Page, PageHeader, Spinner } from '../ui.jsx';

const sum = (values) => values.reduce((total, value) => total + value, 0);
const monthLabel = (key) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' });

function Summary({ label, value, tone = 'text-espresso' }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-charcoal/60">{label}</p>
      <p className={`mt-0.5 font-serif text-lg ${tone}`}>{value}</p>
    </div>
  );
}

function OrderList({ title, orders, empty }) {
  return (
    <div className="card">
      <h2 className="text-2xl">{title}</h2>
      {orders.length === 0 ? <p className="mt-3 text-charcoal/70">{empty}</p> : (
        <ul className="mt-3 divide-y divide-ivory-300">
          {orders.map((o) => (
            <li key={o.id}><Link to={`/app/orders/${o.id}`} className="flex items-center justify-between gap-3 py-3 hover:text-bronze-700">
              <span><b>{o.reference}</b> · {o.customer.name}</span><span className="text-sm text-charcoal/70">{date(o.dueDate)}</span>
            </Link></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Assistant() {
  const [messages, setMessages] = useState([{ role: 'assistant', content: 'Hi! I can help with your business numbers, overdue orders, or how to use TailorFlow. What do you need?' }]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const send = async (e) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    const next = [...messages, { role: 'user', content: text }].slice(-10);
    setMessages(next); setInput(''); setBusy(true); setErr(null);
    try {
      const r = await api('/ai/chat', { method: 'POST', body: { messages: next.filter((m) => m.role === 'user' || m.role === 'assistant') } });
      setMessages((m) => [...m, { role: 'assistant', content: r.reply }].slice(-10));
    } catch (e) { setErr(e.message || 'AI request failed.'); }
    finally { setBusy(false); }
  };
  return (
    <div className="card mt-6">
      <div className="flex items-center justify-between gap-3">
        <div><h2 className="text-2xl">AI assistant</h2><p className="text-sm text-charcoal/70">Ask about your business or how to use TailorFlow.</p></div>
      </div>
      <div className="mt-4 max-h-72 space-y-3 overflow-auto rounded-xl bg-ivory-100 p-3">
        {messages.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2 text-sm ${m.role === 'user' ? 'bg-espresso text-ivory' : 'bg-white text-charcoal border border-ivory-300'}`}>{m.content}</div>
          </div>
        ))}
        {busy && <p className="text-sm text-charcoal/60">Thinking...</p>}
      </div>
      {err && <p className="mt-2 text-sm text-red-800">{err}</p>}
      <form onSubmit={send} className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input className="input flex-1" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask about overdue orders, balances, or what to do next..." maxLength={2000} />
        <Button disabled={busy || !input.trim()}>{busy ? 'Sending...' : 'Ask'}</Button>
      </form>
    </div>
  );
}

export default function Dashboard() {
  const [months, setMonths] = useState(6);
  const { data, error, loading, reload } = useQuery('/dashboard');
  const trends = useQuery(`/dashboard/trends?months=${months}`);
  const { business, user } = useAuth();
  const [reminding, setReminding] = useState(false);
  const [reminderMsg, setReminderMsg] = useState(null);
  const c = business.currency;
  const trendData = trends.data;
  const labels = trendData?.months.map(monthLabel) || [];
  const received = trendData?.transactions.map((t) => t.totalMinor) || [];
  const spent = trendData?.expenses.map((e) => e.totalMinor) || [];
  const receivedTotal = sum(received);
  const spentTotal = sum(spent);
  const transactionCount = sum(trendData?.transactions.map((t) => t.count) || []);
  const orderTotal = sum(trendData?.orders.map((o) => o.count) || []);
  const customerTotal = sum(trendData?.customersGained || []);
  const stats = data && [
    ['Active orders', data.activeOrders], ['Customers', data.customers],
    ['Received this month', money(data.receivedThisMonthMinor, c)], ['Balances due', money(data.balancesDueMinor, c), `${data.unpaidOrders} unpaid order${data.unpaidOrders === 1 ? '' : 's'}`],
  ];
  const remindAll = async () => {
    setReminding(true); setReminderMsg(null);
    try {
      const r = await api('/orders/reminders/balance', { method: 'POST', body: {} });
      const reasons = [...new Set((r.results || []).filter((x) => !x.sent && x.reason).map((x) => x.reason))];
      const detail = reasons.length ? ` (${reasons.join(', ')})` : '';
      setReminderMsg(`Sent ${r.sent} balance reminder${r.sent === 1 ? '' : 's'}${r.failed ? `, ${r.failed} failed${detail}` : ''}.`);
      reload();
    } catch (e) { setReminderMsg(e.message); }
    finally { setReminding(false); }
  };
  return (
    <Page>
      <PageHeader title={`Hello, ${user.name.split(' ')[0]}`} sub="Here is what needs your attention today.">
        <Button variant="ghost" onClick={remindAll} disabled={reminding || !data?.unpaidOrders}>{reminding ? 'Sending...' : 'Remind unpaid customers'}</Button>
        <LinkButton to="/app/customers" variant="ghost">Add customer</LinkButton>
        <LinkButton to="/app/orders/new">Create order</LinkButton>
      </PageHeader>
      {loading && <Spinner />}
      <ErrorNote error={error} onRetry={reload} />
      {reminderMsg && <p className="mb-4 rounded-xl bg-ivory-200 p-3 text-sm text-charcoal">{reminderMsg}</p>}
      {data && (
        <>
          <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 lg:grid-cols-4">
            {stats.map(([l, v, s], i) => (
              <motion.div key={l} className="card min-w-0" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.07 }}>
                <p className="text-sm font-semibold text-charcoal/70">{l}</p>
                <p className="mt-1 font-serif text-2xl sm:text-3xl text-espresso break-words">{v}</p>{s && <p className="text-sm text-charcoal/70">{s}</p>}
              </motion.div>
            ))}
          </div>
          <section className="mt-6" aria-labelledby="insights-heading">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="insights-heading" className="text-2xl">Business insights</h2>
                <p className="text-sm text-charcoal/70">Monthly activity across your business.</p>
              </div>
              <div className="inline-flex rounded-full border border-ivory-300 bg-white/70 p-1" role="group" aria-label="Chart period">
                {[6, 12].map((m) => (
                  <button key={m} type="button" onClick={() => setMonths(m)} aria-pressed={months === m} className={`rounded-full px-3 py-1.5 text-sm font-semibold transition-colors ${months === m ? 'bg-espresso text-ivory' : 'text-charcoal/70 hover:text-espresso'}`}>{m} months</button>
                ))}
              </div>
            </div>
            {trends.loading && !trendData && <Spinner />}
            <ErrorNote error={trends.error} onRetry={trends.reload} />
            {trendData && (
              <div className={`grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] ${trends.loading ? 'opacity-60' : ''}`}>
                <ChartCard title="Transactions & expenses" subtitle={`Payments received against expenses over the last ${months} months.`} legend={[['Transactions', '#a67c52'], ['Expenses', '#2b1b14']]}>
                  <GroupedBarChart
                    labels={labels}
                    series={[
                      { name: 'Transactions', values: received, color: '#a67c52' },
                      { name: 'Expenses', values: spent, color: '#2b1b14' },
                    ]}
                    formatValue={(value, i, name) => name === 'Transactions' ? `${money(value, c)} from ${trendData.transactions[i].count} transaction${trendData.transactions[i].count === 1 ? '' : 's'}` : money(value, c)}
                    formatScale={(value) => money(value, c)}
                    emptyMessage="No transactions or expenses recorded in this period."
                  />
                  <div className="mt-4 grid grid-cols-3 gap-3 border-t border-ivory-300 pt-4">
                    <Summary label="Received" value={money(receivedTotal, c)} />
                    <Summary label="Spent" value={money(spentTotal, c)} />
                    <Summary label="Net" value={money(receivedTotal - spentTotal, c)} tone={receivedTotal - spentTotal < 0 ? 'text-red-800' : 'text-green-800'} />
                  </div>
                  <p className="mt-2 text-xs text-charcoal/60">{transactionCount} transactions recorded in this period.</p>
                </ChartCard>
                <ChartCard title="Orders & customers" subtitle={`New orders and customers gained over the last ${months} months.`} legend={[['Orders', '#74522e'], ['Customers gained', '#c9a275']]}>
                  <LineChart
                    labels={labels}
                    series={[
                      { name: 'Orders', values: trendData.orders.map((o) => o.count), color: '#74522e' },
                      { name: 'Customers gained', values: trendData.customersGained, color: '#c9a275' },
                    ]}
                    formatValue={(value, i, name) => `${value} ${name === 'Orders' ? 'orders' : 'customers'}`}
                    formatScale={(value) => `${value}`}
                    emptyMessage="No orders or new customers in this period."
                  />
                  <div className="mt-4 grid grid-cols-2 gap-3 border-t border-ivory-300 pt-4">
                    <Summary label="Orders" value={orderTotal} />
                    <Summary label="Customers gained" value={customerTotal} />
                  </div>
                </ChartCard>
              </div>
            )}
          </section>
          {data.customers === 0 && <div className="mt-6"><Empty title="Start with your first customer">Add a customer, take their measurements, then create an order. <Link className="font-semibold text-bronze-700 underline" to="/app/customers">Add a customer</Link></Empty></div>}
          <div className="mt-6 grid gap-4 md:grid-cols-2">
            <OrderList title={`Overdue (${data.overdueCount})`} orders={data.overdue} empty="Nothing overdue. Well done." />
            <OrderList title="Due in the next 7 days" orders={data.dueSoon} empty="No deliveries due this week." />
          </div>
          <Assistant />
        </>
      )}
    </Page>
  );
}
