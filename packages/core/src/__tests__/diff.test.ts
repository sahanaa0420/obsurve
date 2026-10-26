import { DiffEngine } from '../diff';
import { ProductionSnapshot } from '../types';

describe('DiffEngine', () => {
  const diffEngine = new DiffEngine();

  const snapshotA: ProductionSnapshot = {
    id: 'snap-1',
    commitHash: 'abc123',
    timestamp: Date.now(),
    deployment: {
      version: '1.0.0',
      commit: 'abc123',
      environment: 'prod',
    },
    dependencies: [
      { name: 'express', version: '4.18.0' },
      { name: 'pg', version: '8.10.0' },
    ],
    models: [],
    featureFlags: [
      { name: 'new_ui', enabled: false },
    ],
    metrics: {
      latency: { p50: 100, p95: 200, p99: 300 },
      errorRate: 0.01,
      throughput: 1000,
      availability: 0.999,
    },
    resources: {
      cpu: 0.5,
      memory: 0.6,
    },
  };

  const snapshotB: ProductionSnapshot = {
    ...snapshotA,
    id: 'snap-2',
    commitHash: 'def456',
    deployment: {
      version: '1.1.0',
      commit: 'def456',
      environment: 'prod',
    },
    dependencies: [
      { name: 'express', version: '4.18.0' },
      { name: 'pg', version: '8.11.0', previous: '8.10.0' },
      { name: 'redis', version: '4.6.0' },
    ],
    featureFlags: [
      { name: 'new_ui', enabled: true },
    ],
    metrics: {
      latency: { p50: 150, p95: 300, p99: 500 },
      errorRate: 0.02,
      throughput: 900,
      availability: 0.998,
    },
    resources: {
      cpu: 0.7,
      memory: 0.8,
    },
  };

  it('should detect version change', () => {
    const diff = diffEngine.diff(snapshotA, snapshotB);
    expect(diff.deployment.versionChanged).toBe(true);
    expect(diff.deployment.old).toBe('1.0.0');
    expect(diff.deployment.new).toBe('1.1.0');
  });

  it('should detect added dependencies', () => {
    const diff = diffEngine.diff(snapshotA, snapshotB);
    expect(diff.dependencies.added).toHaveLength(1);
    expect(diff.dependencies.added[0].name).toBe('redis');
  });

  it('should detect updated dependencies', () => {
    const diff = diffEngine.diff(snapshotA, snapshotB);
    expect(diff.dependencies.updated).toHaveLength(1);
    expect(diff.dependencies.updated[0].name).toBe('pg');
    expect(diff.dependencies.updated[0].previous).toBe('8.10.0');
  });

  it('should detect feature flag changes', () => {
    const diff = diffEngine.diff(snapshotA, snapshotB);
    expect(diff.featureFlags.changed).toHaveLength(1);
    expect(diff.featureFlags.changed[0].name).toBe('new_ui');
    expect(diff.featureFlags.changed[0].enabled).toBe(true);
  });

  it('should calculate metric deltas', () => {
    const diff = diffEngine.diff(snapshotA, snapshotB);
    expect(diff.metrics.latency.p99.change).toBe(200);
    expect(diff.metrics.throughput.change).toBe(-100);
  });
});
