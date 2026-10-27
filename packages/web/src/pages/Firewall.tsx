import { useEffect, useState } from 'react';

interface CardinalityWarning {
  severity: 'warning' | 'critical';
  metric: string;
  attribute: string;
  issue: string;
  recommendation: string;
}

interface MetricCardinality {
  name: string;
  currentSeries: number;
  attributes: Array<{
    name: string;
    uniqueValues: number;
    type: 'low' | 'medium' | 'high' | 'unbounded';
  }>;
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8080';

export default function Firewall() {
  const [warnings, setWarnings] = useState<CardinalityWarning[]>([]);
  const [metrics, setMetrics] = useState<MetricCardinality[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchFirewallData() {
      try {
        setLoading(true);
        setError(null);
        const [warningsRes, metricsRes] = await Promise.all([
          fetch(`${API_BASE_URL}/api/firewall/warnings`),
          fetch(`${API_BASE_URL}/api/firewall/metrics`),
        ]);
        
        if (!warningsRes.ok || !metricsRes.ok) {
          throw new Error('Failed to fetch firewall data');
        }
        
        const warningsData = await warningsRes.json();
        const metricsData = await metricsRes.json();
        
        setWarnings(warningsData);
        setMetrics(metricsData);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch firewall data');
      } finally {
        setLoading(false);
      }
    }
    fetchFirewallData();
  }, []);

  const getCardinalityColor = (type: string) => {
    switch (type) {
      case 'unbounded':
        return '#fc8181';
      case 'high':
        return '#f6ad55';
      case 'medium':
        return '#fbd38d';
      default:
        return '#9ae6b4';
    }
  };

  if (loading) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Cardinality Firewall
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#a0aec0' }}>Loading firewall data...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Cardinality Firewall
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#fc8181' }}>
            Error: {error}
          </p>
        </div>
      </div>
    );
  }

  if (warnings.length === 0 && metrics.length === 0) {
    return (
      <div>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
          Cardinality Firewall
        </h1>
        <div className="card">
          <p style={{ textAlign: 'center', padding: '2rem', color: '#a0aec0' }}>
            No cardinality data yet. Send metrics to <code>http://localhost:4318</code> to see analysis.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div>
      <h1 style={{ fontSize: '2rem', fontWeight: '700', marginBottom: '2rem' }}>
        Cardinality Firewall
      </h1>

      <div className="card">
        <div className="card-header">
          <span className="card-title">🚨 Active Warnings</span>
        </div>
        {warnings.map((warning, idx) => (
          <div
            key={idx}
            style={{
              padding: '1rem',
              marginBottom: '0.75rem',
              background: warning.severity === 'critical' ? '#742a2a' : '#744210',
              borderRadius: '6px',
              borderLeft: '3px solid',
              borderLeftColor: warning.severity === 'critical' ? '#fc8181' : '#fbd38d',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
              <span className={`badge badge-${warning.severity === 'critical' ? 'error' : 'warning'}`}>
                {warning.severity.toUpperCase()}
              </span>
              <span style={{ fontSize: '0.875rem', color: '#a0aec0' }}>
                {warning.metric} / {warning.attribute}
              </span>
            </div>
            <p style={{ marginBottom: '0.5rem', fontWeight: '500' }}>{warning.issue}</p>
            <p style={{ fontSize: '0.875rem', color: '#cbd5e0' }}>
              💡 {warning.recommendation}
            </p>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-header">
          <span className="card-title">Metric Cardinality Analysis</span>
        </div>
        {metrics.map((metric, idx) => (
          <div
            key={idx}
            style={{
              padding: '1rem',
              marginBottom: '1rem',
              background: '#252b4a',
              borderRadius: '6px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
              <h3 style={{ fontSize: '1.125rem', fontWeight: '600' }}>{metric.name}</h3>
              <div className="stat">
                <div className="stat-value" style={{ fontSize: '1.25rem' }}>
                  {metric.currentSeries.toLocaleString()}
                </div>
                <div className="stat-label">series</div>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem' }}>
              {metric.attributes.map((attr, attrIdx) => (
                <div
                  key={attrIdx}
                  style={{
                    padding: '0.75rem',
                    background: '#1a1f3a',
                    borderRadius: '4px',
                    borderLeft: '3px solid',
                    borderLeftColor: getCardinalityColor(attr.type),
                  }}
                >
                  <div style={{ fontWeight: '500', marginBottom: '0.25rem' }}>{attr.name}</div>
                  <div style={{ fontSize: '0.875rem', color: '#a0aec0', marginBottom: '0.25rem' }}>
                    {attr.uniqueValues.toLocaleString()} unique values
                  </div>
                  <span
                    className="badge"
                    style={{
                      background: 'transparent',
                      color: getCardinalityColor(attr.type),
                      border: '1px solid',
                      borderColor: getCardinalityColor(attr.type),
                      padding: '0.125rem 0.5rem',
                    }}
                  >
                    {attr.type}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-header">
          <span className="card-title">Cost Projection</span>
        </div>
        <div className="grid grid-3">
          <div className="stat">
            <div className="stat-value">17,400</div>
            <div className="stat-label">current series</div>
          </div>
          <div className="stat">
            <div className="stat-value" style={{ color: '#fc8181' }}>
              42,000</div>
            <div className="stat-label">projected series</div>
          </div>
          <div className="stat">
            <div className="stat-value" style={{ color: '#fbd38d' }}>
              +$12.45/mo
            </div>
            <div className="stat-label">cost impact</div>
          </div>
        </div>
      </div>
    </div>
  );
}
