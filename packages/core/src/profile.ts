import { OpStatsTuple, Profile, RequestRow, SpanRow } from './types';
import type { Storage } from './storage';

/** Attributes exactly root.endMs - root.startMs across the root and its descendants (children clipped to their parent's window). */
export function criticalPath(root: SpanRow, childrenOf: Map<string, SpanRow[]>): Map<string, number> {
  const out = new Map<string, number>();
  const add = (s: SpanRow, ms: number) => out.set(s.spanId, (out.get(s.spanId) ?? 0) + ms);
  // iterative (explicit stack) so a deep malicious chain cannot overflow the call stack
  type Frame = { s: SpanRow; cursor: number; lo: number; kids: SpanRow[]; i: number };
  const frame = (s: SpanRow, lo: number, hi: number): Frame =>
    ({ s, lo, cursor: hi, i: 0, kids: [...(childrenOf.get(s.spanId) ?? [])].sort((x, y) => y.endMs - x.endMs) });
  const stack = [frame(root, root.startMs, root.endMs)];
  while (stack.length) {
    const f = stack[stack.length - 1];
    if (f.i < f.kids.length && f.cursor > f.lo) {
      const kid = f.kids[f.i++];
      const kEnd = Math.min(kid.endMs, f.cursor), kStart = Math.max(kid.startMs, f.lo);
      if (kEnd <= kStart) continue;
      add(f.s, f.cursor - kEnd);
      f.cursor = kStart;
      stack.push(frame(kid, kStart, kEnd));
    } else {
      add(f.s, f.cursor - f.lo);
      stack.pop();
    }
  }
  return out;
}

export function buildProfile(entry: SpanRow, traceSpans: SpanRow[]): Profile {
  const all = new Map<string, SpanRow[]>();
  for (const s of traceSpans) if (s.parentSpanId) (all.get(s.parentSpanId) ?? all.set(s.parentSpanId, []).get(s.parentSpanId)!).push(s);
  // subtree minus same-service nested entry spans (their own requests) and everything below them
  const childrenOf = new Map<string, SpanRow[]>();
  const subtree: SpanRow[] = [entry];
  const seen = new Set([entry.spanId]);
  for (let i = 0; i < subtree.length; i++) {
    const kids = (all.get(subtree[i].spanId) ?? []).filter((k) => !seen.has(k.spanId) && !(k.isEntry && k.service === entry.service));
    for (const k of kids) seen.add(k.spanId);
    childrenOf.set(subtree[i].spanId, kids);
    subtree.push(...kids);
  }
  const crit = criticalPath(entry, childrenOf);
  const ops = new Map<string, OpStatsTuple>(); // Map: span names are untrusted (`__proto__`)
  for (const s of subtree) {
    const base = s === entry ? `self:${entry.endpoint}` : s.name;
    const key = s.service !== entry.service ? `${s.service} › ${base}` : base;
    let t = ops.get(key);
    if (!t) ops.set(key, (t = [0, 0, 0, 0, s.category]));
    t[0] += crit.get(s.spanId) ?? 0;
    t[1] += 1;
    t[2] += s.durationMs;
    t[3] += s.isError ? 1 : 0;
  }
  return Object.assign(Object.create(null) as Profile, Object.fromEntries(ops));
}

/** Profiles entry spans that ended before `nowMs - settleMs`. A failing entry is saved with a self-only profile so it is never retried. */
export function profileSettled(storage: Storage, nowMs: number, settleMs: number, limit = 5000): number {
  const entries = storage.unprofiledEntries(nowMs - settleMs, limit);
  if (!entries.length) return 0;
  const byTrace = new Map<string, SpanRow[]>();
  for (const s of storage.getTraceSpans([...new Set(entries.map((e) => e.traceId))]))
    (byTrace.get(s.traceId) ?? byTrace.set(s.traceId, []).get(s.traceId)!).push(s);
  const rows: RequestRow[] = entries.map((e) => {
    let profile: Profile;
    try { profile = buildProfile(e, byTrace.get(e.traceId) ?? [e]); } catch (err) {
      // self-only fallback keeps attributions summing to durationMs; still marked profiled so it is not retried
      console.warn(`profileSettled: profiling failed for trace ${e.traceId} span ${e.spanId}: ${(err as Error).message}`);
      profile = Object.assign(Object.create(null) as Profile, {
        [`self:${e.endpoint ?? e.name}`]: [e.durationMs, 1, e.durationMs, e.isError ? 1 : 0, e.category],
      });
    }
    return {
      traceId: e.traceId, spanId: e.spanId, service: e.service, environment: e.environment, version: e.version,
      endpoint: e.endpoint ?? e.name, startMs: e.startMs, durationMs: e.durationMs, isError: e.isError, profile,
    };
  });
  storage.saveRequests(rows);
  return rows.length;
}
