import { Storage } from './storage';
import { ModelVersion, ProductionSnapshot } from './types';

const SPAN_ERROR = 2; // OTLP Status.StatusCode.STATUS_CODE_ERROR

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

function round(n: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** Latest value in 0..1 of a stored metric whose name matches `pattern`, else 0. */
function latestUtilization(metrics: any[], pattern: RegExp): number {
  // getSignals returns newest first
  const hit = metrics.find((m) => pattern.test(m.data?.name || '') && typeof m.data?.value === 'number');
  if (!hit) return 0;
  const v = hit.data.value;
  return v >= 0 && v <= 1 ? v : v > 1 && v <= 100 ? v / 100 : 0;
}

/**
 * Build a snapshot from what has actually been ingested (trace/metric signals and agent traces):
 * - latency percentiles: durations of root spans (all spans if no span has no parent)
 * - errorRate: share of spans with an error status; availability = 1 - errorRate
 * - throughput: root spans per second over the observed time range
 * - resources: latest cpu/memory utilization metric, if any was ingested
 * With no ingested signals every metric is 0.
 */
export function createSnapshotFromSignals(storage: Storage, now: number = Date.now()): ProductionSnapshot {
  const traceSignals = storage.getSignals('trace', 100000);
  const metricSignals = storage.getSignals('metric', 100000);

  const roots = traceSignals.filter((s) => !s.data?.parentSpanId);
  const latencySource = (roots.length > 0 ? roots : traceSignals).map((s) => Number(s.data?.durationMs) || 0);
  const durations = latencySource.sort((a, b) => a - b);

  const errors = traceSignals.filter((s) => s.data?.status?.code === SPAN_ERROR).length;
  const errorRate = traceSignals.length > 0 ? errors / traceSignals.length : 0;

  let throughput = 0;
  if (roots.length > 0) {
    const times = roots.map((s) => s.timestamp as number);
    const spanSeconds = Math.max(1, (Math.max(...times) - Math.min(...times)) / 1000);
    throughput = roots.length / spanSeconds;
  }

  const models = new Map<string, ModelVersion>();
  for (const trace of storage.listAgentTraces(10000)) {
    if (trace.model && trace.model !== 'unknown') {
      models.set(trace.model, { name: trace.model, version: 'unknown', provider: 'unknown' });
    }
  }

  let id = `snap-${now}`;
  for (let n = now; storage.getSnapshot(id); ) id = `snap-${++n}`;

  return {
    id,
    commitHash: 'current',
    timestamp: now,
    deployment: { version: 'current', commit: 'current', environment: 'production' },
    dependencies: [],
    models: [...models.values()],
    featureFlags: [],
    metrics: {
      latency: { p50: round(percentile(durations, 50)), p95: round(percentile(durations, 95)), p99: round(percentile(durations, 99)) },
      errorRate: round(errorRate),
      throughput: round(throughput),
      availability: round(1 - errorRate),
    },
    resources: {
      cpu: round(latestUtilization(metricSignals, /cpu/i)),
      memory: round(latestUtilization(metricSignals, /memory|mem\./i)),
    },
  };
}
