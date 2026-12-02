import type { Analysis } from '@obsurve/core';
import { ms, opLabel, signedMs } from '../format';

/** Ranked bars of added critical-path time per request; time an op stopped costing draws green. */
export default function TimeBars({ analysis: a }: { analysis: Analysis }) {
  const latency = a.findings.map((f, i) => ({ f, i })).filter(({ f }) => f.kind !== 'new_errors');
  const other = Math.abs(a.otherMs) >= 1 ? a.otherMs : 0;
  const scale = Math.max(1, a.totalDeltaMs, other, ...latency.map(({ f }) => Math.abs(f.impactMs)));
  const share = (v: number) => {
    if (a.totalDeltaMs <= 0) return '';
    const p = Math.round((v / a.totalDeltaMs) * 100);
    return `${p < 0 ? '−' : ''}${Math.abs(p)}%`;
  };

  if (a.totalDeltaMs <= 0 && !latency.length) {
    return <p className="muted">Latency did not rise ({ms(a.baseline.p50)} → {ms(a.candidate.p50)} at p50); see the error findings below.</p>;
  }
  return (
    <div className="timebars">
      <p className="timebars-total">
        <span className="num big">{signedMs(a.totalDeltaMs)}</span> mean time added per request
      </p>
      {latency.length ? (
        <ol className="bars">
          {latency.map(({ f, i }, rank) => (
            <li key={i} className={f.impactMs < 0 ? 'bar-row saved' : 'bar-row'} style={{ ['--i' as string]: rank }}>
              <a className="bar-label" href={`#finding-${i}`} title={opLabel(f.op)}>
                <span className="op">{opLabel(f.op)}</span>
                <span className="cat">{f.category}</span>
              </a>
              <span className="bar-track" aria-hidden="true">
                <span className="bar" style={{ width: `${(Math.abs(f.impactMs) / scale) * 100}%` }} />
              </span>
              <span className="bar-value num">{signedMs(f.impactMs)}</span>
              <span className="bar-share num">{share(f.impactMs)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">No single operation accounts for the change.</p>
      )}
      {other !== 0 && (
        <div className="bar-row other">
          <span className="bar-label"><span className="op">everything else</span><span className="cat">unattributed</span></span>
          <span className="bar-track" aria-hidden="true">
            <span className="bar" style={{ width: `${(Math.abs(other) / scale) * 100}%` }} />
          </span>
          <span className="bar-value num">{signedMs(other)}</span>
          <span className="bar-share num">{share(other)}</span>
        </div>
      )}
      <p className="explained">
        Explained <b className="num">{ms(a.explainedMs)}</b> of <b className="num">{ms(a.totalDeltaMs)}</b>
        {a.totalDeltaMs > 0 && <span className="muted"> · {Math.min(100, Math.round((a.explainedMs / a.totalDeltaMs) * 100))}% attributed to named operations</span>}
      </p>
    </div>
  );
}
