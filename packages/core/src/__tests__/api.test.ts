import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { makeTempStorage, TempStorage } from './helpers/tmp-db';
import { OTLPReceiver } from '../otlp-receiver';
import { syntheticTraces, SyntheticVersion } from '../synthetic';
import { Watcher } from '../watcher';
import { createApiApp, deployVerdict } from '../api';
import { DeployCheckRow } from '../types';

const NOW = Date.now(), HOUR = 3_600_000;
const v = (version: string, calls: SyntheticVersion['calls']): SyntheticVersion => ({
  service: 'checkout', version, endpoint: { method: 'POST', route: '/checkout' }, selfMs: 15, calls,
});
const good = v('816', [{ name: 'SELECT carts', category: 'postgresql', medianMs: 40 }]);
const bad = v('817', [
  { name: 'redis GET cart', category: 'redis', medianMs: 600 },
  { name: 'SELECT carts', category: 'postgresql', medianMs: 40, calls: 6 },
]);

let t: TempStorage;
let server: Server;
let base: string;
let traceId: string;
const dirs: string[] = [];

async function start(opts: { token?: string; webDir?: string; minRequests?: number } = {}) {
  server = createApiApp(t.storage, opts).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  t = makeTempStorage();
  const rx = new OTLPReceiver(t.storage, 0, { quiet: true });
  await rx.ingestTraces(syntheticTraces(good, { startMs: NOW - 3 * HOUR, endMs: NOW - 2 * HOUR, requests: 300, seed: 1 }));
  await rx.ingestTraces(syntheticTraces(bad, { startMs: NOW - 2 * HOUR, endMs: NOW - HOUR, requests: 300, seed: 2 }));
  await new Watcher(t.storage, {
    settleMs: 0, minRequests: 50, spanRetentionMs: 48 * HOUR, retentionMs: 14 * 24 * HOUR, pruneEveryMs: HOUR, log: () => {},
  }).tick(NOW);
  traceId = t.storage.getIncident('INC-0001')!.exampleSpans.candidate[0].traceId;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  t.cleanup();
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

const get = (p: string, headers: Record<string, string> = {}) => fetch(base + p, { headers }) as Promise<Omit<Response, 'json'> & { json(): Promise<any> }>;

it('requires the token except on /api/health', async () => {
  await start({ token: 't' });
  const denied = await get('/api/status');
  expect(denied.status).toBe(401);
  expect(denied.headers.get('www-authenticate')).toBe('Basic realm="obsurve"');
  expect((await get('/api/status', { authorization: 'Bearer t' })).status).toBe(200);
  expect((await get('/api/status', { authorization: `Basic ${Buffer.from('x:t').toString('base64')}` })).status).toBe(200);
  expect((await get('/api/status', { authorization: 'Bearer nope' })).status).toBe(401);
  expect((await get('/api/health')).status).toBe(200);
  expect(denied.headers.get('access-control-allow-origin')).toBeNull();
});

it('accepts lowercase schemes and rejects bad Basic credentials', async () => {
  await start({ token: 't' });
  const basic = (c: string) => ({ authorization: `Basic ${Buffer.from(c).toString('base64')}` });
  expect((await get('/api/status', { authorization: 'bearer t' })).status).toBe(200);
  expect((await get('/api/status', { authorization: `basic ${Buffer.from('x:t').toString('base64')}` })).status).toBe(200);
  expect((await get('/api/status', basic('x:wrong'))).status).toBe(401);
  expect((await get('/api/status', basic('t'))).status).toBe(401);
  expect((await get('/api/status', { authorization: 'Basic !!!' })).status).toBe(401);
});

it('protects the UI with the token too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obsurve-web-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'index.html'), '<html>app</html>');
  await start({ token: 't', webDir: dir });
  const denied = await get('/');
  expect(denied.status).toBe(401);
  expect(denied.headers.get('www-authenticate')).toBe('Basic realm="obsurve"');
  expect((await get('/incidents/INC-0001')).status).toBe(401);
  expect((await get('/', { authorization: `Basic ${Buffer.from('x:t').toString('base64')}` })).status).toBe(200);
  expect((await get('/api/health')).status).toBe(200);
});

it('reports status with the regressed deploy and the open incident first', async () => {
  await start();
  const s = await (await get('/api/status')).json();
  const svc = s.services.find((x: any) => x.service === 'checkout');
  expect(svc.latestDeploy).toMatchObject({ version: '817', verdict: 'regressed' });
  expect(s.incidents[0]).toMatchObject({ id: 'INC-0001', status: 'open' });
  expect(s.incidents[0]).not.toHaveProperty('analysis');
  const d = await (await get('/api/deploys?service=checkout')).json();
  expect(d[0]).toMatchObject({ version: '817', verdict: 'regressed' });
  expect(d[0].checks[0].endpoint).toBe('POST /checkout');
  expect((await (await get('/api/incidents')).json())[0].id).toBe('INC-0001');
});

it('reports the version currently serving after a rollback, not the newest deploy', async () => {
  await new OTLPReceiver(t.storage, 0, { quiet: true })
    .ingestTraces(syntheticTraces(good, { startMs: NOW - HOUR, endMs: NOW, requests: 300, seed: 3 }));
  await new Watcher(t.storage, {
    settleMs: 0, minRequests: 50, spanRetentionMs: 48 * HOUR, retentionMs: 14 * 24 * HOUR, pruneEveryMs: HOUR, log: () => {},
  }).tick(NOW + 1);
  await start();
  const s = await (await get('/api/status')).json();
  expect(s.services.find((x: any) => x.service === 'checkout').latestDeploy).toMatchObject({ version: '816', verdict: 'watching' });
});

it('computes /api/status at most once per 10 s however often it is polled', async () => {
  await start();
  const active = jest.spyOn(t.storage, 'activeServices');
  const now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  try {
    const first = await (await get('/api/status')).json();
    expect(await (await get('/api/status')).json()).toEqual(first);
    expect(active).toHaveBeenCalledTimes(1);
    now.mockReturnValue(NOW + 10_000);
    await get('/api/status');
    expect(active).toHaveBeenCalledTimes(2);
  } finally {
    now.mockRestore();
  }
});

it('limits /api/deploys (default 50, at most 500) and reads checks only for the deploys it returns', async () => {
  for (let i = 0; i < 60; i++) t.storage.recordSeen([{ service: 'svc', environment: 'default', version: `v${i}`, resource: {}, seenMs: NOW + i }]);
  await start();
  const checks = jest.spyOn(t.storage, 'listDeployChecks');
  const all = await (await get('/api/deploys')).json();
  expect(all).toHaveLength(50);
  expect(all[0].version).toBe('v59');
  expect(checks).toHaveBeenCalledTimes(50);
  expect(await (await get('/api/deploys?limit=5')).json()).toHaveLength(5);
  expect(await (await get('/api/deploys?limit=9999')).json()).toHaveLength(62);
  expect(await (await get('/api/deploys?limit=abc')).json()).toHaveLength(50);
});

it('compares with the configured minimum requests, like the watcher', async () => {
  await start({ minRequests: 400 });
  const r = await get('/api/compare?service=checkout&endpoint=POST%20/checkout');
  expect(r.status).toBe(400);
  expect((await r.json()).error).toBe('Not enough requests: 300 on 817 (need 400)');
});

it('serves incidents and notes', async () => {
  await start();
  const detail = await (await get('/api/incidents/INC-0001')).json();
  expect(detail.id).toBe('INC-0001');
  expect(detail.similarDetails).toEqual([]);
  expect((await get('/api/incidents/INC-9999')).status).toBe(404);
  const post = (body: unknown) => fetch(`${base}/api/incidents/INC-0001/note`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  expect((await post({ text: '  ' })).status).toBe(400);
  expect((await post({ text: 'x'.repeat(2001) })).status).toBe(400);
  const ok: any = await post({ text: ' Reverted the cache flag ' });
  expect(ok.status).toBe(200);
  expect((await ok.json()).notes[0].text).toBe('Reverted the cache flag');
  expect(t.storage.getIncident('INC-0001')!.notes).toHaveLength(1);
  const bad = await fetch(`${base}/api/incidents/INC-0001/note`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
  expect(bad.status).toBe(400);
  expect(await bad.text()).not.toMatch(/at .*\.js/);
});

it('hides internal compare errors behind a 500 and logs them', async () => {
  await start();
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const orig = t.storage.listDeploys;
  t.storage.listDeploys = () => { throw new Error('SQLITE_CORRUPT secret'); };
  try {
    const r = await get('/api/compare?service=checkout');
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: 'Internal error' });
    expect(spy).toHaveBeenCalled();
  } finally {
    t.storage.listDeploys = orig;
    spy.mockRestore();
  }
});

it('compares and serves spans', async () => {
  await start();
  const nope = await get('/api/compare?service=nope');
  expect(nope.status).toBe(400);
  expect(await nope.json()).toEqual({ error: 'No deploys seen for service "nope"' });
  expect((await get('/api/compare?service=checkout&since=abc')).status).toBe(400);
  const a = await (await get('/api/compare?service=checkout&endpoint=POST%20/checkout')).json();
  expect(a.candidate.version).toBe('817');
  const spans = await (await get(`/api/traces/${traceId}/spans`)).json();
  expect(spans.length).toBeGreaterThan(0);
  expect(spans.every((s: any) => s.traceId === traceId)).toBe(true);
  expect((await get('/api/traces/missing/spans')).status).toBe(404);
});

it('hosts the UI with SPA fallback but never for /api', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obsurve-web-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'index.html'), '<html>app</html>');
  await start({ webDir: dir });
  const page = await get('/incidents/INC-0001');
  expect(page.status).toBe(200);
  expect(await page.text()).toBe('<html>app</html>');
  const miss = await get('/api/unknown');
  expect(miss.status).toBe(404);
  expect(await miss.json()).toEqual({ error: 'Not found' });
});

it('does not serve a UI without index.html', async () => {
  await start({ webDir: os.tmpdir() + '/does-not-exist' });
  expect((await get('/')).status).toBe(404);
});

it('deployVerdict', () => {
  const c = (status: DeployCheckRow['status']) => ({ status } as DeployCheckRow);
  expect(deployVerdict([])).toBe('watching');
  expect(deployVerdict([c('healthy')])).toBe('healthy');
  // R16: low-traffic endpoints never hold back a verdict for the endpoints that could be judged
  expect(deployVerdict([c('healthy'), c('insufficient_data')])).toBe('healthy');
  expect(deployVerdict([c('insufficient_data'), c('insufficient_data')])).toBe('watching');
  expect(deployVerdict([c('insufficient_data'), c('regressed')])).toBe('regressed');
  expect(deployVerdict([c('healthy'), c('regressed')])).toBe('regressed');
});
