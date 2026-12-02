// Loaded before the app (`node -r ./tracing.js app.js`) so http/express are patched first.
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto');
const { BatchSpanProcessor } = require('@opentelemetry/sdk-trace');
const { resourceFromAttributes } = require('@opentelemetry/resources');
const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');

const sdk = new NodeSDK({
  resource: resourceFromAttributes({
    'service.name': process.env.OTEL_SERVICE_NAME || 'shop',
    // obsurve detects a deploy when it sees a new service.version.
    'service.version': process.env.SERVICE_VERSION || '0.0.0',
    'deployment.environment.name': process.env.DEPLOYMENT_ENVIRONMENT || 'production',
  }),
  // Endpoint comes from OTEL_EXPORTER_OTLP_ENDPOINT (default below); the exporter appends /v1/traces.
  spanProcessors: [
    new BatchSpanProcessor({
      exporter: new OTLPTraceExporter({
        url: `${process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318'}/v1/traces`,
      }),
      scheduledDelayMillis: 1000,
    }),
  ],
  instrumentations: [new HttpInstrumentation(), new ExpressInstrumentation()],
});

sdk.start();

// Flush on shutdown so a restart between versions doesn't drop the last spans.
let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  sdk.shutdown().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
