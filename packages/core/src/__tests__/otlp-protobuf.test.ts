import { gzipSync } from 'zlib';
import { OTLPReceiver } from '../otlp-receiver';
import { makeTempStorage, TempStorage } from './helpers/tmp-db';

// Payloads are produced by the OFFICIAL OpenTelemetry SDK + @opentelemetry/otlp-transformer
// Protobuf{Trace,Metrics,Logs}Serializer, not by an encoder derived from our own schema.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fixtures = require('../../test-support/otlp-fixtures.js');

describe('OTLP protobuf ingestion (official encoder)', () => {
  let tmp: TempStorage;
  let receiver: OTLPReceiver;
  let base: string;

  beforeEach(async () => {
    tmp = makeTempStorage();
    receiver = new OTLPReceiver(tmp.storage, 0, { quiet: true });
    await receiver.start();
    base = `http://127.0.0.1:${receiver.getPort()}`;
  });

  afterEach(async () => {
    await receiver.stop();
    tmp.cleanup();
  });

  const sendPb = (path: string, body: Buffer, extraHeaders: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-protobuf', ...extraHeaders },
      body: new Uint8Array(body),
    });

  describe('traces', () => {
    it('decodes ids, times, parent links, typed attributes, events and status', async () => {
      const fx = await fixtures.buildTraces();
      const res = await sendPb('/v1/traces', fx.body);
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).success).toBe(true);

      const trace = tmp.storage.getAgentTrace(fx.traceId)!;
      expect(trace).toBeTruthy();
      expect(trace.spans).toHaveLength(fx.spanCount);
      expect(trace.agentId).toBe('proto-agent');
      expect(trace.model).toBe('gpt-4');
      expect(trace.goal).toBe('Research OpenTelemetry');

      const root = trace.spans.find((s) => !s.parentSpanId)!;
      expect(root.name).toBe('invoke_agent research-agent');
      expect(root.type).toBe('invoke_agent');
      expect(root.spanId).toBe(fx.rootSpanId); // bytes -> hex
      expect(root.spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(root.startTime).toBe(1700000000000); // fixed64 nanos -> ms
      expect(root.endTime).toBe(1700000001000);
      expect(root.tokens).toBe(150);
      expect(root.attributes).toEqual({
        'gen_ai.system': 'openai',
        'gen_ai.request.model': 'gpt-4',
        'gen_ai.usage.input_tokens': 100, // int64 -> number
        'gen_ai.usage.output_tokens': 50,
        'agent.goal': 'Research OpenTelemetry',
        'test.flag': true,
        'test.ratio': 0.75,
        'test.tags': ['alpha', 'beta'],
      });

      const children = trace.spans.filter((s) => s.parentSpanId);
      expect(children).toHaveLength(4);
      for (const c of children) expect(c.parentSpanId).toBe(fx.rootSpanId);
      expect(children.filter((c) => c.type === 'retrieval')).toHaveLength(3);
      expect(children.filter((c) => c.type === 'execute_tool')).toHaveLength(1);

      // stored spans keep trace id (hex), events and error status
      const spans = tmp.storage.getTraceSpans([fx.traceId]);
      expect(spans).toHaveLength(fx.spanCount);
      expect(spans.every((s) => s.traceId === fx.traceId)).toBe(true);
      expect(spans.find((s) => s.spanId === fx.rootSpanId)).toMatchObject({ isEntry: true, startMs: 1700000000000, endMs: 1700000001000 });
      expect(spans.filter((s) => s.parentSpanId === fx.rootSpanId)).toHaveLength(4);
      const errored = spans.find((s) => s.isError)!;
      expect(errored.events[0]).toMatchObject({ name: 'cache.miss', attributes: { 'event.attr': 'x' } });
    });

    it('runs loop analysis on ingest: one retrieval loop, wasted tokens, no false retry loop', async () => {
      const fx = await fixtures.buildTraces();
      await sendPb('/v1/traces', fx.body);
      const trace = tmp.storage.getAgentTrace(fx.traceId)!;
      expect(trace.metrics.totalTokens).toBe(fx.totalTokens);
      expect(trace.metrics.wastedTokens).toBe(fx.wastedTokens);
      expect(trace.loops.map((l) => l.type)).toEqual(['retrieval']);
      expect(trace.loops[0].iterations).toBe(3);
    });

    it('accepts Content-Encoding: gzip', async () => {
      const fx = await fixtures.buildTraces({ traceId: 'bb'.repeat(16) });
      const res = await sendPb('/v1/traces', gzipSync(fx.body), { 'Content-Encoding': 'gzip' });
      expect(res.status).toBe(200);
      expect(tmp.storage.getAgentTrace(fx.traceId)!.spans).toHaveLength(fx.spanCount);
    });

    it('merges spans of one trace that arrive in separate requests', async () => {
      const first = await fixtures.buildTraces({ traceId: 'cc'.repeat(16) });
      const second = await fixtures.buildTraces({ traceId: 'cc'.repeat(16), spanIdOffset: 100 });
      expect((await sendPb('/v1/traces', first.body)).status).toBe(200);
      expect((await sendPb('/v1/traces', second.body)).status).toBe(200);
      const trace = tmp.storage.getAgentTrace(first.traceId)!;
      expect(trace.spans).toHaveLength(first.spanCount * 2);
      expect(trace.metrics.totalTokens).toBe(first.totalTokens * 2);
    });

    it('re-sending identical spans is idempotent', async () => {
      const fx = await fixtures.buildTraces({ traceId: 'dd'.repeat(16) });
      expect((await sendPb('/v1/traces', fx.body)).status).toBe(200);
      expect((await sendPb('/v1/traces', fx.body)).status).toBe(200);
      expect(tmp.storage.getAgentTrace(fx.traceId)!.spans).toHaveLength(fx.spanCount);
    });
  });

  describe('metrics', () => {
    it('decodes counter, histogram and gauge data points with typed attributes', async () => {
      const fx = await fixtures.buildMetrics();
      const res = await sendPb('/v1/metrics', fx.body);
      expect(res.status).toBe(200);

      const points = tmp.storage.getSignals('metric', 100).map((s) => s.data);
      expect(points.map((p) => p.name).sort()).toEqual(['http.duration', 'http.requests', 'http.requests', 'queue.depth']);

      const alice = points.find((p) => p.attributes.user_email === 'alice@example.com')!;
      expect(alice).toMatchObject({
        name: 'http.requests',
        kind: 'sum',
        unit: '1',
        value: 5,
        attributes: { 'http.method': 'GET', cached: true },
        resource: { 'service.name': 'proto-metrics' },
      });
      const hist = points.find((p) => p.name === 'http.duration')!;
      expect(hist).toMatchObject({ kind: 'histogram', value: 92.75, count: 2, attributes: { route: '/a' } });
      expect(points.find((p) => p.name === 'queue.depth')).toMatchObject({ kind: 'gauge', value: 3.5 });

      const ts = tmp.storage.getSignals('metric', 1)[0].timestamp;
      expect(ts).toBeGreaterThan(1.6e12); // real epoch ms, not 0 or ns
    });
  });

  describe('logs', () => {
    it('decodes log records with severity, body and typed attributes', async () => {
      const fx = await fixtures.buildLogs();
      const res = await sendPb('/v1/logs', fx.body);
      expect(res.status).toBe(200);

      const logs = tmp.storage.getSignals('log', 10);
      expect(logs).toHaveLength(1);
      expect(logs[0].timestamp).toBe(1700000000000);
      expect(logs[0].data).toMatchObject({
        severity: 'INFO',
        body: fx.logBody,
        attributes: { user_email: fx.email, attempt: 2, ok: true, ratio: 0.5 },
        resource: { 'service.name': 'proto-logs' },
      });
    });
  });

  it('accepts OTLP/JSON with string-encoded int64 values (per the proto3 JSON mapping)', async () => {
    const res = await fetch(`${base}/v1/traces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resourceSpans: [{
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'json-agent' } }] },
          scopeSpans: [{ spans: [{
            traceId: 'ee'.repeat(16), spanId: '0000000000000001', name: 'invoke_agent x', kind: 1,
            startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000001000000000',
            attributes: [
              { key: 'gen_ai.request.model', value: { stringValue: 'gpt-4' } },
              { key: 'gen_ai.usage.input_tokens', value: { intValue: '100' } },
              { key: 'gen_ai.usage.output_tokens', value: { intValue: '20' } },
            ],
          }] }],
        }],
      }),
    });
    expect(res.status).toBe(200);
    expect(tmp.storage.getAgentTrace('ee'.repeat(16))!.metrics.totalTokens).toBe(120);
  });
});
