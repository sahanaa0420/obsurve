import express, { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { Storage } from './storage';
import { Signal, AgentTrace, AgentSpan } from './types';
import { CardinalityFirewall } from './firewall';
import { LoopDetector } from './loop-detector';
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
}

const METRIC_KINDS = ['gauge', 'sum', 'histogram', 'exponentialHistogram', 'summary'] as const;

function toNumber(value: number | string | undefined): number | undefined {
  if (value === undefined || value === null) return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isNaN(n) && value !== 'NaN' ? undefined : n;
}

function nanosToMillis(nanos: string | number | undefined): number | undefined {
  const n = toNumber(nanos);
  return n === undefined || n === 0 ? undefined : n / 1e6;
}

function anyValueToJs(v: OTLPAnyValue | undefined): unknown {
  if (!v) return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.intValue !== undefined) return toNumber(v.intValue);
  if (v.doubleValue !== undefined) return toNumber(v.doubleValue);
  if (v.arrayValue) return (v.arrayValue.values || []).map(anyValueToJs);
  if (v.kvlistValue) {
    const obj: Record<string, unknown> = {};
    for (const kv of v.kvlistValue.values || []) obj[kv.key] = anyValueToJs(kv.value);
    return obj;
  }
  if (v.bytesValue !== undefined) return v.bytesValue;
  return undefined;
}

export class OTLPReceiver {
  private app: express.Application;
  private storage: Storage;
  private port: number;
  private quiet: boolean;
  private server?: import('http').Server;
  private firewall = new CardinalityFirewall();
  private loopDetector = new LoopDetector();

  constructor(storage: Storage, port: number = 4318, options: OTLPReceiverOptions = {}) {
    this.storage = storage;
    this.port = port;
    this.quiet = !!options.quiet;
    this.app = express();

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

  private async processTraces(otlpTrace: OTLPTrace) {
    const byTrace = new Map<string, Array<{ span: any; resourceAttrs: Record<string, any> }>>();

    for (const resourceSpan of otlpTrace.resourceSpans || []) {
      const resourceAttrs = this.parseAttributes(resourceSpan.resource?.attributes);
      for (const scopeSpan of resourceSpan.scopeSpans || []) {
        for (const span of scopeSpan.spans || []) {
          if (!byTrace.has(span.traceId)) byTrace.set(span.traceId, []);
          byTrace.get(span.traceId)!.push({ span, resourceAttrs });
        }
      }
    }

    for (const [traceId, spans] of byTrace.entries()) {
      for (const { span, resourceAttrs } of spans) {
        const signal: Signal = {
          id: `signal-${span.spanId}`,
          timestamp: nanosToMillis(span.startTimeUnixNano) ?? Date.now(),
          type: 'trace',
          source: 'otlp',
          data: {
            traceId: span.traceId,
            spanId: span.spanId,
            parentSpanId: span.parentSpanId,
            name: span.name,
            kind: span.kind,
            durationMs: this.durationMs(span),
            status: span.status,
            events: (span.events || []).map((e: any) => ({
              name: e.name,
              timestamp: nanosToMillis(e.timeUnixNano),
              attributes: this.parseAttributes(e.attributes),
            })),
            attributes: this.parseAttributes(span.attributes),
            resource: resourceAttrs,
          },
        };
        this.storage.saveSignal(signal);
      }

      this.updateAgentTrace(traceId, spans);
    }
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
      const tokens =
        (Number(attrs['gen_ai.usage.input_tokens']) || 0) + (Number(attrs['gen_ai.usage.output_tokens']) || 0);
      const start = nanosToMillis(span.startTimeUnixNano) ?? 0;
      spansById.set(span.spanId, {
        spanId: span.spanId,
        parentSpanId: span.parentSpanId || undefined,
        name: span.name,
        type: this.inferSpanType(span.name, attrs),
        startTime: start,
        endTime: nanosToMillis(span.endTimeUnixNano) ?? start,
        attributes: attrs,
        tokens,
      });
    }
    const agentSpans = [...spansById.values()].sort((a, b) => a.startTime - b.startTime);

    const rootIncoming = incoming.find(({ span }) => !span.parentSpanId);
    const rootAttrs = rootIncoming ? this.parseAttributes(rootIncoming.span.attributes) : undefined;
    const model = (rootAttrs && (rootAttrs['gen_ai.request.model'] || rootAttrs['gen_ai.response.model'])) || existing?.model;
    const anyModel = agentSpans
      .map((s) => s.attributes['gen_ai.request.model'] || s.attributes['gen_ai.response.model'])
      .find(Boolean);

    const agentTrace: AgentTrace = {
      traceId,
      agentId: rootIncoming?.resourceAttrs['service.name'] || existing?.agentId || incoming[0].resourceAttrs['service.name'] || 'unknown',
      goal: (rootAttrs && (rootAttrs['agent.goal'] || rootIncoming!.span.name)) || existing?.goal || agentSpans[0].name,
      plan: existing?.plan || [],
      model: String(model || anyModel || 'unknown'),
      spans: agentSpans,
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
      loops: [],
    };
    // Same analysis `loop agent:analyze` performs, so stored and re-analysed numbers agree.
    this.loopDetector.calculateMetrics(agentTrace);
    this.storage.saveAgentTrace(agentTrace);
  }

  private durationMs(span: { startTimeUnixNano: string; endTimeUnixNano: string }): number {
    const start = nanosToMillis(span.startTimeUnixNano);
    const end = nanosToMillis(span.endTimeUnixNano);
    return start !== undefined && end !== undefined ? Math.max(0, end - start) : 0;
  }

  private inferSpanType(name: string, attrs: Record<string, any>): AgentSpan['type'] {
    // GenAI semconv span names are "<operation> <target>", e.g. "invoke_agent research-agent",
    // "execute_tool calculator": the leading operation decides, not words in the target.
    const operation = String(attrs['gen_ai.operation.name'] || name.trim().split(/\s+/)[0]).toLowerCase();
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

  private calculateCost(model: string, tokens: number): number {
    // Simplified cost calculation (per 1K tokens)
    const costPer1K = model.includes('gpt-4') ? 0.03 : 0.002;
    return (tokens / 1000) * costPer1K;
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
    for (const resourceMetric of otlpMetric.resourceMetrics || []) {
      const resourceAttrs = this.parseAttributes(resourceMetric.resource?.attributes);

      for (const scopeMetric of resourceMetric.scopeMetrics || []) {
        for (const metric of scopeMetric.metrics || []) {
          for (const kind of METRIC_KINDS) {
            const points = (metric[kind]?.dataPoints || []) as Array<OTLPNumberPoint & OTLPDistributionPoint>;
            for (const point of points) {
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
    for (const resourceLog of otlpLog.resourceLogs || []) {
      const resourceAttrs = this.parseAttributes(resourceLog.resource?.attributes);

      for (const scopeLog of resourceLog.scopeLogs || []) {
        for (const logRecord of scopeLog.logRecords || []) {
          const timestamp = nanosToMillis(logRecord.timeUnixNano) ?? Date.now();
          const attributes = this.applyFirewall(
            `log:${resourceAttrs['service.name'] ?? 'unknown'}`,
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
    const result: Record<string, any> = {};
    for (const attr of attributes || []) {
      result[attr.key] = anyValueToJs(attr.value);
    }
    return result;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = this.app.listen(this.port);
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
