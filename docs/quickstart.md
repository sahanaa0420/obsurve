# Your own service in 5 minutes

## 1. Run obsurve

```bash
git clone https://github.com/sahanaa0420/obsurve.git && cd obsurve
npm ci && npm run build
OBSURVE_TOKEN=change-me node packages/cli/dist/index.js serve
```

OTLP/HTTP is on `:4318`, the UI and API on `:8080` (<http://localhost:8080>). It binds to localhost unless you pass `--host`.

## 2. Send traces with a version

obsurve compares versions, so every service needs `service.version` (a build number or git SHA). Node example:

```js
// tracing.js: node --require ./tracing.js app.js
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto');
const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');

new NodeSDK({
  serviceName: 'checkout',
  resourceAttributes: {
    'service.version': process.env.GIT_SHA,
    'deployment.environment.name': 'production',
  },
  traceExporter: new OTLPTraceExporter({
    url: 'http://localhost:4318/v1/traces',
    headers: { Authorization: 'Bearer change-me' },
  }),
  instrumentations: [getNodeAutoInstrumentations()],
}).start();
```

Any OpenTelemetry SDK works the same way through `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_RESOURCE_ATTRIBUTES=service.version=...`. Keep head sampling (or none); see the limits in the [README](../README.md#honest-limits).

## 3. Deploy a new version

Ship as usual. Once the new version has at least 50 requests on an endpoint and is measurably slower or failing, obsurve opens an incident:

```bash
export OBSURVE_TOKEN=change-me
node packages/cli/dist/index.js status
node packages/cli/dist/index.js why INC-0001
```

`loop why checkout --baseline <old> --candidate <new>` compares any two versions on demand. Add `OBSURVE_WEBHOOK_URL` to get notified in Slack or elsewhere.

## Try it without a service

```bash
node packages/cli/dist/index.js demo
```
