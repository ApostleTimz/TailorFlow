import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { download } from '../api.js';
import { usePagedQuery } from '../lib/usePagedQuery.js';
import { date, money, stageLabel } from '../lib.js';
import { Badge, Button, Empty, ErrorNote, LinkButton, Page, PageHeader, Spinner, statusTone } from '../ui.jsx';

const FILTERS = [['active', 'Active'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled'], ['all', 'All']];

export default function Orders() {
  const [filter, setFilter] = useState('active');
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const { business } = useAuth();
  useEffect(() => { const t = setTimeout(() => setDq(q), 250); return () => clearTimeout(t); }, [q]);
  const { rows, error, loading, loadingMore, nextCursor, reload, loadMore } = usePagedQuery(`/orders?filter=${filter}&q=${encodeURIComponent(dq)}`, 'orders');
  return (
    <Page>
      <PageHeader title="Orders" sub="Every garment, due date and balance.">
        <Button variant="ghost" onClick={async()=>{try{await download('/business/export/orders','orders.csv')}catch(e){alert(e.message)}}}>Export CSV</Button>
        <LinkButton to="/app/orders/new">Create order</LinkButton>
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex gap-2" role="group" aria-label="Filter orders">
          {FILTERS.map(([v, l]) => <button key={v} aria-pressed={filter === v} onClick={() => setFilter(v)} className={`rounded-full px-4 py-2 font-semibold ${filter === v ? 'bg-espresso text-ivory' : 'bg-ivory-200'}`}>{l}</button>)}
        </div>
        <input className="input max-w-xs" type="search" placeholder="Search order or customer" aria-label="Search orders" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {loading && !rows.length && <Spinner />}
      <ErrorNote error={error} onRetry={reload} />
      {!loading && !rows.length && !error && <Empty title="No orders here">Orders you create will appear in this list.</Empty>}
      {rows.length > 0 && (
        <>
          <motion.ul className="space-y-3" initial="h" animate="s" variants={{ s: { transition: { staggerChildren: 0.04 } } }}>
            {rows.map((o) => (
              <motion.li key={o.id} variants={{ h: { opacity: 0, y: 8 }, s: { opacity: 1, y: 0 } }}>
                <Link to={`/app/orders/${o.id}`} className="card flex flex-col gap-3 hover:border-bronze sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                  <span className="min-w-0"><b className="text-espresso">{o.reference}</b> · <span className="break-words">{o.customer.name}</span><span className="block text-sm text-charcoal/70 break-words">{o.items.map((i) => i.garment).join(', ')} · due {date(o.dueDate)}</span></span>
                  <span className="flex flex-wrap items-center gap-2 sm:gap-3"><Badge tone={statusTone(o.status)}>{stageLabel(o.status)}</Badge>
                    <span className="font-semibold">{o.status === 'cancelled' ? '' : o.balanceMinor > 0 ? `${money(o.balanceMinor, business.currency)} due` : 'Paid'}</span></span>
                </Link>
              </motion.li>
            ))}
          </motion.ul>
          {nextCursor && <div className="mt-4 flex justify-center"><Button variant="ghost" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading...' : 'Load more'}</Button></div>}
        </>
      )}
    </Page>
  );
}
