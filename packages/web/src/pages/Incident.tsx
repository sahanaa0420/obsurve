import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { Finding, Incident, IncidentDetail, OpStats, SimilarDetail, SpanRow } from '@obsurve/core';
import { postJson, useApi } from '../api';
import { ago, change, clock, count, ms, opLabel, pct, signedMs } from '../format';
import { Badge, Icon, ICON, Panel, PageState, SeverityBadge, Stale, StatusBadge } from '../components/ui';
import TimeBars from '../components/TimeBars';
import LatencyCompare from '../components/LatencyCompare';
import Waterfall, { categoryTone } from '../components/Waterfall';

const KIND = new Map<Finding['kind'], string>([
  ['new_operation', 'new call'], ['more_calls', 'more calls'], ['slower_calls', 'slower calls'], ['new_errors', 'new errors'],
  ['self_time', 'own code'], ['removed_operation', 'removed call'], ['changed', 'changed'],
]);
const INCIDENT_KIND = new Map<Incident['kind'], string>([['latency', 'latency'], ['errors', 'errors'], ['latency+errors', 'latency + errors']]);

/** The detector's own bar for a percentile rise (≥ 20% and ≥ 5 ms), applied to each percentile on its own. */
const rose = (b: number, c: number) => c - b >= 5 && c >= b * 1.2;
const pp = (b: number, c: number) => (Math.abs(c - b) < 0.00005 ? 'no change' : `${c > b ? '+' : '−'}${Math.abs((c - b) * 100).toFixed(2)} pp`);

export default function IncidentPage() {
  const { id = '' } = useParams();
  const { data: inc, error, setData } = useApi<IncidentDetail>(`/api/incidents/${encodeURIComponent(id)}`);
  const crumbs = (
    <nav className="crumbs" aria-label="Breadcrumb">
      <Link to="/incidents">Incidents</Link><span aria-hidden="true">/</span><span className="num">{inc?.id ?? id}</span>
    </nav>
  );
  if (!inc) return <div className="page">{crumbs}<PageState error={error} what={`incident ${id}`} /></div>;

  const a = inc.analysis, b = a.baseline, c = a.candidate;
  const highlight = new Set(a.findings.map((f) => f.op));
  const entryMs = (spans: SpanRow[]) => Math.max(0, ...spans.filter((s) => s.isEntry && s.service === inc.service).map((s) => s.durationMs));
  const scaleMs = Math.max(entryMs(inc.exampleSpans.baseline), entryMs(inc.exampleSpans.candidate));
  // the slow/fast groups the shares are fractions of, counted on the frozen candidate sample
  const groups = {
    slow: inc.candidateSample.durations.filter((d) => d > b.p95).length,
    fast: inc.candidateSample.durations.filter((d) => d <= b.p50).length,
  };

  return (
    <div className="page incident">
      <header className="page-head">
        {crumbs}
        <h1>{inc.title}</h1>
        <p className="meta">
          <span className="badge-row">
            <StatusBadge status={inc.status} />
            <SeverityBadge severity={inc.severity} />
            <Badge tone="muted">{INCIDENT_KIND.get(inc.kind) ?? inc.kind}</Badge>
          </span>
          <span className="num strong">{inc.service}</span>
          <span>{inc.environment}</span>
          <span className="num">{inc.endpoint}</span>
          <span>
            <span className="version-chip base">{inc.baselineVersion}</span>
            <span className="arrow" aria-hidden="true">→</span><span className="sr-only">to</span>
            <span className="version-chip cand">{inc.candidateVersion}</span>
          </span>
          <span title={new Date(inc.timestamp).toISOString()}>opened {ago(inc.timestamp)}</span>
          <Stale error={error} />
        </p>
      </header>

      <Verification inc={inc} />

      <div className="stats">
        <Stat label="p95 latency" before={ms(b.p95)} after={ms(c.p95)} delta={change(b.p95, c.p95)} bad={rose(b.p95, c.p95)} />
        <Stat label="p50 latency" before={ms(b.p50)} after={ms(c.p50)} delta={change(b.p50, c.p50)} bad={rose(b.p50, c.p50)} />
        <Stat label="Error rate" before={pct(b.errorRate)} after={pct(c.errorRate)} delta={pp(b.errorRate, c.errorRate)} bad={a.check.errorsRegressed} />
        <Stat label="Requests compared" before={count(b.requests)} after={count(c.requests)} vs
          delta={`${b.version} vs ${c.version}`} />
      </div>

      <div className="grid-main">
        <Panel title="Where the time went" sub={<>Mean time each operation added to the critical path of one <span className="num">{inc.endpoint}</span> request.</>}>
          <TimeBars analysis={a} />
        </Panel>
        <Panel title="Latency distribution">
          <LatencyCompare baseline={{ summary: b, durations: inc.baselineSample.durations }} candidate={{ summary: c, durations: inc.candidateSample.durations }} />
        </Panel>
      </div>

      {a.findings.length > 0 && (
        <Panel title="Findings" sub={<>“Slow” requests are slower than {b.version}’s p95 (<span className="num">{ms(b.p95)}</span>); “fast” ones are at or under its p50 (<span className="num">{ms(b.p50)}</span>). A cause should show up in most slow requests and few fast ones.</>}>
          <div className="findings">
            {a.findings.map((f, i) => <FindingCard key={i} f={f} i={i} before={b.version} after={c.version} groups={groups} />)}
          </div>
        </Panel>
      )}

      <div className="grid-2col">
        <Panel title="Ruled out" sub="Explanations the data contradicts.">
          {a.rejected.length ? (
            <ul className="ruled-out">
              {a.rejected.map((r, i) => (
                <li key={i}><Icon d={ICON.cross} /><div><b>{r.claim}</b><span className="muted">{r.reason}</span></div></li>
              ))}
            </ul>
          ) : <p className="muted">Nothing could be ruled out from the data available.</p>}
        </Panel>
        <Panel title="What changed" sub={<>Resource attributes and feature flags, <span className="num">{b.version}</span> → <span className="num">{c.version}</span>.</>}>
          <Changes inc={inc} />
          {a.notes.length > 0 && (
            <>
              <h3 className="h3">Also observed</h3>
              <ul className="plain">{a.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </>
          )}
        </Panel>
      </div>

      <Panel title="Example requests"
        sub={<>A <span className="num">{b.version}</span> request near its p50 and a <span className="num">{c.version}</span> request near its p95, on the same time scale. <span className="hit-mark" role="img" aria-label="Diamond" /> marks operations named in the findings.</>}>
        <div className="waterfalls">
          <Waterfall spans={inc.exampleSpans.baseline} service={inc.service} endpoint={inc.endpoint} scaleMs={scaleMs} highlight={highlight} label={b.version} side="base" />
          <Waterfall spans={inc.exampleSpans.candidate} service={inc.service} endpoint={inc.endpoint} scaleMs={scaleMs} highlight={highlight} label={c.version} side="cand" />
        </div>
        <CategoryLegend spans={[...inc.exampleSpans.baseline, ...inc.exampleSpans.candidate]} />
      </Panel>

      <div className="grid-2col">
        <Panel title="Similar incidents">
          {inc.similar.length ? (
            <ul className="similar">
              {inc.similar.map((s) => (
                <li key={s.id}>
                  <Link to={`/incidents/${encodeURIComponent(s.id)}`} className="num">{s.id}</Link>
                  <span className="meter" aria-hidden="true"><span style={{ width: `${Math.max(0, Math.min(1, s.similarity)) * 100}%` }} /></span>
                  <span className="num muted">{Math.round(s.similarity * 100)}% similar</span>
                  <SimilarLine d={inc.similarDetails?.find((d) => d.id === s.id)} />
                </li>
              ))}
            </ul>
          ) : <p className="muted">No earlier incident has the same shape.</p>}
        </Panel>
        <Notes key={inc.id} inc={inc} onSaved={(i) => setData({ ...i, similarDetails: inc.similarDetails })} />
      </div>
    </div>
  );
}

function Stat({ label, before, after, delta, bad, vs }: { label: string; before: string; after: string; delta: string; bad?: boolean; vs?: boolean }) {
  return (
    <div className="stat-tile">
      <div className="label">{label}</div>
      <div className="value num">
        <span className={vs || before === after ? 'before' : 'before was'}>{before}</span>
        {vs ? <span className="vs">vs</span> : <><span className="arrow" aria-hidden="true">→</span><span className="sr-only">to</span></>}
        <span className={bad ? 'after bad' : 'after'}>{after}</span>
      </div>
      <div className={bad ? 'delta num bad' : 'delta num'}>{delta}</div>
    </div>
  );
}

function SimilarLine({ d }: { d?: SimilarDetail }) {
  if (!d) return null;
  return (
    <span className="muted similar-detail">
      {d.service} {d.endpoint} · {d.fixedIn ? `fixed in ${d.fixedIn}` : d.status}{d.lastNote ? ` · note: “${d.lastNote}”` : ''}
    </span>
  );
}

/** "p95 now …", "error rate now …" or both, by what regressed (older incidents have no recorded error rate). */
function AfterFix({ inc, v }: { inc: Incident; v: NonNullable<Incident['verification']> }) {
  const a = inc.analysis;
  const errors = inc.kind !== 'latency' && v.errorRate !== undefined;
  const latency = inc.kind !== 'errors' || !errors;
  const was = (fmt: (x: number) => string, c: number, b: number) =>
    <span className="muted"> (was <span className="num">{fmt(c)}</span> on {inc.candidateVersion}, <span className="num">{fmt(b)}</span> on {inc.baselineVersion})</span>;
  return (
    <>
      {latency && <>p95 now <b className="num">{ms(v.p95)}</b>{was(ms, a.candidate.p95, a.baseline.p95)}</>}
      {latency && errors && <span className="muted"> · </span>}
      {errors && <>error rate now <b className="num">{pct(v.errorRate!)}</b>{was(pct, a.candidate.errorRate, a.baseline.errorRate)}</>}
    </>
  );
}

const STILL = new Map<Incident['kind'], string>([['latency', 'still slower than'], ['errors', 'still failing more often than'], ['latency+errors', 'still slower and failing more often than']]);

function Verification({ inc }: { inc: Incident }) {
  const v = inc.verification;
  if (v) {
    const fixed = v.status === 'fixed';
    const confirmed = new Set(v.confirmed);
    const causes = inc.analysis.findings.filter((f) => f.kind !== 'removed_operation');
    return (
      <section className={`verify ${fixed ? 'good' : 'info'}`} aria-label="Verification">
        <div className="verify-head">
          <h2 className="verify-title">{fixed ? `Fixed in ${v.version}` : `Rolled back to ${v.version}`}</h2>
          <p>
            <AfterFix inc={inc} v={v} />
            <span className="muted"> · verified {ago(v.atMs)}</span>
          </p>
        </div>
        {causes.length > 0 && (
          <ul className="confirm-list" aria-label="Findings checked against the fix">
            {causes.map((f, i) => (
              <li key={i} className={confirmed.has(f.op) ? 'yes' : 'no'}>
                <Icon d={confirmed.has(f.op) ? ICON.check : ICON.dash} />
                <span className="num">{opLabel(f.op)}</span>
                <span className="muted">{confirmed.has(f.op) ? 'back to baseline: confirmed cause' : 'not confirmed'}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }
  if (inc.stillRegressedIn) {
    return (
      <section className="verify bad" aria-label="Verification">
        <h2 className="verify-title">Still regressed in {inc.stillRegressedIn}</h2>
        <p className="muted">{inc.candidateVersion} stopped serving, but {inc.stillRegressedIn} is {STILL.get(inc.kind) ?? 'still regressed against'} {inc.baselineVersion}. The incident stays open.</p>
      </section>
    );
  }
  if (inc.status !== 'open') return null;
  return (
    <section className="verify neutral" aria-label="Verification">
      <h2 className="verify-title">Waiting for a fix</h2>
      <p className="muted">Once <span className="num">{inc.candidateVersion}</span> stops serving this endpoint, obsurve compares whatever replaced it against <span className="num">{inc.baselineVersion}</span> and records the result here.</p>
    </section>
  );
}

function FindingCard({ f, i, before, after, groups }: { f: Finding; i: number; before: string; after: string; groups: { slow: number; fast: number } }) {
  const times = (v: number) => `${v.toFixed(1)}×`;
  const perCall = (s: OpStats) => (s.presence > 0 ? ms(s.perCallMs) : '—');
  const rows: Array<[string, string, string, boolean]> = [
    ['in requests', `${Math.round(f.baseline.presence * 100)}%`, `${Math.round(f.candidate.presence * 100)}%`, f.baseline.presence !== f.candidate.presence],
    ['calls per request', times(f.baseline.callsPerRequest), times(f.candidate.callsPerRequest), f.kind === 'more_calls' || f.kind === 'new_operation'],
    ['time per call', perCall(f.baseline), perCall(f.candidate), f.kind === 'slower_calls'],
    ['critical path / request', ms(f.baseline.meanCriticalMs), ms(f.candidate.meanCriticalMs), f.kind !== 'new_errors'],
    ['error rate', pct(f.baseline.errorRate), pct(f.candidate.errorRate), f.kind === 'new_errors'],
  ];
  const saved = f.impactMs < 0;
  return (
    <article className={`finding${saved ? ' saved' : ''}`} id={`finding-${i}`}>
      <header>
        <span className="rank num">{i + 1}</span>
        <h3 className="op num">{opLabel(f.op)}</h3>
        <span className="cat">{f.category}</span>
        <Badge tone={saved ? 'good' : f.kind === 'new_errors' ? 'bad' : 'muted'}>{KIND.get(f.kind) ?? f.kind}</Badge>
        <span className={`impact num${saved ? ' good' : f.impactMs > 0 || f.kind === 'new_errors' ? ' bad' : ''}`}>
          {f.kind === 'new_errors' ? `${pct(f.baseline.errorRate)} → ${pct(f.candidate.errorRate)} errors` : signedMs(f.impactMs)}
          {f.share > 0 && <small>{Math.round(f.share * 100)}% of the slowdown</small>}
        </span>
      </header>
      <p className="summary">{f.summary}</p>
      <div className="finding-body">
        <table className="mini">
          <thead><tr><th scope="col"><span className="sr-only">measure</span></th><th scope="col" className="num">{before}</th><th scope="col" className="num">{after}</th></tr></thead>
          <tbody>
            {rows.map(([label, x, y, hot]) => (
              <tr key={label}><th scope="row">{label}</th><td className="num">{x}</td><td className={`num${hot && x !== y ? ' hot' : ''}`}>{y}</td></tr>
            ))}
          </tbody>
        </table>
        {!saved && (
          <div className="shares">
            <Share label="slow" n={groups.slow} value={f.slowShare} tone="bad" />
            <Share label="fast" n={groups.fast} value={f.fastShare} tone="muted" />
          </div>
        )}
      </div>
    </article>
  );
}

/** A share of the slow or fast group; with no requests in the group there is no share to show. */
const Share = ({ label, n, value, tone }: { label: string; n: number; value: number; tone: string }) => (
  <div className={`share ${tone}`}>
    <span className="num share-value">{n ? `${Math.round(value * 100)}%` : '—'}</span>
    <span className="meter" aria-hidden="true"><span style={{ width: `${n ? Math.max(0, Math.min(1, value)) * 100 : 0}%` }} /></span>
    <span className="muted">{n ? <>of <span className="num">{count(n)}</span> {label} requests call it</> : `no ${label} requests on this version`}</span>
  </div>
);

function Changes({ inc }: { inc: Incident }) {
  const rows = [
    ...inc.analysis.changes.flags.map((x) => ({ kind: 'flag', ...x })),
    ...inc.analysis.changes.resource.map((x) => ({ kind: 'resource', ...x })),
  ];
  if (!rows.length) return <p className="muted">No resource attributes or feature flags changed.</p>;
  const val = (v: string | undefined): ReactNode => (v === undefined ? <span className="muted">unset</span> : v);
  return (
    <table className="table changes">
      <thead><tr><th scope="col">Key</th><th scope="col">{inc.baselineVersion}</th><th scope="col">{inc.candidateVersion}</th></tr></thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td><span className="cat">{r.kind}</span> <span className="num">{r.key}</span></td>
            <td className="num was">{val(r.before)}</td>
            <td className="num strong">{val(r.after)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CategoryLegend({ spans }: { spans: SpanRow[] }) {
  const tones = new Map<string, Set<string>>();
  for (const s of spans) {
    const t = categoryTone(s.category);
    (tones.get(t) ?? tones.set(t, new Set()).get(t)!).add(s.category);
  }
  if (!tones.size) return null;
  return (
    <ul className="cat-legend" aria-label="Span colours">
      {[...tones].map(([t, names]) => (
        <li key={t}><i className={`t-${t}`} aria-hidden="true" />{[...names].slice(0, 3).join(' / ')}</li>
      ))}
    </ul>
  );
}

function Notes({ inc, onSaved }: { inc: Incident; onSaved: (i: Incident) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr(undefined);
    try {
      onSaved(await postJson<Incident>(`/api/incidents/${encodeURIComponent(inc.id)}/note`, { text: text.trim() }));
      setText('');
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Notes">
      {inc.notes.length ? (
        <ol className="notes">
          {inc.notes.map((n, i) => (
            <li key={i}><time className="num muted" dateTime={new Date(n.atMs).toISOString()}>{clock(n.atMs)}</time><p>{n.text}</p></li>
          ))}
        </ol>
      ) : <p className="muted">No notes yet.</p>}
      <form className="note-form" onSubmit={submit}>
        <label htmlFor="note-text">Add a note</label>
        <textarea id="note-text" value={text} maxLength={2000} rows={3} placeholder="What did you find or change?"
          onChange={(e) => setText(e.target.value)} />
        <div className="form-row">
          {err && <span className="form-error" role="alert">{err}</span>}
          <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>{busy ? 'Saving…' : 'Add note'}</button>
        </div>
      </form>
    </Panel>
  );
}
