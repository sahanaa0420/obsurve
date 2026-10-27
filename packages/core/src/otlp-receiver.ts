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
  private server: any;

  constructor(storage: Storage, port: number = 4318) {
    this.storage = storage;
    this.port = port;
    this.app = express();
    this.app.use(express.json({ limit: '50mb' }));
    this.app.use(express.raw({ type: 'application/x-protobuf', limit: '50mb' }));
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
        let otlpTrace: OTLPTrace;
        
        // Handle both JSON and protobuf
        if (req.is('application/x-protobuf')) {
          // For now, return error since we need protobuf libraries
          return res.status(415).json({ error: 'Protobuf support requires @opentelemetry/otlp-transformer' });
        }
        
        otlpTrace = req.body as OTLPTrace;
        
        // Validate request body
        if (!otlpTrace || !otlpTrace.resourceSpans || otlpTrace.resourceSpans.length === 0) {
          return res.status(400).json({ error: 'Invalid or empty request body' });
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
        let otlpMetric: OTLPMetric;
        
        // Handle both JSON and protobuf
        if (req.is('application/x-protobuf')) {
          return res.status(415).json({ error: 'Protobuf support requires @opentelemetry/otlp-transformer' });
        }
        
        otlpMetric = req.body as OTLPMetric;
        
        // Validate request body
        if (!otlpMetric || !otlpMetric.resourceMetrics || otlpMetric.resourceMetrics.length === 0) {
          return res.status(400).json({ error: 'Invalid or empty request body' });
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
        let otlpLog: OTLPLog;
        
        // Handle both JSON and protobuf
        if (req.is('application/x-protobuf')) {
          return res.status(415).json({ error: 'Protobuf support requires @opentelemetry/otlp-transformer' });
        }
        
        otlpLog = req.body as OTLPLog;
        
        // Validate request body
        if (!otlpLog || !otlpLog.resourceLogs || otlpLog.resourceLogs.length === 0) {
          return res.status(400).json({ error: 'Invalid or empty request body' });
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
    const spansByTrace = new Map<string, any[]>();
    
    for (const resourceSpan of otlpTrace.resourceSpans) {
      const resourceAttrs = this.parseAttributes(resourceSpan.resource.attributes);

      for (const scopeSpan of resourceSpan.scopeSpans) {
        for (const span of scopeSpan.spans) {
          const spanAttrs = this.parseAttributes(span.attributes);

          // Store as signal - persist ALL spans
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
          
          // Group spans by trace for agent trace processing
          if (!spansByTrace.has(span.traceId)) {
            spansByTrace.set(span.traceId, []);
          }
          spansByTrace.get(span.traceId)!.push({ span, spanAttrs, resourceAttrs });
        }
      }
    }
    
    // Process GenAI traces with all their spans
    for (const [traceId, spans] of spansByTrace) {
      await this.processGenAITrace(traceId, spans);
    }
  }

  private async processGenAITrace(traceId: string, spans: any[]) {
    // Check if any span is a GenAI span
    const hasGenAI = spans.some(({ spanAttrs }) => 
      spanAttrs['gen_ai.system'] || spanAttrs['gen_ai.request.model']
    );
    
    if (!hasGenAI) {
      return;
    }
    
    // Find root span (no parent)
    const rootSpanData = spans.find(({ span }) => !span.parentSpanId);
    if (!rootSpanData) {
      return;
    }
    
    const { span: rootSpan, spanAttrs: rootAttrs, resourceAttrs } = rootSpanData;
    
    // Convert all spans to AgentSpan format
    const agentSpans: AgentSpan[] = spans.map(({ span, spanAttrs }) => {
      const model = spanAttrs['gen_ai.request.model'] || spanAttrs['gen_ai.response.model'];
      const tokens = {
        input: parseInt(spanAttrs['gen_ai.usage.input_tokens'] || '0'),
        output: parseInt(spanAttrs['gen_ai.usage.output_tokens'] || '0'),
      };
      
      return {
        spanId: span.spanId,
        name: span.name,
        type: this.inferSpanType(span.name, spanAttrs),
        startTime: Number(span.startTimeUnixNano) / 1000000,
        endTime: Number(span.endTimeUnixNano) / 1000000,
        attributes: spanAttrs,
        tokens: tokens.input + tokens.output,
      };
    });
    
    // Calculate total metrics
    const totalTokens = agentSpans.reduce((sum, s) => sum + (s.tokens || 0), 0);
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
        duration: Math.max(...agentSpans.map(s => s.endTime)) - Math.min(...agentSpans.map(s => s.startTime)),
      },
      loops: [],
    };

    this.storage.saveAgentTrace(agentTrace);
  }

  private inferSpanType(name: string, attrs: any): AgentSpan['type'] {
    const lowerName = name.toLowerCase();
    
    // Use word boundaries to avoid substring matches like "research" -> "retrieval"
    if (/\bplan\b/.test(lowerName)) return 'plan';
    if (/\bretrie/.test(lowerName) || /\bsearch\b/.test(lowerName)) return 'retrieval';
    if (/\bmemory\b/.test(lowerName)) return 'memory';
    if (/\btool\b/.test(lowerName) || /\bexecute\b/.test(lowerName)) return 'execute_tool';
    if (/\bworkflow\b/.test(lowerName)) return 'invoke_workflow';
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

  start(): Promise<void> {
    return new Promise((resolve) => {
      this.server = this.app.listen(this.port, () => {
        console.log(`🔌 OTLP Receiver listening on port ${this.port}`);
        console.log(`   Traces: http://localhost:${this.port}/v1/traces`);
        console.log(`   Metrics: http://localhost:${this.port}/v1/metrics`);
        console.log(`   Logs: http://localhost:${this.port}/v1/logs\n`);
        resolve();
      });
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.server) {
        this.server.close((err: any) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      } else {
        resolve();
      }
    });
  }
}
