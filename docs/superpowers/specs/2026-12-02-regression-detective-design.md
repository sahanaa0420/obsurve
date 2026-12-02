# obsurve: Regression Detective — design

Date: 2026-12-02 · Status: approved by owner ("build it") · Branch: `regression-detective`

## Intent

obsurve becomes the tool that answers, on its own, **"why did this service get slower or start failing after the deploy?"** using only real OpenTelemetry traces. The owner's bar: a real system, not a demo. Every number it shows comes from ingested data; anything it cannot explain it says so.

It keeps the original "Loop Engineering" idea and makes each step real:

| Loop step | What obsurve does |
|---|---|
| Observe | Ingest OTLP/HTTP traces (exists today). |
| Understand | Learn per-endpoint, per-version behaviour: latency distribution, errors, and request *shape* (which downstream calls, how many, how long). |
| Hypothesize | On a new version, compare against the previous version span-by-span and attribute the added time/errors to specific operations. |
| Verify | When the next version ships, check the regression is gone and which cause was confirmed. |
| Learn | Store a structural fingerprint of the regression; match future regressions to past ones (Incident Genome on real history). |

Agent loop detection and the cardinality firewall stay as secondary features (bugs fixed, not expanded).

## The scenario it must deliver (acceptance story)

1. Setup: `loop serve`; the app sets `OTEL_EXPORTER_OTLP_ENDPOINT` and `service.version` in its resource attributes.
2. Normal traffic for version 816 builds a baseline automatically.
3. Version 817 appears in incoming traces → obsurve records a deploy and starts comparing 817 to 816.
4. Once enough requests exist and the change is statistically and practically significant, it opens `INC-000N` automatically (CLI, UI, optional webhook/Slack).
5. `loop why INC-000N` shows: the regression headline with sample sizes; "where the time went" — operations ranked by added time, each with evidence (calls/request, per-call latency, presence in slow vs fast requests, example trace ids); rejected explanations backed by data; what changed between versions (resource attributes, feature-flag evaluations); similar past incidents.
6. obsurve never acts on its own.
7. Version 818 ships (or 817 is rolled back) → once 817 stops serving, obsurve compares what is now served to the frozen 816 baseline and marks the incident **fixed** (with the confirmed cause) or **rolled back**, or notes it is still regressed.
8. A later, structurally similar regression in another service links back to the earlier incident and its fix note.

`loop demo` produces this whole story by generating realistic OTLP traffic and running it through the *same* ingest → detect → explain → verify pipeline. No hand-written incidents or evidence anywhere.

## Goals

- Automatic deploy detection from `service.version` (resource attribute), per service and `deployment.environment` (default `default`).
- Automatic, statistically sound regression detection per endpoint: latency (whole distribution and tail) and error rate.
- Exact, additive attribution of added latency to operations via **critical-path analysis**, so "explained X of Y" is true by construction.
- Data-driven hypotheses and data-driven rejections; nothing hardcoded.
- Verification on the next version; incident lifecycle `open → fixed | rolled_back` (or "still regressed in <version>" noted while open).
- Incident Genome on real findings; similar-incident matching across services.
- One process: `loop serve` runs OTLP receiver, API, web UI and the watcher.
- Production-ready basics: WAL mode, retention, optional auth token, webhook notifications, bounded query cost.
- Honest messages: "not enough data yet (40 requests)", "time added inside X's own code".

## Non-goals (this round)

- gRPC OTLP (4317), metrics-based anomaly detection without traces, multi-tenant/SSO/RBAC, LLM-written narratives, auto-rollback or any automatic action, a hosted offering, npm publishing.

## Anti-goals (failure even if it "works")

- Any number, evidence item or hypothesis not derived from ingested data.
- Alert spam: flagging noise as regressions. A missed tiny regression is better than a false incident.
- Claiming a cause the data does not support; overstating certainty.
- An analysis that can take the server down (unbounded scans on large DBs).

## Approaches considered

1. **Deploy regression detective (chosen).** Builds on what exists (OTLP ingest, snapshots/diff idea, hypothesis + genome concepts), makes each real. Differentiated: local-first, automatic "what changed and why" after deploys.
2. Telemetry bill cutter (proxy that drops costly/PII data before a paid vendor). Clear money story but narrow and no reasoning. Rejected by owner direction.
3. Agent waste finder (cost of AI-agent loops). Real but crowded (Langfuse, Arize, LangSmith). Owner wanted something else; kept as a secondary feature.

Deployment model (builder's call, stated to owner): **always-on next to production**, so it sees real deploys. Hence retention, auth, notifications, single process.

## Design

### Capacity and sampling (builder's calls)

- Target: one `loop serve` on one machine for a small-to-mid fleet, up to ~1,000 spans/s sustained. Above that, use head sampling. Stated in the README.
- obsurve needs **unsampled or head-sampled** traces (head sampling keeps rates and percentiles unbiased). Tail-sampled traces ("keep all errors and slow ones") inflate error rates and percentiles; the README says so plainly. No weighting by sampling probability this round.

### Storage (SQLite, better-sqlite3)

Two tiers so analysis stays fast and storage stays bounded:

- `PRAGMA journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout`.
- **Raw spans** (`spans` table) replace trace rows in `signals` (metrics/logs stay in `signals`):
  `trace_id, span_id, parent_span_id, service, version, environment, name, kind, start_ms, end_ms, duration_ms, is_error, is_entry, endpoint, category, attributes (JSON), events (JSON), profiled (0/1)`; PK `(trace_id, span_id)`; indexes on `(trace_id)`, `(start_ms)`, `(is_entry, profiled, end_ms)`. Short retention: `OBSURVE_SPAN_RETENTION_HOURS` (default 48). Used for profiling and example waterfalls only.
- **Requests** (`requests` table): one compact row per entry span once its trace has settled: `trace_id, span_id, service, environment, version, endpoint, start_ms, duration_ms, is_error, profile (JSON: op → [criticalMs, calls, totalMs, errors, category])`; indexes on `(service, environment, endpoint, version, start_ms)`, `(start_ms)`. Retention `OBSURVE_RETENTION_DAYS` (default 14). All statistics and comparisons read this table, never raw spans.
- Profiling: each watcher tick profiles entry spans whose `end_ms` is more than the settle time (default 20 s) in the past and not yet profiled (bounded batch per tick). Spans arriving after settle are not added to that request's profile (documented).
- `deploys` table: `service, environment, version, baseline_version, first_seen_ms, last_seen_ms, resource (JSON, noise keys removed)`; unique `(service, environment, version)`.
- `flag_evaluations` table: `service, environment, version, key, variant, count`, aggregated at ingest from `feature_flag.evaluation` span events.
- `incidents` table keeps its columns; the richer incident lives in the JSON `data` column. Sequential ids `INC-0001`. An incident **freezes** what it needs to stay useful after retention: the baseline sample (≤ 2,000 durations + error flags), per-operation baseline stats, and the spans of its example traces. Verification and `why` on an incident work after raw data is gone.
- Ingest writes each OTLP export request in one transaction.
- Delete unused tables/code: `snapshots`, `hypotheses`, `cardinality_reports`, `MigrationRunner`. Schema version tracked with `PRAGMA user_version`; old DBs keep working (new tables created if missing; old trace rows in `signals` are ignored).
- Retention pruning runs a few small rowid batches per watcher tick under a time budget (and yields between them) so it never stalls ingest; profiling likewise runs in batches under a per-tick time budget. Deploys, flags and incidents are kept; agent traces follow the request retention.

### Ingest additions (in the existing OTLP receiver)

Per span, computed once at ingest:
- `service` = resource `service.name` (default `unknown`), `version` = resource `service.version` (default `unversioned`), `environment` = resource `deployment.environment.name` or `deployment.environment` (default `default`).
- `is_entry` = no parent, or `kind` SERVER(2) / CONSUMER(5).
- `endpoint` (entry spans only) = `"{method} {http.route}"` when `http.route` exists (method from `http.request.method` or `http.method`), else the span name.
- `category` = `db.system.name`/`db.system` value (e.g. `redis`, `postgresql`), else `http` (client spans with an HTTP method), `rpc` (`rpc.system`), `messaging` (`messaging.system`), `llm` (any `gen_ai.*`), else `internal`.
- `is_error` = status code ERROR.
- First time a `(service, environment, version)` is seen → insert into `deploys` with its resource attributes. `last_seen_ms` updated in batches (in-memory cache, not per span).
- **Baseline version** of a deploy = the version of that service/env with the **most requests in the hour before the new version first appeared** (picks the stable version, not a short-lived canary). Set once enough requests are profiled; `unversioned` services have no deploys (use `why --since`).
- Overlapping versions (canary, rolling deploy) are normal: comparisons use baseline requests from the same period the candidate is live (plus the hour before), which also controls for time of day.

### Request profile (per entry span, computed once at profiling time, stored in `requests`)

Built from the entry span's subtree within its trace (descendants up to, but not across, another entry span of the *same* service; downstream services' spans are included and labelled `service › op`):
- **Critical path attribution**: walk from the entry span's end backwards; time not covered by a child on the critical path is the parent's *self time*. Each request's attributions sum exactly to its duration. Parallel calls off the critical path get no blame.
- Per operation key: critical-path ms, call count, total ms, error count.
- Operation key = span name (prefixed with service if different from the endpoint's service); entry span self time is keyed `self:<endpoint>`.
- More than 200 distinct keys per comparison → rarest folded into `other`.

### Comparison engine (`why`)

Input: two request sets for the same service + endpoint (baseline, candidate), chosen by version (default) or by time split (`--since`). Each side capped (default 2,000 most recent requests within the window) to bound cost.

Output (`Analysis`):
- Headline: p50/p95/p99, mean, error rate, throughput (req/min) for both sides, sample sizes, significance.
- **Findings** (the hypothesis tournament, all from data), ranked by added mean critical-path time (errors ranked by added error rate):
  - `new_operation`: op present in ≥ 50% of candidate requests and ≤ 5% of baseline.
  - `more_calls`: calls/request ratio ≥ 1.5 and per-call latency within ±25%.
  - `slower_calls`: per-call latency ratio ≥ 1.3 (and calls/request roughly unchanged).
  - `new_errors`: op error rate up ≥ 1 percentage point and significant.
  - `self_time`: added time inside the endpoint's own code.
  - `removed_operation`: op gone (context for the reader).
  Each finding carries: impact ms and share of the total delta, baseline vs candidate numbers, presence in slow vs fast candidate requests (slow = above baseline p95), and example trace ids (slowest-but-typical candidate, median baseline).
- **Rejected explanations**, each with the data that rules it out: "<op> got slower" when only call count rose; "more traffic" when throughput is flat; "CPU/memory pressure" when ingested `*cpu*`/`*memory*` utilization metrics for that service are flat (skipped if no such metrics); "errors" when error rate is flat.
- **Explained**: sum of finding impacts vs total mean delta (100% by construction once `self_time` is included; findings below 2% share are folded into "other small changes").
- **What changed**: resource attribute diff between versions (excluding noisy keys such as `service.instance.id`, `host.*`, `process.pid`), and feature-flag evaluation diff from OTel `feature_flag.evaluation` span events (`feature_flag.key`, variant from `feature_flag.result.variant` or `feature_flag.variant`).

### Detection (the watcher, inside `loop serve`)

Every 30 s (configurable), after profiling settled requests, for each deploy first seen in the last 24 h that has a baseline version (all reads from `requests`):
- For each endpoint with ≥ `minRequests` (default 50) candidate requests and ≥ 50 baseline requests:
  - **Latency**: regression if (Mann–Whitney U one-sided p < 0.001 **and** median up ≥ 20% and ≥ 5 ms) **or** (tail test: share of candidate requests slower than baseline p95 is significantly > 5% — p = max(binomial vs 5%, two-proportion vs the baseline's own exceedance count) < 0.001, because the baseline p95 is itself a noisy estimate — **and** Mann–Whitney p < 0.01 **and** share ≥ 10% **and** p95 up ≥ 20% and ≥ 5 ms). The plain binomial rule flagged 2 of 200 identical-distribution pairs, which violates the no-alert-spam anti-goal.
  - **Errors**: two-proportion z-test p < 0.001 **and** error rate up ≥ 1 percentage point.
  - If regressed and no open incident exists for (service, env, endpoint, candidate version): run the comparison engine, create an incident (severity from magnitude: p95 ×≥3 or error +10pp → critical, ×≥2 or +5pp → high, else medium), compute fingerprint + similar incidents, send webhook.
  - Deploy check results stored per endpoint (`watching`, `healthy`, `regressed`, `insufficient_data`) for the UI and `loop status`.
- **Verification** (no version ordering needed; version strings are often SHAs): an open incident is checked once the bad version has stopped serving that endpoint, meaning it is absent from the endpoint's newest 200 requests (data time, so replayed data and clock skew behave) while ≥ `minRequests` newer requests exist. The requests now being served are compared with the incident's **frozen baseline**:
  - Recovered (no regression by the same tests, p95 within +10% of baseline, and error rate no more than 1 percentage point above baseline) and the dominant serving version is the baseline version → `rolled_back`.
  - Recovered on a different version → `fixed`, with confirmed causes = the findings whose operations returned to baseline levels.
  - Not recovered → stays `open` with a note "still regressed in <version>".
  While the bad version still serves traffic, the incident stays open.
- Sequential-testing note: repeated checks inflate false positives; the strict alpha plus practical-effect thresholds keep this acceptable. Marked `ponytail:` in code with the upgrade path (sequential/always-valid tests).
- Retention pruning runs hourly from the same loop.

### Incident Genome (learn)

- Causal chain per incident: `deploy` → one node per finding (type = `<finding kind>:<category>`, e.g. `new_operation:redis`, `more_calls:postgresql`) → `latency_regression` / `error_regression`.
- Existing `IncidentGenome` fingerprint + similarity reused, comparing against past incidents excluding siblings from the same deploy (same service, environment and candidate version). Similar incidents (> 0.5) are shown with their service, status, fix version and latest note, resolved at read time.
- `loop incident:note <id> <text>` (and API) records what the humans did ("reverted cache config"); shown on future matches.

### Notifications

`OBSURVE_WEBHOOK_URL`: POST on incident opened and verified. Slack incoming-webhook URLs (host `hooks.slack.com`) get `{ text }`; any other URL gets `{ event, text, incident: IncidentSummary, url }`, never samples or span attributes (they can hold SQL and URLs); receivers fetch details through the API. Failures are logged, never block ingest.

### Security

- `OBSURVE_TOKEN` (optional). When set: OTLP requires `Authorization: Bearer <token>`; UI/API accept Bearer or HTTP Basic with password = token (browser prompts natively). Unset → open (local use), with a startup warning when not bound to localhost.
- Remove `Access-Control-Allow-Origin: *` (UI is same-origin).
- Bounded request sizes and query sizes as today.

### API (served by `loop serve` on the UI/API port, default 8080)

`GET /api/status` (services, latest deploys + verdicts, open incident count) · `GET /api/deploys` · `GET /api/incidents` · `GET /api/incidents/:id` · `POST /api/incidents/:id/note` · `GET /api/compare?service&endpoint&baseline&candidate|since` · `GET /api/traces/:traceId/spans` (waterfall) · existing `/api/traces` (agent), `/api/firewall/*`, `/api/health`. `/api/snapshots` removed.

### CLI

The detective commands (`status`, `why`, `incidents`, `deploys`, `incident:note`) talk to the API at `OBSURVE_URL` / `--server` (default `http://localhost:8080`) with `OBSURVE_TOKEN`, so they work from a laptop against a server or container. One code path. `agent:analyze` and `firewall:*` keep reading the local DB this round (run them on the server host).

- `loop serve` — OTLP (4318) + UI/API (8080) + watcher. Flags/env for ports, `--host`.
- `loop status` — services, latest deploys and verdicts, open incidents.
- `loop why <INC-id>` or `loop why <service> [--endpoint E] [--baseline V] [--candidate V] [--since TIME]`.
- `loop incidents`, `loop incident:note <id> <text>`, `loop deploys [service]`.
- `loop demo` — real-pipeline story in its own database (`~/.obsurve/demo.db`, never the real one): generates OTLP traffic over the last few hours (checkout 816 → 817 regression → 818 fix; payments 222 → 223 with the same pattern), feeds it through the receiver, runs watcher ticks between phases, prints the story, then serves the UI on that database (`--no-serve` for CI). Its only scripted "human" input is the fix note on the first incident, labelled as demo data.
- Kept: `agent:analyze`, `firewall:analyze`, `firewall:policy`.
- Removed: `snapshot`, `log`, `diff`, `incident:analyze`, `incident:match`, `ui` (UI now served by `serve`).

### Web UI

Served by `loop serve`. Pages:
- **Overview** (home): services, latest deploy per service with verdict badge, open incidents.
- **Incident**: headline; latency distribution baseline vs candidate; "where the time went" (ranked bars with explained total); findings with evidence; rejected explanations; what changed; similar incidents; verification state; side-by-side waterfalls of example traces; note field.
- **Deploys**: per-service deploy history with per-endpoint verdicts.
- Agent traces and Firewall pages kept (secondary nav). Timeline (snapshots) page removed.

### Secondary-feature fixes

- Agent cost: per-model pricing table (input/output per 1M tokens, dated, overridable via `OBSURVE_PRICING` JSON file); unknown models show tokens but cost `unknown` instead of a guess; one cost path (no overwrite in `LoopDetector`); input/output tokens kept separately.
- Context-explosion detector: based on growth of *input tokens per LLM call* within a trace (monotonic growth past a threshold), not a running sum across spans; wasted tokens = input tokens beyond the first call's context in the flagged calls, no invented 70%.
- `LoopDetector` must not sort `trace.spans` in place.

### Deleted

Hardcoded hypothesizers and `Judge`, `snapshot.ts`, `diff.ts` (replaced by comparison engine), plugin registry + `packages/plugins/cache-detector` (never loaded), `MigrationRunner`, demo-written incidents/snapshots, Timeline page, docs describing removed commands (README and quickstart rewritten).

## Testing

- Unit: statistics (Mann–Whitney, binomial tail, two-proportion — against known values), critical path (sequential, parallel, nested, overlapping, clipped children), profile building, each finding/rejection rule, detection thresholds (no incident on identical distributions over many random seeds), verification, genome similarity, pricing, context explosion.
- Integration: ingest real OTel-SDK protobuf traces for two versions via the receiver → watcher tick → incident with the expected top finding → third version → verified.
- E2E (`scripts/e2e.sh`): same story through `loop serve` + CLI + API + UI HTML served, using the official OTel SDK serializers.
- False-positive guard: a test that runs detection across many same-distribution version pairs and asserts zero incidents.

## Left to the builder

File/module boundaries inside `packages/core`, exact UI styling (keep the dark theme, make it sharp and readable), statistic implementation details, demo traffic shapes, exact CLI formatting, pricing table contents (must be dated and sourced).

## Amendments during build (controller rulings)

- Deploy verdict: `regressed` if any checked endpoint regressed; `healthy` if at least one endpoint is healthy and none regressed (endpoints without enough traffic are listed separately as not judged); otherwise `watching`, and "not judged" once the 24 h window has passed.
- Agent-cost pricing matches a model only by exact name or name plus a date suffix; unlisted variants show "cost unknown".
- `/api/status` reports the version currently serving most traffic (newest 200 requests), not the newest deploy, and is cached for 10 s.
- Indexes back every hot query (no full-table scans or temp sorts on `requests`), guarded by a query-plan test.
