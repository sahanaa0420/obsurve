# obsurve

obsurve watches the OpenTelemetry traces your services already send. When a new version of a service goes out and an endpoint gets slower or starts failing, it opens an incident and tells you which operation caused it: the new Redis call, the query that now runs six times per request, the slower dependency. When you ship a fix, it checks the numbers again and marks the incident fixed. It is one Node process with a SQLite file, no other infrastructure.

## 2-minute setup

```bash
git clone https://github.com/sahanaa0420/obsurve.git && cd obsurve
npm ci && npm run build
OBSURVE_TOKEN=change-me node packages/cli/dist/index.js serve   # OTLP/HTTP on :4318, UI + API on :8080
```

Point your service at it and tag each build with a version:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_RESOURCE_ATTRIBUTES=service.version=2026.12.03-1
```

(With `OBSURVE_TOKEN` set, also send `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20change-me`.) Want to see it first? `node packages/cli/dist/index.js demo` replays synthetic traffic through the real pipeline. See [docs/quickstart.md](docs/quickstart.md) for a service of your own.

## What happens on a deploy

obsurve notices a new `service.version` on a service, picks a baseline (the busiest version in the hour before it appeared), and compares each endpoint of the new version against it. If the change is real and large enough, you get an incident. This is the output of `loop demo --no-serve`, trimmed (checkout 816 to 817, then a fix in 818):

```
INC-0001  [critical]  checkout: POST /checkout slower since 817 (p95 153ms → 1.22s)
status: fixed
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

Notes
  Demo note: disabled experimental_cache (it pointed at an unreachable Redis)
```

The demo then opens a second incident (inventory 41 to 42) and links it to the first as a similar one, with the note you left on it. The traffic is synthetic; everything printed is computed from it. A webhook (`OBSURVE_WEBHOOK_URL`) fires when an incident opens and when it is verified.

## How it decides

- **Is it a regression?** Per endpoint, the new version is compared with the baseline on requests, with at least 50 on each side (the most recent 2,000 are used). Latency counts as regressed when the median rose by at least 20% and 5 ms and the difference is statistically significant (Mann-Whitney, p < 0.001), or when at least 10% of requests now land above the baseline's p95 and p95 itself rose by at least 20% and 5 ms (a tail test that must pass both a binomial and a two-proportion test, plus Mann-Whitney p < 0.01). Errors count when the error rate rose by at least 1 percentage point and the difference is significant. Nothing fires on small samples.
- **Where did the time go?** Each trace is reduced to its critical path: the chain of spans the request was actually waiting on. Overlapping calls are charged only for the time no later-finishing call covers, and time inside a span but not in its children is that span's self time. Per operation, obsurve compares how often it runs, how long each call takes and how much critical-path time it adds, and reports the added milliseconds and share of the total change. Each cause also shows the share of slow and of fast requests that make the call, as evidence for you to weigh; it does not decide anything. When latency regressed, "Ruled out" lists explanations the data contradicts: a call that only runs more often (its per-call time held steady), more traffic (request rate within 0.8x to 1.25x), CPU or memory pressure (utilization within 10 points, when those metrics are sent) and errors or timeouts (error rate unchanged).
- **What else changed?** Differences in resource attributes and feature-flag span events between the two versions are listed next to the cause.
- **Deploys are watched for 24 hours** after a version first appears, checking its 50 busiest endpoints. A deploy is `regressed` if any endpoint regressed and `healthy` if at least one endpoint was judged healthy; endpoints with too little traffic to judge are listed separately and don't hold the verdict back. Severity: p95 3x or error rate +10 points is critical, 2x or +5 points is high, otherwise medium.

## Verify and learn

An open incident is checked once the bad version has stopped serving that endpoint, meaning it is absent from the endpoint's newest 200 requests, and at least 50 newer requests exist. Those requests (the newest 2,000 after the bad version's last one) are compared with the incident's frozen baseline. If they show no regression against it, their p95 is within 10% of the baseline p95 and their error rate is within 1 percentage point of the baseline's, the incident is marked `fixed`, or `rolled_back` if the version serving most of them is the baseline version. Each cause is then checked against the new traffic and the ones back to baseline are listed as confirmed. If the replacement still regresses, the incident stays open with a "still regressed in <version>" note. Each incident gets a fingerprint of its causes, so when a new one resembles an older one (other endpoints of the same deploy don't count) you see the old one, how it was fixed and any note a human left with `loop incident:note`.

## Honest limits

- It needs `service.version` on every service you want watched. Without it, no deploys and no incidents (`loop why <service> --since <time>` still compares the traffic before and after a point in time).
- It assumes head sampling (or no sampling). Tail-sampled traces keep slow or failing requests on purpose, which biases rates and percentiles.
- The watcher shares one thread with ingest, so it works in slices: per tick (30 s by default) it profiles requests for at most 2 s and prunes old data for at most 1 s. Measured on a laptop with 3-span requests, that profiles about 3,000 requests per second; deeper traces cost more. Above that a backlog builds and the watcher logs it. Raw OTLP ingest is not the limit (about 100,000 spans per second in a burst on the same machine).
- Spans that arrive after the settle time (`OBSURVE_SETTLE_MS`, 20 s) are not counted.
- Time spent inside one function with no child spans shows up as that span's self time; obsurve does not profile code.
- Comparison is at the operation level (spans), not per user, per tenant or per line of code.
- The agent-waste feature prices only models in its dated pricing table; other models show cost unknown.

## Security

- Set `OBSURVE_TOKEN` and every request must carry it. OTLP accepts only `Authorization: Bearer <token>`; the UI and API accept Bearer or HTTP Basic (any user name, token as the password). The `loop` client reads `OBSURVE_TOKEN` as well; prefer it to `--token`, which shows up in `ps` and shell history.
- `serve` binds to `127.0.0.1` by default. `--host 0.0.0.0` (or `OBSURVE_HOST`) exposes it; do that only with a token set.
- The token and Basic credentials travel in the clear over HTTP. Put a TLS reverse proxy in front before exposing the server beyond localhost.
- Span names, attributes and service names are treated as untrusted input. Webhooks to Slack-style URLs get a short text; any other webhook receives an incident summary and a link, never raw samples or span attributes (they can hold SQL and URLs).

## Configuration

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

## Also included

- **Agent waste.** For GenAI traces (`gen_ai.*` attributes) it finds retry and retrieval loops and counts the tokens they wasted, priced per model from a dated table. `loop agent:analyze <trace-id>`.
- **Telemetry firewall.** Reports high-cardinality metric attributes and PII-looking values, and can drop or redact at ingest through policies. `loop firewall:analyze`, `loop firewall:policy list|add <file>`.

Both read the local database directly.

## CLI

```
loop serve [--otlp-port --api-port --host --db]   run receiver, API, UI and watcher
loop demo [--no-serve] [--api-port] [--db]        replay synthetic traffic and print two incidents
loop status                                       services, deploy verdicts, recent incidents
loop why <INC-id | service> [--endpoint --env --baseline --candidate --since]
loop incidents                                    list incidents
loop incident:note <id> <text>                    add a note
loop deploys [service]                            deploys and their verdicts
loop agent:analyze <trace-id>
loop firewall:analyze
loop firewall:policy list|add <file>
```

`status`, `why`, `incidents`, `incident:note` and `deploys` talk to a running server (`--server` / `OBSURVE_URL`, `OBSURVE_TOKEN` or `--token`, which is visible in `ps` and shell history). Run the CLI as `node packages/cli/dist/index.js` or `npm run loop --`.

## Docker

```bash
OBSURVE_TOKEN=change-me docker compose up --build
```

Ports 4318 and 8080, data in the `obsurve-data` volume. Compose refuses to start without `OBSURVE_TOKEN`, since the container listens on all interfaces. CI builds the image on every push (`docker build .`, no registry push) but does not run it.

## Development

```bash
npm ci
npm run build
npm test            # core (jest) and web (vitest)
npm run e2e         # real processes, official OpenTelemetry SDK protobuf payloads
npm run demo
```

`packages/core` is the engine (receiver, storage, analysis, watcher, API), `packages/cli` the `loop` command, `packages/web` the UI. See [CONTRIBUTING.md](CONTRIBUTING.md). Design: [docs/superpowers/specs/2026-12-02-regression-detective-design.md](docs/superpowers/specs/2026-12-02-regression-detective-design.md); [docs/roadmap.md](docs/roadmap.md).

MIT
