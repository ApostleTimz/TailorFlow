import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';

export function usePagedQuery(path, key) {
  const [state, setState] = useState({ rows: [], nextCursor: null, error: null, loading: !!path, loadingMore: false });
  const load = useCallback(async (cursor, append = false) => {
    if (!path) return;
    setState((s) => ({ ...s, [append ? 'loadingMore' : 'loading']: true, error: append ? s.error : null }));
    try {
      const sep = path.includes('?') ? '&' : '?';
      const data = await api(`${path}${cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : ''}`);
      const rows = data[key] || [];
      setState((s) => ({ rows: append ? [...s.rows, ...rows] : rows, nextCursor: data.nextCursor || null, error: null, loading: false, loadingMore: false }));
    } catch (e) { setState((s) => ({ ...s, error: e, loading: false, loadingMore: false, ...(append ? {} : { rows: [], nextCursor: null }) })); }
  }, [path, key]);
  useEffect(() => { load(null, false); }, [load]);
  return { ...state, reload: () => load(null, false), loadMore: () => state.nextCursor && !state.loadingMore && load(state.nextCursor, true) };
}
