import { OTLPReceiver } from '../otlp-receiver';
import { makeTempStorage, TempStorage } from './helpers/tmp-db';

describe('OTLPReceiver request validation', () => {
  let tmp: TempStorage;
  let receiver: OTLPReceiver;
  let base: string;

  beforeEach(async () => {
    tmp = makeTempStorage();
    receiver = new OTLPReceiver(tmp.storage, 0, { quiet: true }); // port 0 = ephemeral
    await receiver.start();
    base = `http://127.0.0.1:${receiver.getPort()}`;
  });

  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    warn.mockRestore();
    await receiver.stop();
    tmp.cleanup();
  });

  const post = (path: string, body: string | Uint8Array, contentType: string) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': contentType }, body });

  it('binds an ephemeral port, not 4318', () => {
    expect(receiver.getPort()).toBeGreaterThan(0);
    expect(receiver.getPort()).not.toBe(4318);
  });

  it('accepts an empty resourceSpans list and stores nothing', async () => {
    const res = await post('/v1/traces', JSON.stringify({ resourceSpans: [] }), 'application/json');
    expect(res.status).toBe(200);
    expect(tmp.storage.getSignals(undefined, 10)).toHaveLength(0);
    expect(tmp.storage.listAgentTraces()).toHaveLength(0);
  });

  it.each(['/v1/traces', '/v1/metrics', '/v1/logs'])('rejects an empty JSON object on %s with 400', async (path) => {
    const res = await post(path, '{}', 'application/json');
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/empty|malformed/i);
  });

  it.each([
    ['/v1/traces', { resourceMetrics: [] }],
    ['/v1/metrics', { resourceSpans: [] }],
    ['/v1/logs', { resourceSpans: [] }],
  ])('rejects the wrong envelope on %s with 400', async (path, body) => {
    const res = await post(path, JSON.stringify(body), 'application/json');
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/Invalid OTLP/);
  });

  it('rejects syntactically invalid JSON with 400 (not 500)', async () => {
    const res = await post('/v1/traces', '{not json', 'application/json');
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toBe('Malformed JSON body');
  });

  it.each(['/v1/traces', '/v1/metrics', '/v1/logs'])('rejects an empty protobuf body on %s with 400', async (path) => {
    const res = await post(path, new Uint8Array(0), 'application/x-protobuf');
    expect(res.status).toBe(400);
  });

  it.each(['/v1/traces', '/v1/metrics', '/v1/logs'])('rejects garbage protobuf on %s with 400', async (path) => {
    const res = await post(path, new Uint8Array([0xff, 0xff, 0xff, 0x01, 0x02]), 'application/x-protobuf');
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/decode/i);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Rejected invalid protobuf'));
  });

  it('reports health', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).status).toBe('ok');
  });
});
