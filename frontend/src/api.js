import { useCallback, useEffect, useState } from 'react';

const API_BASE = String(import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
const CREDENTIALS = API_BASE ? 'include' : 'same-origin';
const apiUrl = (path) => `${API_BASE}/api${path}`;
export const assetUrl = (path) => `${API_BASE}${path}`;

export class ApiError extends Error {
  constructor(message, status, fields, code) { super(message); this.status = status; this.fields = fields || {}; this.code = code; }
}

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(apiUrl(path), { method, credentials: CREDENTIALS, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new ApiError('No connection. Check your internet and try again.', 0); }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new ApiError((data && data.error) || 'Something went wrong. Please try again.', res.status, data && data.fields, data && data.code);
  return data;
}

export async function download(path, filename) {
  let res;
  try { res = await fetch(apiUrl(path), { credentials: CREDENTIALS }); }
  catch { throw new ApiError('No connection. Check your internet and try again.', 0); }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || 'Could not download file.', res.status, data.fields, data.code);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

export function useQuery(path) {
  const [state, setState] = useState({ data: null, error: null, loading: !!path });
  const load = useCallback(async () => {
    if (!path) return;
    try { setState((s) => ({ ...s, loading: true })); setState({ data: await api(path), error: null, loading: false }); }
    catch (e) { setState({ data: null, error: e, loading: false }); }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  return { ...state, reload: load, setData: (data) => setState((s) => ({ ...s, data })) };
}
