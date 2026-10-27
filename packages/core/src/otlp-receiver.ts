import express, { Request, Response } from 'express';
import { Storage } from './storage';
import { Signal, AgentTrace, AgentSpan, ProductionSnapshot } from './types';
import * as protobuf from 'protobufjs';

export interface OTLPTrace {
  resourceSpans: Array<{
    resource: {
      attributes: Array<{ key: string; value: { stringValue?: string; intValue?: number } }>;
    };
    scopeSpans: Array<{
      spans: Array<{
        traceId: string;
        spanId: string;
        parentSpanId?: string;
        name: string;
        kind: number;
        startTimeUnixNano: string;
        endTimeUnixNano: string;
        attributes: Array<{ key: string; value: { stringValue?: string; intValue?: number; doubleValue?: number } }>;
      }>;
    }>;
  }>;
}

export interface OTLPMetric {
  resourceMetrics: Array<{
    resource: {
      attributes: Array<{ key: string; value: { stringValue?: string } }>;
    };
    scopeMetrics: Array<{
      metrics: Array<{
        name: string;
        unit?: string;
        gauge?: { dataPoints: Array<{ timeUnixNano: string; asDouble?: number; asInt?: number; attributes: any[] }> };
        sum?: { dataPoints: Array<{ timeUnixNano: string; asDouble?: number; asInt?: number; attributes: any[] }> };
        histogram?: { dataPoints: Array<{ timeUnixNano: string; count: string; sum?: number; attributes: any[] }> };
      }>;
    }>;
  }>;
}

export interface OTLPLog {
  resourceLogs: Array<{
    resource: {
      attributes: Array<{ key: string; value: { stringValue?: string } }>;
    };
    scopeLogs: Array<{
      logRecords: Array<{
        timeUnixNano: string;
        severityNumber: number;
        severityText?: string;
        body: { stringValue: string };
        attributes: Array<{ key: string; value: { stringValue?: string } }>;
      }>;
    }>;
  }>;
}

export class OTLPReceiver {
  private app: express.Application;
  private storage: Storage;
  private port: number;
  private server?: any;

  constructor(storage: Storage, port: number = 4318) {
    this.storage = storage;
    this.port = port;
    this.app = express();
    
    // Add raw body parser for protobuf
    this.app.use(express.raw({ type: 'application/x-protobuf', limit: '50mb' }));
    this.app.use(express.json({ limit: '50mb' }));
    
    this.setupRoutes();
  }

  private setupRoutes() {
    // Health check
    this.app.get('/health', (req: Request, res: Response) => {
      res.json({ status: 'ok', service: 'obsurve-otlp-receiver' });
    });

    // OTLP traces endpoint
    this.app.post('/v1/traces', async (req: Request, res: Response) => {
      try {
        const contentType = req.get('content-type') || '';
        let otlpTrace: OTLPTrace;

        // Handle protobuf
        if (contentType.includes('application/x-protobuf')) {
          if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
            return res.status(400).json({ error: 'Empty or invalid protobuf body' });
          }

          try {
            otlpTrace = await this.decodeProtobufTraces(req.body);
          } catch (error) {
            console.error('Error decoding protobuf traces:', error);
            return res.status(400).json({ error: 'Failed to decode protobuf data' });
          }
        } else {
          // Check if body is empty
          if (!req.body || (typeof req.body === 'object' && Object.keys(req.body).length === 0)) {
            return res.status(400).json({ error: 'Empty or malformed request body' });
          }

          // Handle JSON
          otlpTrace = req.body as OTLPTrace;
          if (!otlpTrace.resourceSpans) {
            return res.status(400).json({ error: 'Invalid OTLP trace format' });
          }
        }

        await this.processTraces(otlpTrace);
        res.status(200).json({ success: true });
      } catch (error) {
        console.error('Error processing traces:', error);
        res.status(500).json({ error: 'Internal server error' });
      }
    });

    // OTLP metrics endpoint
    this.app.post('/v1/metrics', async (req: Request, res: Response) => {
      try {
        const contentType = req.get('content-type') || '';

        if (contentType.includes('application/x-protobuf')) {
          const buffer = req.body;
          if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
            return res.status(400).json({ error: 'Empty or invalid protobuf body' });
          }
          
          try {
            const otlpMetric = await this.decodeProtobufMetrics(buffer);
            await this.processMetrics(otlpMetric);
            return res.status(200).json({ success: true });
          } catch (error) {
            console.error('Error decoding protobuf metrics:', error);
            return res.status(400).json({ error: 'Invalid protobuf format' });
          }
        }

        if (!req.body || (typeof req.body === 'object' && Object.keys(req.body).length === 0)) {
          return res.status(400).json({ error: 'Empty or malformed request body' });
        }

        let otlpMetric: OTLPMetric;

        otlpMetric = req.body as OTLPMetric;
        if (!otlpMetric.resourceMetrics) {
          return res.status(400).json({ error: 'Invalid OTLP metric format' });
        }

        await this.processMetrics(otlpMetric);
        res.status(200).json({ success: true });
      } catch (error) {
        console.error('Error processing metrics:', error);
        res.status(500).json({ error: 'Internal server error' });
      }
    });

    // OTLP logs endpoint
    this.app.post('/v1/logs', async (req: Request, res: Response) => {
      try {
        const contentType = req.get('content-type') || '';

        if (contentType.includes('application/x-protobuf')) {
          const buffer = req.body;
          if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
            return res.status(400).json({ error: 'Empty or invalid protobuf body' });
          }
          
          try {
            const otlpLog = await this.decodeProtobufLogs(buffer);
            await this.processLogs(otlpLog);
            return res.status(200).json({ success: true });
          } catch (error) {
            console.error('Error decoding protobuf logs:', error);
            return res.status(400).json({ error: 'Invalid protobuf format' });
          }
        }

        if (!req.body || (typeof req.body === 'object' && Object.keys(req.body).length === 0)) {
          return res.status(400).json({ error: 'Empty or malformed request body' });
        }

        let otlpLog: OTLPLog;

        otlpLog = req.body as OTLPLog;
        if (!otlpLog.resourceLogs) {
          return res.status(400).json({ error: 'Invalid OTLP log format' });
        }

        await this.processLogs(otlpLog);
        res.status(200).json({ success: true });
      } catch (error) {
        console.error('Error processing logs:', error);
        res.status(500).json({ error: 'Internal server error' });
      }
    });
  }

  private async processTraces(otlpTrace: OTLPTrace) {
    const allSpans: Map<string, any[]> = new Map();

    // First pass: collect all spans by trace
    for (const resourceSpan of otlpTrace.resourceSpans) {
      const resourceAttrs = this.parseAttributes(resourceSpan.resource.attributes);

      for (const scopeSpan of resourceSpan.scopeSpans) {
        for (const span of scopeSpan.spans) {
          if (!allSpans.has(span.traceId)) {
            allSpans.set(span.traceId, []);
          }
          allSpans.get(span.traceId)!.push({ span, resourceAttrs });
        }
      }
    }

    // Second pass: process each trace
    for (const [traceId, spans] of allSpans.entries()) {
      const rootSpan = spans.find(s => !s.span.parentSpanId);
      
      if (rootSpan) {
        const spanAttrs = this.parseAttributes(rootSpan.span.attributes);
        const isGenAI = spanAttrs['gen_ai.system'] || spanAttrs['gen_ai.request.model'];

        if (isGenAI) {
          await this.processGenAITrace(traceId, spans, rootSpan.resourceAttrs);
        }
      }

      // Store signals for all spans
      for (const { span, resourceAttrs } of spans) {
        const spanAttrs = this.parseAttributes(span.attributes);
        const signal: Signal = {
          id: `signal-${span.spanId}`,
          timestamp: Number(span.startTimeUnixNano) / 1000000,
          type: 'trace',
          source: 'otlp',
          data: {
            traceId: span.traceId,
            spanId: span.spanId,
            parentSpanId: span.parentSpanId,
            name: span.name,
            kind: span.kind,
            attributes: spanAttrs,
            resource: resourceAttrs,
          },
        };
        this.storage.saveSignal(signal);
      }
    }
  }

  private async processGenAITrace(traceId: string, spans: any[], resourceAttrs: any) {
    const agentSpans: AgentSpan[] = [];
    let totalTokens = 0;

    for (const { span } of spans) {
      const spanAttrs = this.parseAttributes(span.attributes);
      const inputTokens = parseInt(spanAttrs['gen_ai.usage.input_tokens'] || '0');
      const outputTokens = parseInt(spanAttrs['gen_ai.usage.output_tokens'] || '0');
      const tokens = inputTokens + outputTokens;

      const agentSpan: AgentSpan = {
        spanId: span.spanId,
        name: span.name,
        type: this.inferSpanType(span.name, spanAttrs),
        startTime: Number(span.startTimeUnixNano) / 1000000,
        endTime: Number(span.endTimeUnixNano) / 1000000,
        attributes: spanAttrs,
        tokens,
      };

      agentSpans.push(agentSpan);
      totalTokens += tokens;
    }

    const rootSpan = spans.find(s => !s.span.parentSpanId)!.span;
    const rootAttrs = this.parseAttributes(rootSpan.attributes);
    const model = rootAttrs['gen_ai.request.model'] || rootAttrs['gen_ai.response.model'] || 'unknown';

    const agentTrace: AgentTrace = {
      traceId,
      agentId: resourceAttrs['service.name'] || 'unknown',
      goal: rootAttrs['agent.goal'] || rootSpan.name,
      plan: [],
      model,
      spans: agentSpans,
      metrics: {
        totalTokens,
        totalCost: this.calculateCost(model, totalTokens),
        wastedTokens: 0,
        wastedCost: 0,
        duration: Number(rootSpan.endTimeUnixNano) / 1000000 - Number(rootSpan.startTimeUnixNano) / 1000000,
      },
      loops: [],
    };

    this.storage.saveAgentTrace(agentTrace);
  }

  private inferSpanType(name: string, attrs: any): AgentSpan['type'] {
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

  private async processMetrics(otlpMetric: OTLPMetric) {
    for (const resourceMetric of otlpMetric.resourceMetrics) {
      const resourceAttrs = this.parseAttributes(resourceMetric.resource.attributes);

      for (const scopeMetric of resourceMetric.scopeMetrics) {
        for (const metric of scopeMetric.metrics) {
          const signal: Signal = {
            id: `signal-metric-${Date.now()}-${Math.random()}`,
            timestamp: Date.now(),
            type: 'metric',
            source: 'otlp',
            data: {
              name: metric.name,
              unit: metric.unit,
              gauge: metric.gauge,
              sum: metric.sum,
              histogram: metric.histogram,
              resource: resourceAttrs,
            },
          };

          this.storage.saveSignal(signal);
        }
      }
    }
  }

  private async processLogs(otlpLog: OTLPLog) {
    for (const resourceLog of otlpLog.resourceLogs) {
      const resourceAttrs = this.parseAttributes(resourceLog.resource.attributes);

      for (const scopeLog of resourceLog.scopeLogs) {
        for (const logRecord of scopeLog.logRecords) {
          const logAttrs = this.parseAttributes(logRecord.attributes);

          const signal: Signal = {
            id: `signal-log-${Date.now()}-${Math.random()}`,
            timestamp: Number(logRecord.timeUnixNano) / 1000000,
            type: 'log',
            source: 'otlp',
            data: {
              severity: logRecord.severityText || logRecord.severityNumber,
              body: logRecord.body.stringValue,
              attributes: logAttrs,
              resource: resourceAttrs,
            },
          };

          this.storage.saveSignal(signal);
        }
      }
    }
  }

  private parseAttributes(attributes: any[]): Record<string, any> {
    const result: Record<string, any> = {};
    for (const attr of attributes || []) {
      const value = attr.value?.stringValue ?? attr.value?.intValue ?? attr.value?.doubleValue;
      result[attr.key] = value;
    }
    return result;
  }

  private async decodeProtobufTraces(buffer: Buffer): Promise<OTLPTrace> {
    // Define the protobuf message structure
    const root = protobuf.Root.fromJSON({
      nested: {
        opentelemetry: {
          nested: {
            proto: {
              nested: {
                trace: {
                  nested: {
                    v1: {
                      nested: {
                        ExportTraceServiceRequest: {
                          fields: {
                            resourceSpans: {
                              rule: 'repeated',
                              type: 'ResourceSpans',
                              id: 1
                            }
                          }
                        },
                        ResourceSpans: {
                          fields: {
                            resource: { type: 'Resource', id: 1 },
                            scopeSpans: { rule: 'repeated', type: 'ScopeSpans', id: 2 }
                          }
                        },
                        ScopeSpans: {
                          fields: {
                            spans: { rule: 'repeated', type: 'Span', id: 2 }
                          }
                        },
                        Span: {
                          fields: {
                            traceId: { type: 'bytes', id: 1 },
                            spanId: { type: 'bytes', id: 2 },
                            traceState: { type: 'string', id: 3 },
                            parentSpanId: { type: 'bytes', id: 4 },
                            name: { type: 'string', id: 5 },
                            kind: { type: 'int32', id: 6 },
                            startTimeUnixNano: { type: 'fixed64', id: 7 },
                            endTimeUnixNano: { type: 'fixed64', id: 8 },
                            attributes: { rule: 'repeated', type: 'KeyValue', id: 9 }
                          }
                        },
                        Resource: {
                          fields: {
                            attributes: { rule: 'repeated', type: 'KeyValue', id: 1 }
                          }
                        },
                        KeyValue: {
                          fields: {
                            key: { type: 'string', id: 1 },
                            value: { type: 'AnyValue', id: 2 }
                          }
                        },
                        AnyValue: {
                          oneofs: {
                            value: {
                              oneof: ['stringValue', 'intValue', 'doubleValue']
                            }
                          },
                          fields: {
                            stringValue: { type: 'string', id: 1 },
                            intValue: { type: 'int64', id: 3 },
                            doubleValue: { type: 'double', id: 4 }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    });

    const TraceServiceRequest = root.lookupType('opentelemetry.proto.trace.v1.ExportTraceServiceRequest');
    const decoded = TraceServiceRequest.decode(buffer);
    const object = TraceServiceRequest.toObject(decoded, {
      longs: String,
      bytes: String,
      defaults: true,
      arrays: true,
      objects: true
    });

    // Transform to our OTLPTrace format
    return {
      resourceSpans: object.resourceSpans.map((rs: any) => ({
        resource: {
          attributes: rs.resource?.attributes || []
        },
        scopeSpans: rs.scopeSpans.map((ss: any) => ({
          spans: ss.spans.map((span: any) => ({
            traceId: this.bytesToHex(span.traceId),
            spanId: this.bytesToHex(span.spanId),
            parentSpanId: span.parentSpanId ? this.bytesToHex(span.parentSpanId) : undefined,
            name: span.name,
            kind: span.kind,
            startTimeUnixNano: span.startTimeUnixNano.toString(),
            endTimeUnixNano: span.endTimeUnixNano.toString(),
            attributes: span.attributes || []
          }))
        }))
      }))
    };
  }

  private bytesToHex(bytes: any): string {
    if (!bytes) return '';
    if (typeof bytes === 'string') {
      // Already a string, might be base64 or hex
      return Buffer.from(bytes, 'base64').toString('hex');
    }
    if (Buffer.isBuffer(bytes)) {
      return bytes.toString('hex');
    }
    if (Array.isArray(bytes) || bytes instanceof Uint8Array) {
      return Buffer.from(bytes).toString('hex');
    }
    return '';
  }

  private async decodeProtobufMetrics(buffer: Buffer): Promise<OTLPMetric> {
    const protobuf = await import('protobufjs');
    
    const root = protobuf.Root.fromJSON({
      nested: {
        opentelemetry: {
          nested: {
            proto: {
              nested: {
                metrics: {
                  nested: {
                    v1: {
                      nested: {
                        ExportMetricsServiceRequest: {
                          fields: {
                            resourceMetrics: { rule: 'repeated', type: 'ResourceMetrics', id: 1 }
                          }
                        },
                        ResourceMetrics: {
                          fields: {
                            resource: { type: 'Resource', id: 1 },
                            scopeMetrics: { rule: 'repeated', type: 'ScopeMetrics', id: 2 }
                          }
                        },
                        ScopeMetrics: {
                          fields: {
                            metrics: { rule: 'repeated', type: 'Metric', id: 2 }
                          }
                        },
                        Metric: {
                          fields: {
                            name: { type: 'string', id: 1 },
                            unit: { type: 'string', id: 4 },
                            gauge: { type: 'Gauge', id: 5 },
                            sum: { type: 'Sum', id: 7 }
                          }
                        },
                        Gauge: {
                          fields: {
                            dataPoints: { rule: 'repeated', type: 'NumberDataPoint', id: 1 }
                          }
                        },
                        Sum: {
                          fields: {
                            dataPoints: { rule: 'repeated', type: 'NumberDataPoint', id: 1 }
                          }
                        },
                        NumberDataPoint: {
                          fields: {
                            attributes: { rule: 'repeated', type: 'KeyValue', id: 7 },
                            timeUnixNano: { type: 'fixed64', id: 2 },
                            asDouble: { type: 'double', id: 4 },
                            asInt: { type: 'sfixed64', id: 6 }
                          }
                        },
                        Resource: {
                          fields: {
                            attributes: { rule: 'repeated', type: 'KeyValue', id: 1 }
                          }
                        },
                        KeyValue: {
                          fields: {
                            key: { type: 'string', id: 1 },
                            value: { type: 'AnyValue', id: 2 }
                          }
                        },
                        AnyValue: {
                          oneofs: {
                            value: {
                              oneof: ['stringValue', 'boolValue', 'intValue', 'doubleValue', 'arrayValue', 'kvlistValue', 'bytesValue']
                            }
                          },
                          fields: {
                            stringValue: { type: 'string', id: 1 },
                            boolValue: { type: 'bool', id: 2 },
                            intValue: { type: 'int64', id: 3 },
                            doubleValue: { type: 'double', id: 4 },
                            arrayValue: { type: 'ArrayValue', id: 5 },
                            kvlistValue: { type: 'KeyValueList', id: 6 },
                            bytesValue: { type: 'bytes', id: 7 }
                          }
                        },
                        ArrayValue: {
                          fields: {
                            values: { rule: 'repeated', type: 'AnyValue', id: 1 }
                          }
                        },
                        KeyValueList: {
                          fields: {
                            values: { rule: 'repeated', type: 'KeyValue', id: 1 }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    });

    const MetricsServiceRequest = root.lookupType('opentelemetry.proto.metrics.v1.ExportMetricsServiceRequest');
    const decoded = MetricsServiceRequest.decode(buffer);
    const object = MetricsServiceRequest.toObject(decoded, {
      longs: String,
      bytes: String,
      defaults: true,
      arrays: true,
      objects: true
    });

    return {
      resourceMetrics: object.resourceMetrics.map((rm: any) => ({
        resource: {
          attributes: rm.resource?.attributes || []
        },
        scopeMetrics: rm.scopeMetrics.map((sm: any) => ({
          metrics: sm.metrics.map((metric: any) => ({
            name: metric.name,
            unit: metric.unit,
            gauge: metric.gauge,
            sum: metric.sum
          }))
        }))
      }))
    };
  }

  private async decodeProtobufLogs(buffer: Buffer): Promise<OTLPLog> {
    const protobuf = await import('protobufjs');
    
    const root = protobuf.Root.fromJSON({
      nested: {
        opentelemetry: {
          nested: {
            proto: {
              nested: {
                logs: {
                  nested: {
                    v1: {
                      nested: {
                        ExportLogsServiceRequest: {
                          fields: {
                            resourceLogs: { rule: 'repeated', type: 'ResourceLogs', id: 1 }
                          }
                        },
                        ResourceLogs: {
                          fields: {
                            resource: { type: 'Resource', id: 1 },
                            scopeLogs: { rule: 'repeated', type: 'ScopeLogs', id: 2 }
                          }
                        },
                        ScopeLogs: {
                          fields: {
                            logRecords: { rule: 'repeated', type: 'LogRecord', id: 2 }
                          }
                        },
                        LogRecord: {
                          fields: {
                            timeUnixNano: { type: 'fixed64', id: 1 },
                            severityNumber: { type: 'int32', id: 2 },
                            severityText: { type: 'string', id: 3 },
                            body: { type: 'AnyValue', id: 5 },
                            attributes: { rule: 'repeated', type: 'KeyValue', id: 6 }
                          }
                        },
                        Resource: {
                          fields: {
                            attributes: { rule: 'repeated', type: 'KeyValue', id: 1 }
                          }
                        },
                        KeyValue: {
                          fields: {
                            key: { type: 'string', id: 1 },
                            value: { type: 'AnyValue', id: 2 }
                          }
                        },
                        AnyValue: {
                          oneofs: {
                            value: {
                              oneof: ['stringValue', 'boolValue', 'intValue', 'doubleValue', 'arrayValue', 'kvlistValue', 'bytesValue']
                            }
                          },
                          fields: {
                            stringValue: { type: 'string', id: 1 },
                            boolValue: { type: 'bool', id: 2 },
                            intValue: { type: 'int64', id: 3 },
                            doubleValue: { type: 'double', id: 4 },
                            arrayValue: { type: 'ArrayValue', id: 5 },
                            kvlistValue: { type: 'KeyValueList', id: 6 },
                            bytesValue: { type: 'bytes', id: 7 }
                          }
                        },
                        ArrayValue: {
                          fields: {
                            values: { rule: 'repeated', type: 'AnyValue', id: 1 }
                          }
                        },
                        KeyValueList: {
                          fields: {
                            values: { rule: 'repeated', type: 'KeyValue', id: 1 }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    });

    const LogsServiceRequest = root.lookupType('opentelemetry.proto.logs.v1.ExportLogsServiceRequest');
    const decoded = LogsServiceRequest.decode(buffer);
    const object = LogsServiceRequest.toObject(decoded, {
      longs: String,
      bytes: String,
      defaults: true,
      arrays: true,
      objects: true
    });

    return {
      resourceLogs: object.resourceLogs.map((rl: any) => ({
        resource: {
          attributes: rl.resource?.attributes || []
        },
        scopeLogs: rl.scopeLogs.map((sl: any) => ({
          logRecords: sl.logRecords.map((log: any) => ({
            timeUnixNano: log.timeUnixNano.toString(),
            severityNumber: log.severityNumber,
            severityText: log.severityText,
            body: log.body || { stringValue: '' },
            attributes: log.attributes || []
          }))
        }))
      }))
    };
  }

  start(): Promise<void> {
    return new Promise((resolve) => {
      this.server = this.app.listen(this.port, () => {
        const address = this.server.address();
        if (address && typeof address === 'object' && 'port' in address) {
          this.port = address.port;
        }
        console.log(`🔌 OTLP Receiver listening on port ${this.port}`);
        console.log(`   Traces: http://localhost:${this.port}/v1/traces`);
        console.log(`   Metrics: http://localhost:${this.port}/v1/metrics`);
        console.log(`   Logs: http://localhost:${this.port}/v1/logs\n`);
        resolve();
      });
    });
  }

  getPort(): number {
    return this.port;
  }

  async stop(): Promise<void> {
    if (this.server) {
      return new Promise((resolve, reject) => {
        this.server.close((err: any) => {
          if (err) reject(err);
          else resolve();
        });
      });
    }
  }
}
