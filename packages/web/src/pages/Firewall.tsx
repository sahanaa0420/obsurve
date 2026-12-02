import { useEffect, useState } from 'react';
import { Badge, Panel } from '../components/ui';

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

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '';

// Maps, not object literals: these are indexed by values that arrive over the API.
const CARDINALITY_TONE = new Map([['unbounded', 'bad'], ['high', 'warn'], ['medium', 'muted'], ['low', 'good']] as const);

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

  const title = <header className="page-head"><h1>Cardinality Firewall</h1></header>;

  if (loading) {
    return <div className="page">{title}<div className="state" role="status"><span className="spinner" aria-hidden="true" />Loading firewall data...</div></div>;
  }

  if (error) {
    return <div className="page">{title}<div className="state state-error" role="alert"><b>Error:</b> <span>{error}</span></div></div>;
  }

  if (warnings.length === 0 && metrics.length === 0) {
    return (
      <div className="page">
        {title}
        <p className="quiet-note">No cardinality data yet. Send metrics to <code>http://localhost:4318</code> to see analysis.</p>
      </div>
    );
  }

  return (
    <div className="page">
      {title}

      <Panel title="Active warnings">
        {warnings.length ? (
          <ul className="callouts">
            {warnings.map((warning, idx) => (
              <li key={idx} className={`callout ${warning.severity === 'critical' ? 'bad' : 'warn'}`}>
                <div className="callout-head">
                  <Badge tone={warning.severity === 'critical' ? 'bad' : 'warn'}>{warning.severity.toUpperCase()}</Badge>
                  <span className="num muted right">{warning.metric} / {warning.attribute}</span>
                </div>
                <p className="strong">{warning.issue}</p>
                <p className="muted">{warning.recommendation}</p>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No active warnings.</p>}
      </Panel>

      {metrics.length > 0 && (
        <Panel title="Metric cardinality analysis">
          {metrics.map((metric, idx) => (
            <div key={idx} className="metric">
              <div className="metric-head">
                <h3>{metric.name}</h3>
                <span className="muted right"><span className="num">{metric.currentSeries.toLocaleString()}</span> series</span>
              </div>
              <table className="table" aria-label={`Attributes of ${metric.name}`}>
                <thead><tr><th scope="col">Attribute</th><th scope="col" className="right">Unique values</th><th scope="col" className="right">Cardinality</th></tr></thead>
                <tbody>
                  {metric.attributes.map((attr, attrIdx) => (
                    <tr key={attrIdx}>
                      <td className="num break">{attr.name}</td>
                      <td className="right num">{attr.uniqueValues.toLocaleString()}</td>
                      <td className="right"><Badge tone={CARDINALITY_TONE.get(attr.type) ?? 'muted'}>{attr.type}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </Panel>
      )}
    </div>
  );
}
