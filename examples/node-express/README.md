# node-express example

A tiny Express "shop" instrumented with the official OpenTelemetry Node SDK
(`@opentelemetry/instrumentation-http`, `@opentelemetry/instrumentation-express`, OTLP/HTTP protobuf exporter).
Nothing here is synthetic: the server spans come from real auto-instrumentation. Only the database, Redis and
payment calls are simulated with timers (as manual spans), so you don't need to run any of them.

It exists to walk through the obsurve loop: ship a version, ship a bad version, see the regression explained,
ship the fix, see it verified.

- `POST /checkout` is the endpoint the bad release breaks.
- `GET /cart` is never affected, so you can see a healthy endpoint next to a regressed one.

## Prerequisites

- Node.js 20 or newer
- obsurve built from this repo (commands below run from the repo root)

## The story

```bash
cd examples/node-express && npm install
```

**Terminal 1** - obsurve, with tutorial-speed settings (from the repo root):

```bash
OBSURVE_SETTLE_MS=0 OBSURVE_WATCH_INTERVAL_MS=2000 node packages/cli/dist/index.js serve
```

**Terminal 2** - the app, version 1.0.0 (port 3100):

```bash
SERVICE_VERSION=1.0.0 npm start
```

**Terminal 3** - traffic (20 requests/s for 60 s by default; `LOAD_RPS` and `LOAD_SECONDS` override):

```bash
npm run load
```

Ship a bad release: stop the app (Ctrl-C flushes pending spans), then

```bash
SERVICE_VERSION=1.1.0 BUG=1 npm start      # then: npm run load
node packages/cli/dist/index.js why INC-0001
```

Ship the fix:

```bash
SERVICE_VERSION=1.1.1 npm start            # then: npm run load
```

## What you'll see

After 1.0.0 and some load (`node packages/cli/dist/index.js status`):

```
Services (last 24h)
  shop (production)  1,278 requests  1.0.0: watching  last seen 0m ago

No incidents.
```

After 1.1.0 (`BUG=1`) and load:

```
Services (last 24h)
  shop (production)  2,557 requests  1.1.0: regressed  last seen 0m ago

INC-0001  [critical] open  shop: POST /checkout slower since 1.1.0 (p95 91ms → 648ms)  (1m ago)
```

`GET /cart` has no incident. Then `why INC-0001`:

```
INC-0001  [critical]  shop: POST /checkout slower since 1.1.0 (p95 91ms → 648ms)
opened 1m ago · status: open

shop · POST /checkout · 1.0.0 → 1.1.0
p95 91ms → 648ms · p50 82ms → 583ms · errors 0.00% → 0.00%
65 requests on 1.1.0 vs 658 on 1.0.0

Where the time went (+494ms per request)
  + 333ms  redis GET cart  new in 1.1.0: 1.0× per request, 333ms per call
           in 100% of slow requests, 0% of fast ones
  + 160ms  SELECT carts  called 1.0× → 5.0× per request; each call 40ms → 40ms
           in 100% of slow requests, 0% of fast ones
  Explained 493ms of 494ms

Ruled out
  ✗ SELECT carts got slower: each call takes 40ms vs 40ms; only the number of calls changed (1.0× → 5.0×)
  ✗ Errors or timeouts: error rate 0.00% vs 0.00%

What changed between 1.0.0 and 1.1.0
  flag new_cart_cache: off → on
```

The bad release adds a Redis lookup that times out, then falls back to running `SELECT carts` five times
instead of once, and the `new_cart_cache` flag flipped at the same time.

After 1.1.1 and load:

```
Services (last 24h)
  shop (production)  3,836 requests  1.1.1: healthy  last seen 0m ago

INC-0001  [critical] fixed  shop: POST /checkout slower since 1.1.0 (p95 91ms → 648ms)  (2m ago)
```

## Configuration

App: `PORT` (3100), `SERVICE_VERSION` (default `0.0.0`), `BUG` (`1` = bad release),
`OTEL_EXPORTER_OTLP_ENDPOINT` (`http://localhost:4318`), `OTEL_SERVICE_NAME` (`shop`),
`DEPLOYMENT_ENVIRONMENT` (`production`).
Load: `TARGET` (`http://localhost:3100`), `LOAD_RPS` (20), `LOAD_SECONDS` (60).

## Adapting this to your own app

obsurve needs three things from your telemetry:

1. An OTLP/HTTP endpoint to send to (`OTEL_EXPORTER_OTLP_ENDPOINT`, obsurve listens on 4318).
2. A `service.name` resource attribute.
3. A `service.version` resource attribute that changes with every deploy. This is how obsurve knows a new version shipped.

[`tracing.js`](./tracing.js) is the whole pattern: build a resource with those attributes, add an OTLP
exporter behind a `BatchSpanProcessor`, enable the HTTP (and your framework's) instrumentation, and flush on
SIGINT/SIGTERM. Load it before your app code (`node -r ./tracing.js app.js`).

For richer explanations, add child spans around slow calls (database, cache, HTTP) and record flag evaluations
as a `feature_flag.evaluation` span event with `feature_flag.key` and `feature_flag.result.variant`, as `app.js` does.
