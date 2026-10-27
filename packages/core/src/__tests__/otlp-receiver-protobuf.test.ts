import { OTLPReceiver } from '../otlp-receiver';
import { Storage } from '../storage';
import * as protobuf from 'protobufjs';

describe('OTLPReceiver Protobuf Support', () => {
  let storage: Storage;
  let receiver: OTLPReceiver;
  let port: number;

  beforeAll(async () => {
    storage = new Storage(':memory:');
    port = 0; // Use port 0 for dynamic port assignment
    receiver = new OTLPReceiver(storage, port);
    await receiver.start();
    port = receiver.getPort(); // Get the actual assigned port
  });

  afterAll(async () => {
    await receiver.stop();
    storage.close();
  });

  it('should decode and ingest protobuf ExportTraceServiceRequest', async () => {
    // Create a protobuf message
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
                            resourceSpans: { rule: 'repeated', type: 'ResourceSpans', id: 1 }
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
                          oneofs: { value: { oneof: ['stringValue', 'intValue', 'doubleValue'] } },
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

    // Create test data
    const traceId = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const spanId = Buffer.from('0123456789abcdef', 'hex');
    const parentSpanId = Buffer.from('fedcba9876543210', 'hex');

    const message = {
      resourceSpans: [{
        resource: {
          attributes: [{
            key: 'service.name',
            value: { stringValue: 'test-protobuf-service' }
          }]
        },
        scopeSpans: [{
          spans: [{
            traceId,
            spanId,
            name: 'agent-protobuf-test',
            kind: 1,
            startTimeUnixNano: 1000000000,
            endTimeUnixNano: 2000000000,
            attributes: [
              { key: 'gen_ai.request.model', value: { stringValue: 'gpt-4' } },
              { key: 'gen_ai.usage.input_tokens', value: { intValue: 100 } },
              { key: 'gen_ai.usage.output_tokens', value: { intValue: 50 } }
            ]
          }, {
            traceId,
            spanId: Buffer.from('fedcba9876543211', 'hex'),
            parentSpanId: spanId,
            name: 'child-span',
            kind: 1,
            startTimeUnixNano: 1200000000,
            endTimeUnixNano: 1800000000,
            attributes: [
              { key: 'gen_ai.usage.input_tokens', value: { intValue: 200 } },
              { key: 'gen_ai.usage.output_tokens', value: { intValue: 100 } }
            ]
          }]
        }]
      }]
    };

    // Encode to protobuf binary (skip verification - let protobufjs handle conversions)
    const buffer = TraceServiceRequest.encode(message).finish();

    // Send to receiver
    const response = await fetch(`http://localhost:${port}/v1/traces`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-protobuf'
      },
      body: buffer
    });

    expect(response.status).toBe(200);
    const data: any = await response.json();
    expect(data.success).toBe(true);

    // Verify spans were stored
    const trace = storage.getAgentTrace(traceId.toString('hex'));
    expect(trace).toBeTruthy();
    expect(trace!.spans.length).toBe(2);
    expect(trace!.spans[0].name).toBe('agent-protobuf-test');
    expect(trace!.spans[1].name).toBe('child-span');
    expect(trace!.metrics.totalTokens).toBe(450); // 150 + 300
  });
});
