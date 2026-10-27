import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { createApiApp } from '../api';
import { OTLPReceiver } from '../otlp-receiver';
import { parsePolicy } from '../policy';
import { makeTempStorage, TempStorage } from './helpers/tmp-db';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const fixtures = require('../../test-support/otlp-fixtures.js');

describe('API + firewall over ingested telemetry', () => {
  let tmp: TempStorage;
  let receiver: OTLPReceiver;
  let api: Server;
  let otlp: string;
  let apiBase: string;

  beforeEach(async () => {
    tmp = makeTempStorage();
    receiver = new OTLPReceiver(tmp.storage, 0, { quiet: true });
    await receiver.start();
    otlp = `http://127.0.0.1:${receiver.getPort()}`;
    api = createServer(createApiApp(tmp.storage));
    await new Promise<void>((r) => api.listen(0, r));
    apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await receiver.stop();
    await new Promise<void>((r) => {
      api.close(() => r());
      api.closeAllConnections();
    });
    tmp.cleanup();
  });

  const sendPb = (path: string, body: Buffer) =>
    fetch(`${otlp}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/x-protobuf' }, body: new Uint8Array(body) });
  const getJson = async (path: string): Promise<any> => (await fetch(`${apiBase}${path}`)).json();

  it('serves wastedTokens and loops for protobuf-ingested traces, equal to a fresh LoopDetector run', async () => {
    const fx = await fixtures.buildTraces();
    expect((await sendPb('/v1/traces', fx.body)).status).toBe(200);

    const traces = await getJson('/api/traces');
    expect(traces).toHaveLength(1);
    expect(traces[0].traceId).toBe(fx.traceId);
    expect(traces[0].spans).toHaveLength(5);
    expect(traces[0].metrics.wastedTokens).toBe(400);
    expect(traces[0].metrics.totalTokens).toBe(800);
    expect(traces[0].loops.map((l: any) => l.type)).toEqual(['retrieval']);
  });

  it('shows ingested metrics in /api/firewall/metrics and flags email PII in /api/firewall/warnings', async () => {
    const fx = await fixtures.buildMetrics();
    expect((await sendPb('/v1/metrics', fx.body)).status).toBe(200);

    const metrics = await getJson('/api/firewall/metrics');
    expect(metrics.map((m: any) => m.name).sort()).toEqual(['http.duration', 'http.requests', 'queue.depth']);
    const requests = metrics.find((m: any) => m.name === 'http.requests');
    expect(requests.attributes.find((a: any) => a.name === 'user_email')).toMatchObject({ uniqueValues: 2 });

    const warnings = await getJson('/api/firewall/warnings');
    const pii = warnings.find((w: any) => w.metric === 'http.requests' && w.attribute === 'user_email' && /PII/.test(w.issue));
    expect(pii).toBeDefined();
    expect(pii.severity).toBe('critical');
  });

  it('feeds log attributes to the firewall too', async () => {
    const fx = await fixtures.buildLogs();
    expect((await sendPb('/v1/logs', fx.body)).status).toBe(200);
    const warnings = await getJson('/api/firewall/warnings');
    expect(warnings.some((w: any) => w.metric === 'log:proto-logs' && w.attribute === 'user_email')).toBe(true);
  });

  it('applies a stored redact policy at ingest', async () => {
    tmp.storage.savePolicy(
      parsePolicy({ name: 'redact pii', condition: { type: 'pii' }, action: { type: 'redact' } }),
    );
    const fx = await fixtures.buildMetrics();
    await sendPb('/v1/metrics', fx.body);

    const stored = tmp.storage.getSignals('metric', 100).map((s) => s.data);
    const withEmail = stored.filter((p) => 'user_email' in p.attributes);
    expect(withEmail).toHaveLength(2);
    for (const p of withEmail) expect(p.attributes.user_email).toBe('[REDACTED]');
    // non-PII attributes survive
    expect(withEmail.map((p) => p.attributes['http.method']).sort()).toEqual(['GET', 'POST']);
    expect(JSON.stringify(stored)).not.toMatch(/@example\.com/);
  });

  it('applies a stored drop policy at ingest', async () => {
    tmp.storage.savePolicy(parsePolicy({ name: 'drop pii', condition: { type: 'pii' }, action: { type: 'drop' } }));
    await sendPb('/v1/metrics', (await fixtures.buildMetrics()).body);
    const names = tmp.storage.getSignals('metric', 100).map((s) => s.data.name);
    expect(names).not.toContain('http.requests');
    expect(names).toContain('http.duration');
  });
});

describe('parsePolicy', () => {
  it('accepts a valid policy and keeps a given id', () => {
    const p = parsePolicy({ id: 'p1', name: 'n', condition: { type: 'cardinality', threshold: 5 }, action: { type: 'drop' } });
    expect(p).toEqual({ id: 'p1', name: 'n', condition: { type: 'cardinality', threshold: 5 }, action: { type: 'drop' } });
  });

  it('generates an id when none is given', () => {
    expect(parsePolicy({ name: 'n', condition: { type: 'pii' }, action: { type: 'redact' } }).id).toMatch(/^policy-/);
  });

  it.each([
    [null],
    [[]],
    [{}],
    [{ name: 'n', condition: { type: 'bogus' }, action: { type: 'drop' } }],
    [{ name: 'n', condition: { type: 'pii' }, action: { type: 'explode' } }],
    [{ name: '', condition: { type: 'pii' }, action: { type: 'drop' } }],
    [{ name: 'n', condition: { type: 'pii' }, action: { type: 'sample', rate: 5 } }],
  ])('rejects invalid policy %j', (doc) => {
    expect(() => parsePolicy(doc)).toThrow();
  });
});
