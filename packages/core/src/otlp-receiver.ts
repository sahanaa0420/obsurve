import express, { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { authMiddleware } from './auth';
import { Storage } from './storage';
import { Signal, AgentTrace, AgentSpan, SpanRow } from './types';
import { text, cleanResource, entryEndpoint, isEntrySpan, resourceIdentity, spanCategory } from './span-meta';
import { CardinalityFirewall } from './firewall';
import { LoopDetector } from './loop-detector';
import { loadPricing } from './pricing';
import { decodeOtlpProtobuf, OtlpSignal } from './otlp-proto';

/** OTLP/JSON AnyValue (int64 values may arrive as numbers or decimal strings). */
export interface OTLPAnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: number | string;
  doubleValue?: number | string;
  arrayValue?: { values?: OTLPAnyValue[] };
  kvlistValue?: { values?: OTLPKeyValue[] };
  bytesValue?: string;
}

export interface OTLPKeyValue {
  key: string;
  value?: OTLPAnyValue;
}

export interface OTLPTrace {
  resourceSpans: Array<{
    resource?: { attributes?: OTLPKeyValue[] };
    scopeSpans?: Array<{
      spans?: Array<{
        traceId: string;
        spanId: string;
        parentSpanId?: string;
        name: string;
        kind?: number;
        startTimeUnixNano: string;
        endTimeUnixNano: string;
        attributes?: OTLPKeyValue[];
        events?: Array<{ timeUnixNano?: string; name: string; attributes?: OTLPKeyValue[] }>;
        status?: { code?: number; message?: string };
      }>;
    }>;
  }>;
}

interface OTLPNumberPoint {
  timeUnixNano?: string;
  asDouble?: number | string;
  asInt?: number | string;
  attributes?: OTLPKeyValue[];
}

interface OTLPDistributionPoint {
  timeUnixNano?: string;
  count?: number | string;
  sum?: number | string;
  attributes?: OTLPKeyValue[];
}

export interface OTLPMetric {
  resourceMetrics: Array<{
    resource?: { attributes?: OTLPKeyValue[] };
    scopeMetrics?: Array<{
      metrics?: Array<{
        name: string;
        unit?: string;
        description?: string;
        gauge?: { dataPoints?: OTLPNumberPoint[] };
        sum?: { dataPoints?: OTLPNumberPoint[] };
        histogram?: { dataPoints?: OTLPDistributionPoint[] };
        exponentialHistogram?: { dataPoints?: OTLPDistributionPoint[] };
        summary?: { dataPoints?: OTLPDistributionPoint[] };
      }>;
    }>;
  }>;
}

export interface OTLPLog {
  resourceLogs: Array<{
    resource?: { attributes?: OTLPKeyValue[] };
    scopeLogs?: Array<{
      logRecords?: Array<{
        timeUnixNano?: string;
        severityNumber?: number;
        severityText?: string;
        body?: OTLPAnyValue;
        attributes?: OTLPKeyValue[];
        traceId?: string;
        spanId?: string;
      }>;
    }>;
  }>;
}

export interface OTLPReceiverOptions {
  /** Suppress the startup banner (used by tests). */
  quiet?: boolean;
  /** When set, /v1/* requires `Authorization: Bearer <token>`. */
  token?: string;
  /** Interface to bind (default 127.0.0.1). */
  host?: string;
}

const METRIC_KINDS = ['gauge', 'sum', 'histogram', 'exponentialHistogram', 'summary'] as const;

function toNumber(value: number | string | undefined): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isNaN(n) && value !== 'NaN' ? undefined : n;
}

/** Finite, non-zero times only: "NaN", "-Infinity" or "1e400" count as missing, never as a time. */
function nanosToMillis(nanos: string | number | undefined): number | undefined {
  const n = toNumber(nanos);
  return n === undefined || n === 0 || !Number.isFinite(n) ? undefined : n / 1e6;
}

/** An untrusted repeated field: anything but an array (e.g. `{}` or `5`) is treated as empty. */
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

const MAX_VALUE_DEPTH = 32; // nested array/kvlist values deeper than this are dropped (no unbounded recursion)

function anyValueToJs(v: OTLPAnyValue | undefined, depth = 0): unknown {
  if (!v || depth > MAX_VALUE_DEPTH) return undefined;
  if (typeof v.stringValue === 'string') return v.stringValue;
  if (typeof v.boolValue === 'boolean') return v.boolValue;
  if (v.intValue !== undefined) return toNumber(v.intValue);
  if (v.doubleValue !== undefined) return toNumber(v.doubleValue);
  if (v.arrayValue) return list(v.arrayValue.values).map((x) => anyValueToJs(x, depth + 1));
  if (v.kvlistValue) {
    const obj: Record<string, unknown> = Object.create(null);
    for (const kv of list(v.kvlistValue.values)) if (typeof kv?.key === 'string') obj[kv.key] = anyValueToJs(kv.value, depth + 1);
    return obj;
  }
  if (typeof v.bytesValue === 'string') return v.bytesValue;
  return undefined;
}

const MAX_AGENT_SPANS = 10_000;

export class OTLPReceiver {
  private app: express.Application;
  private storage: Storage;
  private port: number;
  private quiet: boolean;
  private host: string;
  private server?: import('http').Server;
  private firewall = new CardinalityFirewall();
  private loopDetector = new LoopDetector();
  private pricing = loadPricing();

  constructor(storage: Storage, port: number = 4318, options: OTLPReceiverOptions = {}) {
    this.storage = storage;
    this.port = port;
    this.quiet = !!options.quiet;
    this.host = options.host ?? '127.0.0.1';
    this.app = express();

    // OTLP exporters send `Authorization: Bearer <token>` (scheme case-insensitive, as on the API)
    if (options.token) this.app.use('/v1', authMiddleware(options.token, false));

    // body-parser transparently inflates Content-Encoding: gzip/deflate/br-less bodies for both parsers
    this.app.use(express.raw({ type: ['application/x-protobuf', 'application/protobuf'], limit: '50mb' }));
    this.app.use(express.json({ limit: '50mb' }));

    this.setupRoutes();
  }

  private setupRoutes() {
    this.app.get('/health', (_req: Request, res: Response) => {
      res.json({ status: 'ok', service: 'obsurve-otlp-receiver' });
    });

    this.app.post('/v1/traces', (req, res) =>
      this.handleExport(req, res, 'traces', 'resourceSpans', (b) => this.processTraces(b)));
    this.app.post('/v1/metrics', (req, res) =>
      this.handleExport(req, res, 'metrics', 'resourceMetrics', (b) => this.processMetrics(b)));
    this.app.post('/v1/logs', (req, res) =>
      this.handleExport(req, res, 'logs', 'resourceLogs', (b) => this.processLogs(b)));

    this.app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
      const status = err?.status ?? err?.statusCode;
      if (typeof status === 'number' && status >= 400 && status < 500) {
        const message = err.type === 'entity.parse.failed' ? 'Malformed JSON body' : err.message;
        return res.status(status).json({ error: message });
      }
      console.error('Unhandled receiver error:', err);
      res.status(500).json({ error: 'Internal server error' });
    });
  }

  private async handleExport(
    req: Request,
    res: Response,
    signal: OtlpSignal,
    rootKey: string,
    process: (body: any) => Promise<void>,
  ) {
    try {
      const contentType = req.get('content-type') || '';
      let body: any;

      if (contentType.includes('protobuf')) {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: 'Empty or invalid protobuf body' });
        }
        try {
          body = decodeOtlpProtobuf(signal, req.body);
        } catch (error) {
          console.warn(`Rejected invalid protobuf ${signal} payload: ${(error as Error).message}`);
          return res.status(400).json({ error: 'Failed to decode protobuf data' });
        }
      } else {
        body = req.body;
        if (!body || (typeof body === 'object' && Object.keys(body).length === 0)) {
          return res.status(400).json({ error: 'Empty or malformed request body' });
        }
        if (!Array.isArray(body[rootKey])) {
          return res.status(400).json({ error: `Invalid OTLP ${signal} format` });
        }
      }

      // An empty protobuf request decodes to {} (all repeated fields absent): valid, nothing to do.
      await process(body);
      res.status(200).json({ success: true });
    } catch (error) {
      console.error(`Error processing ${signal}:`, error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /** Public entry point shared with `POST /v1/traces`. */
  async ingestTraces(body: OTLPTrace): Promise<void> {
    await this.processTraces(body);
  }

  private async processTraces(otlpTrace: OTLPTrace) {
    const byTrace = new Map<string, Array<{ span: any; resourceAttrs: Record<string, any> }>>();
    const rows: SpanRow[] = [];
    // (service, environment, version) -> earliest span start + resource
    const seen = new Map<string, { service: string; environment: string; version: string; resource: Record<string, unknown>; seenMs: number }>();
    // service \0 environment \0 version \0 key \0 variant -> count
    const flags = new Map<string, { service: string; environment: string; version: string; key: string; variant: string; count: number }>();
    const now = Date.now();

    for (const resourceSpan of list(otlpTrace.resourceSpans)) {
      if (!resourceSpan || typeof resourceSpan !== 'object') continue;
      const resourceAttrs = this.parseAttributes(resourceSpan.resource?.attributes);
      const id = resourceIdentity(resourceAttrs);
      for (const scopeSpan of list(resourceSpan.scopeSpans)) {
        if (!scopeSpan || typeof scopeSpan !== 'object') continue;
        for (const span of list(scopeSpan.spans)) {
          if (!span || typeof span.traceId !== 'string' || !span.traceId || typeof span.spanId !== 'string' || !span.spanId) continue;
          if (!byTrace.has(span.traceId)) byTrace.set(span.traceId, []);
          byTrace.get(span.traceId)!.push({ span, resourceAttrs });

          const start = nanosToMillis(span.startTimeUnixNano);
          const end = nanosToMillis(span.endTimeUnixNano);
          const startMs = start ?? now;
          const endMs = start === undefined ? now : (end ?? start);
          const kind = toNumber(span.kind) || 0;
          const parentSpanId = typeof span.parentSpanId === 'string' && span.parentSpanId ? span.parentSpanId : undefined;
          const attrs = this.parseAttributes(span.attributes);
          const name = text(span.name);
          const entry = isEntrySpan(parentSpanId, kind);
          const events = list(span.events).filter((e: any) => e && typeof e === 'object').map((e: any) => ({
            name: text(e?.name),
            timestamp: nanosToMillis(e?.timeUnixNano),
            attributes: this.parseAttributes(e?.attributes),
          }));
          rows.push({
            traceId: span.traceId, spanId: span.spanId, parentSpanId,
            service: id.service, version: id.version, environment: id.environment,
            name, kind, startMs, endMs, durationMs: Math.max(0, endMs - startMs),
            isError: span.status?.code === 2, isEntry: entry,
            endpoint: entry ? entryEndpoint(name, attrs) : undefined,
            category: spanCategory(attrs, kind),
            attributes: attrs, events,
          });

          const idKey = `${id.service}\0${id.environment}\0${id.version}`;
          const prev = seen.get(idKey);
          if (!prev) seen.set(idKey, { ...id, resource: cleanResource(resourceAttrs), seenMs: startMs });
          else if (startMs < prev.seenMs) prev.seenMs = startMs;

          for (const ev of events) {
            if (ev.name !== 'feature_flag.evaluation' && ev.name !== 'feature_flag') continue;
            const a = ev.attributes;
            const key = a['feature_flag.key'];
            if (typeof key !== 'string' || !key) continue;
            const raw = a['feature_flag.result.variant'] ?? a['feature_flag.variant'] ?? a['feature_flag.result.value'];
            if (raw === undefined || raw === null) continue;
            const variant = text(raw);
            if (!variant) continue;
            const fk = `${idKey}\0${key}\0${variant}`;
            const f = flags.get(fk);
            if (f) f.count++;
            else flags.set(fk, { ...id, key, variant, count: 1 });
          }
        }
      }
    }

    this.storage.transaction(() => {
      this.storage.insertSpans(rows);
      this.storage.recordSeen([...seen.values()]);
      this.storage.addFlagEvaluations([...flags.values()]);
      for (const [traceId, spans] of byTrace.entries()) {
        try {
          this.updateAgentTrace(traceId, spans);
        } catch (error) {
          // one malformed agent trace must not roll back the whole export
          console.warn(`Skipping agent trace ${traceId}: ${(error as Error).message}`);
        }
      }
    });
  }

  /**
   * Build/extend the AgentTrace for a trace that carries GenAI attributes. Spans of one trace may
   * arrive in several export requests, so new spans are merged into any previously stored trace.
   */
  private updateAgentTrace(traceId: string, incoming: Array<{ span: any; resourceAttrs: Record<string, any> }>) {
    const existing = this.storage.getAgentTrace(traceId);
    const isGenAI = incoming.some(({ span }) =>
      Object.keys(this.parseAttributes(span.attributes)).some((k) => k.startsWith('gen_ai.')),
    );
    if (!existing && !isGenAI) return;

    const spansById = new Map<string, AgentSpan>((existing?.spans || []).map((s) => [s.spanId, s]));
    for (const { span } of incoming) {
      const attrs = this.parseAttributes(span.attributes);
      const inputTokens = toNumber(attrs['gen_ai.usage.input_tokens'] as any) || 0;
      const outputTokens = toNumber(attrs['gen_ai.usage.output_tokens'] as any) || 0;
      const spanModel = attrs['gen_ai.response.model'] || attrs['gen_ai.request.model'];
      const start = nanosToMillis(span.startTimeUnixNano) ?? 0;
      spansById.set(span.spanId, {
        spanId: span.spanId,
        parentSpanId: typeof span.parentSpanId === 'string' && span.parentSpanId ? span.parentSpanId : undefined,
        name: text(span.name),
        type: this.inferSpanType(text(span.name), attrs),
        startTime: start,
        endTime: nanosToMillis(span.endTimeUnixNano) ?? start,
        attributes: attrs,
        tokens: inputTokens + outputTokens,
        inputTokens,
        outputTokens,
        model: text(spanModel) || undefined,
      });
    }
    // ponytail: a hostile trace could carry unbounded spans; keep the earliest 10,000 by start time (analysis is then partial).
    const agentSpans = [...spansById.values()].sort((a, b) => a.startTime - b.startTime).slice(0, MAX_AGENT_SPANS);

    const rootIncoming = incoming.find(({ span }) => !span.parentSpanId);
    const rootAttrs = rootIncoming ? this.parseAttributes(rootIncoming.span.attributes) : undefined;
    const model = (rootAttrs && (rootAttrs['gen_ai.request.model'] || rootAttrs['gen_ai.response.model'])) || existing?.model;
    const anyModel = agentSpans
      .map((s) => s.attributes['gen_ai.request.model'] || s.attributes['gen_ai.response.model'])
      .find(Boolean);

    const agentTrace: AgentTrace = {
      traceId,
      agentId: text(rootIncoming?.resourceAttrs['service.name']) || existing?.agentId || text(incoming[0].resourceAttrs['service.name']) || 'unknown',
      goal: (rootAttrs && text(rootAttrs['agent.goal']) || text(rootIncoming!.span.name)) || existing?.goal || agentSpans[0].name,
      plan: existing?.plan || [],
      model: text(model || anyModel, 'unknown') || 'unknown',
      spans: agentSpans,
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
      loops: [],
    };
    // Same analysis `loop agent:analyze` performs, so stored and re-analysed numbers agree.
    this.loopDetector.calculateMetrics(agentTrace, this.pricing);
    this.storage.saveAgentTrace(agentTrace);
  }

  private inferSpanType(name: string, attrs: Record<string, any>): AgentSpan['type'] {
    // GenAI semconv span names are "<operation> <target>", e.g. "invoke_agent research-agent",
    // "execute_tool calculator": the leading operation decides, not words in the target.
    const operation = (text(attrs['gen_ai.operation.name']) || name.trim().split(/\s+/)[0]).toLowerCase();
    switch (operation) {
      case 'invoke_agent':
      case 'create_agent':
        return 'invoke_agent';
      case 'execute_tool':
        return 'execute_tool';
      case 'invoke_workflow':
        return 'invoke_workflow';
      case 'retrieval':
      case 'retrieve':
        return 'retrieval';
    }

    const lowerName = name.toLowerCase();
    if (lowerName.includes('plan')) return 'plan';
    // Match whole words to avoid "research" matching "search"
    if (/\bretrie/.test(lowerName) || /\bsearch\b/.test(lowerName)) return 'retrieval';
    if (lowerName.includes('memory')) return 'memory';
    if (lowerName.includes('tool') || lowerName.includes('execute')) return 'execute_tool';
    if (lowerName.includes('workflow')) return 'invoke_workflow';
    return 'invoke_agent';
  }

  /** Firewall policies are read from the DB on every request so `loop firewall:policy add` takes effect live. */
  private refreshPolicies() {
    this.firewall.setPolicies(this.storage.listPolicies());
  }

  /**
   * Run one telemetry point through the cardinality firewall: track cardinality, then apply stored
   * policies. Returns the attributes to persist, or null if a policy drops the point.
   */
  private applyFirewall(name: string, attributes: Record<string, any>, timestamp: number): Record<string, any> | null {
    const stringAttrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(attributes)) {
      stringAttrs[k] = typeof v === 'string' ? v : JSON.stringify(v);
    }
    const point = { name, attributes: stringAttrs, value: 0, timestamp };
    this.firewall.observe([point]);
    const result = this.firewall.applyPolicies(point);
    if (!result) return null;

    const stored = { ...attributes };
    for (const [k, v] of Object.entries(result.attributes)) {
      if (v === '[REDACTED]' && stringAttrs[k] !== '[REDACTED]') stored[k] = '[REDACTED]';
    }
    return stored;
  }

  private async processMetrics(otlpMetric: OTLPMetric) {
    this.refreshPolicies();
    for (const resourceMetric of list(otlpMetric.resourceMetrics)) {
      if (!resourceMetric || typeof resourceMetric !== 'object') continue;
      const resourceAttrs = this.parseAttributes(resourceMetric.resource?.attributes);

      for (const scopeMetric of list(resourceMetric.scopeMetrics)) {
        if (!scopeMetric || typeof scopeMetric !== 'object') continue;
        for (const metric of list(scopeMetric.metrics)) {
          if (!metric || typeof metric !== 'object') continue;
          for (const kind of METRIC_KINDS) {
            for (const point of list(metric[kind]?.dataPoints) as Array<OTLPNumberPoint & OTLPDistributionPoint>) {
              if (!point || typeof point !== 'object') continue;
              const timestamp = nanosToMillis(point.timeUnixNano) ?? Date.now();
              const attributes = this.applyFirewall(metric.name, this.parseAttributes(point.attributes), timestamp);
              if (!attributes) continue;

              const isDistribution = kind === 'histogram' || kind === 'exponentialHistogram' || kind === 'summary';
              const value = isDistribution
                ? (toNumber(point.sum) ?? toNumber(point.count) ?? 0)
                : (toNumber(point.asDouble) ?? toNumber(point.asInt) ?? 0);

              const signal: Signal = {
                id: `signal-metric-${randomUUID()}`,
                timestamp,
                type: 'metric',
                source: 'otlp',
                data: {
                  name: metric.name,
                  unit: metric.unit,
                  kind,
                  value,
                  count: isDistribution ? toNumber(point.count) : undefined,
                  attributes,
                  resource: resourceAttrs,
                },
              };
              this.storage.saveSignal(signal);
            }
          }
        }
      }
    }
  }

  private async processLogs(otlpLog: OTLPLog) {
    this.refreshPolicies();
    for (const resourceLog of list(otlpLog.resourceLogs)) {
      if (!resourceLog || typeof resourceLog !== 'object') continue;
      const resourceAttrs = this.parseAttributes(resourceLog.resource?.attributes);

      for (const scopeLog of list(resourceLog.scopeLogs)) {
        if (!scopeLog || typeof scopeLog !== 'object') continue;
        for (const logRecord of list(scopeLog.logRecords)) {
          if (!logRecord || typeof logRecord !== 'object') continue;
          const timestamp = nanosToMillis(logRecord.timeUnixNano) ?? Date.now();
          const attributes = this.applyFirewall(
            `log:${text(resourceAttrs['service.name'], 'unknown')}`,
            this.parseAttributes(logRecord.attributes),
            timestamp,
          );
          if (!attributes) continue;

          const signal: Signal = {
            id: `signal-log-${randomUUID()}`,
            timestamp,
            type: 'log',
            source: 'otlp',
            data: {
              severity: logRecord.severityText || logRecord.severityNumber,
              body: anyValueToJs(logRecord.body),
              traceId: logRecord.traceId,
              spanId: logRecord.spanId,
              attributes,
              resource: resourceAttrs,
            },
          };
          this.storage.saveSignal(signal);
        }
      }
    }
  }

  private parseAttributes(attributes: OTLPKeyValue[] | undefined): Record<string, any> {
    const result: Record<string, any> = Object.create(null);
    for (const attr of list(attributes)) {
      if (typeof attr?.key !== 'string') continue;
      result[attr.key] = anyValueToJs(attr.value);
    }
    return result;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = this.app.listen(this.port, this.host);
      server.once('error', reject);
      server.once('listening', () => {
        server.off('error', reject);
        this.server = server;
        const address = server.address();
        if (address && typeof address === 'object') this.port = address.port;
        if (!this.quiet) {
          console.log(`🔌 OTLP Receiver listening on port ${this.port}`);
          console.log(`   Traces: http://localhost:${this.port}/v1/traces`);
          console.log(`   Metrics: http://localhost:${this.port}/v1/metrics`);
          console.log(`   Logs: http://localhost:${this.port}/v1/logs\n`);
        }
        resolve();
      });
    });
  }

  getPort(): number {
    return this.port;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
      // Don't wait on idle keep-alive connections (fetch/curl clients keep them open).
      server.closeAllConnections?.();
    });
  }
}
