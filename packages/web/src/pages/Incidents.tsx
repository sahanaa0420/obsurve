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

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8080';

export default function Incidents() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [selectedIncident, setSelectedIncident] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchIncidents() {
      try {
        setLoading(true);
        setError(null);
        const response = await fetch(`${API_BASE_URL}/api/incidents`);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        setIncidents(data);
        if (data.length > 0) {
          setSelectedIncident(data[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch incidents');
      } finally {
        setLoading(false);
      }
    }
    fetchIncidents();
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

  if (loading) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Incident Genome
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#a0aec0' }}>Loading incidents...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Incident Genome
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#fc8181' }}>
            Error: {error}
          </p>
        </div>
      </div>
    );
  }

  if (incidents.length === 0) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Incident Genome
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#a0aec0' }}>
            No incidents yet. Incidents are detected automatically from anomalies.
          </p>
        </div>
      </div>
    );
  }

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
