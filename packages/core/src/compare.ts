import type { Storage } from './storage';
import { Analysis, Change, Finding, FindingKind, OpStats, RegressionCheck, Rejection, RequestRow, SideSummary } from './types';
import { mean, quantile, twoProportionGreaterP } from './stats';
import { checkRegression, DETECTION, toSample } from './detect';
import { cleanResource } from './span-meta';
import { formatMs, formatPct } from './report';

type Flags = Record<string, Record<string, number>>;

export interface CompareInput {
  service: string; environment: string; endpoint: string; baselineVersion: string; candidateVersion: string;
  baseline: RequestRow[]; candidate: RequestRow[];
  baselineResource?: Record<string, unknown>; candidateResource?: Record<string, unknown>;
  baselineFlags?: Flags; candidateFlags?: Flags;
  /** [baseline, candidate] utilization values, as fractions or percentages */
  cpu?: [number[], number[]]; memory?: [number[], number[]];
  /** passed to checkRegression (default DETECTION.minRequests) */
  minRequests?: number;
}

/** A failure caused by the request itself (safe to show to the caller). */
export class UserError extends Error {}

export interface CompareQuery {
  service: string; environment?: string; endpoint?: string; baseline?: string; candidate?: string;
  sinceMs?: number; limit?: number; minRequests?: number;
}

const MAX_OPS = 200;
const HOUR = 3_600_000, DAY = 24 * HOUR;

/** Per-op aggregates over requests. Null-prototype record: op keys are untrusted span names. */
export function opStats(rows: RequestRow[]): Record<string, OpStats & { category: string }> {
  const acc = new Map<string, { present: number; calls: number; totalMs: number; criticalMs: number; errors: number; category: string }>();
  for (const r of rows) {
    for (const [op, [criticalMs, calls, totalMs, errors, category]] of Object.entries(r.profile ?? {})) {
      let a = acc.get(op);
      if (!a) acc.set(op, (a = { present: 0, calls: 0, totalMs: 0, criticalMs: 0, errors: 0, category }));
      if (calls > 0) a.present++;
      a.calls += calls; a.totalMs += totalMs; a.criticalMs += criticalMs; a.errors += errors;
    }
  }
  const n = rows.length;
  const out: Record<string, OpStats & { category: string }> = Object.create(null);
  for (const [op, a] of acc) {
    out[op] = {
      presence: a.present / n, callsPerRequest: a.calls / n, perCallMs: a.calls ? a.totalMs / a.calls : 0,
      meanCriticalMs: a.criticalMs / n, errorRate: a.calls ? a.errors / a.calls : 0, category: a.category,
    };
  }
  return out;
}

function startRange(rows: RequestRow[]): [number, number] {
  if (!rows.length) return [0, 0];
  let lo = Infinity, hi = -Infinity;
  for (const r of rows) { lo = Math.min(lo, r.startMs); hi = Math.max(hi, r.startMs); }
  return [lo, hi];
}

const errorCount = (rows: RequestRow[]) => rows.filter((r) => r.isError).length;

function side(version: string, rows: RequestRow[]): SideSummary {
  const d = rows.map((r) => r.durationMs).sort((a, b) => a - b);
  const [fromMs, toMs] = startRange(rows);
  return {
    version, requests: rows.length, p50: quantile(d, 0.5), p95: quantile(d, 0.95), p99: quantile(d, 0.99), meanMs: mean(d),
    errorRate: rows.length ? errorCount(rows) / rows.length : 0,
    // floor of 1 s: a capped side of a busy endpoint spans seconds, and its true rate must survive
    perMinute: rows.length / Math.max((toMs - fromMs) / 60_000, 1 / 60), fromMs, toMs,
  };
}

/** x / y, or NaN (fails every threshold) when the baseline has nothing to compare against. */
const ratio = (x: number, y: number) => (y > 0 ? x / y : NaN);

function kindOf(op: string, endpoint: string, b: OpStats, c: OpStats): FindingKind {
  if (op === `self:${endpoint}`) return 'self_time';
  if (b.presence <= 0.05 && c.presence >= 0.5) return 'new_operation';
  if (b.presence >= 0.5 && c.presence <= 0.05) return 'removed_operation';
  const perCall = ratio(c.perCallMs, b.perCallMs);
  if (ratio(c.callsPerRequest, b.callsPerRequest) >= 1.5 && Math.abs(perCall - 1) <= 0.25) return 'more_calls';
  if (perCall >= 1.3) return 'slower_calls';
  return 'changed';
}

function summarize(kind: FindingKind, b: OpStats, c: OpStats, input: CompareInput): string {
  switch (kind) {
    case 'new_operation': return `new in ${input.candidateVersion}: ${c.callsPerRequest.toFixed(1)}× per request, ${formatMs(c.perCallMs)} per call`;
    case 'more_calls': return `called ${b.callsPerRequest.toFixed(1)}× → ${c.callsPerRequest.toFixed(1)}× per request; each call ${formatMs(b.perCallMs)} → ${formatMs(c.perCallMs)}`;
    case 'slower_calls': return `each call ${formatMs(b.perCallMs)} → ${formatMs(c.perCallMs)} (${(c.perCallMs / b.perCallMs).toFixed(1)}×)`;
    case 'self_time': return `time added inside ${input.endpoint}'s own code, not in any call it makes`;
    case 'removed_operation': return `no longer called in ${input.candidateVersion}`;
    case 'new_errors': return `errors ${formatPct(b.errorRate)} → ${formatPct(c.errorRate)} of calls`;
    case 'changed': return `critical-path time ${formatMs(b.meanCriticalMs)} → ${formatMs(c.meanCriticalMs)} per request`;
  }
}

const ZERO: OpStats = { presence: 0, callsPerRequest: 0, perCallMs: 0, meanCriticalMs: 0, errorRate: 0 };
const statsOf = (s: (OpStats & { category: string }) | undefined): OpStats => {
  if (!s) return { ...ZERO };
  const { category: _, ...rest } = s;
  return rest;
};
const callsOf = (r: RequestRow, op: string) => (r.profile && Object.hasOwn(r.profile, op) ? r.profile[op][1] : 0);

// Utilization metrics may be fractions or percentages; anything still outside 0–1 after scaling is not utilization.
const utilization = (xs: number[] = []) => xs.map((v) => (v > 1 && v <= 100 ? v / 100 : v)).filter((v) => v >= 0 && v <= 1);

const text = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
/** Most-evaluated variant; ties go to the alphabetically first. */
const dominant = (variants: Record<string, number>) =>
  Object.entries(variants).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
const resourceMap = (r: Record<string, unknown> = {}) =>
  new Map(Object.entries(cleanResource(r)).map(([k, v]) => [k, text(v)]));
const flagMap = (f: Flags = {}) =>
  new Map(Object.entries(f).flatMap(([k, variants]): Array<[string, string]> => {
    const d = dominant(variants);
    return d === undefined ? [] : [[k, d]];
  }));

function diff(before: Map<string, string>, after: Map<string, string>): Change[] {
  return [...new Set([...before.keys(), ...after.keys()])].sort()
    .filter((key) => before.get(key) !== after.get(key))
    .map((key) => ({ key, before: before.get(key), after: after.get(key) }));
}

function closestTraceId(rows: RequestRow[], ms: number): string | undefined {
  let best: RequestRow | undefined;
  for (const r of rows) if (!best || Math.abs(r.durationMs - ms) < Math.abs(best.durationMs - ms)) best = r;
  return best?.traceId;
}

export function compareRequests(input: CompareInput): Analysis {
  const { baseline: bRows, candidate: cRows } = input;
  const baseline = side(input.baselineVersion, bRows), candidate = side(input.candidateVersion, cRows);
  const check = checkRegression(toSample(bRows), toSample(cRows), input.minRequests);
  const totalDeltaMs = candidate.meanMs - baseline.meanMs;

  const B = opStats(bRows), C = opStats(cRows);
  const ops = [...new Set([...Object.keys(B), ...Object.keys(C)])]
    .map((op) => {
      const b = statsOf(B[op]), c = statsOf(C[op]);
      return { op, b, c, kind: kindOf(op, input.endpoint, b, c), category: (C[op] ?? B[op]).category, delta: c.meanCriticalMs - b.meanCriticalMs };
    })
    // Review Focus 4: only the 200 ops that moved most are examined; the rest stay in otherMs
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
    .slice(0, MAX_OPS);

  const slow = cRows.filter((r) => r.durationMs > baseline.p95);
  const fast = cRows.filter((r) => r.durationMs <= baseline.p50);
  const callShare = (rows: RequestRow[], op: string) => (rows.length ? rows.filter((r) => callsOf(r, op) > 0).length / rows.length : 0);
  const finding = (o: (typeof ops)[number], kind: FindingKind): Finding => {
    const impactMs = kind === 'new_errors' ? 0 : o.delta; // error findings add no latency: totals and bars never double-count
    return {
      op: o.op, category: o.category, kind, impactMs, share: totalDeltaMs > 0 ? impactMs / totalDeltaMs : 0,
      baseline: o.b, candidate: o.c, slowShare: callShare(slow, o.op), fastShare: callShare(fast, o.op),
      summary: summarize(kind, o.b, o.c, input),
    };
  };

  const latency = ops
    .filter((o) => (o.delta > 0 && o.delta >= (totalDeltaMs > 0 ? 0.02 * totalDeltaMs : 5))
      || (o.kind === 'removed_operation' && Math.abs(o.delta) >= Math.max(5, 0.02 * Math.abs(totalDeltaMs))))
    .map((o) => finding(o, o.kind))
    .sort((x, y) => y.impactMs - x.impactMs);
  const explainedMs = latency.reduce((s, f) => s + Math.max(0, f.impactMs), 0);
  const otherMs = totalDeltaMs - latency.reduce((s, f) => s + f.impactMs, 0);

  const nb = bRows.length, nc = cRows.length;
  const rise = (o: (typeof ops)[number]) => o.c.errorRate - o.b.errorRate;
  const errors = ops
    .filter((o) => {
      const bCalls = Math.round(o.b.callsPerRequest * nb), cCalls = Math.round(o.c.callsPerRequest * nc);
      const cErrors = Math.round(o.c.errorRate * cCalls);
      if (cCalls < 20 || rise(o) < DETECTION.errorRise) return false;
      // a brand-new op has no baseline rate to test against: require a handful of errors instead
      if (bCalls === 0) return cErrors >= 5;
      return twoProportionGreaterP(Math.round(o.b.errorRate * bCalls), bCalls, cErrors, cCalls) < DETECTION.alpha;
    })
    .sort((x, y) => rise(y) - rise(x))
    .map((o) => finding(o, 'new_errors'));

  const rejected: Rejection[] = [], notes: string[] = [];
  const regressed = check.latencyRegressed;
  if (regressed) {
    for (const f of latency) {
      // only when per-call latency really held steady, else the reason contradicts itself
      if (f.kind !== 'more_calls' || Math.abs(f.candidate.perCallMs / f.baseline.perCallMs - 1) > 0.1) continue;
      rejected.push({
        claim: `${f.op} got slower`,
        reason: `each call takes ${formatMs(f.baseline.perCallMs)} vs ${formatMs(f.candidate.perCallMs)}; only the number of calls changed (${f.baseline.callsPerRequest.toFixed(1)}× → ${f.candidate.callsPerRequest.toFixed(1)}×)`,
      });
    }
  }
  // sides spanning under a minute (capped busy endpoints) give rates too noisy to rule traffic in or out
  const spansMinute = (s: SideSummary) => s.toMs - s.fromMs >= 60_000;
  const traffic = spansMinute(baseline) && spansMinute(candidate) ? ratio(candidate.perMinute, baseline.perMinute) : NaN;
  const bpm = Math.round(baseline.perMinute), cpm = Math.round(candidate.perMinute);
  if (regressed && traffic >= 0.8 && traffic <= 1.25) rejected.push({ claim: 'More traffic', reason: `${bpm} vs ${cpm} requests/min` });
  if (traffic > 1.5) notes.push(`Traffic rose ${traffic.toFixed(1)}× (${bpm} → ${cpm} requests/min); load may contribute.`);
  for (const [claim, label, values] of [['CPU pressure', 'CPU', input.cpu], ['Memory pressure', 'Memory', input.memory]] as const) {
    const b = utilization(values?.[0]), c = utilization(values?.[1]);
    if (!b.length || !c.length) continue;
    const mb = mean(b), mc = mean(c);
    if (Math.abs(mc - mb) >= 0.1) notes.push(`${label} utilization changed: average ${formatPct(mb)} vs ${formatPct(mc)}.`);
    else if (regressed) rejected.push({ claim, reason: `average ${formatPct(mb)} vs ${formatPct(mc)}` });
  }
  // not ruled out while some call's errors rose (retries/timeouts can add latency without failing the request)
  if (regressed && !check.errorsRegressed && !errors.length && Math.abs(check.candidateErrorRate - check.baselineErrorRate) < DETECTION.errorRise) {
    rejected.push({ claim: 'Errors or timeouts', reason: `error rate ${formatPct(check.baselineErrorRate)} vs ${formatPct(check.candidateErrorRate)}` });
  }

  return {
    service: input.service, environment: input.environment, endpoint: input.endpoint,
    baseline, candidate, check, totalDeltaMs, explainedMs, otherMs,
    findings: [...latency, ...errors], rejected, notes,
    changes: {
      resource: diff(resourceMap(input.baselineResource), resourceMap(input.candidateResource)),
      flags: diff(flagMap(input.baselineFlags), flagMap(input.candidateFlags)),
    },
    examples: { baselineTraceId: closestTraceId(bRows, baseline.p50), candidateTraceId: closestTraceId(cRows, candidate.p95) },
  };
}

const p95Ratio = (c: RegressionCheck) => c.candidateP95 / Math.max(c.baselineP95, 1);

function mostCommon(xs: string[]): string | undefined {
  const counts = new Map<string, number>();
  let best: string | undefined;
  for (const x of xs) {
    counts.set(x, (counts.get(x) ?? 0) + 1);
    if (best === undefined || counts.get(x)! > counts.get(best)!) best = x;
  }
  return best;
}

/**
 * Version-mode samples for one endpoint (shared by `loadComparison` and the watcher): the newest `limit` requests
 * of the candidate, and the newest `limit` of the baseline version from firstSeen(candidate) − 1 h, or from all of
 * it when that window holds fewer than `minRequests`.
 */
export function versionSamples(storage: Storage, q: {
  service: string; environment: string; endpoint: string; baseline: string; candidate: string;
  limit?: number; minRequests?: number; withProfile?: boolean;
}): { baseline: RequestRow[]; candidate: RequestRow[] } {
  const { service, environment, endpoint, limit = 2000, withProfile } = q;
  const rows = (version: string, fromMs?: number) =>
    storage.listRequests({ service, environment, endpoint, version, fromMs, limit, withProfile });
  const deployC = storage.getDeploy(service, environment, q.candidate);
  let baseline = deployC ? rows(q.baseline, deployC.firstSeenMs - HOUR) : [];
  if (baseline.length < (q.minRequests ?? DETECTION.minRequests)) baseline = rows(q.baseline);
  return { baseline, candidate: rows(q.candidate) };
}

export function loadComparison(storage: Storage, q: CompareQuery): Analysis {
  const { service, sinceMs } = q;
  const limit = q.limit ?? 2000, minRequests = Math.max(1, q.minRequests ?? DETECTION.minRequests);
  const deploys = storage.listDeploys({ service }); // newest first
  const environment = q.environment ?? deploys[0]?.environment
    ?? (sinceMs === undefined ? undefined : storage.activeServices(sinceMs - DAY).find((s) => s.service === service)?.environment)
    ?? 'default';
  const rows = (endpoint: string, o: { version?: string; fromMs?: number; toMs?: number }) =>
    storage.listRequests({ service, environment, endpoint, limit, withProfile: true, ...o });
  const notEnough = (n: number, label: string) => new UserError(`Not enough requests: ${n} on ${label} (need ${minRequests})`);

  const finish = (endpoint: string, labels: [string, string], versions: [string, string], baseline: RequestRow[], candidate: RequestRow[]) => {
    const [bFrom, bTo] = startRange(baseline), [cFrom, cTo] = startRange(candidate);
    // the baseline window ends before the candidate's first request, so overlapping versions (canary) never
    // average the same samples on both sides; empty → no values → no rejection and no note
    const bEnd = Math.min(bTo, cFrom - 1);
    const metrics = (re: RegExp): [number[], number[]] =>
      [bEnd < bFrom ? [] : storage.metricValues(service, re, bFrom, bEnd), storage.metricValues(service, re, cFrom, cTo)];
    const resource = (v: string) => storage.getDeploy(service, environment, v)?.resource;
    return compareRequests({
      service, environment, endpoint, baselineVersion: labels[0], candidateVersion: labels[1], baseline, candidate,
      baselineResource: resource(versions[0]), candidateResource: resource(versions[1]),
      baselineFlags: storage.flagVariants(service, environment, versions[0]),
      candidateFlags: storage.flagVariants(service, environment, versions[1]),
      cpu: metrics(/cpu.*utilization/i), memory: metrics(/mem(ory)?.*utilization/i), minRequests,
    });
  };

  if (sinceMs === undefined) {
    const latest = deploys.find((d) => d.environment === environment);
    if (!latest) throw new UserError(`No deploys seen for service "${service}"${q.environment === undefined ? '' : ` in ${environment}`}`);
    const C = q.candidate ?? latest.version;
    const deployC = storage.getDeploy(service, environment, C);
    const B = q.baseline ?? deployC?.baselineVersion;
    if (!B) throw new UserError(`No baseline version yet for ${service} ${C}`);
    const endpoint = q.endpoint
      ?? storage.listDeployChecks(service, environment, C).filter((c) => c.status === 'regressed')
        .sort((x, y) => p95Ratio(y.check) - p95Ratio(x.check))[0]?.endpoint
      ?? storage.endpointsFor(service, environment, C)[0]?.endpoint;
    if (endpoint === undefined) throw notEnough(0, C);
    const { baseline, candidate } = versionSamples(storage, { service, environment, endpoint, baseline: B, candidate: C, limit, minRequests, withProfile: true });
    if (candidate.length < minRequests) throw notEnough(candidate.length, C);
    if (baseline.length < minRequests) throw notEnough(baseline.length, B);
    return finish(endpoint, [B, C], [B, C], baseline, candidate);
  }

  // ponytail: in since mode the busiest endpoint is counted over the newest `limit` requests; add a GROUP BY query if that misleads.
  const endpoint = q.endpoint ?? mostCommon(storage.listRequests({ service, environment, fromMs: sinceMs, limit }).map((r) => r.endpoint));
  if (endpoint === undefined) throw notEnough(0, 'after');
  const candidate = rows(endpoint, { fromMs: sinceMs });
  if (candidate.length < minRequests) throw notEnough(candidate.length, 'after');
  const baseline = rows(endpoint, { fromMs: sinceMs - DAY, toMs: sinceMs }).filter((r) => r.startMs < sinceMs);
  if (baseline.length < minRequests) throw notEnough(baseline.length, 'before');
  // resources and flags come from each side's dominant version (identical for unversioned services, so no diff)
  const version = (r: RequestRow[]) => mostCommon(r.map((x) => x.version))!;
  return finish(endpoint, ['before', 'after'], [version(baseline), version(candidate)], baseline, candidate);
}
