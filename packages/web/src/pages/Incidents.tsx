import type { IncidentSummary } from '@obsurve/core';
import { useApi } from '../api';
import { Panel, PageState, Stale } from '../components/ui';
import { IncidentList } from './Overview';

export default function Incidents() {
  const { data, error } = useApi<IncidentSummary[]>('/api/incidents');
  return (
    <div className="page">
      <header className="page-head">
        <h1>Incidents</h1>
        <p className="meta"><span>Every regression obsurve opened, newest first.</span>{data && <Stale error={error} />}</p>
      </header>
      {!data ? <PageState error={error} what="incidents" /> : data.length ? (
        <Panel title={`${data.length} incident${data.length === 1 ? '' : 's'}`}><IncidentList list={data} /></Panel>
      ) : (
        <p className="quiet-note">No incidents yet. One opens when a new version is measurably slower or failing more than the one before it.</p>
      )}
    </div>
  );
}
