import type { Analysis, Incident, Finding, IncidentSummary, DeployCheckRow, DeployRow, Verdict } from './types';
import type { StatusResponse } from './api';
import type { SimilarDetail } from './incident';

export const formatMs = (ms: number): string => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(2)}s`);

export const formatPct = (rate: number): string => `${(rate * 100).toFixed(rate < 0.01 ? 2 : 1)}%`;

// ---- terminal text. Plain strings (no colour) so they work piped; span names, services and notes are untrusted. ----

/** Strip C0/C1 control characters (incl. ESC) from untrusted text so it cannot inject terminal escape sequences. */
export const cleanText = (s: unknown): string => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
const n = (v: number): string => v.toLocaleString('en-US');
const ago = (ms: number, now: number): string => {
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

/** The numbers after a fix, in the incident's own terms: p95 for latency, error rate for errors, both for both. */
export function afterFix(i: Pick<Incident, 'kind' | 'verification'>): string {
  const v = i.verification;
  if (!v) return '';
  const errors = i.kind !== 'latency' && v.errorRate !== undefined;
  const latency = i.kind !== 'errors' || !errors;
  return [latency && `p95 now ${formatMs(v.p95)}`, errors && `error rate now ${formatPct(v.errorRate!)}`].filter(Boolean).join(', ');
}

/** A deploy whose 24 h watch ended without enough traffic on any endpoint is not judged, not "watching" forever. */
function verdictText(d: { verdict: Verdict; firstSeenMs: number }, nowMs: number): string {
  return d.verdict === 'watching' && nowMs - d.firstSeenMs >= 86_400_000 ? 'not judged (too little traffic in 24 h)' : d.verdict;
}

function findingLines(f: Finding): string[] {
  const sign = f.impactMs < 0 ? '-' : '+';
  const lines = [`  ${sign} ${formatMs(Math.abs(f.impactMs))}  ${cleanText(f.op)}  ${cleanText(f.summary)}`];
  lines.push(`           in ${Math.round(f.slowShare * 100)}% of slow requests, ${Math.round(f.fastShare * 100)}% of fast ones`);
  return lines;
}

export function formatAnalysis(a: Analysis): string {
  const { baseline: b, candidate: c } = a;
  const out = [
    `${cleanText(a.service)} · ${cleanText(a.endpoint)} · ${cleanText(b.version)} → ${cleanText(c.version)}`,
    `p95 ${formatMs(b.p95)} → ${formatMs(c.p95)} · p50 ${formatMs(b.p50)} → ${formatMs(c.p50)} · errors ${formatPct(b.errorRate)} → ${formatPct(c.errorRate)}`,
    `${n(c.requests)} requests on ${cleanText(c.version)} vs ${n(b.requests)} on ${cleanText(b.version)}`,
  ];
  if (a.findings.length) {
    out.push('', `Where the time went (${a.totalDeltaMs >= 0 ? '+' : '-'}${formatMs(Math.abs(a.totalDeltaMs))} per request)`);
    for (const f of a.findings) out.push(...findingLines(f));
    out.push(`  Explained ${formatMs(a.explainedMs)} of ${formatMs(a.totalDeltaMs)}`);
  }
  if (a.rejected.length) {
    out.push('', 'Ruled out');
    for (const r of a.rejected) out.push(`  ✗ ${cleanText(r.claim)}: ${cleanText(r.reason)}`);
  }
  const changes = [
    ...a.changes.flags.map((x) => ['flag', x] as const),
    ...a.changes.resource.map((x) => ['resource', x] as const),
  ];
  if (changes.length) {
    out.push('', `What changed between ${cleanText(b.version)} and ${cleanText(c.version)}`);
    for (const [kind, x] of changes) out.push(`  ${kind} ${cleanText(x.key)}: ${cleanText(x.before ?? '(unset)')} → ${cleanText(x.after ?? '(unset)')}`);
  }
  if (a.notes.length) out.push('', 'Notes', ...a.notes.map((x) => `  ${cleanText(x)}`));
  const ex = a.examples;
  if (ex.baselineTraceId || ex.candidateTraceId) {
    out.push('', `Example traces: ${cleanText(c.version)} ${cleanText(ex.candidateTraceId ?? '-')} · ${cleanText(b.version)} ${cleanText(ex.baselineTraceId ?? '-')}`);
  }
  return out.join('\n');
}

export function formatIncident(i: Incident, similar?: SimilarDetail[], nowMs = Date.now()): string {
  const out = [`${cleanText(i.id)}  [${cleanText(i.severity)}]  ${cleanText(i.title)}`, `opened ${ago(i.timestamp, nowMs)} · status: ${cleanText(i.status)}`];
  if (i.verification) {
    const v = i.verification;
    out.push(`${v.status === 'fixed' ? 'fixed in' : 'rolled back to'} ${cleanText(v.version)} (${afterFix(i)})`);
    for (const c of v.confirmed) out.push(`confirmed cause: ${cleanText(c)}`);
  } else if (i.stillRegressedIn) {
    out.push(`still regressed in ${cleanText(i.stillRegressedIn)}`);
  }
  out.push('', formatAnalysis(i.analysis));
  if (i.similar.length) {
    out.push('', 'Similar incidents');
    for (const s of i.similar) {
      const d = similar?.find((x) => x.id === s.id);
      const parts = [`${cleanText(s.id)} (${Math.round(s.similarity * 100)}% similar)`];
      if (d) {
        parts.push(`${cleanText(d.service)} ${cleanText(d.endpoint)}`, d.fixedIn ? `fixed in ${cleanText(d.fixedIn)}` : cleanText(d.status));
        if (d.lastNote) parts.push(`note: "${cleanText(d.lastNote)}"`);
      }
      out.push(`  ${parts.join(' · ')}`);
    }
  }
  if (i.notes.length) {
    out.push('', 'Notes');
    for (const x of i.notes) out.push(`  ${new Date(x.atMs).toISOString()}  ${cleanText(x.text)}`);
  }
  return out.join('\n');
}

export function formatStatus(s: StatusResponse, nowMs = Date.now()): string {
  if (!s.services.length) return 'No services seen in the last 24h. Point an OTLP exporter at `loop serve`.';
  const out = ['Services (last 24h)'];
  for (const x of s.services) {
    const d = x.latestDeploy;
    out.push(`  ${cleanText(x.service)} (${cleanText(x.environment)})  ${n(x.requests24h)} requests  ${d ? `${cleanText(d.version)}: ${verdictText(d, nowMs)}` : 'no version reported'}  last seen ${ago(x.lastSeenMs, nowMs)}`);
  }
  out.push('', formatIncidentList(s.incidents, nowMs));
  return out.join('\n');
}

/** `30m` / `2h` / `1d` relative to nowMs, else an absolute date. Throws on anything else. */
export function parseSince(input: string, nowMs: number): number {
  const m = /^(\d+)([mhd])$/.exec(input.trim());
  if (m) return nowMs - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'm' | 'h' | 'd'];
  const t = Date.parse(input);
  if (Number.isNaN(t)) throw new Error(`Invalid --since "${cleanText(input)}": use 30m, 2h, 1d or a date like 2026-06-01T10:00:00Z`);
  return t;
}

export function formatIncidentList(list: IncidentSummary[], nowMs = Date.now()): string {
  if (!list.length) return 'No incidents.';
  return list.map((i) => `${cleanText(i.id)}  [${cleanText(i.severity)}] ${i.status}  ${cleanText(i.title)}  (${ago(i.timestamp, nowMs)})`).join('\n');
}

export function formatDeploys(list: Array<DeployRow & { verdict: Verdict; checks?: DeployCheckRow[] }>, nowMs = Date.now()): string {
  if (!list.length) return 'No deploys seen yet.';
  return list.map((d) => {
    const low = d.checks?.filter((c) => c.status === 'insufficient_data').length ?? 0;
    return `${cleanText(d.service)} (${cleanText(d.environment)})  ${cleanText(d.version)}${d.baselineVersion ? ` (was ${cleanText(d.baselineVersion)})` : ''}  ${verdictText(d, nowMs)}  first seen ${ago(d.firstSeenMs, nowMs)}`
      + (low ? `  · not enough traffic to judge: ${low} endpoint${low === 1 ? '' : 's'}` : '');
  }).join('\n');
}

/** Incident ids are minted as INC-<number>; anything else (e.g. a service named inc-billing) is a service name. */
export const isIncidentId = (s: string): boolean => /^INC-\d+$/.test(s);
