import { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';

interface Snapshot {
  id: string;
  timestamp: number;
  deployment: { version: string; commit: string };
  dependencies: Array<{ name: string; version: string; previous?: string }>;
  metrics: {
    latency: { p50: number; p95: number; p99: number };
    errorRate: number;
    throughput: number;
  };
}

export default function Timeline() {
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [selectedA, setSelectedA] = useState<string>('');
  const [selectedB, setSelectedB] = useState<string>('');

  useEffect(() => {
    // Mock data - in real app, fetch from API
    const mockSnapshots: Snapshot[] = [
      {
        id: 'snap-817',
        timestamp: Date.now() - 3600000,
        deployment: { version: '817', commit: 'abc123' },
        dependencies: [
          { name: 'express', version: '4.18.0' },
          { name: 'redis', version: '4.6.7' },
        ],
        metrics: {
          latency: { p50: 150, p95: 300, p99: 2000 },
          errorRate: 0.02,
          throughput: 850,
        },
      },
      {
        id: 'snap-816',
        timestamp: Date.now() - 7200000,
        deployment: { version: '816', commit: 'def456' },
        dependencies: [{ name: 'express', version: '4.18.0' }],
        metrics: {
          latency: { p50: 100, p95: 200, p99: 300 },
          errorRate: 0.01,
          throughput: 1000,
        },
      },
    ];
    setSnapshots(mockSnapshots);
    if (mockSnapshots.length >= 2) {
      setSelectedA(mockSnapshots[0].id);
      setSelectedB(mockSnapshots[1].id);
    }
  }, []);

  const snapshotA = snapshots.find((s) => s.id === selectedA);
  const snapshotB = snapshots.find((s) => s.id === selectedB);

  const renderDiff = () => {
    if (!snapshotA || !snapshotB) return null;

    const depsA = new Set(snapshotA.dependencies.map((d) => d.name));
    const depsB = new Set(snapshotB.dependencies.map((d) => d.name));
    const added = snapshotA.dependencies.filter((d) => !depsB.has(d.name));
    const removed = snapshotB.dependencies.filter((d) => !depsA.has(d.name));

    return (
      <div className="card">
        <div className="card-header">
          <span className="card-title">Diff: {snapshotB.id} → {snapshotA.id}</span>
        </div>

        <div>
          <h3 style={{ marginBottom: '0.5rem', color: '#cbd5e0' }}>Deployment</h3>
          <div className="diff-line diff-change">
            version: {snapshotB.deployment.version} → {snapshotA.deployment.version}
          </div>
        </div>

        {added.length > 0 && (
          <div style={{ marginTop: '1rem' }}>
            <h3 style={{ marginBottom: '0.5rem', color: '#cbd5e0' }}>Dependencies Added</h3>
            {added.map((dep) => (
              <div key={dep.name} className="diff-line diff-add">
                + {dep.name}@{dep.version}
              </div>
            ))}
          </div>
        )}

        {removed.length > 0 && (
          <div style={{ marginTop: '1rem' }}>
            <h3 style={{ marginBottom: '0.5rem', color: '#cbd5e0' }}>Dependencies Removed</h3>
            {removed.map((dep) => (
              <div key={dep.name} className="diff-line diff-remove">
                - {dep.name}@{dep.version}
              </div>
            ))}
          </div>
        )}

        <div style={{ marginTop: '1rem' }}>
          <h3 style={{ marginBottom: '0.5rem', color: '#cbd5e0' }}>Metrics</h3>
          <div className="diff-line diff-change">
            latency.p99: {snapshotB.metrics.latency.p99}ms → {snapshotA.metrics.latency.p99}ms (
            {snapshotA.metrics.latency.p99 > snapshotB.metrics.latency.p99 ? '+' : ''}
            {snapshotA.metrics.latency.p99 - snapshotB.metrics.latency.p99}ms)
          </div>
          <div className="diff-line diff-change">
            throughput: {snapshotB.metrics.throughput} → {snapshotA.metrics.throughput} rps (
            {snapshotA.metrics.throughput - snapshotB.metrics.throughput} rps)
          </div>
        </div>
      </div>
    );
  };

  return (
    <div>
      <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
        Production Timeline
      </h1>

      <div className="card">
        <div className="card-header">
          <span className="card-title">Snapshots</span>
        </div>
        <div className="timeline">
          {snapshots.map((snapshot) => (
            <div key={snapshot.id} className="timeline-item">
              <div className="timeline-marker"></div>
              <div className="timeline-content">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start' }}>
                  <div>
                    <h3 style={{ fontSize: '1.125rem', fontWeight: '600', marginBottom: '0.5rem' }}>
                      {snapshot.id}
                    </h3>
                    <p style={{ fontSize: '0.875rem', color: '#a0aec0', marginBottom: '0.5rem' }}>
                      {formatDistanceToNow(snapshot.timestamp, { addSuffix: true })}
                    </p>
                    <div style={{ display: 'flex', gap: '1rem', marginTop: '0.75rem' }}>
                      <div className="stat">
                        <div className="stat-value" style={{ fontSize: '1.5rem' }}>
                          {snapshot.metrics.latency.p99}ms
                        </div>
                        <div className="stat-label">p99 latency</div>
                      </div>
                      <div className="stat">
                        <div className="stat-value" style={{ fontSize: '1.5rem' }}>
                          {snapshot.metrics.throughput}
                        </div>
                        <div className="stat-label">throughput</div>
                      </div>
                      <div className="stat">
                        <div className="stat-value" style={{ fontSize: '1.5rem' }}>
                          {(snapshot.metrics.errorRate * 100).toFixed(2)}%
                        </div>
                        <div className="stat-label">error rate</div>
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      className="btn btn-primary"
                      style={{ fontSize: '0.875rem', padding: '0.375rem 0.75rem' }}
                      onClick={() => setSelectedA(snapshot.id)}
                    >
                      A
                    </button>
                    <button
                      className="btn btn-primary"
                      style={{ fontSize: '0.875rem', padding: '0.375rem 0.75rem' }}
                      onClick={() => setSelectedB(snapshot.id)}
                    >
                      B
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {renderDiff()}
    </div>
  );
}
