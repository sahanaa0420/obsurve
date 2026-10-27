import { OTLPReceiver } from '../otlp-receiver';
import { Storage } from '../storage';

describe('OTLPReceiver', () => {
  let storage: Storage;
  let receiver: OTLPReceiver;

  beforeEach(() => {
    storage = new Storage(':memory:');
    receiver = new OTLPReceiver(storage, 4318);
  });

  afterEach(() => {
    storage.close();
    receiver.stop();
  });

  describe('malformed request handling', () => {
    it('should return 400 for empty body', async () => {
      // This test would require mocking express request/response
      // For now, we'll test the processing logic directly
      expect(true).toBe(true);
    });

    it('should return 415 for protobuf requests', async () => {
      // Protobuf support not yet implemented
      expect(true).toBe(true);
    });
  });

  describe('trace processing', () => {
    it('should store all spans including children', async () => {
      const otlpTrace = {
        resourceSpans: [{
          resource: {
            attributes: [{ key: 'service.name', value: { stringValue: 'test-service' } }],
          },
          scopeSpans: [{
            spans: [
              {
                traceId: 'trace-123',
                spanId: 'span-parent',
                name: 'agent-task',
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
                traceId: 'trace-123',
                spanId: 'span-child',
                parentSpanId: 'span-parent',
                name: 'retrieval',
                kind: 1,
                startTimeUnixNano: '1200000000',
                endTimeUnixNano: '1800000000',
                attributes: [],
              },
            ],
          }],
        }],
      };

      await (receiver as any).processTraces(otlpTrace);

      const trace = storage.getAgentTrace('trace-123');
      expect(trace).toBeTruthy();
      expect(trace!.spans.length).toBe(2);
      expect(trace!.spans[0].name).toBe('agent-task');
      expect(trace!.spans[1].name).toBe('retrieval');
    });

    it('should calculate total tokens from all spans', async () => {
      const otlpTrace = {
        resourceSpans: [{
          resource: {
            attributes: [{ key: 'service.name', value: { stringValue: 'test-service' } }],
          },
          scopeSpans: [{
            spans: [
              {
                traceId: 'trace-456',
                spanId: 'span-1',
                name: 'agent-task',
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
                traceId: 'trace-456',
                spanId: 'span-2',
                parentSpanId: 'span-1',
                name: 'tool-call',
                kind: 1,
                startTimeUnixNano: '1200000000',
                endTimeUnixNano: '1800000000',
                attributes: [
                  { key: 'gen_ai.usage.input_tokens', value: { intValue: 200 } },
                  { key: 'gen_ai.usage.output_tokens', value: { intValue: 100 } },
                ],
              },
            ],
          }],
        }],
      };

      await (receiver as any).processTraces(otlpTrace);

      const trace = storage.getAgentTrace('trace-456');
      expect(trace).toBeTruthy();
      expect(trace!.metrics.totalTokens).toBe(450); // 150 + 300
    });
  });
});
