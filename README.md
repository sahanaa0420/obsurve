<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/logo.svg">
    <img alt="obsurve" src="docs/images/logo.svg" width="196" height="56">
  </picture>
</p>

<p align="center">
  <strong>A deploy regression detective for OpenTelemetry.</strong><br>
  Ship a new version and obsurve tells you which endpoint got slower, and which call made it slower.
</p>

<p align="center">
  <a href="https://github.com/sahanaa0420/obsurve/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/sahanaa0420/obsurve/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node.js 20 or newer" src="https://img.shields.io/badge/node-%E2%89%A5%2020-339933?logo=node.js&logoColor=white">
  <a href="https://opentelemetry.io/"><img alt="OpenTelemetry OTLP/HTTP" src="https://img.shields.io/badge/OpenTelemetry-OTLP%2FHTTP-425CC7?logo=opentelemetry&logoColor=white"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#use-it-with-your-service">Your service</a> ·
  <a href="docs/tutorial.md">Tutorial</a> ·
  <a href="#reading-an-incident">Reading an incident</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#cli">CLI</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/incident-dark.png">
    <img src="docs/images/incident.png" width="900" alt="An incident in the obsurve web UI: POST /checkout got slower in version 817, and the added time is split between a new Redis call and a query that now runs six times per request">
  </picture>
</p>

## What it does

obsurve watches the OpenTelemetry traces your services already produce. Each time a new `service.version` shows up, it compares every endpoint of the new version with the version that served before it. When an endpoint got slower or started failing, it opens an incident that tells you:

- **Where the time went.** The operations that added time to each request's critical path, in milliseconds, adding up to the whole slowdown.
- **What it was not.** Explanations the data rules out, such as "more traffic", or "the query got slower" when it only runs more often.
- **What changed.** Resource attributes and feature flags that differ between the two versions.

When you ship a fix or roll back, obsurve checks the new traffic against the old baseline and marks the incident `fixed` or `rolled_back`, naming the causes that went back to normal. A later regression with the same shape links to the earlier incident and to the note about how it was fixed.

It is one Node.js process and a SQLite file, with a web UI and a CLI called `loop`. It reports; it never rolls back or changes anything on its own.

This is what `loop demo` prints for its first incident (`loop why INC-0001` prints the same). The traffic is synthetic; every number is computed from it by the same pipeline `loop serve` runs.

```
INC-0001  [critical]  checkout: POST /checkout slower since 817 (p95 153ms → 1.22s)
opened 2h ago · status: fixed
fixed in 818 (p95 now 148ms)
confirmed cause: redis GET cart
confirmed cause: SELECT carts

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

Example traces: 817 6f34bd1400000000000000000000004d · 816 93c43cc600000000000000000000020e

Notes
  2026-12-02T20:02:33.541Z  Demo note: disabled experimental_cache (it pointed at an unreachable Redis)
```

## Quick start

See it work on demo data first. You need Node.js 20 or newer.

```bash
git clone https://github.com/sahanaa0420/obsurve.git
cd obsurve
npm ci
npm run build
node packages/cli/dist/index.js demo
```

Then open <http://localhost:8080>.

The demo generates four hours of synthetic OTLP traffic for three services and runs it through the real receiver, watcher and verification, in its own database (`~/.obsurve/demo.db`, recreated on each run; your real data is never touched). Checkout 817 adds a Redis call and an N+1 query, 818 fixes it, and later inventory 42 makes the same mistake and gets linked to the first incident. The demo prints both incidents and then serves the UI until you press Ctrl+C. Its only scripted human input is the fix note on INC-0001, labelled as demo data.

While it runs, try the CLI in another terminal:

```bash
node packages/cli/dist/index.js status
node packages/cli/dist/index.js why INC-0002
```

Ports 4318 or 8080 already taken? Run `OBSURVE_OTLP_PORT=4319 node packages/cli/dist/index.js demo --api-port 8081` and add `--server http://localhost:8081` to CLI commands. `demo --no-serve` prints the story and exits.

| Overview | Deploys |
| --- | --- |
| <img src="docs/images/overview.png" alt="obsurve overview page: services with their current version and deploy verdict, and recent incidents"> | <img src="docs/images/deploys.png" alt="obsurve deploys page: deploy history per service with a verdict for each endpoint"> |

## Use it with your service

### 1. Start obsurve

```bash
OBSURVE_TOKEN=change-me node packages/cli/dist/index.js serve
```

This starts the OTLP/HTTP receiver on port 4318 and the UI and API on <http://localhost:8080>, bound to 127.0.0.1, with data in `~/.obsurve/data.db`. With a token set, the browser asks for a login: any user name, the token as the password. To run it next to production, use [Docker](#deploy-with-docker) and read [Security](#security).

### 2. Point your service at it

Any OpenTelemetry SDK can send to obsurve with the standard environment variables:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_SERVICE_NAME=checkout
export OTEL_RESOURCE_ATTRIBUTES=service.version=$GIT_SHA,deployment.environment.name=prod
export OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20change-me   # only when OBSURVE_TOKEN is set
```

> [!IMPORTANT]
> obsurve receives OTLP over **HTTP only** (port 4318, protobuf or JSON). It has no gRPC receiver, and several SDKs, Python's among them, default to gRPC on port 4317. Set `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf` even if your SDK already defaults to HTTP.

- **`service.version` is required.** It is how obsurve sees a deploy: each new value is a new version to compare. A git SHA or build number works well.
- `deployment.environment.name` (or the older `deployment.environment`) keeps environments apart. Without it, everything is in `default`.
- Send all traces, or use head sampling. Tail sampling skews the numbers (see [limits](#honest-limits)).

With each language's standard OpenTelemetry tooling:

| Language | Setup | Notes |
| --- | --- | --- |
| Node.js | `npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node`<br>`node --require @opentelemetry/auto-instrumentations-node/register app.js` | The variables above are all it needs. |
| Python | `pip install opentelemetry-distro opentelemetry-exporter-otlp`<br>`opentelemetry-bootstrap -a install`<br>`opentelemetry-instrument python app.py` | Defaults to gRPC, so the protocol variable is required. |
| Java | `java -javaagent:opentelemetry-javaagent.jar -jar app.jar` | The variables above are all it needs. Agent 2.x defaults to HTTP; 1.x to gRPC. |
| Go | No agent. Set up the SDK in code with the `otlptracehttp` exporter (and `otelhttp` for handlers). | The exporter reads the endpoint and headers variables, `resource.Default()` reads the service name and attributes. Go picks the protocol by the package you import, so use `otlptracehttp`, not `otlptracegrpc`. |
| .NET | [Automatic instrumentation](https://opentelemetry.io/docs/zero-code/dotnet/), or the SDK with `AddOtlpExporter()` | The SDK exporter defaults to gRPC; the protocol variable switches it. |

For a complete, runnable setup, see [`examples/node-express`](examples/node-express): an Express app instrumented with the official OpenTelemetry Node SDK. The [10-minute tutorial](docs/tutorial.md) uses it to ship a bad release and watch obsurve catch it.

<details>
<summary>Already running an OpenTelemetry Collector?</summary>

Add an `otlphttp` exporter that points at obsurve and put it in your traces pipeline:

```yaml
exporters:
  otlphttp/obsurve:
    endpoint: http://obsurve-host:4318
    headers:
      Authorization: "Bearer change-me"

service:
  pipelines:
    traces:
      exporters: [otlphttp/obsurve]
```

Keep tail sampling out of the pipeline that feeds obsurve.
</details>

### 3. Ship a new version

Deploy as usual. Once the new version has served at least 50 requests on an endpoint and the change is both significant and large enough to matter, an incident opens:

```bash
export OBSURVE_TOKEN=change-me
node packages/cli/dist/index.js status
node packages/cli/dist/index.js why INC-0001
```

You can also compare on demand: `why checkout --baseline <old> --candidate <new>` compares two versions, and `why checkout --since 2h` compares the requests since that time with the day before it, which works for services without `service.version`. Set `OBSURVE_WEBHOOK_URL` to be notified when an incident opens and when it is verified.

## Reading an incident

The screenshot at the top of this page is INC-0001 from `loop demo`. The UI and `loop why` show the same sections:

| Section | What it tells you |
| --- | --- |
| Header | Status (`open`, `fixed`, `rolled_back`), severity, and what regressed: service, environment, endpoint, baseline → candidate version. |
| Verification | After the bad version stops serving: which version fixed it, or that it was rolled back, and which causes went back to baseline. Before that: waiting for a fix, or still regressed in a newer version. |
| Headline numbers | p95, p50 and error rate before and after, and how many requests each side has. |
| Where the time went | Operations ranked by the time they added to one request's critical path. They add up: "Explained 823ms of 823ms". |
| Latency distribution | Baseline and candidate latencies side by side. |
| Findings | One entry per cause with its evidence: calls per request, time per call, and the share of slow and fast requests that make the call. |
| Ruled out | Explanations the data contradicts, each with its numbers. |
| What changed | Resource attributes and feature flags that differ between the two versions. |
| Example requests | A baseline request near its p50 and a candidate request near its p95, as waterfalls on the same time scale, with the operations named in the findings marked. |
| Similar incidents | Earlier incidents with the same shape, how they ended, and their latest note. |
| Notes | What people did about it. Add one in the UI or with `loop incident:note`. |

How to read one finding:

```
  + 618ms  redis GET cart  new in 817: 1.0× per request, 618ms per call
           in 100% of slow requests, 0% of fast ones
```

- `+ 618ms`: an average 817 request spends 618 ms more on its critical path in this operation than an 816 request did.
- `new in 817`: the call is in at least half of 817's requests and at most 5% of 816's. Other kinds are `called 1.0× → 6.0×` (more calls, same time per call), slower calls, new errors, time in the endpoint's own code, and removed calls.
- `in 100% of slow requests, 0% of fast ones`: "slow" means slower than 816's p95, "fast" means at or under its p50. A real cause tends to show up in most slow requests and few fast ones. This is evidence for you to weigh; obsurve does not decide anything from it.

## How it decides

- **Regression or noise?** Each endpoint of the new version is compared with the baseline: the version that served the most requests in the hour before the new one appeared. It needs at least 50 requests on each side, and a change must be statistically significant *and* big enough to matter (at least +20% and +5 ms, or +1 percentage point of errors). Missing a tiny regression is better than a false alarm.
- **Where did the time go?** Each request is reduced to its critical path: the chain of spans it was actually waiting on. Calls running in parallel off that path get no blame, and time inside a span but not in its children is that span's own time. Comparing those per operation gives milliseconds that add up to the total change.
- **What does not explain it?** A query that only runs more often, a change in traffic, CPU or memory pressure (when those metrics are sent) and errors are each checked against the data and listed under "Ruled out" when the data contradicts them.
- **What changed?** Resource attributes and OpenTelemetry `feature_flag.evaluation` span events are compared between the two versions.

Every metric and threshold: [docs/metrics.md](docs/metrics.md)

<details>
<summary>The exact rules</summary>

- **Detection.** Per endpoint, the new version is compared with the baseline on requests, with at least 50 on each side (the most recent 2,000 are used). Latency counts as regressed when the median rose by at least 20% and 5 ms and the difference is statistically significant (Mann-Whitney, p < 0.001), or when at least 10% of requests now land above the baseline's p95 and p95 itself rose by at least 20% and 5 ms (a tail test that must pass both a binomial and a two-proportion test, plus Mann-Whitney p < 0.01). Errors count when the error rate rose by at least 1 percentage point and the difference is significant (two-proportion test, p < 0.001). Nothing fires on small samples.
- **Attribution.** Overlapping calls are charged only for the time no later-finishing call covers. Per operation, obsurve compares how often it runs, how long each call takes and how much critical-path time it adds, and reports the added milliseconds and share of the total change. Changes under 2% of the total are folded together.
- **Ruled out.** A call that only runs more often (its per-call time held steady), more traffic (request rate within 0.8x to 1.25x), CPU or memory pressure (utilization within 10 points, when those metrics are sent) and errors or timeouts (error rate unchanged).
- **Watch window.** A deploy is watched for 24 hours after its version first appears, on its 50 busiest endpoints. It is `regressed` if any endpoint regressed and `healthy` if at least one endpoint was judged healthy; endpoints with too little traffic to judge are listed separately and don't hold the verdict back.
- **Severity.** p95 3x or error rate +10 points is critical, 2x or +5 points is high, anything else medium.

The full design, with every constant, is in the [design spec](docs/superpowers/specs/2026-12-02-regression-detective-design.md).
</details>

## Verification and learning

An open incident is re-checked once the bad version has stopped serving the endpoint. obsurve compares the traffic now being served with the baseline it froze when the incident opened. If the regression is gone, the incident becomes `fixed`, or `rolled_back` when most of that traffic comes from the baseline version, and each cause that went back to baseline is listed as confirmed. If the replacement is still slow, the incident stays open with a "still regressed in <version>" note.

Every incident also gets a fingerprint of its causes (for example "new Redis call" plus "more Postgres calls"). When a new incident resembles an older one, you see the older one, how it was fixed and any note left on it with `loop incident:note`.

<details>
<summary>The exact rules</summary>

The bad version counts as stopped once it is absent from the endpoint's newest 200 requests and at least 50 newer requests exist. Those requests (the newest 2,000 after the bad version's last one) are compared with the incident's frozen baseline. The incident is recovered if they show no regression by the detection tests, their p95 is within 10% of the baseline p95, and their error rate is within 1 percentage point of the baseline's. Similar incidents from the same deploy (other endpoints of the same service and version) are not counted as matches.
</details>

## Honest limits

- It needs `service.version` on every service you want watched. Without it there are no deploys and no incidents (`loop why <service> --since <time>` still compares the traffic before and after a point in time).
- It assumes head sampling (or no sampling). Tail-sampled traces keep slow or failing requests on purpose, which biases rates and percentiles.
- The watcher shares one thread with ingest, so it works in slices: per tick (30 s by default) it profiles requests for at most 2 s and prunes old data for at most 1 s. Measured on a laptop with 3-span requests, that profiles about 3,000 requests per second; deeper traces cost more. Above that a backlog builds and the watcher logs it. Raw OTLP ingest is not the limit (about 100,000 spans per second in a burst on the same machine).
- Spans that arrive after the settle time (`OBSURVE_SETTLE_MS`, 20 s) are not counted.
- Time spent inside one function with no child spans shows up as that span's own time; obsurve does not profile code.
- Comparison is at the operation level (spans), not per user, per tenant or per line of code.
- OTLP over gRPC is not supported yet (see the [roadmap](docs/roadmap.md)).
- The agent-waste feature prices only models in its dated pricing table; other models show cost unknown.

## Configuration

All settings are environment variables.

| Variable | Default | Meaning |
| --- | --- | --- |
| `OBSURVE_DB_PATH` | `~/.obsurve/data.db` | SQLite file |
| `OBSURVE_TOKEN` | unset | Require this token on OTLP and API requests |
| `OBSURVE_URL` | `http://localhost:8080` | Server the `loop` client talks to |
| `OBSURVE_WEBHOOK_URL` | unset | POST when an incident opens or is verified (`hooks.slack.com` gets `{ text }`) |
| `OBSURVE_PUBLIC_URL` | unset | Base URL used for links in webhooks |
| `OBSURVE_RETENTION_DAYS` | 14 | Keep requests, signals and agent traces this long |
| `OBSURVE_SPAN_RETENTION_HOURS` | 48 | Keep raw spans this long |
| `OBSURVE_SETTLE_MS` | 20000 | Wait this long after a request before it is analysed |
| `OBSURVE_WATCH_INTERVAL_MS` | 30000 | How often the watcher checks deploys |
| `OBSURVE_MIN_REQUESTS` | 50 | Minimum requests per side to judge an endpoint |
| `OBSURVE_OTLP_PORT` | 4318 | OTLP/HTTP receiver port |
| `OBSURVE_API_PORT` | 8080 | UI and API port |
| `OBSURVE_HOST` | `127.0.0.1` | Bind address |
| `OBSURVE_PRICING` | built-in table | Path to a pricing table for agent-waste cost |

## CLI

Run it as `node packages/cli/dist/index.js <command>`, or `npm run loop -- <command>` from the repo root.

```
loop serve [--otlp-port --api-port --host --db]   run receiver, API, UI and watcher
loop demo [--no-serve] [--api-port] [--db]        replay synthetic traffic and print two incidents
loop status                                       services, deploy verdicts, recent incidents
loop why <INC-id | service> [--endpoint --env --baseline --candidate --since]
loop incidents                                    list incidents
loop incident:note <id> <text>                    add a note
loop deploys [service]                            deploys and their verdicts
loop agent:analyze <trace-id>                     loops and wasted tokens in a GenAI trace
loop firewall:analyze                             high-cardinality and PII-looking attributes
loop firewall:policy list|add <file>              manage ingest policies
```

`status`, `why`, `incidents`, `incident:note` and `deploys` talk to a running server: `--server` or `OBSURVE_URL`, with the token from `OBSURVE_TOKEN` (or `--token`, which is visible in `ps` and shell history). `agent:analyze` and `firewall:*` read the local database, so run them on the server host. Every command has `--help`.

<details>
<summary>HTTP API</summary>

Served on the UI/API port. With `OBSURVE_TOKEN` set, every route except `/api/health` needs `Authorization: Bearer <token>` or HTTP Basic with the token as the password.

| Route | Returns |
| --- | --- |
| `GET /api/health` | Liveness check |
| `GET /api/status` | Services, the version each is serving and its verdict, open and recent incidents |
| `GET /api/deploys?service=&limit=` | Deploys with per-endpoint checks |
| `GET /api/incidents` | Incident summaries |
| `GET /api/incidents/:id` | One incident with its analysis, samples, example spans and similar incidents |
| `POST /api/incidents/:id/note` | Add a note: `{ "text": "..." }` |
| `GET /api/compare?service=&endpoint=&environment=&baseline=&candidate=&since=` | An on-demand comparison (`since` in epoch ms) |
| `GET /api/traces/:traceId/spans` | Spans of one trace, for waterfalls |
| `GET /api/traces`, `/api/policies`, `/api/firewall/*` | Agent traces and telemetry firewall |
</details>

## Deploy with Docker

```bash
OBSURVE_TOKEN=change-me docker compose up --build
```

This builds the image from this repo and serves ports 4318 and 8080, with data in the `obsurve-data` volume. Compose refuses to start without `OBSURVE_TOKEN`, since the container listens on all interfaces. `OBSURVE_WEBHOOK_URL` and `OBSURVE_PUBLIC_URL` are passed through when set. No image is published to a registry; CI builds the image on every push but does not run it.

## Security

- Set `OBSURVE_TOKEN` and every request must carry it. OTLP accepts only `Authorization: Bearer <token>`; the UI and API accept Bearer or HTTP Basic (any user name, token as the password). The `loop` client reads `OBSURVE_TOKEN` as well; prefer it to `--token`, which shows up in `ps` and shell history.
- `serve` binds to `127.0.0.1` by default. `--host 0.0.0.0` (or `OBSURVE_HOST`) exposes it; do that only with a token set.
- obsurve does not terminate TLS. The token and Basic credentials travel in the clear over HTTP, so put a TLS reverse proxy in front before exposing the server beyond localhost.
- Span names, attributes and service names are treated as untrusted input. Webhooks to Slack-style URLs get a short text; any other webhook receives an incident summary and a link, never raw samples or span attributes (they can hold SQL and URLs).

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Also included

- **Agent waste.** For GenAI traces (`gen_ai.*` attributes) it finds retry and retrieval loops and counts the tokens they wasted, priced per model from a dated table. `loop agent:analyze <trace-id>`.
- **Telemetry firewall.** Reports high-cardinality metric attributes and PII-looking values, and can drop or redact at ingest through policies. `loop firewall:analyze`, `loop firewall:policy list|add <file>`.

Both read the local database directly and have pages in the web UI.

## Architecture

```mermaid
flowchart LR
  app["Your services<br/>OpenTelemetry SDK"] -->|"OTLP/HTTP :4318"| rx["Receiver"]
  rx --> spans[("spans<br/>raw, 48 h")]
  rx --> deploys[("deploys and<br/>feature flags")]
  spans -->|"settled traces"| prof["Profiler<br/>critical path per request"]
  prof --> reqs[("requests<br/>one row each, 14 days")]
  reqs --> watcher["Watcher<br/>compare, open, verify"]
  deploys --> watcher
  watcher --> incidents[("incidents<br/>frozen baseline, fingerprint")]
  watcher -.->|"opened / verified"| hook["Webhook"]
  incidents --> api["API :8080"]
  api --> ui["Web UI"]
  api --> cli["loop CLI"]
```

Everything runs in one process (`loop serve`) on one SQLite file in WAL mode. The receiver writes raw spans, records each new `service.version` as a deploy, and counts feature-flag evaluations. On every tick the watcher profiles traces that have settled into one compact row per request, and all statistics read those rows, never raw spans. Incidents freeze the baseline sample and example traces they need, so `why` and verification keep working after raw data has aged out.

| Package | What it is |
| --- | --- |
| [`packages/core`](packages/core) | Receiver, storage, analysis, watcher, API |
| [`packages/cli`](packages/cli) | The `loop` command |
| [`packages/web`](packages/web) | The web UI served by `loop serve` |

## Development

```bash
npm ci
npm run build
npm test            # core (jest) and web (vitest)
npm run e2e         # real processes, official OpenTelemetry SDK protobuf payloads
npm run demo        # build, then run the demo
```

The [design spec](docs/superpowers/specs/2026-12-02-regression-detective-design.md) has the detection rules and the reasoning behind them; the [roadmap](docs/roadmap.md) lists what is not built yet.

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); for security issues, use [SECURITY.md](SECURITY.md). This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
