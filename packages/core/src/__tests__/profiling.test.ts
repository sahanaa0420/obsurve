import { makeTempStorage, TempStorage } from './helpers/tmp-db';
import { OTLPReceiver, OTLPTrace } from '../otlp-receiver';
import { syntheticTraces, SyntheticVersion } from '../synthetic';
import { profileSettled } from '../profile';

const T0 = 1_700_000_000_000;
const v: SyntheticVersion = {
  service: 'checkout', version: '1', endpoint: { method: 'POST', route: '/checkout' }, selfMs: 10,
  calls: [{ name: 'SELECT carts', category: 'postgresql', medianMs: 40, calls: 2 }],
};
const gen = (x: SyntheticVersion = v, seed = 1) => syntheticTraces(x, { startMs: T0, endMs: T0 + 60_000, requests: 100, seed });
let t: TempStorage, rx: OTLPReceiver;
beforeEach(() => { t = makeTempStorage(); rx = new OTLPReceiver(t.storage, 0, { quiet: true }); });
afterEach(() => t.cleanup());
const list = (service = 'checkout') => t.storage.listRequests({ service, environment: 'default', limit: 1000, withProfile: true });

it('profiles settled requests from synthetic traffic', async () => {
  await rx.ingestTraces(gen());
  expect(profileSettled(t.storage, T0 + 120_000, 20_000)).toBe(100);
  const rows = list();
  expect(rows).toHaveLength(100);
  for (const r of rows) {
    expect(r.profile!['SELECT carts'][1]).toBe(2);
    const sum = Object.values(r.profile!).reduce((a, o) => a + o[0], 0);
    expect(Math.abs(sum - r.durationMs)).toBeLessThan(0.001);
  }
});

it('skips requests that have not settled', async () => {
  await rx.ingestTraces(gen());
  const first = profileSettled(t.storage, T0 + 65_000, 20_000);
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThan(100);
  expect(list().every((r) => r.startMs + r.durationMs < T0 + 45_000)).toBe(true);
  expect(profileSettled(t.storage, T0 + 120_000, 20_000)).toBe(100 - first);
  expect(list()).toHaveLength(100);
});

it('includes children that arrived in a later export request', async () => {
  const body = syntheticTraces(v, { startMs: T0, endMs: T0 + 1000, requests: 1, seed: 2 });
  const spans = body.resourceSpans[0].scopeSpans![0].spans!;
  const mk = (s: typeof spans): OTLPTrace => ({ resourceSpans: [{ ...body.resourceSpans[0], scopeSpans: [{ spans: s }] }] });
  await rx.ingestTraces(mk(spans.filter((s) => !s.parentSpanId)));
  await rx.ingestTraces(mk(spans.filter((s) => s.parentSpanId)));
  profileSettled(t.storage, T0 + 120_000, 20_000);
  expect(list()[0].profile!['SELECT carts'][1]).toBe(2);
});

it('attributes downstream calls to the other service', async () => {
  await rx.ingestTraces(gen({ ...v, calls: [{ name: 'POST /charge', category: 'http', medianMs: 30, service: 'payments' }] }));
  profileSettled(t.storage, T0 + 120_000, 20_000);
  expect(list()[0].profile!['payments › POST /charge']).toBeDefined();
  expect(list('payments')).toHaveLength(100);
});

it('is deterministic', () => {
  expect(JSON.stringify(gen())).toBe(JSON.stringify(gen()));
  expect(JSON.stringify(gen())).not.toBe(JSON.stringify(gen(v, 2)));
});

it('same seed, different versions share no trace ids', () => {
  const ids = (x: SyntheticVersion) => new Set(gen(x).resourceSpans.flatMap((r) => r.scopeSpans![0].spans!.map((sp) => sp.traceId)));
  const a = ids(v), b = ids({ ...v, version: '2' });
  expect([...a].filter((i) => b.has(i))).toHaveLength(0);
});

it('a failing entry gets a self-only profile, is marked, and does not abort the batch', async () => {
  await rx.ingestTraces(gen());
  const real = t.storage.getTraceSpans.bind(t.storage);
  const bad = t.storage.unprofiledEntries(T0 + 120_000, 1)[0].traceId;
  jest.spyOn(t.storage, 'getTraceSpans').mockImplementation((ids) => real(ids).map((s) =>
    s.traceId === bad && s.parentSpanId ? Object.defineProperty({ ...s }, 'parentSpanId', { get() { throw new Error('boom'); } }) : s));
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  expect(profileSettled(t.storage, T0 + 120_000, 20_000)).toBe(100);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toContain(bad);
  const rows = list();
  expect(rows).toHaveLength(100);
  const f = rows.find((r) => r.traceId === bad)!;
  expect(Object.keys(f.profile!)).toEqual(['self:POST /checkout']);
  expect(f.profile!['self:POST /checkout'][0]).toBe(f.durationMs);
  expect(t.storage.unprofiledEntries(T0 + 120_000, 1000)).toHaveLength(0);
  warn.mockRestore();
});
