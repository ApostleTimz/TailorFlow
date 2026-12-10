import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, download } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Button, ErrorNote, Field, Page, PageHeader } from '../ui.jsx';

const CURRENCIES = ['NGN', 'USD', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR', 'CAD', 'AUD'];
const PASSWORD_RE = /^(?=.*[A-Za-z])(?=.*\d).{8,72}$/;

function FormCard({ title, sub, children }) {
  return <section className="card"><h2 className="text-2xl">{title}</h2>{sub && <p className="mt-1 text-sm text-charcoal/70">{sub}</p>}<div className="mt-4">{children}</div></section>;
}

function AuditCard() {
  const [rows, setRows] = useState([]);
  const [next, setNext] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const load = async (cursor) => {
    setLoading(true); setError(null);
    try {
      const d = await api(`/business/audit${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      setRows((r) => cursor ? [...r, ...d.logs] : d.logs);
      setNext(d.nextCursor);
    } catch (e) { setError(e); } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);
  return <FormCard title="Audit log" sub="Recent security and business activity (owner only).">
    {error && <ErrorNote error={error} />}
    {loading && !rows.length ? <p className="text-sm text-charcoal/70">Loading...</p> : rows.length ? <ul className="divide-y divide-ivory-300 max-h-96 overflow-auto">{rows.map((l) => <li key={l.id} className="py-2 text-sm">
      <div className="flex flex-wrap justify-between gap-2"><b className="text-espresso">{l.action}</b><span className="text-charcoal/60">{new Date(l.createdAt).toLocaleString()}</span></div>
      <p className="text-charcoal/70">{l.user?.name || 'System'}{l.entity ? ` · ${l.entity}` : ''}{l.entityId ? ` · ${l.entityId.slice(0,8)}` : ''}</p>
    </li>)}</ul> : <p className="text-sm text-charcoal/70">No audit events yet.</p>}
    {next && <div className="mt-3"><Button variant="ghost" type="button" disabled={loading} onClick={() => load(next)}>{loading ? 'Loading...' : 'Load more'}</Button></div>}
  </FormCard>;
}

function useCard(fn, validate) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [msg, setMsg] = useState('');
  const submit = async (e) => {
    e.preventDefault(); setError(null); setMsg('');
    const d = Object.fromEntries(new FormData(e.target));
    const fields = validate ? validate(d) : {};
    if (Object.keys(fields).length) { const err = new Error(Object.values(fields)[0]); err.fields = fields; setError(err); return; }
    setBusy(true);
    try { setMsg(await fn(d) || 'Saved.'); } catch (err) { setError(err); } finally { setBusy(false); }
  };
  return { busy, error, msg, submit };
}

export default function Settings() {
  const { user, business, refresh, logout } = useAuth();
  const nav = useNavigate();
  const isOwner = user.role === 'owner';

  const profile = useCard(async (d) => {
    await api('/auth/profile', { method: 'PATCH', body: { name: d.name.trim() } });
    await refresh();
    return 'Profile updated.';
  }, (d) => (!d.name?.trim() || d.name.trim().length < 2 ? { name: 'Enter your name (2+ characters).' } : {}));

  const password = useCard(async (d) => {
    await api('/auth/change-password', { method: 'POST', body: { currentPassword: d.currentPassword, newPassword: d.newPassword } });
    await logout();
    nav('/login');
    return 'Password changed.';
  }, (d) => {
    const f = {};
    if (!d.currentPassword) f.currentPassword = 'Current password is required.';
    if (!d.newPassword) f.newPassword = 'New password is required.';
    else if (d.newPassword.length < 8 || d.newPassword.length > 72 || !PASSWORD_RE.test(d.newPassword)) f.newPassword = 'Use 8-72 characters with at least one letter and one number.';
    return f;
  });

  const biz = useCard(async (d) => {
    await api('/auth/business', { method: 'PATCH', body: { name: d.name.trim(), currency: d.currency } });
    await refresh();
    return 'Business settings updated.';
  }, (d) => (!d.name?.trim() || d.name.trim().length < 2 ? { name: 'Enter your business name.' } : {}));

  return (
    <Page>
      <PageHeader title="Settings" sub="Manage your account and business details." />
      <div className="grid gap-5 lg:grid-cols-2">
        <FormCard title="Profile" sub="Your name shown across the workspace.">
          <form onSubmit={profile.submit} className="grid gap-4" noValidate>
            <Field label="Name" error={profile.error?.fields?.name}><input className="input" name="name" defaultValue={user.name} required minLength="2" maxLength="100" /></Field>
            <Field label="Email"><input className="input" value={user.email} disabled /></Field>
            {profile.msg && <p className="rounded-xl bg-green-50 p-3 text-sm text-green-900" role="status">{profile.msg}</p>}
            {profile.error && !Object.keys(profile.error.fields || {}).length && <ErrorNote error={profile.error} />}
            <Button className="w-full sm:w-auto" disabled={profile.busy}>{profile.busy ? 'Saving...' : 'Save profile'}</Button>
          </form>
        </FormCard>

        <FormCard title="Change password" sub="You will be signed out after changing your password.">
          <form onSubmit={password.submit} className="grid gap-4" noValidate>
            <Field label="Current password" error={password.error?.fields?.currentPassword}><input className="input" name="currentPassword" type="password" autoComplete="current-password" required maxLength="72" /></Field>
            <Field label="New password" error={password.error?.fields?.newPassword} hint="At least 8 characters, with a letter and a number."><input className="input" name="newPassword" type="password" autoComplete="new-password" required minLength="8" maxLength="72" /></Field>
            {password.error && !Object.keys(password.error.fields || {}).length && <ErrorNote error={password.error} />}
            <Button className="w-full sm:w-auto" disabled={password.busy}>{password.busy ? 'Changing...' : 'Change password'}</Button>
          </form>
        </FormCard>

        {isOwner && <FormCard title="Business" sub="Business details used across orders and receipts.">
          <form onSubmit={biz.submit} className="grid gap-4" noValidate>
            <Field label="Business name" error={biz.error?.fields?.name}><input className="input" name="name" defaultValue={business.name} required minLength="2" maxLength="120" /></Field>
            <Field label="Currency"><select className="input" name="currency" defaultValue={business.currency}>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>
            {biz.msg && <p className="rounded-xl bg-green-50 p-3 text-sm text-green-900" role="status">{biz.msg}</p>}
            {biz.error && !Object.keys(biz.error.fields || {}).length && <ErrorNote error={biz.error} />}
            <Button className="w-full sm:w-auto" disabled={biz.busy}>{biz.busy ? 'Saving...' : 'Save business'}</Button>
          </form>
        </FormCard>}

        {isOwner && <FormCard title="Export records" sub="Download your business data as CSV files.">
          <div className="flex flex-wrap gap-2">
            {[['customers', 'Customers'], ['orders', 'Orders'], ['expenses', 'Expenses'], ['inventory', 'Inventory']].map(([kind, label]) => (
              <Button key={kind} variant="ghost" type="button" onClick={async () => { try { await download(`/business/export/${kind}`, `${kind}.csv`); } catch (e) { alert(e.message); } }}>{label}</Button>
            ))}
          </div>
        </FormCard>}

        {isOwner && <AuditCard />}
      </div>
    </Page>
  );
}
