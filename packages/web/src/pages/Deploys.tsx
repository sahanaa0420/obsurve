import { Link, useSearchParams } from 'react-router-dom';
import type { DeployCheckRow, DeployRow, Verdict } from '@obsurve/core';
import { useApi } from '../api';
import { ago, count, ms } from '../format';
import { checkTone, DeployVerdict, PageState, Panel, Stale } from '../components/ui';

type Deploy = DeployRow & { verdict: Verdict; checks: DeployCheckRow[] };

function Checks({ name, checks }: { name: string; checks: DeployCheckRow[] }) {
  return (
    <ul className="chips" aria-label={name}>
      {checks.map((c) => {
        const [tone, label] = checkTone(c.status);
        const k = c.check;
        return (
          <li key={c.endpoint} className={`chip tone-${tone}`}
            title={`${c.endpoint}: ${label} · ${count(k.baselineRequests)} vs ${count(k.candidateRequests)} requests · checked ${ago(c.checkedMs)}`}>
            <span className="num">{c.endpoint}</span>
            <b>{label}</b>
            {c.status === 'insufficient_data'
              ? <span className="num">n = {count(k.candidateRequests)}</span>
              : <span className="num">p95 <span className={ms(k.baselineP95) === ms(k.candidateP95) ? undefined : 'was'}>{ms(k.baselineP95)}</span> → {ms(k.candidateP95)}</span>}
          </li>
        );
      })}
    </ul>
  );
}

export default function Deploys() {
  const [params] = useSearchParams();
  const service = params.get('service') ?? '';
  const { data, error } = useApi<Deploy[]>(`/api/deploys${service ? `?service=${encodeURIComponent(service)}` : ''}`);

  const groups = new Map<string, Deploy[]>(); // newest first within each service, as the API returns them
  for (const d of data ?? []) {
    const k = `${d.service}\u0000${d.environment}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(d);
  }

  return (
    <div className="page">
      <header className="page-head">
        {service && <nav className="crumbs" aria-label="Breadcrumb"><Link to="/deploys">All services</Link><span aria-hidden="true">/</span><span>{service}</span></nav>}
        <h1>Deploys</h1>
        <p className="meta"><span>Each new <code>service.version</code> is compared with the one before it, endpoint by endpoint, for 24 hours.</span>{data && <Stale error={error} />}</p>
      </header>
      {!data ? <PageState error={error} what="deploys" /> : !groups.size ? (
        <p className="quiet-note">{service ? `No deploys seen for ${service}.` : 'No deploys yet. Report service.version in your resource attributes and each new version shows up here.'}</p>
      ) : [...groups.values()].map((list) => (
        <Panel key={`${list[0].service}\u0000${list[0].environment}`} title={list[0].service}
          sub={<>{list[0].environment} · {list.length} deploy{list.length === 1 ? '' : 's'}{!service && <> · <Link to={`/deploys?service=${encodeURIComponent(list[0].service)}`}>only this service</Link></>}</>}>
          <ol className="deploys">
            {list.map((d) => {
              // low-traffic endpoints are listed apart: they never hold back the deploy's verdict
              const low = d.checks.filter((c) => c.status === 'insufficient_data');
              const judged = d.checks.filter((c) => c.status !== 'insufficient_data');
              return (
                <li key={d.version} className="deploy">
                  <div className="deploy-main">
                    <span className="version-chip">{d.version}</span>
                    <DeployVerdict deploy={d} />
                    <span className="muted">{d.baselineVersion ? <>compared with <span className="num">{d.baselineVersion}</span></> : 'nothing to compare it with'}</span>
                    <span className="muted right" title={new Date(d.firstSeenMs).toISOString()}>first seen {ago(d.firstSeenMs)} · last seen {ago(d.lastSeenMs)}</span>
                  </div>
                  {!d.checks.length && d.baselineVersion && <p className="fine">Not checked yet.</p>}
                  {judged.length > 0 && <Checks name={`Endpoint checks for ${d.version}`} checks={judged} />}
                  {low.length > 0 && (
                    <details className="fine">
                      <summary>Not enough traffic to judge: {low.length} endpoint{low.length === 1 ? '' : 's'}</summary>
                      <Checks name={`Low-traffic endpoints of ${d.version}`} checks={low} />
                    </details>
                  )}
                </li>
              );
            })}
          </ol>
        </Panel>
      ))}
    </div>
  );
}
