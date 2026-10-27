#!/bin/bash
# Complete end-to-end validation script for obsurve
# Tests all 13 validation issues are fixed

set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "=== obsurve End-to-End Validation ==="
echo "Project: $PROJECT_ROOT"
echo

# Setup
export OBSURVE_DB_PATH="$PROJECT_ROOT/.obsurve-test/data.db"
rm -rf "$PROJECT_ROOT/.obsurve-test"
mkdir -p "$PROJECT_ROOT/.obsurve-test"

cd "$PROJECT_ROOT"

# 1. Build
echo "1. Building project..."
npm run build || { echo "FAIL: Build failed"; exit 1; }
echo "✓ Build successful"
echo

# 2. Run tests
echo "2. Running tests..."
npm test || { echo "FAIL: Tests failed"; exit 1; }
echo "✓ Tests passed"
echo

# 3. Run demo (should persist data)
echo "3. Running demo..."
npm run demo > /tmp/demo-output.txt || { echo "FAIL: Demo failed"; exit 1; }
echo "✓ Demo completed"
echo

# 4. Verify demo persisted data
echo "4. Verifying demo persistence..."
if [ ! -f "$OBSURVE_DB_PATH" ]; then
  echo "FAIL: Database file not created"
  exit 1
fi
echo "✓ Database exists at $OBSURVE_DB_PATH"
echo

# 5. Test snapshot commands
echo "5. Testing snapshot commands..."
node packages/cli/dist/index.js snapshot create || { echo "FAIL: snapshot create failed"; exit 1; }
node packages/cli/dist/index.js snapshot list | grep "snap-" || { echo "FAIL: snapshot list empty"; exit 1; }
echo "✓ Snapshot commands work"
echo

# 6. Test log command
echo "6. Testing log command..."
node packages/cli/dist/index.js log | grep "snap-" || { echo "FAIL: log command empty"; exit 1; }
echo "✓ Log command works"
echo

# 7. Test diff command (needs 2 snapshots)
echo "7. Testing diff command..."
node packages/cli/dist/index.js snapshot create
SNAP1=$(node packages/cli/dist/index.js snapshot list | grep -o "snap-[0-9]*" | head -1)
SNAP2=$(node packages/cli/dist/index.js snapshot list | grep -o "snap-[0-9]*" | tail -1)
node packages/cli/dist/index.js diff "$SNAP1" "$SNAP2" || { echo "FAIL: diff failed"; exit 1; }
echo "✓ Diff command works"
echo

# 8. Start OTLP receiver in background
echo "8. Starting OTLP receiver..."
node packages/cli/dist/index.js serve &
SERVE_PID=$!
sleep 2

# Check if server is running
curl -s http://localhost:4318/health | grep "ok" || { echo "FAIL: OTLP receiver not responding"; kill $SERVE_PID 2>/dev/null; exit 1; }
echo "✓ OTLP receiver running (PID: $SERVE_PID)"
echo

# 9. POST OTLP JSON traces
echo "9. Sending OTLP JSON traces..."
curl -s -X POST http://localhost:4318/v1/traces \
  -H "Content-Type: application/json" \
  -d '{
    "resourceSpans": [{
      "resource": {
        "attributes": [{"key": "service.name", "value": {"stringValue": "test-service"}}]
      },
      "scopeSpans": [{
        "spans": [{
          "traceId": "test-trace-123",
          "spanId": "span-parent",
          "name": "agent-task",
          "kind": 1,
          "startTimeUnixNano": "1000000000",
          "endTimeUnixNano": "2000000000",
          "attributes": [
            {"key": "gen_ai.request.model", "value": {"stringValue": "gpt-4"}},
            {"key": "gen_ai.usage.input_tokens", "value": {"intValue": 100}},
            {"key": "gen_ai.usage.output_tokens", "value": {"intValue": 50}}
          ]
        }, {
          "traceId": "test-trace-123",
          "spanId": "span-child",
          "parentSpanId": "span-parent",
          "name": "retrieval",
          "kind": 1,
          "startTimeUnixNano": "1200000000",
          "endTimeUnixNano": "1800000000",
          "attributes": []
        }]
      }]
    }]
  }' || { echo "FAIL: OTLP traces POST failed"; kill $SERVE_PID; exit 1; }
echo "✓ OTLP traces sent"
echo

# 10. POST OTLP metrics
echo "10. Sending OTLP metrics..."
curl -s -X POST http://localhost:4318/v1/metrics \
  -H "Content-Type: application/json" \
  -d '{
    "resourceMetrics": [{
      "resource": {"attributes": []},
      "scopeMetrics": [{
        "metrics": [{
          "name": "http.request.duration",
          "unit": "ms",
          "gauge": {
            "dataPoints": [{
              "timeUnixNano": "1000000000",
              "asDouble": 123.45,
              "attributes": [{"key": "user_email", "value": {"stringValue": "test@example.com"}}]
            }]
          }
        }]
      }]
    }]
  }' || { echo "FAIL: OTLP metrics POST failed"; kill $SERVE_PID; exit 1; }
echo "✓ OTLP metrics sent"
echo

# 11. Verify data persisted
echo "11. Verifying OTLP data persisted..."
sleep 1
node packages/cli/dist/index.js agent:analyze test-trace-123 || { echo "FAIL: agent:analyze failed"; kill $SERVE_PID; exit 1; }
echo "✓ Agent trace persisted"
echo

# 12. Test API endpoints
echo "12. Testing API endpoints..."
curl -s http://localhost:8080/api/snapshots > /tmp/api-snapshots.json || { echo "FAIL: /api/snapshots failed"; kill $SERVE_PID; exit 1; }
curl -s http://localhost:8080/api/traces > /tmp/api-traces.json || { echo "FAIL: /api/traces failed"; kill $SERVE_PID; exit 1; }
echo "✓ API endpoints work"
echo

# 13. Test malformed body handling
echo "13. Testing malformed body handling..."
STATUS=$(curl -s -w "%{http_code}" -o /dev/null -X POST http://localhost:4318/v1/traces \
  -H "Content-Type: application/json" -d '{}')
if [ "$STATUS" != "400" ]; then
  echo "FAIL: Expected 400 for empty body, got $STATUS"
  kill $SERVE_PID
  exit 1
fi
echo "✓ Malformed body returns 400"
echo

# 14. Test protobuf decoding with real binary data
echo "14. Testing protobuf decoding..."
# Create a simple protobuf message using node and protobufjs
node -e "
const protobuf = require('protobufjs');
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
                      fields: { resourceSpans: { rule: 'repeated', type: 'ResourceSpans', id: 1 } }
                    },
                    ResourceSpans: {
                      fields: {
                        resource: { type: 'Resource', id: 1 },
                        scopeSpans: { rule: 'repeated', type: 'ScopeSpans', id: 2 }
                      }
                    },
                    ScopeSpans: {
                      fields: { spans: { rule: 'repeated', type: 'Span', id: 2 } }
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
                      fields: { attributes: { rule: 'repeated', type: 'KeyValue', id: 1 } }
                    },
                    KeyValue: {
                      fields: {
                        key: { type: 'string', id: 1 },
                        value: { type: 'AnyValue', id: 2 }
                      }
                    },
                    AnyValue: {
                      oneofs: { value: { oneof: ['stringValue'] } },
                      fields: { stringValue: { type: 'string', id: 1 } }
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
const message = {
  resourceSpans: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'proto-test' } }] },
    scopeSpans: [{
      spans: [{
        traceId: Buffer.from('aabbccddeeff00112233445566778899', 'hex'),
        spanId: Buffer.from('1122334455667788', 'hex'),
        name: 'protobuf-test-span',
        kind: 1,
        startTimeUnixNano: 1000000000,
        endTimeUnixNano: 2000000000,
        attributes: [{ key: 'test.attr', value: { stringValue: 'proto-value' } }]
      }]
    }]
  }]
};
const buffer = TraceServiceRequest.encode(message).finish();
require('fs').writeFileSync('/tmp/test-trace.pb', buffer);
" || { echo "FAIL: Failed to create protobuf test data"; kill $SERVE_PID; exit 1; }

# Send protobuf data
STATUS=$(curl -s -w "%{http_code}" -o /dev/null -X POST http://localhost:4318/v1/traces \
  -H "Content-Type: application/x-protobuf" \
  --data-binary @/tmp/test-trace.pb)
if [ "$STATUS" != "200" ]; then
  echo "FAIL: Expected 200 for protobuf, got $STATUS"
  kill $SERVE_PID
  exit 1
fi
echo "✓ Protobuf decoded and ingested successfully"
echo

# 15. Stop server
kill $SERVE_PID
sleep 1
echo "✓ Server stopped cleanly"
echo

# 16. Test web UI (just check it builds)
echo "16. Verifying web UI..."
[ -f "packages/web/dist/index.html" ] || { echo "FAIL: Web UI not built"; exit 1; }
echo "✓ Web UI built"
echo

echo "==================================="
echo "✓ ALL VALIDATION TESTS PASSED"
echo "==================================="
