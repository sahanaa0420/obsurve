import { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';

interface Incident {
  id: string;
  title: string;
  timestamp: number;
  severity: 'low' | 'medium' | 'high' | 'critical';
  fingerprint: string;
  causalChain: Array<{ type: string; description: string }>;
  hypotheses: Array<{
    agent: string;
    claim: string;
    confidence: number;
    score: number;
  }>;
  similarIncident?: { id: string; similarity: number };
}

export default function Incidents() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [selectedIncident, setSelectedIncident] = useState<string | null>(null);

  useEffect(() => {
    const mockIncidents: Incident[] = [
      {
        id: 'INC-2024-001',
        title: 'Checkout Latency Spike',
        timestamp: Date.now() - 3600000,
        severity: 'high',
        fingerprint: 'cache_miss_storm_pattern',
        causalChain: [
          { type: 'deployment_change', description: 'Deploy v817' },
          { type: 'cache_config_error', description: 'Cache TTL set to 0' },
          { type: 'cache_miss_spike', description: 'Cache miss rate: 5% → 89%' },
          { type: 'db_query_increase', description: 'DB queries +300%' },
          { type: 'pool_saturation', description: 'Connection pool saturated' },
          { type: 'latency_spike', description: 'p99: 200ms → 2000ms' },
          { type: 'slo_violation', description: 'SLO breached for 12min' },
        ],
        hypotheses: [
          {
            agent: 'CacheHypothesizer',
            claim: 'Cache configuration error after dependency update',
            confidence: 0.88,
            score: 0.92,
          },
          {
            agent: 'LatencyHypothesizer',
            claim: 'Latency spike caused by cache miss storm',
            confidence: 0.9,
            score: 0.89,
          },
          {
            agent: 'ResourceHypothesizer',
            claim: 'Connection pool saturation due to increased load',
            confidence: 0.75,
            score: 0.71,
          },
        ],
        similarIncident: { id: 'INC-2024-09-15', similarity: 0.91 },
      },
    ];
    setIncidents(mockIncidents);
    if (mockIncidents.length > 0) {
      setSelectedIncident(mockIncidents[0].id);
    }
  }, []);

  const selected = incidents.find((i) => i.id === selectedIncident);

  const getSeverityClass = (severity: string) => {
    switch (severity) {
      case 'critical':
        return 'severity-critical';
      case 'high':
        return 'severity-high';
      case 'medium':
        return 'severity-medium';
      default:
        return 'severity-low';
    }
  };

  return (
    <div>
      <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
        Incident Genome
      </h1>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-header">
            <span className="card-title">Recent Incidents</span>
          </div>
          {incidents.map((incident) => (
            <div
              key={incident.id}
              style={{
                padding: '1rem',
                marginBottom: '0.5rem',
                background: selectedIncident === incident.id ? '#252b4a' : '#1a1f3a',
                borderRadius: '6px',
                cursor: 'pointer',
                border: '1px solid',
                borderColor: selectedIncident === incident.id ? '#4299e1' : 'transparent',
              }}
              onClick={() => setSelectedIncident(incident.id)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start' }}>
                <div>
                  <h3 style={{ fontSize: '1rem', fontWeight: '600', marginBottom: '0.25rem' }}>
                    {incident.title}
                  </h3>
                  <p style={{ fontSize: '0.875rem', color: '#a0aec0' }}>
                    {formatDistanceToNow(incident.timestamp, { addSuffix: true })}
                  </p>
                </div>
                <span className={`badge ${getSeverityClass(incident.severity)}`}>
                  {incident.severity}
                </span>
              </div>
            </div>
          ))}
        </div>

        {selected && (
          <div>
            <div className="card">
              <div className="card-header">
                <span className="card-title">Causal Chain</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {selected.causalChain.map((node, idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'start', gap: '0.75rem' }}>
                    <span style={{ color: '#4299e1', fontWeight: '600' }}>→</span>
                    <div>
                      <div style={{ fontWeight: '500', color: '#e2e8f0' }}>{node.type}</div>
                      <div style={{ fontSize: '0.875rem', color: '#a0aec0' }}>{node.description}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {selected.similarIncident && (
              <div className="card">
                <div className="card-header">
                  <span className="card-title">🧬 Structural Match</span>
                </div>
                <p style={{ marginBottom: '0.5rem' }}>
                  Resembles <strong>{selected.similarIncident.id}</strong>
                </p>
                <div className="stat">
                  <div className="stat-value">{(selected.similarIncident.similarity * 100).toFixed(0)}%</div>
                  <div className="stat-label">similarity</div>
                </div>
                <p style={{ marginTop: '0.75rem', fontSize: '0.875rem', color: '#a0aec0' }}>
                  Pattern: {selected.fingerprint}
                </p>
              </div>
            )}

            <div className="card">
              <div className="card-header">
                <span className="card-title">🤔 Hypothesis Tournament</span>
              </div>
              {selected.hypotheses.map((hyp, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: '1rem',
                    marginBottom: '0.75rem',
                    background: '#252b4a',
                    borderRadius: '6px',
                    borderLeft: idx === 0 ? '3px solid #48bb78' : '3px solid #4299e1',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                    <span style={{ fontWeight: '600', color: idx === 0 ? '#9ae6b4' : '#90cdf4' }}>
                      {idx === 0 ? '✅ WINNER' : `#${idx + 1}`}
                    </span>
                    <span className="badge badge-info">{hyp.agent}</span>
                  </div>
                  <p style={{ marginBottom: '0.5rem' }}>{hyp.claim}</p>
                  <div style={{ display: 'flex', gap: '1rem', fontSize: '0.875rem', color: '#a0aec0' }}>
                    <span>Confidence: {(hyp.confidence * 100).toFixed(0)}%</span>
                    <span>Score: {(hyp.score * 100).toFixed(0)}%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
