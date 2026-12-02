import { useEffect, useState } from 'react';

const BASE = import.meta.env.VITE_API_BASE_URL ?? '';

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { Accept: 'application/json', ...init.headers } });
  const body = await res.json().catch(() => undefined);
  if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`);
  if (body === undefined) throw new Error('Unexpected response from server'); // e.g. an HTML page from a proxy
  return body as T;
}

export const getJson = <T>(path: string) => request<T>(path, { method: 'GET' });

export const postJson = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** GET `path` now and every `refreshMs` (the watcher ticks every 30 s). A failed refresh keeps the last good data. */
export function useApi<T>(path: string, refreshMs = 30_000) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>({ path });
  useEffect(() => {
    let live = true;
    const load = () => getJson<T>(path).then(
      (data) => live && setState({ path, data }),
      (e: Error) => live && setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: e.message })),
    );
    load();
    const t = setInterval(load, refreshMs);
    return () => { live = false; clearInterval(t); };
  }, [path, refreshMs]);
  const fresh = state.path === path; // never show the previous page's data under a new path
  return {
    data: fresh ? state.data : undefined,
    error: fresh ? state.error : undefined,
    // a late POST reply for a page we've left must not replace the current page's data
    setData: (data: T) => setState((s) => (s.path === path ? { path, data } : s)),
  };
}
