import * as http from 'http';
import type { AddressInfo } from 'net';
import { makeTempStorage, TempStorage } from './helpers/tmp-db';
import { makeIncident } from './helpers/incident';
import { OTLPReceiver } from '../otlp-receiver';
import { syntheticTraces, SyntheticVersion } from '../synthetic';
import { Storage } from '../storage';
import { incidentSummary } from '../incident';
import { Watcher, WatcherOptions, watcherOptionsFromEnv } from '../watcher';
import { incidentText, notify } from '../notify';
import * as profile from '../profile';

const NOW = Date.parse('2026-06-01T12:00:00Z'), HOUR = 3_600_000;
const logs: string[] = [];
const opts: WatcherOptions = {
  settleMs: 0, minRequests: 50, spanRetentionMs: 48 * HOUR, retentionMs: 14 * 24 * HOUR, pruneEveryMs: HOUR,
  log: (m) => logs.push(m),
};
const HOOK = 'http://127.0.0.1:9/hook'; // only ever reached through a mocked fetch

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
const stock = (version: string, calls: SyntheticVersion['calls']): SyntheticVersion =>
  ({ service: 'inventory', version, endpoint: { method: 'GET', route: '/stock' }, selfMs: 8, calls });
const goodStock = (v: string) => stock(v, [{ name: 'SELECT stock', category: 'postgresql', medianMs: 25 }]);
const badStock = (v: string) => stock(v, [
  { name: 'redis GET stock', category: 'redis', medianMs: 400 },
  { name: 'SELECT stock', category: 'postgresql', medianMs: 25, calls: 5 },
]);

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

/** A fetch mock whose replies wait for `release()`. */
function slowFetch() {
  let release!: () => void;
  const replied = new Promise<void>((r) => (release = r));
  let called!: () => void;
  const firstCall = new Promise<void>((r) => (called = r));
  const mock = jest.spyOn(global, 'fetch').mockImplementation(async () => { called(); await replied; return new Response('ok'); });
  return { mock, release, firstCall, events: () => mock.mock.calls.map(([, init]) => JSON.parse(init!.body as string).event) };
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

  t.storage.saveIncident({ ...inc, stillRegressedIn: '817.1' }); // as if an earlier successor had stayed slow
  await ingest(good('818'), 1, 0);
  expect((await w.tick(NOW)).resolved).toEqual(['INC-0001']);
  const fixed = t.storage.getIncident('INC-0001')!;
  expect(fixed.status).toBe('fixed');
  expect(fixed).not.toHaveProperty('stillRegressedIn');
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
  const fetch = slowFetch();
  fetch.release();
  try {
    await regress();
    const w = new Watcher(t.storage, { ...opts, webhookUrl: HOOK });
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
    expect(fetch.events()).toEqual(['opened']);
  } finally {
    fetch.mock.mockRestore();
  }
});

it('re-verifies an open incident only when its endpoint has new requests, and loads profiles only once recovered (M4)', async () => {
  await regress();
  const w = new Watcher(t.storage, opts);
  await w.tick(NOW);
  await ingest(bad('819'), 1, 0);
  const list = jest.spyOn(t.storage, 'listRequests');
  // verification loads (version-less); check() and comparisons always name a version
  const loads = () => list.mock.calls.map(([q]) => q).filter((q) => q.version === undefined && q.limit === 2000);
  await w.tick(NOW);
  expect(t.storage.getIncident('INC-0001')).toMatchObject({ status: 'open', stillRegressedIn: '819' });
  expect(loads()).toEqual([expect.objectContaining({ endpoint: 'POST /checkout' })]);
  expect(loads()[0].withProfile).toBeFalsy(); // still slow: durations were enough
  list.mockClear();
  await w.tick(NOW);
  expect(loads()).toEqual([]); // nothing new on the endpoint: not reloaded
  expect(t.storage.getIncident('INC-0001')).toMatchObject({ status: 'open', stillRegressedIn: '819' });
  // the recovered path still loads profiles: the 818 fix test above confirms causes from them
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

it('does not check deploys first seen more than 24 h ago', async () => {
  await ingest(good('816'), 27, 26);
  await ingest(bad('817'), 26, 25);
  expect(await new Watcher(t.storage, opts).tick(NOW)).toEqual({ profiled: 600, opened: [], resolved: [] });
  expect(t.storage.listDeployChecks('checkout', 'default', '817')).toEqual([]);
  expect(t.storage.getDeploy('checkout', 'default', '817')!.baselineVersion).toBeNull();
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

it('dedupes and verifies past the newest 100 incidents', async () => {
  await regress();
  const w = new Watcher(t.storage, opts);
  expect((await w.tick(NOW)).opened).toEqual(['INC-0001']);
  for (let i = 0; i < 105; i++) t.storage.saveIncident(makeIncident({ id: `OLD-${i}`, timestamp: NOW + i, status: 'open' }));
  expect(t.storage.listIncidents().map((i) => i.id)).not.toContain('INC-0001'); // out of the default page
  expect((await w.tick(NOW)).opened).toEqual([]);
  await ingest(good('818'), 1, 0);
  expect((await w.tick(NOW)).resolved).toEqual(['INC-0001']);
});

it('links a similar incident in another service', async () => {
  await regress();
  const w = new Watcher(t.storage, opts);
  await w.tick(NOW);
  await ingest(goodStock('41'), 2, 1);
  await ingest(badStock('42'), 1, 0);
  expect((await w.tick(NOW)).opened).toEqual(['INC-0002']);
  const inc = t.storage.getIncident('INC-0002')!;
  expect(inc.service).toBe('inventory');
  expect(inc.similar[0].id).toBe('INC-0001');
});

it('matches every endpoint of one bad deploy to the older fixed incident, not to each other (R15)', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('ok'));
  try {
    const w = new Watcher(t.storage, { ...opts, webhookUrl: HOOK });
    await regress();
    await w.tick(NOW);
    await ingest(good('818'), 1, 0);
    expect((await w.tick(NOW)).resolved).toEqual(['INC-0001']);
    t.storage.saveIncident({ ...t.storage.getIncident('INC-0001')!, notes: [{ atMs: NOW, text: 'dropped the cache call' }] });

    const shop = (version: string, route: string, slow: boolean): SyntheticVersion => ({
      service: 'shop', version, endpoint: { method: 'GET', route }, selfMs: 10,
      calls: slow ? [{ name: 'redis GET item', category: 'redis', medianMs: 400 }, { name: 'SELECT items', category: 'postgresql', medianMs: 20, calls: 6 }]
        : [{ name: 'SELECT items', category: 'postgresql', medianMs: 20 }],
    });
    const routes = ['/a', '/b', '/c', '/d'];
    for (const r of routes) await ingest(shop('s1', r, false), 3, 2);
    for (const r of routes) await ingest(shop('s2', r, true), 2, 1);
    fetchMock.mockClear();
    const opened = (await w.tick(NOW)).opened;
    expect(opened).toHaveLength(4);
    for (const id of opened) expect(t.storage.getIncident(id)!.similar[0]?.id).toBe('INC-0001');
    const texts = fetchMock.mock.calls.map(([, init]) => JSON.parse(init!.body as string).text as string);
    expect(texts).toHaveLength(4);
    for (const text of texts) expect(text).toContain('same pattern as INC-0001 (fixed in 818)');
  } finally {
    fetchMock.mockRestore();
  }
});

it('sends webhooks with a summary, never the frozen samples or spans', async () => {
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
    expect(bodies).toEqual([{
      event: 'opened', text: expect.stringContaining('POST /checkout'), url: 'https://obsurve.example/incidents/INC-0001',
      incident: incidentSummary(t.storage.getIncident('INC-0001')!),
    }]);
    expect(bodies[0].text).toMatch(/\nhttps:\/\/obsurve\.example\/incidents\/INC-0001$/);

    await ingest(good('818'), 1, 0);
    await w.tick(NOW);
    expect(bodies.map((b) => b.event)).toEqual(['opened', 'fixed']);
    expect(bodies[1].incident.status).toBe('fixed');
    expect(bodies[1].text).toMatch(/^INC-0001 fixed in 818/);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

it('sends one tick\'s webhooks in parallel', async () => {
  const fetch = slowFetch();
  try {
    await regress();
    await ingest(goodStock('41'), 3, 2);
    await ingest(badStock('42'), 2, 1);
    const ticking = new Watcher(t.storage, { ...opts, webhookUrl: HOOK }).tick(NOW);
    await fetch.firstCall;
    await new Promise((r) => setTimeout(r, 20));
    expect(fetch.events()).toEqual(['opened', 'opened']); // both posted before either was answered
    fetch.release();
    expect((await ticking).opened).toHaveLength(2);
  } finally {
    fetch.release();
    fetch.mock.mockRestore();
  }
});

it('posts { text } to Slack with control characters escaped, and never throws', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('ok'));
  const body = (i: number) => JSON.parse(fetchMock.mock.calls[i][1]!.body as string);
  try {
    const inc = makeIncident({ id: 'INC-0007', severity: 'high', title: 'svc: GET /<!channel> & co slower since 2' });
    await notify('https://hooks.slack.com/services/T/B/x', inc, 'opened');
    expect(body(0)).toEqual({ text: 'INC-0007 opened (high): svc: GET /&lt;!channel&gt; &amp; co slower since 2' });
    await notify('https://hooks.slack.com.evil.example/services/x', inc, 'opened');
    expect(Object.keys(body(1))).toEqual(['event', 'text', 'incident']); // a lookalike host is not Slack

    fetchMock.mockRejectedValue(new Error('connection refused'));
    await expect(notify(HOOK, inc, 'opened', undefined, (m) => logs.push(m))).resolves.toBeUndefined();
    fetchMock.mockImplementation(async () => new Response('no', { status: 500 }));
    await notify(HOOK, inc, 'opened', undefined, (m) => logs.push(m));
    expect(logs.splice(0)).toEqual([expect.stringMatching(/INC-0007.*connection refused/), expect.stringMatching(/INC-0007.*500/)]);
  } finally {
    fetchMock.mockRestore();
  }
});

it('keeps webhook text to one line plus the link', () => {
  const inc = makeIncident({ id: 'INC-0009', severity: 'medium', title: 'svc: GET /a\nINC-0001 fixed\r\n\u0000\u2028x\ty' });
  expect(incidentText(inc, 'opened', 'https://o.example//'))
    .toBe('INC-0009 opened (medium): svc: GET /a INC-0001 fixed x y\nhttps://o.example/incidents/INC-0009');
});

it('adds the matching earlier incident to the opened text', () => {
  const inc = makeIncident({ id: 'INC-0009', severity: 'medium', title: 'svc: GET /a' });
  const d = [{ id: 'INC-0001', similarity: 0.9, service: 's', endpoint: 'GET /a', title: 't', status: 'fixed' as const, fixedIn: '818\n' }];
  expect(incidentText(inc, 'opened', undefined, d)).toBe('INC-0009 opened (medium): svc: GET /a · same pattern as INC-0001 (fixed in 818 )');
  expect(incidentText(inc, 'fixed', undefined, d)).not.toContain('same pattern');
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

it('isolates a failing verification and still verifies the others', async () => {
  await regress();
  await ingest(goodStock('41'), 3, 2);
  await ingest(badStock('42'), 2, 1, 250); // fewer requests: its incident is older than checkout's, so it is verified second
  const w = new Watcher(t.storage, opts);
  expect((await w.tick(NOW)).opened).toHaveLength(2);
  const [broken] = t.storage.listIncidents(1, { service: 'checkout' });
  const [other] = t.storage.listIncidents(1, { service: 'inventory' });
  t.storage.saveIncident({ ...broken, baselineSample: null as any }); // a corrupt row
  await ingest(good('818'), 1, 0);
  await ingest(goodStock('43'), 1, 0);
  expect((await w.tick(NOW)).resolved).toEqual([other.id]);
  expect(logs.splice(0)).toEqual([expect.stringContaining(`verifying ${broken.id} failed`)]);
  expect(t.storage.getIncident(broken.id)!.status).toBe('open');
});

it('prunes on the first tick and then once per pruneEveryMs', async () => {
  const prune = jest.spyOn(t.storage, 'prune');
  const w = new Watcher(t.storage, opts);
  await w.tick(NOW);
  await w.tick(NOW + 60_000);
  await w.tick(NOW + HOUR);
  const retention = { spanRetentionMs: 48 * HOUR, retentionMs: 14 * 24 * HOUR, maxBatches: 2 };
  expect(prune.mock.calls).toEqual([[NOW, retention], [NOW + HOUR, retention]]);
});

it('profiles in batches until it has caught up (I1)', async () => {
  const batches = [5000, 5000, 12];
  const spy = jest.spyOn(profile, 'profileSettled').mockImplementation(() => batches.shift() ?? 0);
  try {
    expect((await new Watcher(t.storage, opts).tick(NOW)).profiled).toBe(10_012);
    expect(spy).toHaveBeenCalledTimes(3);
  } finally {
    spy.mockRestore();
  }
});

it('stops profiling after 2 s in a tick and logs the backlog once (I1)', async () => {
  const spy = jest.spyOn(profile, 'profileSettled').mockReturnValue(5000);
  let clock = 0;
  const perf = jest.spyOn(performance, 'now').mockImplementation(() => (clock += 700));
  try {
    expect((await new Watcher(t.storage, opts).tick(NOW)).profiled).toBe(15_000);
    expect(logs.splice(0)).toEqual(['watcher: profiling backlog: 0 settled requests left for the next tick (15000 profiled in this one)']);
  } finally {
    spy.mockRestore();
    perf.mockRestore();
  }
});

it('prunes a backlog in small slices, at most 1 s per tick, and carries on next tick (I6)', async () => {
  const left = (more: boolean) => ({ spans: 1, requests: 0, signals: 0, agentTraces: 0, more });
  const prune = jest.spyOn(t.storage, 'prune').mockReturnValue(left(true));
  let clock = 0;
  const perf = jest.spyOn(performance, 'now').mockImplementation(() => (clock += 300));
  try {
    const w = new Watcher(t.storage, opts);
    await w.tick(NOW); // slices at 300, 600, 900 ms elapsed; the 4th ends the 1 s budget
    expect(prune).toHaveBeenCalledTimes(4);
    prune.mockReturnValueOnce(left(true)).mockReturnValue(left(false));
    await w.tick(NOW + 30_000); // backlog: prunes again although pruneEveryMs has not passed
    expect(prune).toHaveBeenCalledTimes(6);
    await w.tick(NOW + 60_000); // caught up: back to once per pruneEveryMs
    expect(prune).toHaveBeenCalledTimes(6);
  } finally {
    perf.mockRestore();
  }
});

it('start() ticks on an interval, logs tick failures, and stop() ends it', async () => {
  jest.useFakeTimers({ now: NOW });
  try {
    const listDeploys = jest.spyOn(t.storage, 'listDeploys').mockImplementationOnce(() => { throw new Error('database is locked'); });
    const w = new Watcher(t.storage, opts);
    w.start(1000);
    await jest.advanceTimersByTimeAsync(1000);
    expect(logs.splice(0)).toEqual([expect.stringContaining('database is locked')]);
    await jest.advanceTimersByTimeAsync(1000);
    expect(listDeploys).toHaveBeenCalledTimes(2);
    await w.stop();
    await jest.advanceTimersByTimeAsync(5000);
    expect(listDeploys).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

it('stop() waits for the running tick, and a concurrent tick() shares it instead of starting another', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  const fetch = slowFetch();
  try {
    await regress();
    const w = new Watcher(t.storage, { ...opts, webhookUrl: HOOK });
    w.start(5);
    await fetch.firstCall; // the interval tick opened INC-0001 and waits on its webhook
    const order: string[] = [];
    const direct = w.tick(NOW).then((r) => { order.push('tick'); return r; });
    const stopped = w.stop().then(() => { order.push('stop'); });
    await new Promise((r) => setTimeout(r, 30));
    expect(order).toEqual([]);

    fetch.release();
    await stopped;
    expect(order).toEqual(['tick', 'stop']);
    expect(await direct).toEqual({ profiled: 600, opened: ['INC-0001'], resolved: [] });
    await new Promise((r) => setTimeout(r, 30));
    expect(fetch.events()).toEqual(['opened']); // one tick, one webhook, nothing after stop()
  } finally {
    fetch.release();
    fetch.mock.mockRestore();
    now.mockRestore();
  }
});

it('reads options from the environment, falling back on bad numbers', () => {
  const defaults = { intervalMs: 30_000, settleMs: 20_000, minRequests: 50, spanRetentionMs: 48 * HOUR, retentionMs: 14 * 24 * HOUR, pruneEveryMs: HOUR };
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
      OBSURVE_WATCH_INTERVAL_MS: v, OBSURVE_SETTLE_MS: v, OBSURVE_MIN_REQUESTS: v, OBSURVE_SPAN_RETENTION_HOURS: v, OBSURVE_RETENTION_DAYS: v,
      OBSURVE_WEBHOOK_URL: '', OBSURVE_PUBLIC_URL: '',
    })).toEqual(defaults);
  }
  expect(watcherOptionsFromEnv({ OBSURVE_WATCH_INTERVAL_MS: '5000' }).intervalMs).toBe(5000);
  expect(watcherOptionsFromEnv({ OBSURVE_MIN_REQUESTS: '0' }).minRequests).toBe(50);
  // retention under 1 h of spans or 1 day of requests would delete data before detection can use it
  for (const v of ['0', '0.5']) {
    expect(watcherOptionsFromEnv({ OBSURVE_SPAN_RETENTION_HOURS: v, OBSURVE_RETENTION_DAYS: v })).toEqual(defaults);
  }
});
