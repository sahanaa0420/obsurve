# Tutorial: catch a bad deploy in 10 minutes

You will run obsurve next to a small Express shop that is instrumented with the official OpenTelemetry Node SDK, ship a release with a performance bug, and watch obsurve open an incident and explain it. Then you will leave a note, ship the fix, and see obsurve verify it.

**You need:** Node.js 20 or newer, obsurve cloned and built (`npm ci && npm run build` at the repo root, see the [Quick start](../README.md#quick-start)), ports 4318, 8080 and 3100 free, and three terminals.

## The app

[`examples/node-express`](../examples/node-express) is a shop with two endpoints:

- `POST /checkout` reads the cart from Postgres (`SELECT carts`) and calls a payment service.
- `GET /cart` is not touched by the bug, so you can see a healthy endpoint next to a regressed one.

There is no real database or payment service: those calls are timers recorded as spans. The HTTP and Express spans come from the official OpenTelemetry instrumentation, and `tracing.js` sets `service.version` from the `SERVICE_VERSION` variable.

The bad release (`BUG=1`) turns on a feature flag, `new_cart_cache`. Checkout then tries a Redis cache that times out and falls back to reading the cart five times per request, an N+1. Nobody tells obsurve any of this. The point is to see it find all three from the traces.

## 1. Install the example

From the repo root:

```bash
cd examples/node-express && npm install
```

## 2. Start obsurve

**Terminal 1**, from the repo root:

```bash
OBSURVE_SETTLE_MS=0 OBSURVE_WATCH_INTERVAL_MS=2000 node packages/cli/dist/index.js serve
```

The two variables make obsurve react in seconds instead of minutes: it analyses requests as soon as they finish (the default waits 20 s for late spans) and checks deploys every 2 s (the default is 30 s). Leave them out in production.

It ends its startup output with:

```
OTLP endpoint: http://127.0.0.1:4318
UI:            http://127.0.0.1:8080

Configure your app with:
  OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
  OTEL_RESOURCE_ATTRIBUTES=service.version=<your version>
```

Open <http://localhost:8080>. The overview stays empty until the first traces arrive.

> [!NOTE]
> This uses the default database, `~/.obsurve/data.db`. To keep the tutorial's data apart, add `--db /tmp/obsurve-tutorial.db` to the command. The incident ids below assume a fresh database; `node packages/cli/dist/index.js incidents` lists the real ones.

## 3. Run version 1.0.0 with traffic

**Terminal 2**, in `examples/node-express`:

```bash
SERVICE_VERSION=1.0.0 npm start
```

**Terminal 3**, also in `examples/node-express`:

```bash
npm run load
```

The load script sends 20 requests per second for 60 seconds, split between checkout and cart (`LOAD_RPS` and `LOAD_SECONDS` change that). Within a few seconds the overview lists the service `shop` in environment `production`, serving 1.0.0.

This traffic becomes the baseline. When a new version appears, obsurve compares it with the version that served the most requests in the hour before. Let the load run to the end; it prints a one-line summary when it finishes.

## 4. Ship the bad release

**Terminal 2:** stop the app with Ctrl+C, then start the buggy version:

```bash
SERVICE_VERSION=1.1.0 BUG=1 npm start
```

**Terminal 3:**

```bash
npm run load
```

As soon as traces tagged `service.version=1.1.0` arrive, obsurve records a deploy of 1.1.0 with 1.0.0 as its baseline. Once `POST /checkout` has served 50 requests on 1.1.0, a few seconds into the load, the watcher tests it, finds it slower, and opens an incident. `GET /cart` is judged healthy.

## 5. Read the incident

The overview now shows an open incident. Click it, or run this from the repo root in a new terminal:

```bash
node packages/cli/dist/index.js why INC-0001
```

Here is what to look for. Your numbers will differ from run to run; the shape will not.

- **Where the time went:** a new `redis GET cart` call, and `SELECT carts` called 1.0× → 5.0× per request while each call takes about as long as before. Together they explain the whole slowdown.
- **Ruled out:** "SELECT carts got slower" (only the number of calls changed), and errors or timeouts.
- **What changed:** `flag new_cart_cache: off → on`.

A real transcript of this run, with the example app's numbers, is in the [example's README](../examples/node-express/README.md#what-youll-see). For comparison, this is the report `loop demo` prints for checkout 817, which has the same kind of bug:

```
checkout · POST /checkout · 816 → 817
p95 153ms → 1.22s · p50 116ms → 926ms · errors 0.00% → 0.00%
600 requests on 817 vs 600 on 816

Where the time went (+823ms per request)
  + 618ms  redis GET cart  new in 817: 1.0× per request, 618ms per call
           in 100% of slow requests, 0% of fast ones
  + 205ms  SELECT carts  called 1.0× → 6.0× per request; each call 41ms → 41ms
           in 100% of slow requests, 0% of fast ones
  Explained 823ms of 823ms

Ruled out
  ✗ SELECT carts got slower: each call takes 41ms vs 41ms; only the number of calls changed (1.0× → 6.0×)
  ✗ More traffic: 10 vs 10 requests/min
  ✗ Errors or timeouts: error rate 0.00% vs 0.00%

What changed between 816 and 817
  flag experimental_cache: off → on
```

[Reading an incident](../README.md#reading-an-incident) in the README explains each section and how to read a finding line. In the UI, the example request waterfalls are worth a look: the 1.1.0 request shows the Redis call and the repeated queries on the same time scale as a 1.0.0 request.

## 6. Leave a note

Record what you did about it, so the next person to hit something similar sees it:

```bash
node packages/cli/dist/index.js incident:note INC-0001 "Turned off new_cart_cache: the Redis it reads was unreachable, and the fallback ran SELECT carts per item"
```

The incident page has a note field that does the same. Notes stay with the incident and show up on future incidents that look like it. In the demo, the second incident (inventory 42, the same pattern in another service) shows the first one's fix like this:

```
Similar incidents
  INC-0001 (100% similar) · checkout POST /checkout · fixed in 818 · note: "Demo note: disabled experimental_cache (it pointed at an unreachable Redis)"
```

## 7. Ship the fix

**Terminal 2:** Ctrl+C, then:

```bash
SERVICE_VERSION=1.1.1 npm start
```

**Terminal 3:**

```bash
npm run load
```

obsurve waits until 1.1.0 has stopped serving checkout (it is no longer among the newest 200 checkout requests) and at least 50 newer requests exist. It then compares the traffic now being served with the 1.0.0 baseline it froze when the incident opened. With this load that takes a few tens of seconds. The incident becomes `fixed in 1.1.1`, and both causes are listed as confirmed because they went back to baseline levels.

The top of `loop why` then looks like this (again from the demo, where 818 is the fix):

```
INC-0001  [critical]  checkout: POST /checkout slower since 817 (p95 153ms → 1.22s)
opened 2h ago · status: fixed
fixed in 818 (p95 now 148ms)
confirmed cause: redis GET cart
confirmed cause: SELECT carts
```

Had you restarted 1.0.0 instead of shipping 1.1.1, the incident would say `rolled_back`. Had 1.1.1 still been slow, it would stay open with "still regressed in 1.1.1".

`node packages/cli/dist/index.js deploys shop` shows each version with its baseline and verdict, and the Deploys page in the UI shows the same history per endpoint.

## 8. Use it with your own service

Everything the example app does is standard OpenTelemetry. For your own service:

1. Run `loop serve` where your services can reach it, without the tutorial settings, and with `OBSURVE_TOKEN` set if it is reachable beyond localhost ([Docker](../README.md#deploy-with-docker), [Security](../README.md#security)).
2. Configure your SDK with the standard variables, and put a new `service.version` on every build:

   ```bash
   export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
   export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
   export OTEL_SERVICE_NAME=checkout
   export OTEL_RESOURCE_ATTRIBUTES=service.version=$GIT_SHA,deployment.environment.name=prod
   ```

   obsurve has no gRPC receiver, so the protocol line matters for SDKs that default to gRPC.
3. Deploy as usual and let obsurve watch.

The [5-minute guide](quickstart.md) has the details, and the [README](../README.md#use-it-with-your-service) has a setup table for Node.js, Python, Java, Go and .NET.

## Clean up

Press Ctrl+C in each terminal. The data stays in `~/.obsurve/data.db` (or the `--db` path you chose); delete that file to start over.

## If something does not show up

- **No service on the overview.** Check that obsurve is on port 4318 and the app is sending there (`OTEL_EXPORTER_OTLP_ENDPOINT`), and that nothing else holds that port.
- **No incident after step 4.** Each endpoint needs at least 50 requests on both versions. `node packages/cli/dist/index.js deploys shop` should list `1.1.0 (was 1.0.0)`; if 1.1.0 has no baseline, version 1.0.0 did not get enough traffic in step 3. Run step 3's load again, then step 4.
- **The incident stays open after step 7.** Verification starts only once 1.1.0 has stopped serving and enough newer requests exist. Let the load run to the end.
