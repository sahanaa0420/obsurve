export function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/** Nearest-rank quantile of an ascending-sorted array. */
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length, Math.max(1, Math.ceil(q * sorted.length)));
  return sorted[i - 1];
}

// Abramowitz-Stegun 7.1.26 erf, max error ~1.5e-7.
// ponytail: ~1e-7 absolute error caps usable p-values near 1e-7; swap in a high-precision erfc if smaller alphas are needed.
function erf(x: number): number {
  const s = x < 0 ? -1 : 1, ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return s * y;
}

/** 1 - Phi(z). */
export function upperTailP(z: number): number {
  return 0.5 * (1 - erf(z / Math.SQRT2));
}

/** One-sided Mann-Whitney U p-value that candidate is stochastically greater than baseline. */
export function mannWhitneyGreaterP(baseline: number[], candidate: number[]): number {
  const n1 = baseline.length, n2 = candidate.length;
  if (!n1 || !n2) return 1;
  const n = n1 + n2;
  const all = [...baseline.map((v) => ({ v, c: false })), ...candidate.map((v) => ({ v, c: true }))].sort((a, b) => a.v - b.v);
  let rankSum = 0, tieTerm = 0;
  for (let i = 0; i < n;) {
    let j = i;
    while (j < n && all[j].v === all[i].v) j++;
    const t = j - i, avg = (i + 1 + j) / 2; // average of ranks i+1..j
    for (let k = i; k < j; k++) if (all[k].c) rankSum += avg;
    tieTerm += t * t * t - t;
    i = j;
  }
  const u = rankSum - (n2 * (n2 + 1)) / 2;
  const variance = (n1 * n2 / 12) * (n + 1 - tieTerm / (n * (n - 1)));
  if (variance <= 0) return 1;
  return upperTailP((u - (n1 * n2) / 2 - 0.5) / Math.sqrt(variance));
}

/** Normal approximation (continuity-corrected) to P(X >= k), X ~ Binomial(n, p0). */
export function binomialGreaterP(k: number, n: number, p0: number): number {
  if (n === 0) return 1;
  const sd = Math.sqrt(n * p0 * (1 - p0));
  if (sd === 0) return k > n * p0 ? 0 : 1;
  return upperTailP((k - 0.5 - n * p0) / sd);
}

/** One-sided pooled two-proportion z-test that candidate rate exceeds baseline rate. */
export function twoProportionGreaterP(xb: number, nb: number, xc: number, nc: number): number {
  if (nb === 0 || nc === 0) return 1;
  const p = (xb + xc) / (nb + nc);
  if (p === 0 || p === 1) return 1;
  const se = Math.sqrt(p * (1 - p) * (1 / nb + 1 / nc));
  return upperTailP((xc / nc - xb / nb) / se);
}
