import * as http from 'http';
import type { AddressInfo } from 'net';
import { makeTempStorage, TempStorage } from './helpers/tmp-db';
import { makeIncident } from './helpers/incident';
import { OTLPReceiver } from '../otlp-receiver';
import { syntheticTraces, SyntheticVersion } from '../synthetic';
import { Storage } from '../storage';
import { Watcher, WatcherOptions, watcherOptionsFromEnv } from '../watcher';
import { notify } from '../notify';

const NOW = Date.parse('2026-06-01T12:00:00Z'), HOUR = 3_600_000;
const logs: string[] = [];
const opts: WatcherOptions = {
  settleMs: 0, minRequests: 50, spanRetentionMs: 48 * HOUR, retentionMs: 14 * 24 * HOUR, pruneEveryMs: HOUR,
  log: (m) => logs.push(m),
};

const checkout = (version: string, calls: SyntheticVersion['calls']): SyntheticVersion =>
  ({ service: 'checkout', version, endpoint: { method: 'POST', route: '/checkout' }, selfMs: 15, calls });
const good = (v: string) => checkout(v, [{ name: 'SELECT carts', category: 'postgresql', medianMs: 40 }]);
const bad = (v: string) => checkout(v, [
  { name: 'redis GET cart', category: 'redis', medianMs: 600 },
  { name: 'SELECT carts', category: 'postgresql', medianMs: 40, calls: 6 },
]);
const cart = (version: string): SyntheticVersion => ({
  service: 'checkout', version, endpoint: { method: 'GET', route: '/cart' }, selfMs: 20,
  calls: [{ name: 'SELECT cart_items', category: 'postgresql', medianMs: 10 }],
});

let t: TempStorage;
let seed = 0;
beforeEach(() => { t = makeTempStorage(); seed = 0; });
afterEach(() => {
  t.cleanup();
  expect(logs.splice(0)).toEqual([]); // nothing swallowed by the watcher's try/catch unless a test expects it
});

/** `requests` of `v` evenly over [NOW − fromH h, NOW − toH h). */
async function ingest(v: SyntheticVersion, fromH: number, toH: number, requests = 300, unversioned = false) {
  const body = syntheticTraces(v, { startMs: NOW - fromH * HOUR, endMs: NOW - toH * HOUR, requests, seed: ++seed });
  if (unversioned) for (const rs of body.resourceSpans) rs.resource!.attributes = rs.resource!.attributes!.filter((a) => a.key !== 'service.version');
  await new OTLPReceiver(t.storage, 0, { quiet: true }).ingestTraces(body);
}

async function regress() {
  await ingest(good('816'), 3, 2);
  await ingest(bad('817'), 2, 1);
}

it('opens one incident when 817 regresses and verifies the fix in 818', async () => {
  await ingest(good('816'), 3, 2);
  await ingest(cart('816'), 3, 2);
  await ingest(bad('817'), 2, 1);
  await ingest(cart('817'), 2, 1);
  const w = new Watcher(t.storage, opts);

  const first = await w.tick(NOW);
  expect(first).toEqual({ profiled: 1200, opened: ['INC-0001'], resolved: [] });
  expect(t.storage.getDeploy('checkout', 'default', '817')!.baselineVersion).toBe('816');
  const inc = t.storage.getIncident('INC-0001')!;
  expect(inc).toMatchObject({
    status: 'open', service: 'checkout', environment: 'default', endpoint: 'POST /checkout',
    baselineVersion: '816', candidateVersion: '817', timestamp: inc.analysis.candidate.toMs,
  });
  expect(inc.analysis.findings[0].op).toBe('redis GET cart');
  expect(inc.baselineSample.durations).toHaveLength(300);
  expect(inc.exampleSpans.candidate.map((s) => s.name)).toContain('redis GET cart');
  expect(inc.exampleSpans.baseline.length).toBeGreaterThan(0);
  const checks = Object.fromEntries(t.storage.listDeployChecks('checkout', 'default', '817').map((c) => [c.endpoint, c.status]));
  expect(checks).toEqual({ 'GET /cart': 'healthy', 'POST /checkout': 'regressed' });

  expect(await w.tick(NOW)).toEqual({ profiled: 0, opened: [], resolved: [] });

  await ingest(good('818'), 1, 0);
  expect((await w.tick(NOW)).resolved).toEqual(['INC-0001']);
  const fixed = t.storage.getIncident('INC-0001')!;
  expect(fixed.status).toBe('fixed');
  expect(fixed.verification).toMatchObject({ atMs: NOW, version: '818', status: 'fixed' });
  expect(fixed.verification!.confirmed).toContain('redis GET cart');
  // 817 is still in the 24 h window and still regressed vs 816: a fixed incident is never reopened
  expect(await w.tick(NOW)).toEqual({ profiled: 0, opened: [], resolved: [] });
});

it('marks a rollback', async () => {
  await regress();
  const w = new Watcher(t.storage, opts);
  expect((await w.tick(NOW)).opened).toEqual(['INC-0001']);
  await ingest(good('816'), 1, 0);
  expect((await w.tick(NOW)).resolved).toEqual(['INC-0001']);
  expect(t.storage.getIncident('INC-0001')).toMatchObject({ status: 'rolled_back', verification: { version: '816', status: 'rolled_back' } });
});

it('keeps an incident open while the bad version still serves, and records a still-regressed successor quietly', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('ok'));
  try {
    await regress();
    const w = new Watcher(t.storage, { ...opts, webhookUrl: 'http://127.0.0.1:9/hook' });
    await w.tick(NOW);
    // 100 good 818 requests after 817's last one, but 817 is still among the newest 200
    await ingest(bad('817'), 1, 0.5);
    await ingest(good('818'), 0.5, 0.25, 100);
    expect(await w.tick(NOW)).toEqual({ profiled: 400, opened: [], resolved: [] });
    expect(t.storage.getIncident('INC-0001')).toMatchObject({ status: 'open' });
    expect(t.storage.getIncident('INC-0001')!.stillRegressedIn).toBeUndefined();

    await ingest(bad('819'), 0.25, 0);
    expect(await w.tick(NOW)).toEqual({ profiled: 300, opened: [], resolved: [] });
    expect(t.storage.getIncident('INC-0001')).toMatchObject({ status: 'open', stillRegressedIn: '819' });
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init!.body as string).event)).toEqual(['opened']);
  } finally {
    fetchMock.mockRestore();
  }
});

it('stays quiet for a healthy deploy', async () => {
  await ingest(good('816'), 3, 2);
  await ingest(good('817'), 2, 1);
  expect((await new Watcher(t.storage, opts).tick(NOW)).opened).toEqual([]);
  expect(t.storage.listIncidents()).toEqual([]);
  expect(t.storage.listDeployChecks('checkout', 'default', '817').map((c) => c.status)).toEqual(['healthy']);
});

it('ignores unversioned services (Review Focus 3)', async () => {
  await ingest(good('816'), 3, 2, 300, true);
  await ingest(bad('817'), 2, 1, 300, true);
  expect(await new Watcher(t.storage, opts).tick(NOW)).toEqual({ profiled: 600, opened: [], resolved: [] });
  expect(t.storage.listDeploys()).toEqual([]);
});

it('does not duplicate incidents after a restart (Review Focus 5)', async () => {
  await regress();
  expect((await new Watcher(t.storage, opts).tick(NOW)).opened).toEqual(['INC-0001']);
  t.storage.close();
  const reopened = new Storage(t.dbPath);
  try {
    expect((await new Watcher(reopened, opts).tick(NOW)).opened).toEqual([]);
    expect(reopened.listIncidents().map((i) => i.id)).toEqual(['INC-0001']);
  } finally {
    reopened.close();
  }
});

it('links a similar incident in another service', async () => {
  await regress();
  const w = new Watcher(t.storage, opts);
  await w.tick(NOW);
  const stock = (version: string, calls: SyntheticVersion['calls']): SyntheticVersion =>
    ({ service: 'inventory', version, endpoint: { method: 'GET', route: '/stock' }, selfMs: 8, calls });
  await ingest(stock('41', [{ name: 'SELECT stock', category: 'postgresql', medianMs: 25 }]), 2, 1);
  await ingest(stock('42', [
    { name: 'redis GET stock', category: 'redis', medianMs: 400 },
    { name: 'SELECT stock', category: 'postgresql', medianMs: 25, calls: 5 },
  ]), 1, 0);
  expect((await w.tick(NOW)).opened).toEqual(['INC-0002']);
  const inc = t.storage.getIncident('INC-0002')!;
  expect(inc.service).toBe('inventory');
  expect(inc.similar[0].id).toBe('INC-0001');
});

it('sends webhooks', async () => {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => { bodies.push(JSON.parse(data)); res.end('ok'); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address() as AddressInfo;
    const w = new Watcher(t.storage, { ...opts, webhookUrl: `http://127.0.0.1:${port}/hook`, publicUrl: 'https://obsurve.example/' });
    await regress();
    await w.tick(NOW);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ event: 'opened', incident: { id: 'INC-0001', status: 'open' } });
    expect(bodies[0].text).toContain('POST /checkout');
    expect(bodies[0].text).toContain('https://obsurve.example/incidents/INC-0001');

    await ingest(good('818'), 1, 0);
    await w.tick(NOW);
    expect(bodies.map((b) => b.event)).toEqual(['opened', 'fixed']);
    expect(bodies[1].text).toMatch(/^INC-0001 fixed in 818/);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

it('posts { text } to Slack with control characters escaped, and never throws', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('ok'));
  try {
    const inc = makeIncident({ id: 'INC-0007', severity: 'high', title: 'svc: GET /<!channel> & co slower since 2' });
    await notify('https://hooks.slack.com/services/T/B/x', inc, 'opened');
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string))
      .toEqual({ text: 'INC-0007 opened (high): svc: GET /&lt;!channel&gt; &amp; co slower since 2' });

    fetchMock.mockRejectedValue(new Error('connection refused'));
    await expect(notify('http://127.0.0.1:9/x', inc, 'opened', undefined, (m) => logs.push(m))).resolves.toBeUndefined();
    fetchMock.mockResolvedValue(new Response('no', { status: 500 }));
    await notify('http://127.0.0.1:9/x', inc, 'opened', undefined, (m) => logs.push(m));
    expect(logs.splice(0)).toEqual([expect.stringMatching(/INC-0007.*connection refused/), expect.stringMatching(/INC-0007.*500/)]);
  } finally {
    fetchMock.mockRestore();
  }
});

it('caps endpoint checks at 50 per deploy, busiest first (Review Focus 4)', async () => {
  const ep = (version: string, i: number): SyntheticVersion =>
    ({ service: 'api', version, endpoint: { method: 'GET', route: `/items/${i}` }, selfMs: 5, calls: [] });
  for (let i = 0; i < 60; i++) {
    await ingest(ep('1', i), 3, 2, 3);
    await ingest(ep('2', i), 2, 1, i + 1);
  }
  await new Watcher(t.storage, opts).tick(NOW);
  const checked = t.storage.listDeployChecks('api', 'default', '2').map((c) => c.endpoint).sort();
  expect(checked).toEqual(Array.from({ length: 50 }, (_, k) => `GET /items/${k + 10}`).sort());
});

it('keeps checking other endpoints when one check fails', async () => {
  await ingest(good('816'), 3, 2);
  await ingest(cart('816'), 3, 2);
  await ingest(bad('817'), 2, 1);
  await ingest(cart('817'), 2, 1);
  const save = t.storage.saveDeployCheck.bind(t.storage);
  // GET /cart is checked first (same request count, sorted by name)
  jest.spyOn(t.storage, 'saveDeployCheck').mockImplementation((row) => {
    if (row.endpoint === 'GET /cart') throw new Error('disk I/O error');
    save(row);
  });
  expect((await new Watcher(t.storage, opts).tick(NOW)).opened).toEqual(['INC-0001']);
  expect(logs.splice(0)).toEqual([expect.stringMatching(/checkout 817 GET \/cart.*disk I\/O error/)]);
});

it('prunes on the first tick and then once per pruneEveryMs', async () => {
  const prune = jest.spyOn(t.storage, 'prune');
  const w = new Watcher(t.storage, opts);
  await w.tick(NOW);
  await w.tick(NOW + 60_000);
  await w.tick(NOW + HOUR);
  const retention = { spanRetentionMs: 48 * HOUR, retentionMs: 14 * 24 * HOUR };
  expect(prune.mock.calls).toEqual([[NOW, retention], [NOW + HOUR, retention]]);
});

it('never overlaps ticks in start() and logs tick failures', async () => {
  jest.useFakeTimers();
  try {
    const w = new Watcher(t.storage, opts);
    let release!: () => void;
    const tick = jest.spyOn(w, 'tick')
      .mockImplementationOnce(() => new Promise((r) => { release = () => r({ profiled: 0, opened: [], resolved: [] }); }))
      .mockRejectedValueOnce(new Error('database is locked'));
    w.start(1000);
    await jest.advanceTimersByTimeAsync(3500);
    expect(tick).toHaveBeenCalledTimes(1);
    release();
    await jest.advanceTimersByTimeAsync(1000);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(logs.splice(0)).toEqual([expect.stringContaining('database is locked')]);
    w.stop();
    await jest.advanceTimersByTimeAsync(5000);
    expect(tick).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

it('reads options from the environment, falling back on bad numbers', () => {
  const defaults = { settleMs: 20_000, minRequests: 50, spanRetentionMs: 48 * HOUR, retentionMs: 14 * 24 * HOUR, pruneEveryMs: HOUR };
  expect(watcherOptionsFromEnv({})).toEqual(defaults);
  expect(watcherOptionsFromEnv({
    OBSURVE_SETTLE_MS: '0', OBSURVE_MIN_REQUESTS: '30', OBSURVE_SPAN_RETENTION_HOURS: '1', OBSURVE_RETENTION_DAYS: '2',
    OBSURVE_WEBHOOK_URL: 'https://hooks.example/x', OBSURVE_PUBLIC_URL: 'https://obsurve.example',
  })).toEqual({
    ...defaults, settleMs: 0, minRequests: 30, spanRetentionMs: HOUR, retentionMs: 2 * 24 * HOUR,
    webhookUrl: 'https://hooks.example/x', publicUrl: 'https://obsurve.example',
  });
  for (const v of ['abc', '-5', 'Infinity', 'NaN', '', ' ']) {
    expect(watcherOptionsFromEnv({
      OBSURVE_SETTLE_MS: v, OBSURVE_MIN_REQUESTS: v, OBSURVE_SPAN_RETENTION_HOURS: v, OBSURVE_RETENTION_DAYS: v,
      OBSURVE_WEBHOOK_URL: '', OBSURVE_PUBLIC_URL: '',
    })).toEqual(defaults);
  }
  expect(watcherOptionsFromEnv({ OBSURVE_MIN_REQUESTS: '0' }).minRequests).toBe(50);
});
