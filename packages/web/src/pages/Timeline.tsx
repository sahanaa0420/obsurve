import { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';

interface Snapshot {
  id: string;
  timestamp: number;
  commitHash: string;
  deployment: { version: string; environment: string };
  dependencies: Array<{ name: string; version: string; previous?: string }>;
  metrics: {
    latency: { p50: number; p95: number; p99: number };
    errorRate: number;
    throughput: number;
  };
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8080';

export default function Timeline() {
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [selectedA, setSelectedA] = useState<string>('');
  const [selectedB, setSelectedB] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchSnapshots() {
      try {
        setLoading(true);
        setError(null);
        const response = await fetch(`${API_BASE_URL}/api/snapshots`);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        setSnapshots(data);
        if (data.length >= 2) {
          setSelectedA(data[0].id);
          setSelectedB(data[1].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch snapshots');
      } finally {
        setLoading(false);
      }
    }
    fetchSnapshots();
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

  if (loading) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Production Timeline
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#a0aec0' }}>Loading snapshots...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Production Timeline
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#fc8181' }}>
            Error: {error}
          </p>
        </div>
      </div>
    );
  }

  if (snapshots.length === 0) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Production Timeline
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#a0aec0' }}>
            No snapshots yet. Run <code>loop snapshot create</code> to create one.
          </p>
        </div>
      </div>
    );
  }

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
