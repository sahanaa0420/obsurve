import { Incident, Analysis, SideSummary, RegressionCheck } from '../../types';

const side = (version: string): SideSummary => ({
  version, requests: 0, p50: 0, p95: 0, p99: 0, meanMs: 0, errorRate: 0, perMinute: 0, fromMs: 0, toMs: 0,
});

const check: RegressionCheck = {
  status: 'insufficient_data', latencyRegressed: false, errorsRegressed: false,
  baselineRequests: 0, candidateRequests: 0,
  baselineP50: 0, baselineP95: 0, candidateP50: 0, candidateP95: 0,
  baselineErrorRate: 0, candidateErrorRate: 0,
  mannWhitneyP: 1, tailShare: 0, tailP: 1, errorP: 1,
};

/** A valid minimal incident: empty-findings analysis, open, one `deploy` causal node. */
export function makeIncident(overrides: Partial<Incident> = {}): Incident {
  const analysis: Analysis = {
    service: 'svc', environment: 'prod', endpoint: 'GET /x',
    baseline: side('1.0.0'), candidate: side('1.0.1'), check,
    totalDeltaMs: 0, explainedMs: 0, otherMs: 0,
    findings: [], rejected: [], notes: [],
    changes: { resource: [], flags: [] },
    examples: {},
  };
  return {
    id: 'INC-1', title: 'Incident INC-1', timestamp: Date.now(), severity: 'high', status: 'open',
    service: 'svc', environment: 'prod', endpoint: 'GET /x',
    baselineVersion: '1.0.0', candidateVersion: '1.0.1', kind: 'latency',
    fingerprint: 'fp-1',
    causalChain: [{ id: '1', type: 'deploy', description: 'Deploy', children: [], evidence: [] }],
    analysis,
    baselineSample: { durations: [], errors: 0 },
    candidateSample: { durations: [], errors: 0 },
    exampleSpans: { baseline: [], candidate: [] },
    similar: [], notes: [],
    ...overrides,
  };
}
