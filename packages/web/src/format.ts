// Same output as the CLI's formatters in @obsurve/core (kept local: the browser bundle imports only types from core).
export const ms = (v: number): string => (Math.abs(v) < 1000 ? `${Math.round(v)}ms` : `${(v / 1000).toFixed(2)}s`);
export const pct = (rate: number): string => `${(rate * 100).toFixed(rate < 0.01 ? 2 : 1)}%`;

export const signedMs = (v: number): string => `${v < 0 ? '−' : '+'}${ms(Math.abs(v))}`;
export const count = (n: number): string => n.toLocaleString('en-US');

/** "+18%" for small moves, "14.4×" once something at least doubled. */
export function change(before: number, after: number): string {
  if (!(before > 0)) return after > 0 ? 'new' : '—';
  const r = after / before;
  if (r >= 2) return `${r.toFixed(1)}×`;
  const p = Math.round((r - 1) * 100);
  return p === 0 ? '±0%' : `${p > 0 ? '+' : '−'}${Math.abs(p)}%`;
}

export function ago(atMs: number, nowMs = Date.now()): string {
  const m = Math.max(0, Math.round((nowMs - atMs) / 60_000));
  if (m < 1) return 'just now';
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
}

/** Op keys name the endpoint's own span `self:<endpoint>` (see buildProfile in core). */
export const opLabel = (op: string): string => (op.startsWith('self:') ? `${op.slice(5)} (self)` : op);

export const clock = (atMs: number): string =>
  new Date(atMs).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
