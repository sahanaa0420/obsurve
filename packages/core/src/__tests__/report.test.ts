import { isIncidentId, cleanText, formatAnalysis, formatDeploys, formatIncident, formatStatus, parseSince } from '../report';
import { incidentText } from '../notify';
import { Analysis, DeployCheckRow, Incident, OpStats, RegressionCheck } from '../types';

const check: RegressionCheck = {
  status: 'regressed', latencyRegressed: true, errorsRegressed: false,
  baselineRequests: 1800, candidateRequests: 1200,
  baselineP50: 140, baselineP95: 212, candidateP50: 780, candidateP95: 1940,
  baselineErrorRate: 0.002, candidateErrorRate: 0.0025, mannWhitneyP: 0, tailShare: 0.4, tailP: 0, errorP: 1,
};
const st = (presence: number, calls: number, perCall: number): OpStats =>
  ({ presence, callsPerRequest: calls, perCallMs: perCall, meanCriticalMs: calls * perCall, errorRate: 0 });
const side = (version: string, requests: number, p50: number, p95: number, e: number) =>
  ({ version, requests, p50, p95, p99: p95, meanMs: p50, errorRate: e, perMinute: 1, fromMs: 0, toMs: 1 });

const analysis = (changes = false): Analysis => ({
  service: 'checkout', environment: 'prod', endpoint: 'POST /checkout',
  baseline: side('816', 1800, 140, 212, 0.002), candidate: side('817', 1200, 780, 1940, 0.0025), check,
  totalDeltaMs: 1620, explainedMs: 1590, otherMs: 30,
  findings: [{
    op: 'redis GET cart', category: 'redis', kind: 'new_operation', impactMs: 1380, share: 0.85,
    baseline: st(0, 0, 0), candidate: st(1, 1, 1380), slowShare: 0.97, fastShare: 0.04,
    summary: 'new in 817: 1.0× per request, 1.38s per call',
  }],
  rejected: [{ claim: 'SELECT carts got slower', reason: 'each call takes 41ms vs 42ms; only the number of calls changed (1.0× → 6.0×)' }],
  notes: [],
  changes: { resource: [], flags: changes ? [{ key: 'experimental_cache', before: 'off', after: 'on' }] : [] },
  examples: { baselineTraceId: 'aaa', candidateTraceId: 'bbb' },
});

const incident = (): Incident => ({
  id: 'INC-1', title: 'checkout slower', timestamp: 1, severity: 'high', status: 'fixed',
  service: 'checkout', environment: 'prod', endpoint: 'POST /checkout', baselineVersion: '816', candidateVersion: '817',
  kind: 'latency', fingerprint: 'f', causalChain: [], analysis: analysis(),
  baselineSample: { durations: [], errors: 0 }, candidateSample: { durations: [], errors: 0 },
  exampleSpans: { baseline: [], candidate: [] }, similar: [{ id: 'INC-0', similarity: 0.8 }],
  verification: { atMs: 2, version: '818', status: 'fixed', p95: 200, confirmed: ['redis GET cart'] },
  notes: [{ atMs: 3, text: 'rolled back \u001b[31mflag' }],
});

describe('report formatting', () => {
  it('formatAnalysis shows the sections and sample sizes', () => {
    const out = formatAnalysis(analysis(true));
    for (const s of ['Where the time went', 'redis GET cart', 'Ruled out', 'SELECT carts got slower', 'Explained 1.59s of 1.62s',
      'What changed between 816 and 817', 'experimental_cache: off → on', '1,200 requests on 817 vs 1,800 on 816']) expect(out).toContain(s);
  });
  it('formatAnalysis omits What changed when nothing changed', () => {
    expect(formatAnalysis(analysis())).not.toContain('What changed');
  });
  it('formatIncident shows the fix and strips control characters', () => {
    const out = formatIncident(incident());
    expect(out).toContain('fixed in 818');
    expect(out).toContain('confirmed cause: redis GET cart');
    expect(out).not.toContain('\u001b');
  });
  it('formatIncident prints similar incident details when given', () => {
    const inc = { ...incident(), similar: [{ id: 'INC-0001', similarity: 0.9 }] };
    expect(formatIncident(inc)).toContain('  INC-0001 (90% similar)\n');
    const d = [{ id: 'INC-0001', similarity: 0.9, service: 'checkout', endpoint: 'POST /checkout', title: 't', status: 'fixed' as const, fixedIn: '818', lastNote: 'disabled cache' }];
    expect(formatIncident(inc, d)).toContain('INC-0001 (90% similar) · checkout POST /checkout · fixed in 818 · note: "disabled cache"');
  });
  it('describes the fix in the incident\'s own terms: p95, error rate or both (M6)', () => {
    const v = { atMs: 2, version: '818', status: 'fixed' as const, p95: 200, errorRate: 0.012, confirmed: [] };
    const fixedIn = (kind: Incident['kind']) => {
      const inc = { ...incident(), kind, verification: v };
      return [formatIncident(inc).split('\n')[2], incidentText(inc, 'fixed')];
    };
    expect(fixedIn('latency')).toEqual(['fixed in 818 (p95 now 200ms)', 'INC-1 fixed in 818 (p95 now 200ms): checkout slower']);
    expect(fixedIn('errors')).toEqual(['fixed in 818 (error rate now 1.2%)', 'INC-1 fixed in 818 (error rate now 1.2%): checkout slower']);
    expect(fixedIn('latency+errors')[1]).toBe('INC-1 fixed in 818 (p95 now 200ms, error rate now 1.2%): checkout slower');
    // stored before error rates were recorded
    expect(incidentText({ ...incident(), kind: 'errors' }, 'rolled_back')).toBe('INC-1 rolled back to 818 (p95 now 200ms): checkout slower');
  });
  it('formatDeploys lists low-traffic endpoints apart and stops saying watching after 24 h (R16)', () => {
    const NOW = 1_800_000_000_000, H = 3_600_000;
    const c = (endpoint: string, status: DeployCheckRow['status']): DeployCheckRow =>
      ({ service: 'checkout', environment: 'prod', version: '818', endpoint, status, checkedMs: NOW, check });
    const d = { service: 'checkout', environment: 'prod', version: '818', baselineVersion: '817', firstSeenMs: NOW - H, lastSeenMs: NOW, resource: {},
      verdict: 'healthy' as const, checks: [c('POST /checkout', 'healthy'), c('GET /a', 'insufficient_data'), c('GET /b', 'insufficient_data')] };
    expect(formatDeploys([d], NOW)).toBe('checkout (prod)  818 (was 817)  healthy  first seen 1h ago  · not enough traffic to judge: 2 endpoints');
    const quiet = { ...d, verdict: 'watching' as const, checks: [c('GET /a', 'insufficient_data')] };
    expect(formatDeploys([quiet], NOW)).toContain('  watching  ');
    expect(formatDeploys([{ ...quiet, firstSeenMs: NOW - 25 * H }], NOW)).toContain('  not judged (too little traffic in 24 h)  ');
  });
  it('formatStatus handles empty', () => {
    expect(formatStatus({ services: [], incidents: [] })).toContain('No services');
  });
  it('isIncidentId only matches minted ids', () => {
    expect(isIncidentId('INC-0001')).toBe(true);
    for (const x of ['inc-billing', 'INC-gateway', 'inc-12', 'INC-']) expect(isIncidentId(x)).toBe(false);
  });
  it('cleanText strips control characters', () => expect(cleanText('a\u001b[31mb\n')).toBe('a[31mb'));
  it('parseSince', () => {
    const NOW = 1_800_000_000_000;
    expect(parseSince('2h', NOW)).toBe(NOW - 7_200_000);
    expect(parseSince('2026-06-01T10:00:00Z', NOW)).toBe(Date.parse('2026-06-01T10:00:00Z'));
    expect(() => parseSince('soon', NOW)).toThrow();
  });
});
