import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useQuery } from '../api.js';
import { useAuth } from '../auth.jsx';
import { usePagedQuery } from '../lib/usePagedQuery.js';
import { money } from '../lib.js';
import { Button, Empty, ErrorNote, Field, Page, PageHeader, Spinner } from '../ui.jsx';

const monthStart = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); };
const dateInput = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function Staff() {
  const q = useQuery('/auth/staff');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const submit = async (e) => {
    e.preventDefault(); setError(null); const d = Object.fromEntries(new FormData(e.target));
    try { await api('/auth/staff', { method: 'POST', body: d }); e.target.reset(); await q.reload(); } catch (x) { setError(x); }
  };
  const act = async (id, body, label) => {
    setBusy(id + label); setError(null);
    try { await api(`/auth/staff/${id}`, { method: body ? 'PATCH' : 'DELETE', body }); await q.reload(); } catch (x) { setError(x); } finally { setBusy(null); }
  };
  const resetPw = async (id) => {
    const password = window.prompt('New password for this staff member (8+ chars, letter+number):');
    if (!password) return;
    await act(id, { password }, 'pw');
  };
  return <Page><PageHeader title="Staff accounts" sub="Manage staff access to this business." />
    <div className="grid gap-5 lg:grid-cols-2">
      <form onSubmit={submit} className="card grid content-start gap-3"><h2 className="text-2xl">Add staff member</h2>
        <Field label="Name"><input className="input" name="name" required minLength="2" maxLength="100" /></Field>
        <Field label="Email"><input className="input" type="email" name="email" required maxLength="254" /></Field>
        <Field label="Temporary password" hint="Share securely; staff can change it after sign-in."><input className="input" type="password" name="password" minLength="8" maxLength="72" required /></Field>
        <ErrorNote error={error} /><Button>Create staff account</Button>
      </form>
      <div className="card"><h2 className="text-2xl">Team</h2>{q.loading ? <Spinner /> : <ErrorNote error={q.error} onRetry={q.reload} />}
        <ul className="mt-3 divide-y divide-ivory-300">{(q.data?.users || []).map((u) => <li key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div><b>{u.name}</b><p className="text-sm text-charcoal/70">{u.email} · {u.role}{u.active === false ? ' · deactivated' : ''}</p></div>
          {u.role === 'staff' && <div className="flex flex-wrap gap-2">
            <Button variant="ghost" className="!px-3 !py-1.5 text-sm" disabled={busy === u.id + 'a'} onClick={() => act(u.id, { active: u.active === false }, 'a')}>{u.active === false ? 'Activate' : 'Deactivate'}</Button>
            <Button variant="ghost" className="!px-3 !py-1.5 text-sm" disabled={busy === u.id + 'pw'} onClick={() => resetPw(u.id)}>Reset password</Button>
            <Button variant="danger" className="!px-3 !py-1.5 text-sm" disabled={busy === u.id + 'd'} onClick={() => window.confirm(`Remove ${u.name}?`) && act(u.id, null, 'd')}>Remove</Button>
          </div>}
        </li>)}</ul>
      </div>
    </div></Page>;
}

function Calendar() {
  const [month, setMonth] = useState(dateInput(monthStart()));
  const dates = useMemo(() => { const [y, m] = month.split('-').map(Number); const first = new Date(y, m - 1, 1), last = new Date(y, m, 0); return { start: dateInput(first), end: dateInput(last), days: last.getDate(), offset: (first.getDay() + 6) % 7 }; }, [month]);
  const cal = useQuery(`/business/calendar?start=${dates.start}&end=${dates.end}`);
  const byDay = {}; for (const o of cal.data?.orders || []) (byDay[o.dueDate] ||= []).push(o);
  return <Page><PageHeader title="Delivery calendar" sub="Orders grouped by their due date." /><div className="card">
    <div className="mb-4 flex flex-wrap items-center gap-2 sm:justify-between">
      <Button variant="ghost" onClick={() => { const [y, m] = month.split('-').map(Number); setMonth(dateInput(new Date(y, m - 2, 1))); }}>Previous</Button>
      <input aria-label="Calendar month" className="input w-full max-w-48" type="month" value={month.slice(0, 7)} onChange={(e) => setMonth(`${e.target.value}-01`)} />
      <Button variant="ghost" onClick={() => { const [y, m] = month.split('-').map(Number); setMonth(dateInput(new Date(y, m, 1))); }}>Next</Button>
    </div>
    {cal.loading ? <Spinner /> : <ErrorNote error={cal.error} onRetry={cal.reload} />}
    <div className="overflow-x-auto -mx-1 px-1">
      <div className="min-w-[42rem] grid grid-cols-7 gap-1 text-center text-sm">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => <b key={x} className="p-2">{x}</b>)}
        {Array.from({ length: dates.offset }, (_, i) => <div key={`e${i}`} />)}
        {Array.from({ length: dates.days }, (_, i) => { const day = String(i + 1).padStart(2, '0'), key = `${month.slice(0, 7)}-${day}`; return <div key={key} className="min-h-24 rounded-lg border border-ivory-300 p-1 text-left"><b>{i + 1}</b>{(byDay[key] || []).map((o) => <Link key={o.id} className="mt-1 block truncate rounded bg-bronze/25 px-1 text-xs" to={`/app/orders/${o.id}`}>{o.reference} {o.customer.name}</Link>)}</div>; })}
      </div>
    </div></div></Page>;
}

function ExpenseInventory({ mode }) {
  const { business } = useAuth();
  const isExpense = mode === 'expenses';
  const q = usePagedQuery(isExpense ? '/business/expenses' : '/business/inventory', isExpense ? 'expenses' : 'items');
  const [error, setError] = useState(null);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(null);
  const submit = async (e) => {
    e.preventDefault(); setError(null); const d = Object.fromEntries(new FormData(e.target));
    try {
      if (isExpense) await api('/business/expenses', { method: 'POST', body: { ...d, amountMinor: Math.round(Number(d.amount) * 100) } });
      else await api('/business/inventory', { method: 'POST', body: { ...d, quantity: Number(d.quantity), reorderAt: Number(d.reorderAt), unitCostMinor: Math.round(Number(d.unitCost || 0) * 100) } });
      e.target.reset(); await q.reload();
    } catch (x) { setError(x); }
  };
  const saveInv = async (e) => {
    e.preventDefault(); setBusy(edit.id); setError(null); const d = Object.fromEntries(new FormData(e.target));
    try { await api(`/business/inventory/${edit.id}`, { method: 'PATCH', body: { ...d, quantity: Number(d.quantity), reorderAt: Number(d.reorderAt), unitCostMinor: Math.round(Number(d.unitCost || 0) * 100) } }); setEdit(null); await q.reload(); } catch (x) { setError(x); } finally { setBusy(null); }
  };
  const saveExpense = async (e) => {
    e.preventDefault(); setBusy(edit.id); setError(null); const d = Object.fromEntries(new FormData(e.target));
    try { await api(`/business/expenses/${edit.id}`, { method: 'PATCH', body: { ...d, amountMinor: Math.round(Number(d.amount) * 100) } }); setEdit(null); await q.reload(); } catch (x) { setError(x); } finally { setBusy(null); }
  };
  const del = async (id) => {
    if (!window.confirm('Delete this record?')) return;
    setBusy(id); setError(null);
    try { await api(`/business/${isExpense ? 'expenses' : 'inventory'}/${id}`, { method: 'DELETE' }); await q.reload(); } catch (x) { setError(x); } finally { setBusy(null); }
  };
  return <Page><PageHeader title={isExpense ? 'Expenses' : 'Inventory'} sub={isExpense ? 'Track business spending.' : 'Track stock and low quantities.'} />
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
      <form onSubmit={submit} className="card grid content-start gap-3"><h2 className="text-2xl">{isExpense ? 'Record expense' : 'Add stock item'}</h2>
        {isExpense ? <>
          <Field label="Description"><input className="input" name="description" required minLength="2" maxLength="180" /></Field>
          <Field label={`Amount (${business.currency})`}><input className="input" name="amount" type="number" min="0.01" step="0.01" required /></Field>
          <Field label="Category"><input className="input" name="category" maxLength="80" /></Field>
          <Field label="Date"><input className="input" name="spentAt" type="date" defaultValue={dateInput(new Date())} required /></Field>
        </> : <>
          <Field label="Item name"><input className="input" name="name" required minLength="2" maxLength="120" /></Field>
          <Field label="SKU"><input className="input" name="sku" maxLength="60" /></Field>
          <div className="grid grid-cols-2 gap-3"><Field label="Quantity"><input className="input" name="quantity" type="number" min="0" step="0.01" defaultValue="0" required /></Field><Field label="Unit"><input className="input" name="unit" defaultValue="item" required maxLength="30" /></Field></div>
          <div className="grid grid-cols-2 gap-3"><Field label="Reorder at"><input className="input" name="reorderAt" type="number" min="0" step="0.01" defaultValue="0" required /></Field><Field label={`Unit cost (${business.currency})`}><input className="input" name="unitCost" type="number" min="0" step="0.01" defaultValue="0" required /></Field></div>
        </>}
        <ErrorNote error={error} /><Button>Add {isExpense ? 'expense' : 'item'}</Button>
      </form>
      <section className="card"><h2 className="text-2xl">Recent {isExpense ? 'expenses' : 'stock'}</h2>{q.loading && !q.rows.length ? <Spinner /> : <ErrorNote error={q.error} onRetry={q.reload} />}
        {!q.loading && !q.rows.length && <Empty title={isExpense ? 'No expenses yet' : 'No inventory yet'}>Add your first record.</Empty>}
        <ul className="mt-3 divide-y divide-ivory-300">{q.rows.map((x) => <li key={x.id} className="py-3">
          {edit?.id === x.id ? (isExpense ? <form onSubmit={saveExpense} className="grid gap-3 sm:grid-cols-2">
            <Field label="Description"><input className="input" name="description" defaultValue={x.description} required minLength="2" maxLength="180" /></Field>
            <Field label={`Amount (${business.currency})`}><input className="input" name="amount" type="number" min="0.01" step="0.01" defaultValue={(x.amountMinor || 0) / 100} required /></Field>
            <Field label="Category"><input className="input" name="category" defaultValue={x.category || ''} maxLength="80" /></Field>
            <Field label="Date"><input className="input" name="spentAt" type="date" defaultValue={x.spentAt} required /></Field>
            <div className="flex gap-2 sm:col-span-2"><Button disabled={busy === x.id}>Save</Button><Button type="button" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button></div>
          </form> : <form onSubmit={saveInv} className="grid gap-3 sm:grid-cols-2">
            <Field label="Name"><input className="input" name="name" defaultValue={x.name} required /></Field>
            <Field label="SKU"><input className="input" name="sku" defaultValue={x.sku || ''} /></Field>
            <Field label="Quantity"><input className="input" name="quantity" type="number" min="0" step="0.01" defaultValue={x.quantity} required /></Field>
            <Field label="Unit"><input className="input" name="unit" defaultValue={x.unit} required /></Field>
            <Field label="Reorder at"><input className="input" name="reorderAt" type="number" min="0" step="0.01" defaultValue={x.reorderAt} required /></Field>
            <Field label={`Unit cost (${business.currency})`}><input className="input" name="unitCost" type="number" min="0" step="0.01" defaultValue={(x.unitCostMinor || 0) / 100} required /></Field>
            <div className="flex gap-2 sm:col-span-2"><Button disabled={busy === x.id}>Save</Button><Button type="button" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button></div>
          </form>) : <div className="flex flex-wrap items-start justify-between gap-3">
            <div><b>{x.description || x.name}</b><p className="text-sm text-charcoal/70">{isExpense ? `${x.category || 'Uncategorised'} · ${x.spentAt}` : `${x.quantity} ${x.unit}${Number(x.quantity) <= Number(x.reorderAt) ? ' · Low stock' : ''}`}{!isExpense && x.sku ? ` · ${x.sku}` : ''}</p></div>
            <div className="flex items-center gap-2"><span className="font-semibold">{isExpense ? money(x.amountMinor, business.currency) : money(x.unitCostMinor, business.currency)}</span><Button variant="ghost" className="!px-3 !py-1.5 text-sm" onClick={() => setEdit(x)}>Edit</Button><Button variant="danger" className="!px-3 !py-1.5 text-sm" disabled={busy === x.id} onClick={() => del(x.id)}>Delete</Button></div>
          </div>}
        </li>)}</ul>
        {q.nextCursor && <div className="mt-4 flex justify-center"><Button variant="ghost" onClick={q.loadMore} disabled={q.loadingMore}>{q.loadingMore ? 'Loading...' : 'Load more'}</Button></div>}
      </section>
    </div></Page>;
}

export default function BusinessTools({ mode }) {
  if (mode === 'calendar') return <Calendar />;
  if (mode === 'staff') return <Staff />;
  return <ExpenseInventory mode={mode} />;
}
