import { RegressionCheck, RequestRow } from './types';
import { mean, quantile, mannWhitneyGreaterP, binomialGreaterP, twoProportionGreaterP } from './stats';

export interface Sample { durations: number[]; errors: number }

/** Durations (oldest first) and error count of requests; with `cap`, only the newest `cap`. */
export function toSample(rows: RequestRow[], cap = Infinity): Sample {
  const kept = [...rows].sort((x, y) => x.startMs - y.startMs).slice(-cap);
  return { durations: kept.map((r) => r.durationMs), errors: kept.filter((r) => r.isError).length };
}

export const DETECTION = {
  alpha: 0.001, minRequests: 50, medianRise: 0.2, p95Rise: 0.2, minAbsMs: 5,
  tailShare: 0.1, tailRankAlpha: 0.01, errorRise: 0.01, recoveredP95Slack: 0.1,
};

const rose = (base: number, cand: number, rise: number) =>
  cand >= base * (1 + rise) && cand - base >= DETECTION.minAbsMs;

// ponytail: repeated checks every tick inflate false positives; strict alpha + practical thresholds keep it acceptable; switch to always-valid sequential tests if users see noise
export function checkRegression(baseline: Sample, candidate: Sample, minRequests = DETECTION.minRequests): RegressionCheck {
  const b = [...baseline.durations].sort((x, y) => x - y);
  const c = [...candidate.durations].sort((x, y) => x - y);
  const nb = b.length, nc = c.length;
  const baselineP50 = quantile(b, 0.5), baselineP95 = quantile(b, 0.95);
  const candidateP50 = quantile(c, 0.5), candidateP95 = quantile(c, 0.95);
  const baselineErrorRate = nb ? baseline.errors / nb : 0;
  const candidateErrorRate = nc ? candidate.errors / nc : 0;
  const slow = c.filter((d) => d > baselineP95).length;
  const tailShare = nc ? slow / nc : 0;
  const out: RegressionCheck = {
    status: 'insufficient_data', latencyRegressed: false, errorsRegressed: false,
    baselineRequests: nb, candidateRequests: nc,
    baselineP50, baselineP95, candidateP50, candidateP95, baselineErrorRate, candidateErrorRate,
    mannWhitneyP: 1, tailShare, tailP: 1, errorP: 1,
  };
  if (nb < minRequests || nc < minRequests) return out;

  out.mannWhitneyP = mannWhitneyGreaterP(b, c);
  // Tail path is stricter than a plain binomial test: the baseline p95 is estimated from a finite
  // sample, so its true exceedance rate is not exactly 5%. Hence max(binomial, two-proportion on
  // exceedance counts) plus a rank check (mannWhitneyP < tailRankAlpha).
  // ponytail: small tail-only regressions at low n can be missed; upgrade path is a bootstrap CI on the p95 difference.
  const baseSlow = b.filter((d) => d > baselineP95).length;
  out.tailP = Math.max(binomialGreaterP(slow, nc, 0.05), twoProportionGreaterP(baseSlow, nb, slow, nc));
  out.errorP = twoProportionGreaterP(baseline.errors, nb, candidate.errors, nc);
  const { alpha } = DETECTION;
  out.latencyRegressed =
    (out.mannWhitneyP < alpha && rose(baselineP50, candidateP50, DETECTION.medianRise)) ||
    (out.tailP < alpha && out.mannWhitneyP < DETECTION.tailRankAlpha && tailShare >= DETECTION.tailShare && rose(baselineP95, candidateP95, DETECTION.p95Rise));
  out.errorsRegressed = out.errorP < alpha && candidateErrorRate - baselineErrorRate >= DETECTION.errorRise;
  out.status = out.latencyRegressed || out.errorsRegressed ? 'regressed' : 'healthy';
  return out;
}

/** Healthy vs the frozen baseline, p95 within +10% of it, and the error rate within 1 point of it. */
export function isRecovered(baseline: Sample, current: Sample, minRequests = DETECTION.minRequests): boolean {
  const c = checkRegression(baseline, current, minRequests);
  return c.status === 'healthy' && c.candidateP95 <= c.baselineP95 * (1 + DETECTION.recoveredP95Slack)
    && c.candidateErrorRate <= c.baselineErrorRate + DETECTION.errorRise;
}
