import type { SideSummary } from '@obsurve/core';
import { count, ms } from '../format';

interface Side { summary: SideSummary; durations: number[] }

const BUCKETS = 40;
const W = 1000, H = 200; // SVG user units; the plot stretches to its box and labels are HTML so text never scales

/** Log-spaced bucket edges shared by both samples, and each sample's share of its own requests per bucket. */
function histogram(samples: number[][]) {
  const all = samples.flat().filter((v) => Number.isFinite(v));
  const lo = Math.max(0.1, Math.min(...all));
  const hi = Math.max(lo * 2, ...all);
  const span = Math.log(hi / lo);
  const shares = samples.map((xs) => {
    const counts = new Array<number>(BUCKETS).fill(0);
    for (const v of xs) {
      if (!Number.isFinite(v)) continue;
      counts[Math.min(BUCKETS - 1, v <= lo ? 0 : Math.floor((Math.log(v / lo) / span) * BUCKETS))]++;
    }
    return counts.map((c) => (xs.length ? c / xs.length : 0));
  });
  return { lo, hi, shares };
}

/** 1-2-5 ticks inside [lo, hi]; only powers of ten when that would crowd the axis. */
function ticks(lo: number, hi: number): number[] {
  const out: Array<{ v: number; m: number }> = [];
  for (let p = Math.floor(Math.log10(lo)); p <= Math.ceil(Math.log10(hi)); p++) {
    for (const m of [1, 2, 5]) if (m * 10 ** p >= lo && m * 10 ** p <= hi) out.push({ v: m * 10 ** p, m });
  }
  return (out.length > 7 ? out.filter((t) => t.m === 1) : out).map((t) => t.v);
}

/** Overlaid distributions of the frozen baseline and candidate samples, with each side's p95. */
export default function LatencyCompare({ baseline, candidate }: { baseline: Side; candidate: Side }) {
  if (!baseline.durations.length && !candidate.durations.length) return <p className="muted">No samples were kept for this incident.</p>;
  const { lo, hi, shares } = histogram([baseline.durations, candidate.durations]);
  const top = Math.max(...shares.flat(), 0.001);
  const fx = (v: number) => Math.log(Math.min(Math.max(v, lo), hi) / lo) / Math.log(hi / lo); // 0..1
  const y = (s: number) => H - (s / top) * (H - 6);
  const path = (sh: number[]) =>
    `M0,${H}` + sh.map((s, i) => `V${y(s)}H${((i + 1) / BUCKETS) * W}`).join('') + `V${H}Z`;
  const sides = [
    { key: 'base', name: 'baseline', side: baseline, sh: shares[0] },
    { key: 'cand', name: 'candidate', side: candidate, sh: shares[1] },
  ];
  const label = `Latency distribution: ${baseline.summary.version} p95 ${ms(baseline.summary.p95)}, ${candidate.summary.version} p95 ${ms(candidate.summary.p95)}`;

  return (
    <figure className="latency">
      <figcaption className="legend">
        {sides.map(({ key, name, side }) => (
          <span key={key} className={`legend-item ${key}`}>
            <i aria-hidden="true" />
            <b className="num">{side.summary.version}</b>
            <span className="muted">{name} · n = <span className="num">{count(side.durations.length)}</span></span>
          </span>
        ))}
      </figcaption>
      <div className="dist" role="img" aria-label={label}>
        {sides.map(({ key, side }) => {
          const p = fx(side.summary.p95), flip = p > 0.72; // keep the label inside the chart
          return (
            <span key={key} className={`dist-label ${key}${flip ? ' flip' : ''}`} aria-hidden="true"
              style={{ left: `${p * 100}%` }}>
              p95 {ms(side.summary.p95)}
            </span>
          );
        })}
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          {sides.map(({ key, sh }) => <path key={key} className={`area ${key}`} d={path(sh)} vectorEffect="non-scaling-stroke" />)}
          {sides.map(({ key, side }) => (
            <line key={key} className={`marker ${key}`} x1={fx(side.summary.p95) * W} x2={fx(side.summary.p95) * W} y1={0} y2={H} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        <div className="dist-axis" aria-hidden="true">
          {ticks(lo, hi).map((v) => <span key={v} style={{ left: `${fx(v) * 100}%` }}>{ms(v)}</span>)}
        </div>
      </div>
      <p className="fine">Height is each version's share of its own requests, so different sample sizes compare fairly. Log time axis.</p>
    </figure>
  );
}
