import { OTLPReceiver, OTLPTrace, OTLPMetric, OTLPLog } from '../otlp-receiver';
import { makeTempStorage, TempStorage } from './helpers/tmp-db';

describe('OTLPReceiver', () => {
  let tmp: TempStorage;
  let storage: TempStorage['storage'];
  let receiver: OTLPReceiver;

  beforeEach(() => {
    tmp = makeTempStorage();
    storage = tmp.storage;
    receiver = new OTLPReceiver(storage, 0, { quiet: true }); // port 0 = ephemeral
  });

  afterEach(async () => {
    await receiver.stop();
    tmp.cleanup();
  });

  describe('Trace Processing', () => {
    it('should process OTLP traces', async () => {
      const otlpTrace: OTLPTrace = {
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: { stringValue: 'test-service' } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: 'trace123',
                    spanId: 'span123',
                    name: 'test-span',
                    kind: 1,
                    startTimeUnixNano: '1000000000',
                    endTimeUnixNano: '2000000000',
                    attributes: [
                      { key: 'test.attr', value: { stringValue: 'value' } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };

      await (receiver as any).processTraces(otlpTrace);

      // Not a GenAI trace: no agent trace, but the span is stored as a signal with parsed attributes
      expect(storage.getAgentTrace('trace123')).toBeNull();
      const spans = storage.getTraceSpans(['trace123']);
      expect(spans).toHaveLength(1);
      expect(spans[0]).toMatchObject({
        traceId: 'trace123',
        spanId: 'span123',
        name: 'test-span',
        service: 'test-service',
        durationMs: 1000,
        attributes: { 'test.attr': 'value' },
      });
    });

    it('should process GenAI spans', async () => {
      const otlpTrace: OTLPTrace = {
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: { stringValue: 'ai-agent' } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: 'trace-ai',
                    spanId: 'span-ai',
                    name: 'agent-invocation',
                    kind: 1,
                    startTimeUnixNano: '1000000000',
                    endTimeUnixNano: '2000000000',
                    attributes: [
                      { key: 'gen_ai.request.model', value: { stringValue: 'gpt-4' } },
                      { key: 'gen_ai.usage.input_tokens', value: { intValue: 100 } },
                      { key: 'gen_ai.usage.output_tokens', value: { intValue: 50 } },
                      { key: 'agent.goal', value: { stringValue: 'test goal' } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };

      await (receiver as any).processTraces(otlpTrace);

      const trace = storage.getAgentTrace('trace-ai');
      expect(trace).toBeDefined();
      expect(trace?.model).toBe('gpt-4');
      expect(trace?.metrics.totalTokens).toBe(150);
    });
  });

  describe('Span ingestion', () => {
    const kv = (key: string, v: string) => ({ key, value: { stringValue: v } });
    const res = (service: string, version?: string) => ({
      attributes: [kv('service.name', service), kv('deployment.environment.name', 'prod'), kv('host.name', 'h1'),
        ...(version ? [kv('service.version', version)] : [])],
    });
    const nanos = (ms: number) => String(ms * 1e6);
    const T = 1_700_000_000_000;
    const traceBody = (version?: string): OTLPTrace => ({
      resourceSpans: [{
        resource: res('checkout', version),
        scopeSpans: [{ spans: [
          { traceId: 't1', spanId: 'root', parentSpanId: '', name: 'POST', kind: 2,
            startTimeUnixNano: nanos(T), endTimeUnixNano: nanos(T + 100),
            attributes: [kv('http.route', '/checkout'), kv('http.request.method', 'POST')] },
          { traceId: 't1', spanId: 'c1', parentSpanId: 'root', name: 'GET', kind: 3,
            startTimeUnixNano: nanos(T + 10), endTimeUnixNano: nanos(T + 50),
            attributes: [kv('db.system.name', 'redis')] },
        ] }],
      }],
    });

    it('stores spans with identity, entry flag, endpoint and category', async () => {
      await receiver.ingestTraces(traceBody('817'));
      const spans = storage.getTraceSpans(['t1']);
      const root = spans.find((s) => s.spanId === 'root')!;
      const child = spans.find((s) => s.spanId === 'c1')!;
      expect(root).toMatchObject({ isEntry: true, endpoint: 'POST /checkout', version: '817', environment: 'prod', service: 'checkout' });
      expect(child).toMatchObject({ isEntry: false, category: 'redis', version: '817', environment: 'prod' });
      expect(child.endpoint).toBeUndefined();
    });

    it('records a deploy with cleaned resource', async () => {
      await receiver.ingestTraces(traceBody('817'));
      const d = storage.getDeploy('checkout', 'prod', '817')!;
      expect(d.firstSeenMs).toBe(T);
      expect(d.resource).not.toHaveProperty('host.name');
      expect(d.resource).toMatchObject({ 'service.name': 'checkout' });
    });

    it('unversioned services record no deploy (Review Focus 3)', async () => {
      await receiver.ingestTraces(traceBody());
      expect(storage.getTraceSpans(['t1']).every((s) => s.version === 'unversioned')).toBe(true);
      expect(storage.listDeploys()).toEqual([]);
    });

    it('aggregates feature flag evaluations', async () => {
      const ev = { name: 'feature_flag.evaluation', attributes: [kv('feature_flag.key', 'experimental_cache'), kv('feature_flag.result.variant', 'on')] };
      const span = (id: string) => ({ traceId: 't2', spanId: id, name: 'x', kind: 1, startTimeUnixNano: nanos(T), endTimeUnixNano: nanos(T + 1), events: [ev] });
      await receiver.ingestTraces({ resourceSpans: [{ resource: res('checkout', '1'), scopeSpans: [{ spans: [span('a'), span('b')] }] }] });
      expect(storage.flagVariants('checkout', 'prod', '1')).toEqual({ experimental_cache: { on: 2 } });
    });

    it('skips malformed spans without failing the export and survives __proto__ keys', async () => {
      const body: any = traceBody('1');
      body.resourceSpans[0].scopeSpans[0].spans.push(
        { name: 'no ids', startTimeUnixNano: '1', endTimeUnixNano: '2' },
        { traceId: 't1', spanId: 'p', name: 'evil', kind: 1, startTimeUnixNano: nanos(T), endTimeUnixNano: nanos(T + 1),
          attributes: [{ key: '__proto__', value: { kvlistValue: { values: [{ key: 'polluted', value: { boolValue: true } }] } } }] },
      );
      await receiver.ingestTraces(body);
      expect(storage.getTraceSpans(['t1'])).toHaveLength(3);
      expect(({} as any).polluted).toBeUndefined();
    });

    it('tolerates null containers and null attribute entries', async () => {
      const body: any = traceBody('1');
      body.resourceSpans.unshift(null);
      body.resourceSpans[1].scopeSpans.unshift(null);
      body.resourceSpans[1].resource.attributes.push(null);
      body.resourceSpans[1].scopeSpans[1].spans[0].attributes.push(null, { value: {} });
      await receiver.start();
      const r = await fetch(`http://127.0.0.1:${receiver.getPort()}/v1/traces`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      expect(r.status).toBe(200);
      expect(storage.getTraceSpans(['t1'])).toHaveLength(2);
    });

    describe('mistyped scalars never fail the export', () => {
      const bad = { toString: 1 };
      const DEEP = '__DEEP__'; // swapped for a 20,000-deep array after serialising (JSON.stringify itself would overflow)
      const badSpan = (extra: any) => ({ traceId: 't1', spanId: 'bad', name: 'x', kind: 1, startTimeUnixNano: nanos(T), endTimeUnixNano: nanos(T + 1), ...extra });
      const flagEv = (key: unknown, variant: unknown) => ({ name: 'feature_flag', attributes: [
        { key: 'feature_flag.key', value: { stringValue: key } }, { key: 'feature_flag.variant', value: { stringValue: variant } }] });
      const cases: Array<[string, (b: any) => void]> = [
        ['object startTimeUnixNano', (b) => b.resourceSpans[0].scopeSpans[0].spans.push(badSpan({ startTimeUnixNano: bad }))],
        ['deeply nested stringValue', (b) => b.resourceSpans[0].scopeSpans[0].spans.push(badSpan({ attributes: [{ key: 'a', value: { stringValue: DEEP } }] }))],
        ['object span name', (b) => b.resourceSpans[0].scopeSpans[0].spans.push(badSpan({ name: bad }))],
        ['object event name', (b) => b.resourceSpans[0].scopeSpans[0].spans.push(badSpan({ events: [{ name: bad }] }))],
        ['object service.name', (b) => b.resourceSpans[0].resource.attributes.push({ key: 'service.name', value: { stringValue: bad } })],
        ['object feature_flag key/variant', (b) => b.resourceSpans[0].scopeSpans[0].spans.push(
          badSpan({ events: [flagEv(bad, 'on'), flagEv('k', bad)] }))],
      ];
      it.each(cases)('%s', async (_n, mutate) => {
        const body: any = traceBody('1');
        mutate(body);
        await receiver.start();
        const r = await fetch(`http://127.0.0.1:${receiver.getPort()}/v1/traces`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body).replace(`"${DEEP}"`, '['.repeat(20_000) + ']'.repeat(20_000)) });
        expect(r.status).toBe(200);
        const ids = storage.getTraceSpans(['t1']).map((s) => s.spanId);
        expect(ids).toEqual(expect.arrayContaining(['root', 'c1']));
      });
    });

    it('skips flag evaluations with no variant/value or a non-string key; records valid ones', async () => {
      const fl = (attrs: any[]) => ({ name: 'feature_flag', attributes: attrs });
      const events: any[] = [
        fl([kv('feature_flag.key', 'k')]),
        fl([{ key: 'feature_flag.key', value: { intValue: 5 } }, kv('feature_flag.variant', 'v')]),
        fl([kv('feature_flag.key', 'ok'), kv('feature_flag.variant', 'on')]),
        null,
      ];
      await receiver.ingestTraces({ resourceSpans: [{ resource: res('checkout', '1'), scopeSpans: [{ spans: [
        { traceId: 't4', spanId: 'a', name: 'x', startTimeUnixNano: nanos(T), endTimeUnixNano: nanos(T + 1), events },
      ] }] }] });
      expect(storage.flagVariants('checkout', 'prod', '1')).toEqual({ ok: { on: 1 } });
      expect(storage.getTraceSpans(['t4'])[0].events).toHaveLength(3);
    });

    it('tolerates null metrics, data points and log records', async () => {
      await receiver.start();
      const base = `http://127.0.0.1:${receiver.getPort()}`;
      const send = (path: string, body: unknown) => fetch(`${base}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const m = await send('/v1/metrics', { resourceMetrics: [{ scopeMetrics: [{ metrics: [
        null, { name: 'g', gauge: { dataPoints: [null, { timeUnixNano: '1000000000', asDouble: 1 }] } },
      ] }] }] });
      expect(m.status).toBe(200);
      expect(storage.getSignals('metric', 10)).toHaveLength(1);
      const l = await send('/v1/logs', { resourceLogs: [{ scopeLogs: [{ logRecords: [
        null, { timeUnixNano: '1000000000', body: { stringValue: 'hi' } },
      ] }] }] });
      expect(l.status).toBe(200);
      expect(storage.getSignals('log', 10)).toHaveLength(1);
    });

    it('uses now for start and end when start is missing', async () => {
      const before = Date.now();
      await receiver.ingestTraces({ resourceSpans: [{ scopeSpans: [{ spans: [
        { traceId: 't3', spanId: 's', name: 'n', startTimeUnixNano: '', endTimeUnixNano: '' } as any,
      ] }] }] });
      const s = storage.getTraceSpans(['t3'])[0];
      expect(s.startMs).toBeGreaterThanOrEqual(before);
      expect(s.endMs).toBe(s.startMs);
    });

    describe('over HTTP', () => {
      const post = (base: string, body: unknown, headers: Record<string, string> = {}) =>
        fetch(`${base}/v1/traces`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

      it('requires the bearer token when configured', async () => {
        const secured = new OTLPReceiver(storage, 0, { quiet: true, token: 's3cret' });
        await secured.start();
        const base = `http://127.0.0.1:${secured.getPort()}`;
        try {
          expect((await post(base, traceBody('1'))).status).toBe(401);
          expect(await (await post(base, traceBody('1'), { Authorization: 'Bearer wrong' })).json()).toEqual({ error: 'Unauthorized' });
          expect((await post(base, traceBody('1'), { Authorization: 'Bearer s3cret' })).status).toBe(200);
          expect((await fetch(`${base}/health`)).status).toBe(200);
        } finally {
          await secured.stop();
        }
      });

      it('accepts lowercase "bearer"', async () => {
        const secured = new OTLPReceiver(storage, 0, { quiet: true, token: 's3cret' });
        await secured.start();
        try {
          expect((await post(`http://127.0.0.1:${secured.getPort()}`, traceBody('1'), { Authorization: 'bearer s3cret' })).status).toBe(200);
        } finally {
          await secured.stop();
        }
      });

      it('stores the valid spans of an export that also carries non-finite times or a non-string parent id', async () => {
        await receiver.start();
        const body: any = traceBody('1');
        const bad = (spanId: string, start: string, end: string, extra = {}) =>
          ({ traceId: 't9', spanId, name: 'bad', kind: 1, startTimeUnixNano: start, endTimeUnixNano: end, ...extra });
        body.resourceSpans[0].scopeSpans[0].spans.push(
          bad('nan', 'NaN', 'NaN'), bad('neg', nanos(T), '-Infinity'), bad('big', '1e400', nanos(T)),
          bad('obj', nanos(T), nanos(T + 1), { parentSpanId: {} }));
        expect((await post(`http://127.0.0.1:${receiver.getPort()}`, body)).status).toBe(200);
        expect(storage.getTraceSpans(['t1'])).toHaveLength(2);
        const spans = storage.getTraceSpans(['t9']);
        expect(spans.map((s) => s.spanId).sort()).toEqual(['big', 'nan', 'neg', 'obj']);
        for (const s of spans) expect([s.startMs, s.endMs, s.durationMs].every(Number.isFinite)).toBe(true);
        expect(spans.find((s) => s.spanId === 'neg')).toMatchObject({ startMs: T, endMs: T, durationMs: 0 });
        expect(spans.find((s) => s.spanId === 'obj')!.parentSpanId).toBeUndefined();
      });

      it('skips truthy non-array containers and over-deep attribute values instead of failing the export', async () => {
        await receiver.start();
        const base = `http://127.0.0.1:${receiver.getPort()}`;
        const send = (path: string, body: unknown) => fetch(`${base}${path}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
        // 20,000 levels: built as text because JSON.stringify itself would overflow the stack
        const deep = '{"arrayValue":{"values":['.repeat(20_000) + '{"stringValue":"x"}' + ']}}'.repeat(20_000);
        const odd = (spanId: string, attributes: unknown, extra = {}) =>
          ({ traceId: 't8', spanId, name: 'x', kind: 1, startTimeUnixNano: nanos(T), endTimeUnixNano: nanos(T + 1), attributes, ...extra });
        const traces = { resourceSpans: [
          { scopeSpans: { a: 1 } }, { scopeSpans: [{ spans: 5 }] },
          { scopeSpans: [{ spans: [
            odd('a', [{ key: 'arr', value: { arrayValue: { values: 7 } } }, { key: 'kv', value: { kvlistValue: { values: {} } } }]),
            odd('b', { not: 'an array' }, { events: 'x' }),
            odd('c', [{ key: 'deep', value: 'DEEP' }]),
          ] }] },
          ...traceBody('1').resourceSpans,
        ] };
        expect((await send('/v1/traces', JSON.stringify(traces).replace('"DEEP"', deep))).status).toBe(200);
        expect(storage.getTraceSpans(['t1'])).toHaveLength(2);
        expect(storage.getTraceSpans(['t8']).map((s) => s.spanId).sort()).toEqual(['a', 'b', 'c']);
        expect((await send('/v1/metrics', { resourceMetrics: [{ scopeMetrics: 3 }, { scopeMetrics: [{ metrics: {} }] },
          { scopeMetrics: [{ metrics: [{ name: 'g', gauge: { dataPoints: 'x' } }] }] }] })).status).toBe(200);
        expect((await send('/v1/logs', { resourceLogs: [{ scopeLogs: true }, { scopeLogs: [{ logRecords: {} }] }] })).status).toBe(200);
      });

      it('POST /v1/traces stores the same rows as ingestTraces', async () => {
        await receiver.start();
        const base = `http://127.0.0.1:${receiver.getPort()}`;
        expect((await post(base, traceBody('1'))).status).toBe(200);
        const viaHttp = storage.getTraceSpans(['t1']);
        await receiver.ingestTraces(traceBody('1'));
        expect(storage.getTraceSpans(['t1'])).toEqual(viaHttp);
        expect(viaHttp).toHaveLength(2);
      });
    });
  });

  describe('Metric Processing', () => {
    it('should process OTLP metrics', async () => {
      const otlpMetric: OTLPMetric = {
        resourceMetrics: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: { stringValue: 'test-service' } },
              ],
            },
            scopeMetrics: [
              {
                metrics: [
                  {
                    name: 'http.request.duration',
                    unit: 'ms',
                    gauge: {
                      dataPoints: [
                        {
                          timeUnixNano: '1000000000',
                          asDouble: 123.45,
                          attributes: [],
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        ],
      };

      await (receiver as any).processMetrics(otlpMetric);

      const signals = storage.getSignals('metric', 10);
      expect(signals).toHaveLength(1);
      expect(signals[0].data).toMatchObject({
        name: 'http.request.duration',
        unit: 'ms',
        kind: 'gauge',
        value: 123.45,
        resource: { 'service.name': 'test-service' },
      });
    });
  });

  describe('Log Processing', () => {
    it('should process OTLP logs', async () => {
      const otlpLog: OTLPLog = {
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: { stringValue: 'test-service' } },
              ],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    timeUnixNano: '1000000000',
                    severityNumber: 9,
                    severityText: 'INFO',
                    body: { stringValue: 'Test log message' },
                    attributes: [
                      { key: 'log.level', value: { stringValue: 'info' } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };

      await (receiver as any).processLogs(otlpLog);

      const signals = storage.getSignals('log', 10);
      expect(signals).toHaveLength(1);
      expect(signals[0].data).toMatchObject({
        severity: 'INFO',
        body: 'Test log message',
        attributes: { 'log.level': 'info' },
        resource: { 'service.name': 'test-service' },
      });
    });
  });

  describe('Attribute Parsing', () => {
    it('should parse string attributes', () => {
      const attrs = [
        { key: 'key1', value: { stringValue: 'value1' } },
        { key: 'key2', value: { intValue: 42 } },
        { key: 'key3', value: { doubleValue: 3.14 } },
      ];

      const parsed = (receiver as any).parseAttributes(attrs);
      expect(parsed.key1).toBe('value1');
      expect(parsed.key2).toBe(42);
      expect(parsed.key3).toBe(3.14);
    });

    it('should parse bool, string-encoded int64, arrays and kvlists (OTLP/JSON)', () => {
      const parsed = (receiver as any).parseAttributes([
        { key: 'b', value: { boolValue: false } },
        { key: 'zero', value: { intValue: 0 } },
        { key: 'i64', value: { intValue: '9007199254740991' } },
        { key: 'arr', value: { arrayValue: { values: [{ stringValue: 'x' }, { intValue: '2' }] } } },
        { key: 'kv', value: { kvlistValue: { values: [{ key: 'a', value: { boolValue: true } }] } } },
      ]);
      expect(parsed).toEqual({ b: false, zero: 0, i64: 9007199254740991, arr: ['x', 2], kv: { a: true } });
    });
  });

  it('caps a huge agent trace at 10,000 spans (earliest kept)', async () => {
    const spans = Array.from({ length: 10050 }, (_, i) => ({
      traceId: 'trace-big', spanId: `s${i}`, name: `step ${i}`, kind: 1,
      startTimeUnixNano: String((1000 + i) * 1000000), endTimeUnixNano: String((1001 + i) * 1000000),
      attributes: [{ key: 'gen_ai.usage.input_tokens', value: { intValue: 10 } }],
    }));
    await (receiver as any).processTraces({ resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ spans }] }] });
    const trace = storage.getAgentTrace('trace-big')!;
    expect(trace.spans).toHaveLength(10000);
    expect(trace.spans[0].spanId).toBe('s0');
  });

  describe('Span Type Inference', () => {
    it('should infer plan span type', () => {
      const type = (receiver as any).inferSpanType('plan step', {});
      expect(type).toBe('plan');
    });

    it('should infer retrieval span type', () => {
      const type = (receiver as any).inferSpanType('retrieve documents', {});
      expect(type).toBe('retrieval');
    });

    it('should infer tool execution span type', () => {
      const type = (receiver as any).inferSpanType('execute tool', {});
      expect(type).toBe('execute_tool');
    });
    
    it('should type "invoke_agent research-agent" as invoke_agent, not retrieval', () => {
      const type = (receiver as any).inferSpanType('invoke_agent research-agent', {});
      expect(type).toBe('invoke_agent');
    });

    it('should use the leading GenAI operation, not words in the target name', () => {
      expect((receiver as any).inferSpanType('execute_tool search_web', {})).toBe('execute_tool');
      expect((receiver as any).inferSpanType('invoke_agent search-agent', {})).toBe('invoke_agent');
      expect((receiver as any).inferSpanType('retrieval docs', {})).toBe('retrieval');
      expect((receiver as any).inferSpanType('anything', { 'gen_ai.operation.name': 'execute_tool' })).toBe('execute_tool');
    });

    it('should not match "research" as retrieval (substring bug fix)', () => {
      const type = (receiver as any).inferSpanType('research topic', {});
      expect(type).not.toBe('retrieval');
      expect(type).toBe('invoke_agent');
    });
  });
  
  describe('Signal Persistence', () => {
    it('should persist trace signals to database', async () => {
      const otlpTrace: OTLPTrace = {
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: { stringValue: 'test-service' } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: 'trace-persist',
                    spanId: 'span-persist',
                    name: 'test-span',
                    kind: 1,
                    startTimeUnixNano: '1000000000',
                    endTimeUnixNano: '2000000000',
                    attributes: [],
                  },
                ],
              },
            ],
          },
        ],
      };

      await (receiver as any).processTraces(otlpTrace);
      
      expect(storage.getTraceSpans(['trace-persist'])).toHaveLength(1);
      expect(storage.getSignals('trace', 10)).toHaveLength(0);
    });
    
    it('should persist metric signals to database', async () => {
      const otlpMetric: OTLPMetric = {
        resourceMetrics: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: { stringValue: 'test-service' } },
              ],
            },
            scopeMetrics: [
              {
                metrics: [
                  {
                    name: 'test.metric',
                    gauge: {
                      dataPoints: [
                        {
                          timeUnixNano: '1000000000',
                          asDouble: 42.0,
                          attributes: [],
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        ],
      };

      await (receiver as any).processMetrics(otlpMetric);
      
      const signals = storage.getSignals('metric', 10);
      expect(signals.length).toBeGreaterThan(0);
      expect(signals[0].type).toBe('metric');
    });
    
    it('should keep ALL spans including children', async () => {
      const otlpTrace: OTLPTrace = {
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: { stringValue: 'ai-agent' } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: 'trace-multi',
                    spanId: 'span-root',
                    name: 'root span',
                    kind: 1,
                    startTimeUnixNano: '1000000000',
                    endTimeUnixNano: '2000000000',
                    attributes: [
                      { key: 'gen_ai.request.model', value: { stringValue: 'gpt-4' } },
                      { key: 'gen_ai.usage.input_tokens', value: { intValue: 100 } },
                      { key: 'gen_ai.usage.output_tokens', value: { intValue: 50 } },
                    ],
                  },
                  {
                    traceId: 'trace-multi',
                    spanId: 'span-child1',
                    parentSpanId: 'span-root',
                    name: 'child span 1',
                    kind: 1,
                    startTimeUnixNano: '1100000000',
                    endTimeUnixNano: '1500000000',
                    attributes: [
                      { key: 'gen_ai.usage.input_tokens', value: { intValue: 50 } },
                      { key: 'gen_ai.usage.output_tokens', value: { intValue: 25 } },
                    ],
                  },
                  {
                    traceId: 'trace-multi',
                    spanId: 'span-child2',
                    parentSpanId: 'span-root',
                    name: 'child span 2',
                    kind: 1,
                    startTimeUnixNano: '1600000000',
                    endTimeUnixNano: '1900000000',
                    attributes: [
                      { key: 'gen_ai.usage.input_tokens', value: { intValue: 30 } },
                      { key: 'gen_ai.usage.output_tokens', value: { intValue: 20 } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };

      await (receiver as any).processTraces(otlpTrace);
      
      expect(storage.getTraceSpans(['trace-multi'])).toHaveLength(3);
      const trace = storage.getAgentTrace('trace-multi');
      expect(trace).toBeDefined();
      expect(trace?.spans.length).toBe(3); // All spans including children
      expect(trace?.metrics.totalTokens).toBe(275); // 100+50+50+25+30+20
    });
  });
});
