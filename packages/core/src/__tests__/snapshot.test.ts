import { createSnapshotFromSignals } from '../snapshot';
import { makeTempStorage, TempStorage } from './helpers/tmp-db';

describe('createSnapshotFromSignals', () => {
  let tmp: TempStorage;
  beforeEach(() => {
    tmp = makeTempStorage();
  });
  afterEach(() => tmp.cleanup());

  const span = (id: string, durationMs: number, ts: number, opts: { parent?: string; error?: boolean } = {}) =>
    tmp.storage.saveSignal({
      id: `s-${id}`,
      timestamp: ts,
      type: 'trace',
      source: 'otlp',
      data: { spanId: id, parentSpanId: opts.parent, durationMs, status: opts.error ? { code: 2 } : { code: 1 }, attributes: {} },
    });

  it('is all zeros when nothing was ingested', () => {
    const snap = createSnapshotFromSignals(tmp.storage);
    expect(snap.metrics).toEqual({ latency: { p50: 0, p95: 0, p99: 0 }, errorRate: 0, throughput: 0, availability: 0 + 1 });
    expect(snap.resources).toEqual({ cpu: 0, memory: 0 });
  });

  it('derives latency, error rate, throughput and resources from stored signals', () => {
    for (let i = 1; i <= 10; i++) span(`r${i}`, i * 100, 1000 + i * 1000); // roots: 100..1000ms, 9s apart window
    span('c1', 5, 2000, { parent: 'r1', error: true }); // child, error; not a root so ignored for latency
    tmp.storage.saveSignal({ id: 'm1', timestamp: 5000, type: 'metric', source: 'otlp', data: { name: 'process.cpu.utilization', value: 0.42 } });
    tmp.storage.saveSignal({ id: 'm2', timestamp: 5000, type: 'metric', source: 'otlp', data: { name: 'process.memory.utilization', value: 0.7 } });

    const snap = createSnapshotFromSignals(tmp.storage, 123456);
    expect(snap.id).toBe('snap-123456');
    expect(snap.metrics.latency).toEqual({ p50: 500, p95: 1000, p99: 1000 });
    expect(snap.metrics.errorRate).toBeCloseTo(1 / 11, 3);
    expect(snap.metrics.availability).toBeCloseTo(10 / 11, 3);
    expect(snap.metrics.throughput).toBeCloseTo(10 / 9, 3);
    expect(snap.resources).toEqual({ cpu: 0.42, memory: 0.7 });
  });

  it('produces different metrics when different signals are stored', () => {
    span('a', 100, 1000);
    const before = createSnapshotFromSignals(tmp.storage, 1);
    span('b', 900, 2000, { error: true });
    const after = createSnapshotFromSignals(tmp.storage, 2);

    expect(before.metrics.latency.p99).toBe(100);
    expect(before.metrics.errorRate).toBe(0);
    expect(after.metrics.latency.p99).toBe(900);
    expect(after.metrics.errorRate).toBe(0.5);
    expect(after.metrics).not.toEqual(before.metrics);
  });

  it('lists models from stored agent traces and avoids id collisions', () => {
    tmp.storage.saveAgentTrace({
      traceId: 't', agentId: 'a', goal: 'g', plan: [], model: 'gpt-4', loops: [],
      spans: [{ spanId: '1', name: 'x', type: 'invoke_agent', startTime: 1, endTime: 2, attributes: {} }],
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
    });
    const first = createSnapshotFromSignals(tmp.storage, 77);
    expect(first.models.map((m) => m.name)).toEqual(['gpt-4']);
    tmp.storage.saveSnapshot(first);
    expect(createSnapshotFromSignals(tmp.storage, 77).id).toBe('snap-78');
  });
});
