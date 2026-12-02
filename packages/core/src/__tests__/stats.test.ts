import {
  upperTailP, quantile, mannWhitneyGreaterP, binomialGreaterP, twoProportionGreaterP,
  seededRandom, lognormal,
} from '../index';

describe('stats', () => {
  it('upperTailP matches the normal table', () => {
    expect(upperTailP(0)).toBeCloseTo(0.5, 6);
    expect(upperTailP(1.96)).toBeCloseTo(0.025, 3);
    expect(Math.abs(upperTailP(3.09) - 0.001)).toBeLessThan(5e-5);
  });
  it('quantile uses nearest rank', () => {
    expect(quantile([10, 20, 30, 40], 0.5)).toBe(20);
    expect(quantile([10, 20, 30, 40], 0.95)).toBe(40);
    expect(quantile([], 0.5)).toBe(0);
  });
  it('mannWhitneyGreaterP: shifted up is significant, same/down is not', () => {
    const lo = Array.from({ length: 50 }, (_, i) => i + 1), hi = lo.map((x) => x + 50);
    expect(mannWhitneyGreaterP(lo, hi)).toBeLessThan(1e-4);
    expect(mannWhitneyGreaterP(hi, lo)).toBeGreaterThan(0.99);
    expect(mannWhitneyGreaterP(lo, lo)).toBeGreaterThan(0.4);
    expect(mannWhitneyGreaterP([5, 5, 5], [5, 5, 5])).toBe(1);
    expect(mannWhitneyGreaterP([], [1])).toBe(1);
  });
  it('binomialGreaterP', () => {
    expect(binomialGreaterP(5, 100, 0.05)).toBeGreaterThan(0.4);
    expect(binomialGreaterP(31, 100, 0.05)).toBeLessThan(1e-4);
    expect(binomialGreaterP(0, 0, 0.05)).toBe(1);
  });
  it('twoProportionGreaterP', () => {
    expect(twoProportionGreaterP(1, 1000, 1, 1000)).toBeGreaterThan(0.4);
    expect(twoProportionGreaterP(2, 1000, 60, 1000)).toBeLessThan(1e-4);
    expect(twoProportionGreaterP(0, 100, 0, 100)).toBe(1);
  });
  it('seededRandom is deterministic and lognormal centres on the median', () => {
    const a = seededRandom(42), b = seededRandom(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    const r = seededRandom(7), xs = Array.from({ length: 4000 }, () => lognormal(r, 100, 0.5)).sort((x, y) => x - y);
    expect(quantile(xs, 0.5)).toBeGreaterThan(90);
    expect(quantile(xs, 0.5)).toBeLessThan(110);
  });
});
