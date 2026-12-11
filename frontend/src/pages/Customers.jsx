import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Link, useNavigate } from 'react-router-dom';
import { api, download } from '../api.js';
import { usePagedQuery } from '../lib/usePagedQuery.js';
import { Button, Empty, ErrorNote, Field, Page, PageHeader, Spinner } from '../ui.jsx';

export function CustomerForm({ initial = {}, onSaved, onCancel, submitLabel = 'Save customer' }) {
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const f = err?.fields || {};
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await onSaved(Object.fromEntries(new FormData(e.target))); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
      <Field label="Full name" error={f.name}><input className="input" name="name" defaultValue={initial.name} required autoFocus /></Field>
      <Field label="Phone or WhatsApp" error={f.phone}><input className="input" name="phone" type="tel" defaultValue={initial.phone || ''} /></Field>
      <Field label="Email (optional)" error={f.email}><input className="input" name="email" type="email" defaultValue={initial.email || ''} /></Field>
      <Field label="Address (optional)" error={f.address}><input className="input" name="address" defaultValue={initial.address || ''} /></Field>
      <div className="sm:col-span-2"><Field label="Notes and preferences (optional)" error={f.notes}><textarea className="input" name="notes" rows={2} defaultValue={initial.notes || ''} /></Field></div>
      {err && !Object.keys(f).length && <div className="sm:col-span-2"><ErrorNote error={err} /></div>}
      <div className="flex gap-2 sm:col-span-2"><Button disabled={busy}>{busy ? 'Saving...' : submitLabel}</Button>{onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}</div>
    </form>
  );
}

export default function Customers() {
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState(null);
  const nav = useNavigate();
  useEffect(() => { const t = setTimeout(() => setDq(q), 250); return () => clearTimeout(t); }, [q]);
  const { rows, error, loading, loadingMore, nextCursor, reload, loadMore } = usePagedQuery(`/customers?q=${encodeURIComponent(dq)}${archived ? '&archived=1' : ''}`, 'customers');
  const importCsv = async (file, dryRun) => {
    setImportMsg(null); setImporting(true);
    try {
      const csv = await file.text();
      const r = await api('/customers/import', { method: 'POST', body: { csv, dryRun } });
      setImportMsg(`${dryRun ? 'Preview' : 'Import'}: ${r.created} ${dryRun ? 'to create' : 'created'}, ${r.skipped} duplicates skipped, ${r.errors.length} invalid.${r.errors[0] ? ` First issue: row ${r.errors[0].row} (${r.errors[0].name}) - ${r.errors[0].message}` : ''}`);
      if (!dryRun) reload();
    } catch (e) { setImportMsg(e.message || 'Import failed.'); }
    finally { setImporting(false); }
  };

  return (
    <Page>
      <PageHeader title="Customers" sub="Find anyone by name or phone number.">
        <label className={"rounded-full border border-bronze/70 px-5 py-2.5 font-semibold text-espresso hover:bg-bronze/10 cursor-pointer " + (importing ? 'opacity-60 pointer-events-none' : '')}>
          {importing ? 'Importing...' : 'Import CSV'}
          <input type="file" accept=".csv,text/csv" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value=''; if (f) { if (window.confirm('Import customers from this CSV? Click OK to import, or Cancel to preview only.')) await importCsv(f,false); else await importCsv(f,true); } }} />
        </label>
        <Button variant="ghost" onClick={async()=>{try{await download('/business/export/customers','customers.csv')}catch(e){alert(e.message)}}}>Export CSV</Button>
        <Button onClick={() => setAdding((a) => !a)}>{adding ? 'Close' : 'Add customer'}</Button>
      </PageHeader>
      {importMsg && <p className="mb-4 rounded-xl bg-ivory-200 p-3 text-sm text-charcoal">{importMsg}</p>}
      <AnimatePresence>
        {adding && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="card mb-6"><CustomerForm onCancel={() => setAdding(false)} onSaved={async (d) => { const r = await api('/customers', { method: 'POST', body: d }); nav(`/app/customers/${r.customer.id}`); }} /></div>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="mb-4 flex flex-wrap gap-3">
        <input className="input max-w-md" type="search" placeholder="Search by name or phone" aria-label="Search customers" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} className="h-5 w-5 accent-bronze" /> Show archived</label>
      </div>
      {loading && !rows.length && <Spinner />}
      <ErrorNote error={error} onRetry={reload} />
      {!loading && !rows.length && !error && <Empty title={dq ? 'No matching customers' : 'No customers yet'}>{dq ? 'Try a different name or number.' : 'Add your first customer to get started.'}</Empty>}
      {rows.length > 0 && (
        <>
          <motion.ul className="divide-y divide-ivory-300 overflow-hidden rounded-2xl border border-ivory-300 bg-white/70" initial="h" animate="s" variants={{ s: { transition: { staggerChildren: 0.03 } } }}>
            {rows.map((c) => (
              <motion.li key={c.id} variants={{ h: { opacity: 0, x: -8 }, s: { opacity: 1, x: 0 } }}>
                <Link to={`/app/customers/${c.id}`} className="flex flex-col gap-1 px-4 py-4 hover:bg-ivory-200 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
                  <span className="font-semibold text-espresso break-words">{c.name}</span><span className="text-charcoal/70 break-words">{c.phone || 'No phone'}</span>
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
