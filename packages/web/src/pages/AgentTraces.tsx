import { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { LevelBadge, Panel } from '../components/ui';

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
    totalCost: number | null;
    wastedCost: number | null;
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

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '';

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
  const title = <header className="page-head"><h1>Agent Flight Recorder</h1></header>;

  if (loading) {
    return <div className="page">{title}<div className="state" role="status"><span className="spinner" aria-hidden="true" />Loading traces...</div></div>;
  }

  if (error) {
    return <div className="page">{title}<div className="state state-error" role="alert"><b>Error:</b> <span>{error}</span></div></div>;
  }

  if (traces.length === 0) {
    return (
      <div className="page">
        {title}
        <p className="quiet-note">No agent traces yet. Send OTLP traces with GenAI semantic conventions to <code>http://localhost:4318</code>.</p>
      </div>
    );
  }

  return (
    <div className="page">
      {title}
      <div className="split">
        <Panel title="Recent traces">
          <ul className="trace-list">
            {traces.map((trace) => (
              <li key={trace.traceId}>
                <button type="button" className="trace-item" aria-current={selectedTrace === trace.traceId}
                  onClick={() => setSelectedTrace(trace.traceId)}>
                  <span className="goal">{trace.goal}</span>
                  <span className="muted">{formatDistanceToNow(trace.spans[0]?.startTime || Date.now(), { addSuffix: true })}</span>
                  {trace.loops.length > 0 && <LevelBadge level="loop">{trace.loops.length} {trace.loops.length === 1 ? 'loop' : 'loops'} detected</LevelBadge>}
                </button>
              </li>
            ))}
          </ul>
        </Panel>

        {selected && (
          <div className="stack">
            <Panel title="Trace details">
              <dl className="kv">
                <dt>Agent</dt><dd className="num">{selected.agentId}</dd>
                <dt>Model</dt><dd className="num">{selected.model}</dd>
                <dt>Goal</dt><dd>{selected.goal}</dd>
              </dl>
              <dl className="figures">
                <div><dt>total tokens</dt><dd>{selected.metrics.totalTokens.toLocaleString()}</dd></div>
                <div><dt>wasted tokens</dt><dd className="bad">{selected.metrics.wastedTokens.toLocaleString()}</dd></div>
                <div><dt>total cost</dt><dd>{selected.metrics.totalCost === null ? 'cost unknown' : `$${selected.metrics.totalCost.toFixed(2)}`}</dd></div>
              </dl>
            </Panel>

            {selected.loops.length > 0 && (
              <Panel title="Loop detection">
                <ul className="alerts">
                  {selected.loops.map((loop, idx) => (
                    <li key={idx}>
                      <div className="alert-head">
                        <LevelBadge level="loop">{loop.type} loop</LevelBadge>
                        <span className="strong">{loop.description}</span>
                      </div>
                      <p className="meta">
                        <span>Iterations: <span className="num">{loop.iterations}</span></span>
                        <span>Wasted: <span className="num">{loop.wastedTokens.toLocaleString()}</span> tokens</span>
                      </p>
                    </li>
                  ))}
                </ul>
              </Panel>
            )}

            <Panel title="Execution spans">
              <table className="table" aria-label="Execution spans">
                <thead><tr><th scope="col">Span</th><th scope="col">Type</th><th scope="col" className="right">Tokens</th></tr></thead>
                <tbody>
                  {selected.spans.map((span, idx) => (
                    <tr key={idx}>
                      <td className="num break">{span.name}</td>
                      <td className="muted">{span.type}</td>
                      <td className="right num">{span.tokens ? span.tokens.toLocaleString() : <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          </div>
        )}
      </div>
    </div>
  );
}
