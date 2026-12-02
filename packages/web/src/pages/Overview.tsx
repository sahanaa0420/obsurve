import { Link } from 'react-router-dom';
import type { IncidentSummary, StatusResponse } from '@obsurve/core';
import { useApi } from '../api';
import { ago, count } from '../format';
import { DeployVerdict, Panel, PageState, SeverityBadge, Stale, StatusBadge } from '../components/ui';

export default function Overview() {
  const { data, error } = useApi<StatusResponse>('/api/status');
  if (!data) return <div className="page"><PageState error={error} what="status" /></div>;
  const open = data.incidents.filter((i) => i.status === 'open');
  const closed = data.incidents.filter((i) => i.status !== 'open');

  return (
    <div className="page">
      <header className="page-head">
        <h1>Overview</h1>
        <p className="meta"><span>Services seen in the last 24 hours and the deploys obsurve is watching.</span><Stale error={error} /></p>
      </header>

      {open.length > 0 && (
        <Panel title={`Open incidents · ${open.length}`} className="attention">
          <IncidentList list={open} />
        </Panel>
      )}

      {data.services.length ? (
        <Panel title="Services">
          <div className="table-scroll" tabIndex={0}>
            <table className="table" aria-label="Services">
              <thead>
                <tr>
                  <th scope="col">Service</th><th scope="col" className="env-col">Environment</th><th scope="col">Serving</th><th scope="col">Verdict</th>
                  <th scope="col" className="right">Requests · 24h</th><th scope="col" className="right">Last seen</th>
                </tr>
              </thead>
              <tbody>
                {data.services.map((s) => {
                  const d = s.latestDeploy;
                  return (
                    <tr key={`${s.service}\u0000${s.environment}`}>
                      <td>
                        <Link className="strong" to={`/deploys?service=${encodeURIComponent(s.service)}`}>{s.service}</Link>
                        <span className="muted env-inline">{s.environment}</span>
                      </td>
                      <td className="muted env-col">{s.environment}</td>
                      <td>
                        {d ? (
                          <span className="deploy-cell">
                            <span className="version-chip">{d.version}</span>
                            <span className="muted">{d.baselineVersion && <>from <span className="num">{d.baselineVersion}</span> · </>}{ago(d.firstSeenMs)}</span>
                          </span>
                        ) : <span className="muted" title="Set service.version in OTEL_RESOURCE_ATTRIBUTES to track deploys">no version reported</span>}
                      </td>
                      <td>{d ? <DeployVerdict deploy={d} /> : <span className="muted">—</span>}</td>
                      <td className="right num">{count(s.requests24h)}</td>
                      <td className="right muted">{ago(s.lastSeenMs)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : <GettingStarted />}

      {closed.length > 0 && (
        <Panel title="Recently resolved">
          <IncidentList list={closed} />
        </Panel>
      )}
      {data.services.length > 0 && !data.incidents.length && <p className="quiet-note">No regressions detected in recent deploys.</p>}
    </div>
  );
}

export function IncidentList({ list }: { list: IncidentSummary[] }) {
  return (
    <ul className="incident-list">
      {list.map((i) => (
        <li key={i.id}>
          <Link to={`/incidents/${encodeURIComponent(i.id)}`} className="incident-link">
            <span className="num id">{i.id}</span>
            <span className="title">{i.title}</span>
          </Link>
          <span className="incident-meta">
            <StatusBadge status={i.status} />
            <SeverityBadge severity={i.severity} />
            <span className="muted">{ago(i.timestamp)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function GettingStarted() {
  const host = window.location.hostname || 'localhost';
  return (
    <section className="panel empty" aria-labelledby="start">
      <h2 id="start">No services have reported yet</h2>
      <p className="sub">Point your app's OpenTelemetry exporter at <span className="num">loop serve</span> and give every build a version:</p>
      <pre className="code-block"><code>{`OTEL_EXPORTER_OTLP_ENDPOINT=http://${host}:4318\nOTEL_RESOURCE_ATTRIBUTES=service.version=<your version>`}</code></pre>
      <p className="fine">Use the OTLP port <span className="num">loop serve</span> printed if you changed it from 4318. A new <span className="num">service.version</span> is a deploy: obsurve compares it with the previous one, endpoint by endpoint.</p>
    </section>
  );
}
