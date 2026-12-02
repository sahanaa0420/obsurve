import { makeTempStorage, TempStorage } from './helpers/tmp-db';
import { OTLPReceiver } from '../otlp-receiver';
import { syntheticTraces, SyntheticVersion } from '../synthetic';
import { profileSettled } from '../profile';
import { compareRequests, loadComparison, CompareInput } from '../compare';
import { formatMs, formatPct } from '../report';
import { checkRegression } from '../detect';
import { OpStatsTuple, Profile, RequestRow } from '../types';

const T0 = 1_700_000_000_000, HOUR = 3_600_000;
const endpoint = { method: 'POST', route: '/checkout' };
const v816: SyntheticVersion = {
  service: 'checkout', version: '816', endpoint, selfMs: 15,
  calls: [{ name: 'SELECT carts', category: 'postgresql', medianMs: 40 }],
};
const v817: SyntheticVersion = {
  ...v816, version: '817',
  calls: [
    { name: 'redis GET cart', category: 'redis', medianMs: 600 },
    { name: 'SELECT carts', category: 'postgresql', medianMs: 40, calls: 6 },
  ],
};

let t: TempStorage;
beforeEach(() => { t = makeTempStorage(); });
afterEach(() => t.cleanup());

async function ingest(v: SyntheticVersion, startMs: number, seed: number, unversioned = false) {
  const body = syntheticTraces(v, { startMs, endMs: startMs + HOUR, requests: 300, seed });
  if (unversioned) for (const rs of body.resourceSpans) rs.resource!.attributes = rs.resource!.attributes!.filter((a) => a.key !== 'service.version');
  await new OTLPReceiver(t.storage, 0, { quiet: true }).ingestTraces(body);
}

/** 816-shaped baseline in the first hour, `c` in the second, profiled. */
async function rowsFor(b: SyntheticVersion, c: SyntheticVersion): Promise<[RequestRow[], RequestRow[]]> {
  await ingest(b, T0, 1);
  await ingest(c, T0 + HOUR, 2);
  profileSettled(t.storage, T0 + 3 * HOUR, 20_000);
  const list = (version: string) =>
    t.storage.listRequests({ service: 'checkout', environment: 'default', version, limit: 2000, withProfile: true });
  return [list(b.version), list(c.version)];
}

const compare = (baseline: RequestRow[], candidate: RequestRow[], extra: Partial<CompareInput> = {}) => compareRequests({
  service: 'checkout', environment: 'default', endpoint: 'POST /checkout', baselineVersion: '816', candidateVersion: '817',
  baseline, candidate, ...extra,
});

/** Hand-built request: duration is the sum of critical ms, one request every `stepMs`. */
const req = (i: number, profile: Profile, stepMs = 1000): RequestRow => ({
  traceId: `t${i}`, spanId: 's', service: 'checkout', environment: 'default', version: 'x', endpoint: 'POST /checkout',
  startMs: T0 + i * stepMs, durationMs: Object.values(profile).reduce((s, o) => s + o[0], 0), isError: false, profile,
});
const many = (mk: (i: number) => Record<string, OpStatsTuple>, n = 100, stepMs = 1000) =>
  Array.from({ length: n }, (_, i) => req(i, mk(i), stepMs));
const self = (ms: number): OpStatsTuple => [ms, 1, ms, 0, 'internal'];

it('explains a new redis call plus N+1 selects', async () => {
  const [b, c] = await rowsFor(v816, v817);
  const a = compare(b, c, { cpu: [[40, 42], [0.41, 0.43]], memory: [[0.3], [0.8]] });
  expect(a.check.latencyRegressed).toBe(true);
  expect(a.findings[0]).toMatchObject({ kind: 'new_operation', op: 'redis GET cart', category: 'redis' });
  expect(a.findings[0].summary).toMatch(/^new in 817: 1\.0× per request, \d+ms per call$/);
  expect(a.findings.find((f) => f.op === 'SELECT carts')).toMatchObject({ kind: 'more_calls', category: 'postgresql' });
  expect(Math.abs(a.explainedMs + a.otherMs - a.totalDeltaMs)).toBeLessThanOrEqual(1);
  expect(a.explainedMs / a.totalDeltaMs).toBeGreaterThan(0.95);
  expect(a.rejected.map((r) => r.claim)).toEqual(expect.arrayContaining(['SELECT carts got slower', 'More traffic', 'CPU pressure', 'Errors or timeouts']));
  expect(a.rejected.find((r) => r.claim === 'CPU pressure')!.reason).toBe('average 41.0% vs 42.0%');
  expect(a.notes.some((n) => n.startsWith('Memory'))).toBe(true);
  expect(a.findings[0].slowShare).toBeGreaterThan(0.9);
  expect(a.examples.candidateTraceId).toBeDefined();
  expect(a.examples.baselineTraceId).toBeDefined();
  expect(a.baseline).toMatchObject({ version: '816', requests: 300 });
  expect(a.candidate).toMatchObject({ version: '817', requests: 300 });
});

it('flags a slower dependency', () => {
  const b = many((i) => ({ 'self:POST /checkout': self(15 + (i % 5)), 'GET /prices': [40, 1, 40, 0, 'http'] }));
  const c = many((i) => ({ 'self:POST /checkout': self(15 + (i % 5)), 'GET /prices': [120, 1, 120, 0, 'http'] }));
  const f = compare(b, c).findings[0];
  expect(f).toMatchObject({ kind: 'slower_calls', op: 'GET /prices', impactMs: 80 });
  expect(f.summary).toBe('each call 40ms → 120ms (3.0×)');
});

it('does not judge traffic from capped sides spanning under a minute', () => {
  // the 2,000 newest requests of a busy endpoint: true 3,000/min vs 12,000/min
  const b = many((i) => ({ 'self:POST /checkout': self(15 + (i % 5)) }), 2000, 20);
  const c = many((i) => ({ 'self:POST /checkout': self(45 + (i % 5)) }), 2000, 5);
  const a = compare(b, c);
  expect(a.check.latencyRegressed).toBe(true);
  expect(a.baseline.perMinute).toBeCloseTo(3000, -1);
  expect(a.candidate.perMinute).toBeCloseTo(12000, -2);
  expect(a.rejected.map((r) => r.claim)).not.toContain('More traffic');
  expect(a.notes.filter((n) => n.startsWith('Traffic'))).toEqual([]);
});

it('does not claim per-call latency held when it moved more than 10%', () => {
  const b = many((i) => ({ 'self:POST /checkout': self(15 + (i % 5)), 'SELECT carts': [40, 1, 40, 0, 'postgresql'] }));
  const c = many((i) => ({ 'self:POST /checkout': self(15 + (i % 5)), 'SELECT carts': [150, 3, 150, 0, 'postgresql'] }));
  const a = compare(b, c);
  expect(a.check.latencyRegressed).toBe(true);
  expect(a.findings[0]).toMatchObject({ op: 'SELECT carts', kind: 'more_calls' }); // 40ms → 50ms per call
  expect(a.rejected.map((r) => r.claim)).not.toContain('SELECT carts got slower');
});

it('ignores look-alikes: a span named self:… and a zero-impact removed op', () => {
  const named = compare(many(() => ({ 'self:POST /checkout': self(15) })),
    many(() => ({ 'self:POST /checkout': self(15), 'self:warmup': [10, 1, 10, 0, 'internal'] })));
  expect(named.findings.map((f) => [f.op, f.kind])).toEqual([['self:warmup', 'new_operation']]);
  const noop = compare(many(() => ({ 'self:POST /checkout': self(15), 'GET /noop': [0, 1, 0.3, 0, 'http'] })),
    many(() => ({ 'self:POST /checkout': self(15) })));
  expect(noop.totalDeltaMs).toBe(0);
  expect(noop.findings).toEqual([]);
});

it('lists a removed operation as time saved', () => {
  const b = many(() => ({ 'self:POST /checkout': self(15), 'GET /old': [20, 1, 20, 0, 'http'] }));
  const c = many(() => ({ 'self:POST /checkout': self(15), 'GET /prices': [120, 1, 120, 0, 'http'] }));
  const a = compare(b, c);
  expect(a.findings.map((f) => [f.op, f.kind, f.impactMs])).toEqual([
    ['GET /prices', 'new_operation', 120], ['GET /old', 'removed_operation', -20]]);
  expect(a.findings[1].summary).toBe('no longer called in 817');
  expect(a.explainedMs).toBe(120);
  expect(a.otherMs).toBe(0); // 100 total − (120 − 20) listed
});

it('reports self time', async () => {
  const [b, c] = await rowsFor(v816, { ...v816, version: '817', selfMs: 115 });
  expect(compare(b, c).findings[0]).toMatchObject({
    kind: 'self_time', op: 'self:POST /checkout',
    summary: "time added inside POST /checkout's own code, not in any call it makes",
  });
});

it('reports new errors', async () => {
  const [b, c] = await rowsFor(v816, { ...v816, version: '817', selfMs: 115, calls: [{ ...v816.calls[0], errorRate: 0.2 }] });
  const a = compare(b, c);
  const f = a.findings.find((x) => x.kind === 'new_errors');
  expect(f).toMatchObject({ op: 'SELECT carts', impactMs: 0 });
  expect(f!.summary).toMatch(/^errors 0\.00% → \d+\.\d% of calls$/);
  // request error rate is flat, but call errors rose, so errors are not "ruled out" for the latency rise
  expect(a.check.latencyRegressed).toBe(true);
  expect(a.rejected.map((r) => r.claim)).not.toContain('Errors or timeouts');
});

it('reports errors on a brand-new op', () => {
  const b = many(() => ({ 'self:POST /checkout': self(15) }));
  const c = many((i) => ({
    'self:POST /checkout': self(15),
    'GET /fraud': [5, 1, 5, i % 4 === 0 ? 1 : 0, 'http'], // 25 errors in 100 calls
    'GET /rare': [5, 1, 5, i < 4 ? 1 : 0, 'http'], // 4 errors: too few to call
  }));
  const errors = compare(b, c).findings.filter((f) => f.kind === 'new_errors');
  expect(errors.map((f) => [f.op, f.summary])).toEqual([['GET /fraud', 'errors 0.00% → 25.0% of calls']]);
});

it('diffs resource attributes and flags', () => {
  const rows = many(() => ({ 'self:POST /checkout': self(20) }));
  const a = compare(rows, rows, {
    baselineResource: { 'service.version': '816', 'host.name': 'a', 'process.runtime.version': '20.1' },
    candidateResource: { 'service.version': '817', 'host.name': 'b', 'process.runtime.version': '22.0' },
    baselineFlags: { experimental_cache: { off: 5 } },
    candidateFlags: { experimental_cache: { on: 5 } },
  });
  expect(a.changes.flags).toEqual([{ key: 'experimental_cache', before: 'off', after: 'on' }]);
  expect(a.changes.resource).toEqual([{ key: 'process.runtime.version', before: '20.1', after: '22.0' }]);
});

it('treats op and flag keys as untrusted data', () => {
  const b = many(() => ({ 'self:POST /checkout': self(15) }));
  const c = many(() => JSON.parse('{"self:POST /checkout":[15,1,65,0,"internal"],"__proto__":[50,1,50,0,"internal"]}'));
  const a = compare(b, c, {
    baselineFlags: JSON.parse('{"__proto__":{"off":5}}'), candidateFlags: JSON.parse('{"__proto__":{"on":5}}'),
  });
  expect(a.findings[0]).toMatchObject({ op: '__proto__', kind: 'new_operation', impactMs: 50 });
  expect(a.findings[0].candidate.callsPerRequest).toBe(1);
  expect(a.changes.flags).toEqual([{ key: '__proto__', before: 'off', after: 'on' }]);
  expect(Object.prototype).not.toHaveProperty('on');
});

it('folds ops beyond 200 into other (Review Focus 4)', () => {
  // 300 new ops adding 300, 299, …, 1 ms; self time drops so the total is +100 ms and every op clears the 2% bar
  const added = Array.from({ length: 300 }, (_, k): [string, OpStatsTuple] => [`GET /item/${k}`, [300 - k, 1, 300 - k, 0, 'http']]);
  const b = many(() => ({ 'self:POST /checkout': self(45_100) }));
  const c = many(() => Object.fromEntries([['self:POST /checkout', self(50)], ...added]));
  const a = compare(b, c);
  expect(a.totalDeltaMs).toBeCloseTo(100, 6);
  // self time takes one of the 200 slots (largest |delta|) but is negative, so 199 ops are listed: the largest ones
  expect(a.findings).toHaveLength(199);
  expect(a.findings.every((f) => Number(f.op.split('/').pop()) < 199)).toBe(true);
  expect(a.explainedMs).toBe(39_999); // 300 + 299 + … + 102
  expect(a.otherMs).toBe(-39_899); // 100 − 39,999: the self drop and the 101 folded ops
  expect(a.explainedMs + a.otherMs).toBeCloseTo(a.totalDeltaMs, 6);
});

describe('loadComparison', () => {
  it('throws for a service with no deploys', () => {
    expect(() => loadComparison(t.storage, { service: 'nope' })).toThrow('No deploys seen for service "nope"');
  });

  it('resolves versions, endpoint and changes from deploys', async () => {
    await ingest(v816, T0, 1);
    await ingest({ ...v817, flags: { experimental_cache: 'on' } }, T0 + HOUR, 2);
    profileSettled(t.storage, T0 + 3 * HOUR, 20_000);
    expect(() => loadComparison(t.storage, { service: 'checkout' })).toThrow('No baseline version yet for checkout 817');
    t.storage.setBaselineVersion('checkout', 'default', '817', '816');
    // several regressed endpoints: the worst p95 ratio wins, not the alphabetically first
    const regressed = (endpoint: string, baselineP95: number, candidateP95: number) => t.storage.saveDeployCheck({
      service: 'checkout', environment: 'default', version: '817', endpoint, status: 'regressed', checkedMs: T0,
      check: { ...checkRegression({ durations: [], errors: 0 }, { durations: [], errors: 0 }), status: 'regressed', baselineP95, candidateP95 },
    });
    regressed('GET /aaa', 100, 120);
    regressed('POST /checkout', 60, 900);
    expect(() => loadComparison(t.storage, { service: 'checkout', minRequests: 1000 }))
      .toThrow('Not enough requests: 300 on 817 (need 1000)');
    const a = loadComparison(t.storage, { service: 'checkout' });
    expect(a).toMatchObject({ environment: 'default', endpoint: 'POST /checkout' });
    expect(a.baseline.version).toBe('816');
    expect(a.candidate.version).toBe('817');
    expect(a.findings[0].op).toBe('redis GET cart');
    expect(a.changes.flags).toEqual([{ key: 'experimental_cache', after: 'on' }]);
  });

  it('falls back to all baseline requests when the hour before the candidate has too few', async () => {
    await ingest(v816, T0, 1);
    await ingest(v817, T0 + 5 * HOUR, 2);
    profileSettled(t.storage, T0 + 7 * HOUR, 20_000);
    t.storage.setBaselineVersion('checkout', 'default', '817', '816');
    expect(loadComparison(t.storage, { service: 'checkout' }).baseline).toMatchObject({ version: '816', requests: 300 });
  });

  const metric = (name: string, value: number, timestamp: number) => t.storage.saveSignal({
    id: `${name}-${timestamp}`, timestamp, type: 'metric', source: 'otlp',
    data: { name, value, resource: { 'service.name': 'checkout' } },
  });

  it('reads cpu/memory utilization metrics only', async () => {
    for (let m = 0; m < 120; m++) {
      metric('system.cpu.utilization', m < 60 ? 0.4 : 0.42, T0 + m * 60_000);
      metric('process.cpu.time', m < 60 ? 3.5 : 90, T0 + m * 60_000); // seconds, not utilization
    }
    await ingest(v816, T0, 1);
    await ingest(v817, T0 + HOUR, 2);
    profileSettled(t.storage, T0 + 3 * HOUR, 20_000);
    t.storage.setBaselineVersion('checkout', 'default', '817', '816');
    const a = loadComparison(t.storage, { service: 'checkout' });
    expect(a.rejected.find((r) => r.claim === 'CPU pressure')?.reason).toBe('average 40.0% vs 42.0%');
    expect(a.notes.filter((n) => n.startsWith('CPU'))).toEqual([]);
  });

  it('draws no cpu/memory conclusion when the versions overlap (canary)', async () => {
    for (let m = 0; m < 60; m++) metric('system.cpu.utilization', 0.4, T0 + m * 60_000);
    await ingest(v816, T0, 1);
    await ingest(v817, T0, 2); // both versions serve the same hour
    profileSettled(t.storage, T0 + 3 * HOUR, 20_000);
    const a = loadComparison(t.storage, { service: 'checkout', baseline: '816', candidate: '817' });
    expect(a.check.latencyRegressed).toBe(true);
    expect(a.rejected.map((r) => r.claim)).not.toContain('CPU pressure');
    expect(a.notes.filter((n) => n.startsWith('CPU'))).toEqual([]);
  });

  it('since mode works for an unversioned service (Review Focus 3)', async () => {
    const legacy = (x: SyntheticVersion): SyntheticVersion => ({ ...x, service: 'legacy', environment: 'prod' });
    await ingest(legacy(v816), T0, 1, true);
    await ingest(legacy(v817), T0 + HOUR, 2, true);
    profileSettled(t.storage, T0 + 3 * HOUR, 20_000);
    expect(t.storage.listDeploys({ service: 'legacy' })).toHaveLength(0);
    const a = loadComparison(t.storage, { service: 'legacy', sinceMs: T0 + HOUR });
    expect(a).toMatchObject({ environment: 'prod', endpoint: 'POST /checkout' });
    expect(a.baseline).toMatchObject({ version: 'before', requests: 300 });
    expect(a.candidate).toMatchObject({ version: 'after', requests: 300 });
    expect(a.findings[0].op).toBe('redis GET cart');
  });
});

it('formats ms and percentages', () => {
  expect(formatMs(48.4)).toBe('48ms');
  expect(formatMs(1940)).toBe('1.94s');
  expect(formatPct(0.002)).toBe('0.20%');
  expect(formatPct(0.25)).toBe('25.0%');
});
