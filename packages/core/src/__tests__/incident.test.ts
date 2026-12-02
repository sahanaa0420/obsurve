import { makeTempStorage, TempStorage } from './helpers/tmp-db';
import { OTLPReceiver } from '../otlp-receiver';
import { syntheticTraces, SyntheticVersion } from '../synthetic';
import { profileSettled } from '../profile';
import { compareRequests } from '../compare';
import { makeIncident } from './helpers/incident';
import { enrichSimilar, buildIncident, causalChain, confirmedCauses, incidentTitle, severityOf, verifyIncident } from '../incident';
import { RegressionCheck, RequestRow } from '../types';

const T0 = 1_700_000_000_000, HOUR = 3_600_000;
const endpoint = { method: 'POST', route: '/checkout' };
const mk = (service: string, version: string, calls: SyntheticVersion['calls']): SyntheticVersion => ({ service, version, endpoint, selfMs: 15, calls });
const good = (s: string) => mk(s, '816', [{ name: 'SELECT carts', category: 'postgresql', medianMs: 40 }]);
const bad = (s: string) => mk(s, '817', [
  { name: 'redis GET cart', category: 'redis', medianMs: 600 },
  { name: 'SELECT carts', category: 'postgresql', medianMs: 40, calls: 6 },
]);
const fixed = (s: string) => ({ ...good(s), version: '818' });

let t: TempStorage;
beforeEach(() => { t = makeTempStorage(); });
afterEach(() => t.cleanup());

async function setup(service: string) {
  const rx = new OTLPReceiver(t.storage, 0, { quiet: true });
  const versions = [good(service), bad(service), fixed(service)];
  for (const [i, v] of versions.entries()) {
    const startMs = T0 + i * HOUR;
    await rx.ingestTraces(syntheticTraces(v, { startMs, endMs: startMs + HOUR, requests: 300, seed: i + 1 }));
  }
  profileSettled(t.storage, T0 + 5 * HOUR, 0);
  const list = (version: string): RequestRow[] =>
    t.storage.listRequests({ service, environment: 'default', version, limit: 2000, withProfile: true });
  const [b, c, f] = [list('816'), list('817'), list('818')];
  const analysis = compareRequests({
    service, environment: 'default', endpoint: 'POST /checkout', baselineVersion: '816', candidateVersion: '817', baseline: b, candidate: c,
  });
  return { b, c, f, analysis, incident: buildIncident({ id: `inc-${service}`, analysis, baseline: b, candidate: c, exampleSpans: { baseline: [], candidate: [] }, past: [] }) };
}

const chk = (o: Partial<RegressionCheck>): RegressionCheck => ({
  status: 'regressed', latencyRegressed: false, errorsRegressed: false, baselineRequests: 100, candidateRequests: 100,
  baselineP50: 50, baselineP95: 100, candidateP50: 50, candidateP95: 100, baselineErrorRate: 0.01, candidateErrorRate: 0.01,
  mannWhitneyP: 0, tailShare: 0, tailP: 0, errorP: 0, ...o,
});

it('grades severity', () => {
  const lat = (x: number) => chk({ latencyRegressed: true, candidateP95: 100 * x });
  expect(severityOf(lat(3.2))).toBe('critical');
  expect(severityOf(lat(2.1))).toBe('high');
  expect(severityOf(lat(1.4))).toBe('medium');
  expect(severityOf(chk({ errorsRegressed: true, candidateErrorRate: 0.07 }))).toBe('high');
  expect(severityOf(chk({ errorsRegressed: true, baselineErrorRate: 0.01, candidateErrorRate: 0.11 }))).toBe('critical');
  expect(severityOf(chk({ errorsRegressed: true, baselineErrorRate: 0.1, candidateErrorRate: 0.2 }))).toBe('critical');
  expect(severityOf(lat(3))).toBe('critical');
  expect(severityOf(lat(2))).toBe('high');
});

it('titles, chains and freezes samples', async () => {
  const { analysis, incident, c } = await setup('checkout');
  expect(incidentTitle(analysis)).toMatch(/^checkout: POST \/checkout slower since 817 \(p95 \d+ms → [\d.]+s\)$/);
  expect(causalChain(analysis).map((n) => n.type)).toEqual(['deploy', 'new_operation:redis', 'more_calls:postgresql', 'latency_regression']);
  expect(incident).toMatchObject({ status: 'open', timestamp: analysis.candidate.toMs, kind: 'latency', similar: [], notes: [] });
  expect(incident.candidateSample.durations).toHaveLength(c.length);
});

it('caps frozen samples at the newest 2000', async () => {
  const { analysis, c } = await setup('checkout');
  const rows = Array.from({ length: 2500 }, (_, i) => ({ ...c[0], startMs: i, durationMs: i }));
  const inc = buildIncident({ id: 'x', analysis, baseline: rows, candidate: [], exampleSpans: { baseline: [], candidate: [] }, past: [] });
  expect(inc.baselineSample.durations).toHaveLength(2000);
  expect(Math.min(...inc.baselineSample.durations)).toBe(500);
});

it('finds the same pattern on another service', async () => {
  const first = (await setup('checkout')).incident;
  const second = await setup('billing');
  const inc = buildIncident({ id: 'inc-2', analysis: second.analysis, baseline: second.b, candidate: second.c, exampleSpans: { baseline: [], candidate: [] }, past: [first, { ...first, id: 'inc-2' }] });
  expect(inc.similar).toEqual([{ id: first.id, similarity: 1 }]);
});

it('verifies fix, rollback and still-regressed', async () => {
  const { incident, b, c, f } = await setup('checkout');
  const fx = verifyIncident(incident, f, 123);
  expect(fx.status).toBe('fixed');
  expect(fx.verification).toMatchObject({ atMs: 123, version: '818', status: 'fixed' });
  expect(fx.verification!.confirmed).toEqual(expect.arrayContaining(['redis GET cart', 'SELECT carts']));
  expect(fx.verification!.errorRate).toBe(f.filter((r) => r.isError).length / f.length);
  expect(verifyIncident(incident, b, 1).status).toBe('rolled_back');
  const slow818 = c.map((r) => ({ ...r, version: '818' }));
  expect(verifyIncident(incident, slow818, 1)).toEqual({ status: 'open', stillRegressedIn: '818' });
});

it('calls it a rollback when the baseline version serves most current requests, not only when it serves all (R17)', async () => {
  const { incident, b, f } = await setup('checkout');
  expect(verifyIncident(incident, [...b.slice(0, 285), ...f.slice(0, 15)], 1)) // 95% 816, 5% 818
    .toMatchObject({ status: 'rolled_back', verification: { version: '816', status: 'rolled_back' } });
  expect(verifyIncident(incident, [...b.slice(0, 15), ...f.slice(0, 285)], 1))
    .toMatchObject({ status: 'fixed', verification: { version: '818', status: 'fixed' } });
});

it('never counts incidents from the same deploy as similar (R15)', async () => {
  const { analysis, b, c, incident } = await setup('checkout');
  const sibling = { ...incident, id: 'sibling', endpoint: 'GET /cart' }; // same service, environment and 817
  const older = { ...incident, id: 'older', candidateVersion: '700' };
  const inc = buildIncident({ id: 'new', analysis, baseline: b, candidate: c, exampleSpans: { baseline: [], candidate: [] }, past: [sibling, older] });
  expect(inc.similar.map((s) => s.id)).toEqual(['older']);
});

it('treats a missing op as zero', () => {
  const z = { presence: 0, callsPerRequest: 0, perCallMs: 0, meanCriticalMs: 0, errorRate: 0 };
  const f = (kind: any, op: string) => ({ op, kind, category: 'x', impactMs: 0, share: 0, baseline: { ...z, callsPerRequest: 1, perCallMs: 5 }, candidate: z, slowShare: 0, fastShare: 0, summary: '' });
  expect(confirmedCauses([f('new_operation', 'a'), f('removed_operation', 'b'), f('slower_calls', 'c')], Object.create(null))).toEqual(['a', 'c']);
});

it('handles errors-only incidents', async () => {
  const { analysis, b, c } = await setup('checkout');
  const a = { ...analysis, check: chk({ errorsRegressed: true, baselineErrorRate: 0.01, candidateErrorRate: 0.07 }), findings: [] };
  expect(incidentTitle(a)).toBe('checkout: POST /checkout errors up since 817 (1.0% → 7.0%)');
  expect(causalChain(a).map((n) => n.type)).toEqual(['deploy', 'error_regression']);
  const inc = buildIncident({ id: 'e', analysis: a, baseline: b, candidate: c, exampleSpans: { baseline: [], candidate: [] }, past: [] });
  expect(inc).toMatchObject({ kind: 'errors', severity: 'high' });
});

it('does not match a different pattern', async () => {
  const { analysis, incident, b, c } = await setup('checkout');
  const other = buildIncident({ id: 'o', analysis: { ...analysis, findings: [] }, baseline: b, candidate: c, exampleSpans: { baseline: [], candidate: [] }, past: [incident] });
  expect(other.similar.every((s) => s.similarity < 1)).toBe(true);
  expect(other.fingerprint).not.toBe(incident.fingerprint);
});

it('confirms by kind', () => {
  const z = { presence: 0, callsPerRequest: 0, perCallMs: 0, meanCriticalMs: 0, errorRate: 0 };
  const f = (kind: any, op: string, baseline: any) => ({ op, kind, category: 'x', impactMs: 0, share: 0, baseline: { ...z, ...baseline }, candidate: z, slowShare: 0, fastShare: 0, summary: '' });
  const now = Object.assign(Object.create(null), { m: { ...z, callsPerRequest: 6 }, e: { ...z, errorRate: 0.001 } });
  expect(confirmedCauses([f('more_calls', 'm', { callsPerRequest: 1 }), f('new_errors', 'e', { errorRate: 0 })], now)).toEqual(['e']);
});

describe('enrichSimilar', () => {
  it('adds service, status, fix version and latest note, skipping unknown ids and control characters', () => {
    const old = makeIncident({
      id: 'INC-0001', service: 'checkout', endpoint: 'POST /checkout', status: 'fixed', title: 'old',
      verification: { status: 'fixed', version: '818', p95: 10, confirmed: [] } as any,
      notes: [{ atMs: 1, text: 'first' }, { atMs: 2, text: 'disabled\u001b cache' }],
    });
    const cur = makeIncident({ id: 'INC-0002', similar: [{ id: 'INC-0001', similarity: 0.9 }, { id: 'INC-0404', similarity: 0.5 }] });
    expect(enrichSimilar(cur, (id) => (id === 'INC-0001' ? old : null))).toEqual([
      { id: 'INC-0001', similarity: 0.9, service: 'checkout', endpoint: 'POST /checkout', title: 'old', status: 'fixed', fixedIn: '818', lastNote: 'disabled cache' },
    ]);
  });
});
