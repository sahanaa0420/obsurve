import { checkRegression, isRecovered } from '../detect';
import { seededRandom, lognormal } from '../random';

const draw = (seed: number, n: number, median: number, sigma = 0.4) => {
  const r = seededRandom(seed);
  return Array.from({ length: n }, () => lognormal(r, median, sigma));
};

describe('checkRegression', () => {
  it('needs 50 requests per side', () => {
    expect(checkRegression({ durations: draw(1, 200, 100), errors: 0 }, { durations: draw(2, 49, 300), errors: 0 }).status).toBe('insufficient_data');
  });
  it('never flags same-distribution pairs (false-positive guard, 200 seeds)', () => {
    let flagged = 0;
    for (let s = 1; s <= 200; s++) {
      const c = checkRegression({ durations: draw(s, 300, 100), errors: 3 }, { durations: draw(s + 1000, 300, 100), errors: 3 });
      if (c.status === 'regressed') flagged++;
    }
    expect(flagged).toBe(0);
  });
  it('flags a +50% median shift', () => {
    const c = checkRegression({ durations: draw(3, 400, 100), errors: 0 }, { durations: draw(4, 400, 150), errors: 0 });
    expect(c.status).toBe('regressed'); expect(c.latencyRegressed).toBe(true);
  });
  it('ignores a statistically significant but tiny shift (+3%)', () => {
    expect(checkRegression({ durations: draw(5, 5000, 100), errors: 0 }, { durations: draw(6, 5000, 103), errors: 0 }).status).toBe('healthy');
  });
  it('flags a tail-only regression (15% of requests 10x slower)', () => {
    const base = draw(7, 1000, 100);
    const cand = draw(8, 1000, 100).map((d, i) => (i % 100 < 15 ? d * 10 : d));
    const c = checkRegression({ durations: base, errors: 0 }, { durations: cand, errors: 0 });
    expect(c.latencyRegressed).toBe(true); expect(c.tailShare).toBeGreaterThan(0.1);
  });
  it('flags errors 0.5% -> 5%, not 0.5% -> 1.0%', () => {
    const d = draw(9, 1000, 100), d2 = draw(10, 1000, 100);
    expect(checkRegression({ durations: d, errors: 5 }, { durations: d2, errors: 50 }).errorsRegressed).toBe(true);
    expect(checkRegression({ durations: d, errors: 5 }, { durations: d2, errors: 10 }).status).toBe('healthy');
  });
  it('does not mutate inputs', () => {
    const d = draw(14, 100, 100), copy = [...d];
    checkRegression({ durations: d, errors: 0 }, { durations: d, errors: 0 });
    expect(d).toEqual(copy);
  });
});

describe('isRecovered', () => {
  it('true when same, false when still slow', () => {
    const base = { durations: draw(11, 500, 100), errors: 0 };
    expect(isRecovered(base, { durations: draw(12, 500, 100), errors: 0 })).toBe(true);
    expect(isRecovered(base, { durations: draw(13, 500, 160), errors: 0 })).toBe(false);
  });
  it('stays false while the error rate is more than 1 point above baseline (R14)', () => {
    const base = { durations: draw(15, 2000, 50, 0.3), errors: 20 }; // 1%
    expect(checkRegression(base, { durations: draw(16, 2000, 50, 0.3), errors: 200 }).errorsRegressed).toBe(true); // the incident: 10%
    expect(isRecovered(base, { durations: draw(17, 300, 50, 0.3), errors: 9 })).toBe(false); // a "fix" at 3%
    expect(isRecovered(base, { durations: draw(18, 400, 50, 0.3), errors: 6 })).toBe(true); // a fix at 1.5%
  });
});
