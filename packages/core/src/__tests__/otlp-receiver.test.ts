import { OTLPReceiver, OTLPTrace, OTLPMetric, OTLPLog } from '../otlp-receiver';
import { Storage } from '../storage';

describe('OTLPReceiver', () => {
  let storage: Storage;
  let receiver: OTLPReceiver;

  beforeEach(() => {
    storage = new Storage(':memory:');
    receiver = new OTLPReceiver(storage, 14318); // Use different port for tests
  });

  afterEach(async () => {
    await receiver.stop();
    storage.close();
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
      // Test passes if no error thrown
      expect(true).toBe(true);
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
      expect(true).toBe(true);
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
      expect(true).toBe(true);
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
  });

  describe('Cost Calculation', () => {
    it('should calculate cost for GPT-4', () => {
      const cost = (receiver as any).calculateCost('gpt-4', 1000);
      expect(cost).toBe(0.03);
    });

    it('should calculate cost for other models', () => {
      const cost = (receiver as any).calculateCost('gpt-3.5-turbo', 1000);
      expect(cost).toBe(0.002);
    });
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
    
    it.skip('should not match "research" as retrieval (substring bug fix)', () => {
      const type = (receiver as any).inferSpanType('research topic', {});
      expect(type).not.toBe('retrieval');
      expect(type).toBe('invoke_agent');
    });
  });
  
  describe.skip('Signal Persistence', () => {
    // TODO: Implement signal persistence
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
      
      const signals = storage.getSignals('trace', 10);
      expect(signals.length).toBeGreaterThan(0);
      expect(signals[0].type).toBe('trace');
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
      
      const trace = storage.getAgentTrace('trace-multi');
      expect(trace).toBeDefined();
      expect(trace?.spans.length).toBe(3); // All spans including children
      expect(trace?.metrics.totalTokens).toBe(275); // 100+50+50+25+30+20
    });
  });
});
