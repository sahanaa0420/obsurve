import { Profile, SpanRow } from './types';

/** Attributes exactly root.endMs - root.startMs across the root and its descendants (children clipped to their parent's window). */
export function criticalPath(root: SpanRow, childrenOf: Map<string, SpanRow[]>): Map<string, number> {
  const out = new Map<string, number>();
  const add = (s: SpanRow, ms: number) => out.set(s.spanId, (out.get(s.spanId) ?? 0) + ms);
  function walk(s: SpanRow, lo: number, hi: number) {
    let cursor = hi;
    for (const kid of [...(childrenOf.get(s.spanId) ?? [])].sort((a, b) => b.endMs - a.endMs)) {
      const kEnd = Math.min(kid.endMs, cursor), kStart = Math.max(kid.startMs, lo);
      if (kEnd <= kStart) continue;
      add(s, cursor - kEnd);
      walk(kid, kStart, kEnd);
      cursor = kStart;
      if (cursor <= lo) break;
    }
    add(s, cursor - lo);
  }
  walk(root, root.startMs, root.endMs);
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
  const profile: Profile = {};
  for (const s of subtree) {
    const base = s === entry ? `self:${entry.endpoint}` : s.name;
    const key = s.service !== entry.service ? `${s.service} › ${base}` : base;
    const t = (profile[key] ??= [0, 0, 0, 0, s.category]);
    t[0] += crit.get(s.spanId) ?? 0;
    t[1] += 1;
    t[2] += s.durationMs;
    t[3] += s.isError ? 1 : 0;
  }
  return profile;
}
