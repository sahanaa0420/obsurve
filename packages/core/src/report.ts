import type { Analysis, Incident, Finding, IncidentSummary, DeployRow, Verdict } from './types';
import type { StatusResponse } from './api';

export const formatMs = (ms: number): string => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(2)}s`);

export const formatPct = (rate: number): string => `${(rate * 100).toFixed(rate < 0.01 ? 2 : 1)}%`;

// ---- terminal text. Plain strings (no colour) so they work piped; span names, services and notes are untrusted. ----

/** Strip C0/C1 control characters (incl. ESC) from untrusted text so it cannot inject terminal escape sequences. */
const clean = (s: unknown): string => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
const n = (v: number): string => v.toLocaleString('en-US');
const ago = (ms: number, now: number): string => {
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

function findingLines(f: Finding): string[] {
  const sign = f.impactMs < 0 ? '-' : '+';
  const lines = [`  ${sign} ${formatMs(Math.abs(f.impactMs))}  ${clean(f.op)}  ${clean(f.summary)}`];
  lines.push(`           in ${Math.round(f.slowShare * 100)}% of slow requests, ${Math.round(f.fastShare * 100)}% of fast ones`);
  return lines;
}

export function formatAnalysis(a: Analysis): string {
  const { baseline: b, candidate: c } = a;
  const out = [
    `${clean(a.service)} · ${clean(a.endpoint)} · ${clean(b.version)} → ${clean(c.version)}`,
    `p95 ${formatMs(b.p95)} → ${formatMs(c.p95)} · p50 ${formatMs(b.p50)} → ${formatMs(c.p50)} · errors ${formatPct(b.errorRate)} → ${formatPct(c.errorRate)}`,
    `${n(c.requests)} requests on ${clean(c.version)} vs ${n(b.requests)} on ${clean(b.version)}`,
  ];
  if (a.findings.length) {
    out.push('', `Where the time went (${a.totalDeltaMs >= 0 ? '+' : '-'}${formatMs(Math.abs(a.totalDeltaMs))} per request)`);
    for (const f of a.findings) out.push(...findingLines(f));
    out.push(`  Explained ${formatMs(a.explainedMs)} of ${formatMs(a.totalDeltaMs)}`);
  }
  if (a.rejected.length) {
    out.push('', 'Ruled out');
    for (const r of a.rejected) out.push(`  ✗ ${clean(r.claim)}: ${clean(r.reason)}`);
  }
  const changes = [
    ...a.changes.flags.map((x) => ['flag', x] as const),
    ...a.changes.resource.map((x) => ['resource', x] as const),
  ];
  if (changes.length) {
    out.push('', `What changed between ${clean(b.version)} and ${clean(c.version)}`);
    for (const [kind, x] of changes) out.push(`  ${kind} ${clean(x.key)}: ${clean(x.before ?? '(unset)')} → ${clean(x.after ?? '(unset)')}`);
  }
  if (a.notes.length) out.push('', 'Notes', ...a.notes.map((x) => `  ${clean(x)}`));
  const ex = a.examples;
  if (ex.baselineTraceId || ex.candidateTraceId) {
    out.push('', `Example traces: ${clean(c.version)} ${clean(ex.candidateTraceId ?? '-')} · ${clean(b.version)} ${clean(ex.baselineTraceId ?? '-')}`);
  }
  return out.join('\n');
}

export function formatIncident(i: Incident, nowMs = Date.now()): string {
  const out = [`${clean(i.id)}  [${i.severity}]  ${clean(i.title)}`, `opened ${ago(i.timestamp, nowMs)} · status: ${i.status}`];
  if (i.verification) {
    const v = i.verification;
    out.push(`${v.status === 'fixed' ? 'fixed' : 'rolled back'} in ${clean(v.version)} (p95 ${formatMs(v.p95)})`);
    for (const c of v.confirmed) out.push(`confirmed cause: ${clean(c)}`);
  } else if (i.stillRegressedIn) {
    out.push(`still regressed in ${clean(i.stillRegressedIn)}`);
  }
  out.push('', formatAnalysis(i.analysis));
  if (i.similar.length) {
    out.push('', 'Similar incidents');
    for (const s of i.similar) out.push(`  ${clean(s.id)} (${Math.round(s.similarity * 100)}% similar)`);
  }
  if (i.notes.length) {
    out.push('', 'Notes');
    for (const x of i.notes) out.push(`  ${new Date(x.atMs).toISOString()}  ${clean(x.text)}`);
  }
  return out.join('\n');
}

export function formatStatus(s: StatusResponse, nowMs = Date.now()): string {
  if (!s.services.length) return 'No services seen in the last 24h. Point an OTLP exporter at `loop serve`.';
  const out = ['Services (last 24h)'];
  for (const x of s.services) {
    const d = x.latestDeploy;
    out.push(`  ${clean(x.service)} (${clean(x.environment)})  ${n(x.requests24h)} requests  ${d ? `${clean(d.version)}: ${d.verdict}` : 'no version reported'}  last seen ${ago(x.lastSeenMs, nowMs)}`);
  }
  out.push('', formatIncidentList(s.incidents, nowMs));
  return out.join('\n');
}

/** `30m` / `2h` / `1d` relative to nowMs, else an absolute date. Throws on anything else. */
export function parseSince(input: string, nowMs: number): number {
  const m = /^(\d+)([mhd])$/.exec(input.trim());
  if (m) return nowMs - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'm' | 'h' | 'd'];
  const t = Date.parse(input);
  if (Number.isNaN(t)) throw new Error(`Invalid --since "${clean(input)}": use 30m, 2h, 1d or a date like 2026-06-01T10:00:00Z`);
  return t;
}

export function formatIncidentList(list: IncidentSummary[], nowMs = Date.now()): string {
  if (!list.length) return 'No incidents.';
  return list.map((i) => `${clean(i.id)}  [${i.severity}] ${i.status}  ${clean(i.title)}  (${ago(i.timestamp, nowMs)})`).join('\n');
}

export function formatDeploys(list: Array<DeployRow & { verdict: Verdict }>, nowMs = Date.now()): string {
  if (!list.length) return 'No deploys seen yet.';
  return list.map((d) =>
    `${clean(d.service)} (${clean(d.environment)})  ${clean(d.version)}${d.baselineVersion ? ` (was ${clean(d.baselineVersion)})` : ''}  ${d.verdict}  first seen ${ago(d.firstSeenMs, nowMs)}`).join('\n');
}
