'use strict';
// Builds OTLP protobuf request bodies with the OFFICIAL OpenTelemetry SDK + @opentelemetry/otlp-transformer
// serializers (ProtobufTraceSerializer / ProtobufMetricsSerializer / ProtobufLogsSerializer).
// Nothing here knows about obsurve's own proto schema, so it is an independent check of the decoder.
// Used by the jest tests and by scripts/e2e.sh (`node packages/core/test-support/otlp-fixtures.js <outDir>`).
const { ROOT_CONTEXT, trace, SpanStatusCode } = require('@opentelemetry/api');
const { resourceFromAttributes } = require('@opentelemetry/resources');
const { BasicTracerProvider, SimpleSpanProcessor, InMemorySpanExporter } = require('@opentelemetry/sdk-trace-base');
const {
  MeterProvider,
  PeriodicExportingMetricReader,
  InMemoryMetricExporter,
  AggregationTemporality,
} = require('@opentelemetry/sdk-metrics');
const { LoggerProvider, SimpleLogRecordProcessor, InMemoryLogRecordExporter } = require('@opentelemetry/sdk-logs');
const {
  ProtobufTraceSerializer,
  ProtobufMetricsSerializer,
  ProtobufLogsSerializer,
} = require('@opentelemetry/otlp-transformer');

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const BASE_SEC = 1700000000;

function hex(n, len) {
  return n.toString(16).padStart(len, '0');
}

function resource(serviceName) {
  return resourceFromAttributes({ 'service.name': serviceName });
}

/**
 * Agent trace: root `invoke_agent research-agent` + 3 identical retrieval spans (a retrieval loop)
 * + 1 tool span. Attributes cover string / int / bool / double / array.
 * Tokens: root 150, each retrieval 200, tool 50 => total 800; the 2nd and 3rd retrieval are wasted => 400.
 */
async function buildTraces(opts = {}) {
  const traceId = opts.traceId || TRACE_ID;
  const serviceName = opts.serviceName || 'proto-agent';
  let spanCounter = 0;
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    resource: resource(serviceName),
    spanProcessors: [new SimpleSpanProcessor(exporter)],
    idGenerator: {
      generateTraceId: () => traceId,
      generateSpanId: () => hex(++spanCounter + (opts.spanIdOffset || 0), 16),
    },
  });
  const tracer = provider.getTracer('obsurve-fixtures', '1.0.0');
  const t = (offsetMs) => [BASE_SEC + Math.floor(offsetMs / 1000), (offsetMs % 1000) * 1e6];

  const root = tracer.startSpan(
    'invoke_agent research-agent',
    {
      startTime: t(0),
      attributes: {
        'gen_ai.system': 'openai',
        'gen_ai.request.model': 'gpt-4',
        'gen_ai.usage.input_tokens': 100,
        'gen_ai.usage.output_tokens': 50,
        'agent.goal': 'Research OpenTelemetry',
        'test.flag': true,
        'test.ratio': 0.75,
        'test.tags': ['alpha', 'beta'],
      },
    },
    ROOT_CONTEXT,
  );
  const rootCtx = trace.setSpan(ROOT_CONTEXT, root);

  for (let i = 0; i < 3; i++) {
    const child = tracer.startSpan(
      'retrieval',
      {
        startTime: t(100 + i * 100),
        attributes: {
          query: 'otel protobuf',
          'gen_ai.usage.input_tokens': 120,
          'gen_ai.usage.output_tokens': 80,
        },
      },
      rootCtx,
    );
    if (i === 2) {
      child.addEvent('cache.miss', { 'event.attr': 'x' }, t(250));
      child.setStatus({ code: SpanStatusCode.ERROR, message: 'boom' });
    }
    child.end(t(150 + i * 100));
  }
  const tool = tracer.startSpan(
    'execute_tool calculator',
    {
      startTime: t(500),
      attributes: { 'gen_ai.usage.input_tokens': 30, 'gen_ai.usage.output_tokens': 20 },
    },
    rootCtx,
  );
  tool.end(t(550));
  root.end(t(1000));

  const spans = exporter.getFinishedSpans();
  const body = Buffer.from(ProtobufTraceSerializer.serializeRequest(spans));
  await provider.shutdown();
  return {
    body,
    traceId,
    serviceName,
    rootSpanId: hex(1 + (opts.spanIdOffset || 0), 16),
    spanCount: spans.length,
    totalTokens: 800,
    wastedTokens: 400,
  };
}

/** Counter (int), gauge (double) and histogram, with a PII-looking `user_email` attribute. */
async function buildMetrics() {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3600000 });
  const provider = new MeterProvider({ resource: resource('proto-metrics'), readers: [reader] });
  const meter = provider.getMeter('obsurve-fixtures');
  const counter = meter.createCounter('http.requests', { unit: '1' });
  counter.add(5, { user_email: 'alice@example.com', 'http.method': 'GET', cached: true });
  counter.add(7, { user_email: 'bob@example.com', 'http.method': 'POST', cached: false });
  const hist = meter.createHistogram('http.duration', { unit: 'ms' });
  hist.record(12.5, { route: '/a' });
  hist.record(80.25, { route: '/a' });
  const gauge = meter.createGauge('queue.depth');
  gauge.record(3.5, { queue: 'main' });
  await provider.forceFlush();
  const resourceMetrics = exporter.getMetrics();
  if (resourceMetrics.length === 0) throw new Error('no metrics collected');
  const body = Buffer.from(ProtobufMetricsSerializer.serializeRequest(resourceMetrics[0]));
  await provider.shutdown();
  return { body, names: ['http.requests', 'http.duration', 'queue.depth'], emails: ['alice@example.com', 'bob@example.com'] };
}

async function buildLogs() {
  const exporter = new InMemoryLogRecordExporter();
  const provider = new LoggerProvider({
    resource: resource('proto-logs'),
    processors: [new SimpleLogRecordProcessor({ exporter })],
  });
  const logger = provider.getLogger('obsurve-fixtures');
  logger.emit({
    severityNumber: 9,
    severityText: 'INFO',
    body: 'user login ok',
    timestamp: [BASE_SEC, 0],
    attributes: { user_email: 'carol@example.com', attempt: 2, ok: true, ratio: 0.5 },
  });
  await provider.forceFlush();
  const records = exporter.getFinishedLogRecords();
  const body = Buffer.from(ProtobufLogsSerializer.serializeRequest(records));
  await provider.shutdown();
  return { body, logBody: 'user login ok', email: 'carol@example.com' };
}

/**
 * One versioned service: `requests` traces, each a SERVER root `POST /checkout` (http.route) with a
 * `SELECT carts` child (postgresql). `slow` adds a new `redis GET cart` (~300 ms) and 5 extra `SELECT carts`.
 * Requests start at `startMs` and are spread 100 ms apart (deterministic jitter, no randomness).
 */
async function buildServiceTraces({ service = 'checkout', version, startMs, requests = 200, slow = false, spacingMs = 100 }) {
  let traceCounter = 0;
  let spanCounter = 0;
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    resource: resourceFromAttributes({ 'service.name': service, 'service.version': version, 'deployment.environment.name': 'production' }),
    spanProcessors: [new SimpleSpanProcessor(exporter)],
    idGenerator: {
      generateTraceId: () => hex(++traceCounter, 8) + hex(Math.floor(startMs), 24),
      generateSpanId: () => hex(++spanCounter, 16),
    },
  });
  const tracer = provider.getTracer('obsurve-fixtures', '1.0.0');
  const at = (ms) => [Math.floor(ms / 1000), Math.round((ms % 1000) * 1e6)];
  for (let i = 0; i < requests; i++) {
    const t0 = startMs + i * spacingMs;
    const jitter = (i * 7) % 11; // 0..10 ms
    let cursor = t0 + 5;
    const root = tracer.startSpan('POST /checkout', {
      kind: 1, startTime: at(t0), attributes: { 'http.route': '/checkout', 'http.request.method': 'POST' },
    }, ROOT_CONTEXT);
    const ctx = trace.setSpan(ROOT_CONTEXT, root);
    const call = (name, dur, attrs) => {
      const s = tracer.startSpan(name, { kind: 3, startTime: at(cursor), attributes: attrs }, ctx);
      cursor += dur;
      s.end(at(cursor));
    };
    call('SELECT carts', 40 + jitter, { 'db.system.name': 'postgresql' });
    if (slow) {
      call('redis GET cart', 300 + jitter, { 'db.system.name': 'redis' });
      for (let k = 0; k < 5; k++) call('SELECT carts', 40 + jitter, { 'db.system.name': 'postgresql' });
    }
    cursor += 5;
    root.end(at(cursor));
  }
  const spans = exporter.getFinishedSpans();
  const body = Buffer.from(ProtobufTraceSerializer.serializeRequest(spans));
  await provider.shutdown();
  return { body, spanCount: spans.length };
}

module.exports = { buildServiceTraces, buildTraces, buildMetrics, buildLogs, TRACE_ID };

if (require.main === module) {
  const fs = require('fs');
  const path = require('path');
  if (process.argv[2] === 'service') {
    // service <out.pb> <service> <version> <startMs> <requests> <slow|fast> <spacingMs>
    const [, , , out, service, version, startMs, requests, slow, spacingMs] = process.argv;
    buildServiceTraces({ service, version, startMs: Number(startMs), requests: Number(requests), slow: slow === 'slow', spacingMs: Number(spacingMs) })
      .then((r) => fs.writeFileSync(out, r.body))
      .catch((e) => { console.error(e); process.exit(1); });
    return;
  }
  const outDir = process.argv[2];
  if (!outDir) {
    console.error('usage: otlp-fixtures.js <outDir>');
    process.exit(2);
  }
  fs.mkdirSync(outDir, { recursive: true });
  (async () => {
    const tr = await buildTraces();
    fs.writeFileSync(path.join(outDir, 'traces.pb'), tr.body);
    fs.writeFileSync(path.join(outDir, 'traces.json'), JSON.stringify({ traceId: tr.traceId, spanCount: tr.spanCount, totalTokens: tr.totalTokens, wastedTokens: tr.wastedTokens }));
    fs.writeFileSync(path.join(outDir, 'metrics.pb'), (await buildMetrics()).body);
    fs.writeFileSync(path.join(outDir, 'logs.pb'), (await buildLogs()).body);
    console.log(JSON.stringify({ traceId: tr.traceId, spanCount: tr.spanCount }));
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
