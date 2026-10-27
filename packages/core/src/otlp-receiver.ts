import express, { Request, Response } from 'express';
import { Storage } from './storage';
import { Signal, AgentTrace, AgentSpan, ProductionSnapshot } from './types';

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

  constructor(storage: Storage, port: number = 4318) {
    this.storage = storage;
    this.port = port;
    this.app = express();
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
        // Check if body is empty
        if (!req.body || (typeof req.body === 'object' && Object.keys(req.body).length === 0)) {
          return res.status(400).json({ error: 'Empty or malformed request body' });
        }

        const contentType = req.get('content-type') || '';
        let otlpTrace: OTLPTrace;

        if (contentType.includes('application/x-protobuf')) {
          // Handle protobuf encoding
          return res.status(415).json({ error: 'Protobuf not yet implemented' });
        } else {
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
        if (!req.body || (typeof req.body === 'object' && Object.keys(req.body).length === 0)) {
          return res.status(400).json({ error: 'Empty or malformed request body' });
        }

        const contentType = req.get('content-type') || '';
        let otlpMetric: OTLPMetric;

        if (contentType.includes('application/x-protobuf')) {
          return res.status(415).json({ error: 'Protobuf not yet implemented' });
        } else {
          otlpMetric = req.body as OTLPMetric;
          if (!otlpMetric.resourceMetrics) {
            return res.status(400).json({ error: 'Invalid OTLP metric format' });
          }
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
        if (!req.body || (typeof req.body === 'object' && Object.keys(req.body).length === 0)) {
          return res.status(400).json({ error: 'Empty or malformed request body' });
        }

        const contentType = req.get('content-type') || '';
        let otlpLog: OTLPLog;

        if (contentType.includes('application/x-protobuf')) {
          return res.status(415).json({ error: 'Protobuf not yet implemented' });
        } else {
          otlpLog = req.body as OTLPLog;
          if (!otlpLog.resourceLogs) {
            return res.status(400).json({ error: 'Invalid OTLP log format' });
          }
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
        // Persist signals
        // this.storage.saveSignal(signal);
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
    if (lowerName.includes('retriev') || lowerName.includes('search')) return 'retrieval';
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

          // In real implementation, would persist signals
          // this.storage.saveSignal(signal);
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

          // In real implementation, would persist signals
          // this.storage.saveSignal(signal);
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

  start(): Promise<void> {
    return new Promise((resolve) => {
      this.app.listen(this.port, () => {
        console.log(`🔌 OTLP Receiver listening on port ${this.port}`);
        console.log(`   Traces: http://localhost:${this.port}/v1/traces`);
        console.log(`   Metrics: http://localhost:${this.port}/v1/metrics`);
        console.log(`   Logs: http://localhost:${this.port}/v1/logs\n`);
        resolve();
      });
    });
  }

  stop(): void {
    // In real implementation, would close the server
  }
}
