import * as path from 'path';
import * as protobuf from 'protobufjs';

export type OtlpSignal = 'traces' | 'metrics' | 'logs';

const PROTO_DIR = path.join(__dirname, '..', 'proto');

const REQUEST_TYPES: Record<OtlpSignal, { file: string; type: string }> = {
  traces: {
    file: 'opentelemetry/proto/collector/trace/v1/trace_service.proto',
    type: 'opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest',
  },
  metrics: {
    file: 'opentelemetry/proto/collector/metrics/v1/metrics_service.proto',
    type: 'opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest',
  },
  logs: {
    file: 'opentelemetry/proto/collector/logs/v1/logs_service.proto',
    type: 'opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest',
  },
};

let root: protobuf.Root | undefined;

function loadRoot(): protobuf.Root {
  if (!root) {
    const r = new protobuf.Root();
    r.resolvePath = (_origin, target) => path.join(PROTO_DIR, target);
    r.loadSync(Object.values(REQUEST_TYPES).map((t) => t.file));
    r.resolveAll();
    root = r;
  }
  return root;
}

const ID_FIELDS = new Set(['traceId', 'spanId', 'parentSpanId']);

// OTLP/JSON carries trace/span ids as hex strings; protobuf carries raw bytes. protobufjs gives
// us base64 (bytes: String), so convert only the id fields (AnyValue.bytesValue stays base64, as in JSON).
function hexifyIds(node: unknown): void {
  if (Array.isArray(node)) {
    node.forEach(hexifyIds);
  } else if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(obj)) {
      if (ID_FIELDS.has(key) && typeof value === 'string') {
        const hex = Buffer.from(value, 'base64').toString('hex');
        if (hex) obj[key] = hex;
        else delete obj[key];
      } else {
        hexifyIds(value);
      }
    }
  }
}

/**
 * Decode an OTLP/HTTP protobuf export request using the official opentelemetry-proto schema and
 * return it in the canonical OTLP/JSON shape (hex ids, fixed64/int64 as decimal strings).
 * Throws if the payload is not a valid message.
 */
export function decodeOtlpProtobuf(signal: OtlpSignal, buffer: Uint8Array): any {
  const type = loadRoot().lookupType(REQUEST_TYPES[signal].type);
  const message = type.decode(buffer);
  const obj = type.toObject(message, { longs: String, bytes: String, enums: Number, defaults: false });
  hexifyIds(obj);
  return obj;
}
