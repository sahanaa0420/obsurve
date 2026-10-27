import { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';

interface Loop {
  type: string;
  iterations: number;
  wastedTokens: number;
  description: string;
}

interface AgentTrace {
  traceId: string;
  agentId: string;
  goal: string;
  model: string;
  metrics: {
    totalTokens: number;
    wastedTokens: number;
    totalCost: number;
    wastedCost: number;
    duration: number;
  };
  loops: Loop[];
  spans: Array<{
    name: string;
    type: string;
    tokens?: number;
    startTime: number;
  }>;
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8080';

export default function AgentTraces() {
  const [traces, setTraces] = useState<AgentTrace[]>([]);
  const [selectedTrace, setSelectedTrace] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchTraces() {
      try {
        setLoading(true);
        setError(null);
        const response = await fetch(`${API_BASE_URL}/api/traces`);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        setTraces(data);
        if (data.length > 0) {
          setSelectedTrace(data[0].traceId);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch traces');
      } finally {
        setLoading(false);
      }
    }
    fetchTraces();
  }, []);

  const selected = traces.find((t) => t.traceId === selectedTrace);

  if (loading) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Agent Flight Recorder
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#a0aec0' }}>Loading traces...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Agent Flight Recorder
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#fc8181' }}>
            Error: {error}
          </p>
        </div>
      </div>
    );
  }

  if (traces.length === 0) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Agent Flight Recorder
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#a0aec0' }}>
            No agent traces yet. Send OTLP traces with GenAI semantic conventions to <code>http://localhost:4318</code>.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div>
      <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
        Agent Flight Recorder
      </h1>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-header">
            <span className="card-title">Recent Traces</span>
          </div>
          {traces.map((trace) => (
            <div
              key={trace.traceId}
              style={{
                padding: '1rem',
                marginBottom: '0.5rem',
                background: selectedTrace === trace.traceId ? '#252b4a' : '#1a1f3a',
                borderRadius: '6px',
                cursor: 'pointer',
                border: '1px solid',
                borderColor: selectedTrace === trace.traceId ? '#4299e1' : 'transparent',
              }}
              onClick={() => setSelectedTrace(trace.traceId)}
            >
              <h3 style={{ fontSize: '1rem', fontWeight: '600', marginBottom: '0.25rem' }}>
                {trace.goal}
              </h3>
              <p style={{ fontSize: '0.875rem', color: '#a0aec0', marginBottom: '0.5rem' }}>
                {formatDistanceToNow(trace.spans[0]?.startTime || Date.now(), { addSuffix: true })}
              </p>
              {trace.loops.length > 0 && (
                <span className="badge badge-warning">⚠️ {trace.loops.length} loop(s) detected</span>
              )}
            </div>
          ))}
        </div>

        {selected && (
          <div>
            <div className="card">
              <div className="card-header">
                <span className="card-title">Trace Details</span>
              </div>
              <div style={{ marginBottom: '1rem' }}>
                <p style={{ marginBottom: '0.5rem' }}>
                  <strong>Agent:</strong> {selected.agentId}
                </p>
                <p style={{ marginBottom: '0.5rem' }}>
                  <strong>Model:</strong> {selected.model}
                </p>
                <p>
                  <strong>Goal:</strong> {selected.goal}
                </p>
              </div>

              <div className="grid grid-3">
                <div className="stat">
                  <div className="stat-value">{selected.metrics.totalTokens.toLocaleString()}</div>
                  <div className="stat-label">total tokens</div>
                </div>
                <div className="stat">
                  <div className="stat-value" style={{ color: '#fc8181' }}>
                    {selected.metrics.wastedTokens.toLocaleString()}
                  </div>
                  <div className="stat-label">wasted tokens</div>
                </div>
                <div className="stat">
                  <div className="stat-value">${selected.metrics.totalCost.toFixed(2)}</div>
                  <div className="stat-label">total cost</div>
                </div>
              </div>
            </div>

            {selected.loops.length > 0 && (
              <div className="card">
                <div className="card-header">
                  <span className="card-title">⚠️ Loop Detection</span>
                </div>
                {selected.loops.map((loop, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: '1rem',
                      marginBottom: '0.75rem',
                      background: '#742a2a',
                      borderRadius: '6px',
                      borderLeft: '3px solid #fc8181',
                    }}
                  >
                    <div style={{ marginBottom: '0.5rem' }}>
                      <span className="badge badge-error">{loop.type.toUpperCase()} LOOP</span>
                    </div>
                    <p style={{ marginBottom: '0.5rem' }}>{loop.description}</p>
                    <div style={{ display: 'flex', gap: '1rem', fontSize: '0.875rem', color: '#fbb6ce' }}>
                      <span>Iterations: {loop.iterations}</span>
                      <span>Wasted: {loop.wastedTokens.toLocaleString()} tokens</span>
                      <span>
                        Cost: ${((loop.wastedTokens / 1000) * 0.03).toFixed(2)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="card">
              <div className="card-header">
                <span className="card-title">Execution Spans</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {selected.spans.map((span, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: '0.75rem',
                      background: '#252b4a',
                      borderRadius: '4px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <div>
                      <span style={{ fontWeight: '500' }}>{span.name}</span>
                      <span style={{ marginLeft: '0.75rem', fontSize: '0.875rem', color: '#a0aec0' }}>
                        {span.type}
                      </span>
                    </div>
                    {span.tokens && (
                      <span style={{ fontSize: '0.875rem', color: '#4299e1' }}>
                        {span.tokens.toLocaleString()} tokens
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
