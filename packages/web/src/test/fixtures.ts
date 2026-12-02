import type { Incident, IncidentDetail, OpStats, SpanRow, StatusResponse } from '@obsurve/core';

const T0 = Date.parse('2026-06-01T11:00:00Z');
const ZERO: OpStats = { presence: 0, callsPerRequest: 0, perCallMs: 0, meanCriticalMs: 0, errorRate: 0 };

const span = (traceId: string, spanId: string, name: string, category: string, startMs: number, endMs: number, parentSpanId?: string, version = '817'): SpanRow => ({
  traceId, spanId, parentSpanId, service: 'checkout', version, environment: 'default', name, kind: parentSpanId ? 3 : 2,
  startMs: T0 + startMs, endMs: T0 + endMs, durationMs: endMs - startMs, isError: false, isEntry: !parentSpanId,
  endpoint: parentSpanId ? undefined : 'POST /checkout', category, attributes: {}, events: [],
});

const carts = (from: number, n: number, trace: string, version: string) =>
  Array.from({ length: n }, (_, i) => span(trace, `${trace}-c${i}`, 'SELECT carts', 'postgresql', from + i * 42, from + i * 42 + 40, `${trace}-root`, version));

export const incident: IncidentDetail = {
  id: 'INC-0001',
  title: 'checkout: POST /checkout slower since 817 (p95 71ms → 1.02s)',
  timestamp: T0, severity: 'critical', status: 'fixed',
  service: 'checkout', environment: 'default', endpoint: 'POST /checkout',
  baselineVersion: '816', candidateVersion: '817', kind: 'latency',
  fingerprint: 'deploy→new_operation:redis→latency_regression', causalChain: [],
  analysis: {
    service: 'checkout', environment: 'default', endpoint: 'POST /checkout',
    baseline: { version: '816', requests: 300, p50: 56, p95: 71, p99: 80, meanMs: 57, errorRate: 0, perMinute: 5, fromMs: T0 - 7_200_000, toMs: T0 - 3_600_000 },
    candidate: { version: '817', requests: 300, p50: 940, p95: 1020, p99: 1100, meanMs: 947, errorRate: 0.002, perMinute: 5, fromMs: T0 - 3_600_000, toMs: T0 },
    check: {
      status: 'regressed', latencyRegressed: true, errorsRegressed: false, baselineRequests: 300, candidateRequests: 300,
      baselineP50: 56, baselineP95: 71, candidateP50: 940, candidateP95: 1020, baselineErrorRate: 0, candidateErrorRate: 0.002,
      mannWhitneyP: 1e-12, tailShare: 0.98, tailP: 1e-12, errorP: 0.5,
    },
    // core's arithmetic: explained = Σ positive impacts (600 + 280); other = total − Σ impacts (890 − 868).
    // With time saved (−12ms) explained + other exceeds total by 12; the bars still sum to 890.
    totalDeltaMs: 890, explainedMs: 880, otherMs: 22,
    findings: [
      {
        op: 'redis GET cart', category: 'redis', kind: 'new_operation', impactMs: 600, share: 0.674,
        baseline: ZERO, candidate: { presence: 1, callsPerRequest: 1, perCallMs: 600, meanCriticalMs: 600, errorRate: 0 },
        slowShare: 1, fastShare: 0, summary: 'new in 817: 1.0× per request, 600ms per call',
      },
      {
        op: 'SELECT carts', category: 'postgresql', kind: 'more_calls', impactMs: 280, share: 0.315,
        baseline: { presence: 1, callsPerRequest: 1, perCallMs: 40, meanCriticalMs: 40, errorRate: 0 },
        candidate: { presence: 1, callsPerRequest: 6, perCallMs: 40, meanCriticalMs: 320, errorRate: 0 },
        slowShare: 1, fastShare: 0, summary: 'called 1.0× → 6.0× per request; each call 40ms → 40ms',
      },
      {
        op: 'SELECT promo_codes', category: 'postgresql', kind: 'removed_operation', impactMs: -12, share: -0.013,
        baseline: { presence: 1, callsPerRequest: 1, perCallMs: 12, meanCriticalMs: 12, errorRate: 0 }, candidate: ZERO,
        slowShare: 0, fastShare: 0, summary: 'no longer called in 817',
      },
    ],
    rejected: [
      { claim: 'SELECT carts got slower', reason: 'each call takes 40ms vs 40ms; only the number of calls changed (1.0× → 6.0×)' },
      { claim: 'More traffic', reason: '5 vs 5 requests/min' },
    ],
    notes: [],
    changes: { resource: [{ key: 'deployment.commit', before: 'a1b2c3', after: 'd4e5f6' }], flags: [{ key: 'cart.cache', before: 'off', after: 'on' }] },
    examples: { baselineTraceId: 'b1', candidateTraceId: 'c1' },
  },
  baselineSample: { durations: Array.from({ length: 300 }, (_, i) => 45 + (i % 30)), errors: 0 },
  candidateSample: { durations: Array.from({ length: 300 }, (_, i) => 880 + (i % 150)), errors: 1 },
  exampleSpans: {
    baseline: [span('b1', 'b1-root', 'POST /checkout', 'internal', 0, 56, undefined, '816'), span('b1', 'b1-p', 'SELECT promo_codes', 'postgresql', 4, 16, 'b1-root', '816'), ...carts(16, 1, 'b1', '816')],
    candidate: [span('c1', 'c1-root', 'POST /checkout', 'internal', 0, 1020), span('c1', 'c1-r', 'redis GET cart', 'redis', 8, 608, 'c1-root'), ...carts(610, 6, 'c1', '817')],
  },
  similar: [{ id: 'INC-0002', similarity: 0.82 }],
  similarDetails: [{ id: 'INC-0002', similarity: 0.82, service: 'inventory', endpoint: 'GET /stock', title: 't', status: 'fixed', fixedIn: '43', lastNote: 'dropped the redis call' }],
  verification: { atMs: T0 + 3_600_000, version: '818', status: 'fixed', p95: 70, confirmed: ['redis GET cart', 'SELECT carts'] },
  notes: [{ atMs: T0 + 600_000, text: 'Cart cache flag turned on in 817' }],
};

export const status: StatusResponse = {
  services: [{
    service: 'checkout', environment: 'default', requests24h: 1200, lastSeenMs: T0,
    latestDeploy: {
      service: 'checkout', environment: 'default', version: '817', baselineVersion: '816',
      firstSeenMs: T0 - 3_600_000, lastSeenMs: T0, resource: {}, verdict: 'regressed',
    },
  }],
  incidents: [{
    id: 'INC-0001', title: incident.title, timestamp: T0, severity: 'critical', status: 'open', service: 'checkout',
    environment: 'default', endpoint: 'POST /checkout', baselineVersion: '816', candidateVersion: '817', similar: [],
  }],
};
