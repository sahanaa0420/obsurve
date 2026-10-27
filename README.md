# obsurve

**Loop Engineering: A runtime that learns how software behaves.**

<div align="center">

```
OBSERVE → UNDERSTAND → HYPOTHESIZE → EXPERIMENT → DECIDE → SIMULATE → ACT → VERIFY → LEARN
    ↑                                                                                    ↓
    └────────────────────────────────────────────────────────────────────────────────────┘
```

[![CI](https://github.com/sahanaa0420/obsurve/workflows/CI/badge.svg)](https://github.com/sahanaa0420/obsurve/actions)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.3-blue)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

</div>

## The Problem

Traditional observability is broken. You instrument systems, emit telemetry, store it in dashboards, and then... humans stare at graphs trying to find patterns. The feedback loop is:

1. System behaves
2. Telemetry emitted
3. Human investigates (maybe)
4. Human hypothesizes (slowly)
5. Human tests hypothesis (if they have time)
6. Eventually someone maybe learns something

**This doesn't scale.**

## The Solution: Loop Engineering

obsurve introduces **Loop Engineering** — a new category where systems don't just emit telemetry, they actively reason about their own behavior. Software that observes, understands, and learns from itself.

### Core Primitives

Instead of `log()`, `metric()`, `span()`, obsurve provides:

- **`observe()`** — Capture runtime behavior structurally
- **`reason()`** — Build causal understanding
- **`experiment()`** — Test hypotheses with evidence
- **`act()`** — Take informed action
- **`verify()`** — Prove actions worked
- **`learn()`** — Encode knowledge for reuse

## Five Flagship Features

> The terminal transcripts below are **illustrative** (shortened, example IDs and numbers). Run `loop demo` to see the real output. Commands are shown as `loop ...`; see [Running the CLI](#running-the-cli) for how to invoke it from a source checkout.

### 1. 📊 Observability Git

**Version production state like code.**

```bash
$ loop diff snap-1700000000000 snap-1700000600000

Deployment:
  version: 816 → 817

Dependencies:
  + redis@4.6.7

Feature Flags:
  ~ experimental_cache: false → true

Metrics:
  latency.p99: 200ms → 2000ms (+1800ms)
  throughput: 1000 → 850 rps (-150)
```

Snapshot runtime behavior as "production commits." `loop snapshot create` derives latency p50/p95/p99, error rate, availability and throughput from the spans you have ingested, CPU/memory from ingested `*cpu*`/`*memory*` utilization metrics, and models from ingested agent traces (all zero if nothing was ingested). Dependencies and feature flags are not collected yet. `loop diff` compares two snapshots.

### 2. 🧬 Incident Genome

**Match incidents by structural similarity, not keywords.**

```bash
$ loop incident:match INC-2024-001

🧬 Structural Match:
   Resembles Incident #812 (2024-09-15) — 91% similarity
   Pattern: cache_miss_storm

Causal Chain:
   deployment_change → cache_config_error → cache_miss_spike → 
   db_query_increase → pool_saturation → latency_spike → slo_violation
```

Convert incidents into causal graphs and fingerprint their structure. When a new anomaly appears, obsurve tells you: "This looks 91% like Incident #812" with evidence.

### 3. 🤔 Hypothesis Tournament

**Multiple agents compete with evidence. No claim without receipts.**

```bash
# shown by `loop demo` (there is no standalone `loop hypothesis` command yet)
✅ WINNER: Cache configuration error
   Agent: CacheHypothesizer
   Confidence: 85%
   Evidence:
     → config/cache.yaml changed in deployment 817
     → cache.miss_rate: 5% → 89% (spike)
     → cache.hit_rate: 95% → 11% (drop)

⚠️  Runner-up: Database pool saturation
   Agent: ResourceHypothesizer
   Confidence: 75%
   Note: Likely consequence, not root cause

❌ Rejected: Model inference slowdown
   Reason: Insufficient evidence
```

Multiple hypothesis agents (deterministic by default, LLM-optional) propose causes with confidence scores. Each must link to supporting evidence or is labeled **UNVERIFIED HYPOTHESIS**. A judge picks the winner based on evidence quality.

### 4. 🤖 Agent Flight Recorder + Loop Detector

**Make AI agents observable. Detect wasted tokens and money.**

```bash
$ loop agent:analyze TRACE-2024-001

🤖 Agent Flight Recorder:
   Goal: Investigate cache miss spike
   Model: gpt-4
   Total tokens: 28,400
   Wasted tokens: 23,800 (84%)
   Total cost: $0.852
   Wasted cost: $0.714 (84%)

⚠️  LOOP DETECTED: Retrieval Loop
   Description: Same retrieval query executed 7 times
   Query: "cache.miss_rate"
   Wasted: 23,800 tokens, $0.71

💡 Recommendation: Implement retrieval caching
```

Record AI agent executions (goal/model/retrieval/tool calls) from OpenTelemetry GenAI-style spans. Detect agentic loops:
- Repeated tool calls with identical inputs
- Repeated identical retrieval queries
- Retry loops (the same span repeated 3+ times back to back)
- Context explosion

Save money. Debug failures.

### 5. 🛡️ Cardinality Firewall

**Inspect telemetry before storage. Prevent disasters.**

```bash
$ loop firewall:analyze

🛡️  Cardinality Firewall Report:

🚨 CRITICAL: High cardinality detected: 10,000 unique values
   Metric: http.request.duration
   Attribute: session_id
   → Remove "session_id" from metrics or use bucketing

🚨 CRITICAL: Potential PII detected in attribute values
   Metric: cache.operations
   Attribute: user_email
   → Redact or remove PII from "user_email"

📈 Projection:
   Current series: 2,400
   Projected series: 24,000 (+900%)
   Cost impact: $2.14/month → $21.40/month
```

Analyze ingested metrics and log attributes for series explosion and likely PII (emails, IPs, UUIDs, and attributes named like `user`/`session`/`email`/`ip`), and apply stored policies (`drop`, `sample`, `redact`) to metric and log attributes at ingest time, before they are written to the database. Prevent:
- The "$100K telemetry bill" incident
- The "we leaked customer emails in metrics" incident

## Quick Start

### From Source (tested path)

Requires Node.js >= 18 (CI uses 20).

```bash
git clone https://github.com/sahanaa0420/obsurve.git
cd obsurve
npm install
npm run build

npm run demo        # synthetic scenario, writes to ~/.obsurve/data.db (or $OBSURVE_DB_PATH)
npm test            # unit tests (core: jest, web: vitest)
npm run e2e         # full end-to-end check: bash scripts/e2e.sh (uses a temp DB and free ports)

# Terminal 1: OTLP receiver (:4318) + API (:8080)
node packages/cli/dist/index.js serve
# Terminal 2: web UI (:4173), proxies /api to the API above
node packages/cli/dist/index.js ui
```

### Running the CLI

The `loop` binary is `packages/cli/dist/index.js` (the workspace bin is not linked into `node_modules/.bin`, so `npx loop` does not work). Use any of:

```bash
node packages/cli/dist/index.js <command>     # from the repo root, or with an absolute path from any directory
npm run loop -- <command>                     # from the repo root
alias loop="node $PWD/packages/cli/dist/index.js"
```

### Docker

`Dockerfile` / `docker-compose.yml` run `loop serve` and expose 4318 (OTLP), 8080 (API) and 4173 (UI). The UI is started separately with `docker exec obsurve node packages/cli/dist/index.js ui`. The Docker setup is not exercised by CI or `scripts/e2e.sh`.

## New in v0.1

### 🎨 Web Timeline UI

A React dashboard (built into `packages/web/dist` by `npm run build`) served by `loop ui`:

```bash
loop serve            # API + OTLP receiver (the UI reads its data from here)
loop ui               # http://localhost:4173, works from any directory
loop ui --port 5000 --api-url http://localhost:9090
```

`loop ui` serves the built static files and proxies `/api/*` to the API server (default `http://localhost:8080`, override with `--api-url` or `OBSURVE_API_URL`). It exits with an error if the web package has not been built. Port can also be set with `OBSURVE_UI_PORT`.

- **Timeline page**: Production snapshots
- **Incidents page**: Causal chain of the selected incident
- **Agent Traces page**: Agent traces with detected loops and wasted tokens/cost
- **Firewall page**: Cardinality warnings and PII detection for ingested metrics and logs

### 🔌 OTLP Receiver

```bash
loop serve                                   # OTLP/HTTP on :4318, API on :8080
loop serve --otlp-port 14318 --api-port 18080   # or OBSURVE_OTLP_PORT / OBSURVE_API_PORT
```

`loop serve` shuts down cleanly (closes both servers and the database) on SIGINT/SIGTERM.

Supports OTLP/HTTP on `/v1/traces`, `/v1/metrics` and `/v1/logs`:
- **Encodings**: `application/json` and `application/x-protobuf` (decoded with the official `opentelemetry-proto` v1.5.0 schema vendored in `packages/core/proto`); request bodies may be gzip-compressed (`Content-Encoding: gzip`). Not supported: gRPC (port 4317).
- **Traces**: all spans are stored as signals. Traces carrying `gen_ai.*` attributes also become agent traces (spans from several requests of one trace are merged); tokens are summed from `gen_ai.usage.input_tokens`/`output_tokens`, loops and wasted tokens are computed at ingest, and cost is a rough estimate (flat per-token rates, not provider pricing). Span type comes from `gen_ai.operation.name` or the leading word of the span name (`invoke_agent`, `execute_tool`, `retrieval`, ...).
- **Metrics**: gauge, sum, histogram, exponential histogram and summary data points are stored one signal per point and fed to the cardinality firewall.
- **Logs**: stored with severity, body and attributes; attributes are fed to the firewall (the log body is not scanned for PII).
- int64 values are converted to JS numbers (precision is lost above 2^53).
- Malformed or undecodable bodies get HTTP 400.

Configure your app (exporters append `/v1/traces` etc. to the endpoint):
```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf   # or http/json
```

### 📝 Additional CLI Commands

```bash
loop snapshot create        # snapshot derived from stored signals (see Observability Git)
loop snapshot list
loop log                    # production timeline (snapshots)

loop firewall:analyze       # cardinality + PII report over stored metrics/logs
loop firewall:policy list
loop firewall:policy add policy.json   # exits non-zero if the file is missing/invalid
```

A policy file looks like:

```json
{ "name": "redact-pii", "condition": { "type": "pii" }, "action": { "type": "redact" } }
```

`condition.type`: `cardinality` (with optional `threshold`) | `pii` | `cost` | `pattern`; `action.type`: `drop` | `sample` (with `rate` 0..1) | `redact` | `alert`. Policies are stored in the database and applied by `loop serve` to every metric/log attribute set it ingests afterwards. Currently only the `cardinality` and `pii` conditions and the `drop`, `sample` and `redact` actions have an effect (`cost`/`pattern`/`alert` are accepted but do nothing).

## Installation

This project is currently available from source only (see [Quick Start](#quick-start)). The package is not published to npm.

### Run the Demo

```bash
npm run demo        # or: node packages/cli/dist/index.js demo
```

This runs a synthetic scenario: a checkout latency incident caused by deployment 817, plus a looping agent trace, and stores the results in the database.

### Real Usage

```bash
# Snapshots (IDs look like snap-<unix ms>)
loop snapshot create
loop snapshot list
loop diff snap-1700000000000 snap-1700000600000

# Incidents (the demo creates INC-DEMO-001)
loop incident:analyze INC-DEMO-001
loop incident:match INC-DEMO-001

# Agent traces (use a trace id shown in the UI / GET /api/traces)
loop agent:analyze <trace-id>

# Telemetry cardinality
loop firewall:analyze
```

Data location: `$OBSURVE_DB_PATH`, default `~/.obsurve/data.db`.

### Testing

```bash
npm test                                  # turbo: core (jest) + web (vitest)
cd packages/core && npx jest --runInBand --detectOpenHandles
npm run e2e                               # bash scripts/e2e.sh
```

Protobuf tests and `scripts/e2e.sh` build their payloads with the official OpenTelemetry SDK and `@opentelemetry/otlp-transformer` serializers (`packages/core/test-support/otlp-fixtures.js`), not with obsurve's own schema. Core tests bind ephemeral ports (port 0) and use temporary or in-memory databases.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                         CLI / UI                            │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│                      Loop Engine                            │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐   │
│  │ Signals  │→ │Intelligence│→ │Experiments│→ │  Actions │   │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘   │
│       ↑              │              │              │        │
│       │              ▼              ▼              ▼        │
│       │         ┌──────────────────────────────┐           │
│       │         │   Learning & Knowledge       │           │
│       └─────────┤        Storage               │           │
│                 └──────────────────────────────┘           │
└─────────────────────────────────────────────────────────────┘
```

**Modular core** with plugin SDK. Extend obsurve with custom:
- Signal collectors
- Hypothesis agents
- Detectors
- Actions

```typescript
// @obsurve/plugin-cache-detector
export default definePlugin({
  name: 'cache-detector',
  signals: ['metrics', 'logs'],
  detectors: [cacheAnomalyDetector],
  hypothesizers: [cacheHypothesizer],
  actions: [flushCacheAction]
});
```

## Roadmap: The Full Vision

### ✅ Phase 1: v0 (Current)
- [x] Observability Git
- [x] Incident Genome
- [x] Hypothesis Tournament
- [x] Agent Flight Recorder + Loop Detector
- [x] Cardinality Firewall

### 🚧 Phase 2: Advanced Loop Engineering
- [ ] **Production Time Machine** — Replay production traffic against old versions
- [ ] **Counterfactual Debugger** — "What if we hadn't deployed v817?"
- [ ] **Shadow Reality** — Run experiments in parallel universe
- [ ] **Self-Healing With Proof** — Auto-remediate + verify it worked
- [ ] **Telemetry Economics** — Cost-aware sampling, ROI analysis
- [ ] **Architecture Drift Detection** — Detect when deployed system diverges from design
- [ ] **Prompt Regression Observatory** — Track LLM prompt performance over time
- [ ] **SLO Autogenesis** — Generate SLOs from observed behavior
- [ ] **Reliability Knowledge Graph** — Encode operational knowledge as graph
- [ ] **Software Nervous System** — Full closed-loop autonomy

### 🎯 Phase 3: Enterprise
- [ ] Multi-tenant
- [ ] SSO, RBAC
- [ ] Compliance (SOC2, GDPR)
- [ ] Enterprise integrations (PagerDuty, Jira, Slack)
- [ ] Hosted offering

## OpenTelemetry Integration

obsurve is built on **OpenTelemetry** and aligns with the [GenAI semantic conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/):

Agent span types recognised: `invoke_agent`, `invoke_workflow`, `plan`, `retrieval`, `memory`, `execute_tool` (from `gen_ai.operation.name` or the span name).

OTLP/HTTP ingestion (JSON and protobuf) works with standard OpenTelemetry exporters; gRPC is not supported.

## Why obsurve?

### For Developers
- Debug production faster
- Understand what changed
- Learn from past incidents
- Optimize AI agent costs

### For SREs
- Structural incident matching
- Evidence-based root cause analysis
- Prevent telemetry explosions
- Cost control

### For AI Engineers
- Observe agent behavior
- Detect and fix loops
- Track token/cost waste
- Improve agent efficiency

## Contributing

obsurve is **open source** and welcomes contributions!

```bash
# Clone the repo
git clone https://github.com/sahanaa0420/obsurve.git
cd obsurve

# Install dependencies
npm install

# Build
npm run build

# Run tests
npm test

# Run demo
npm run demo
```

### Project Structure

```
packages/
  core/           # Core engine, OTLP receiver, API, storage, vendored OTLP protos
  cli/            # `loop` CLI
  web/            # Web UI (React + Vite)
  plugins/        # Built-in plugins (cache-detector)
  demo/           # Demo scenario
scripts/e2e.sh    # End-to-end validation
```

## License

MIT License - see [LICENSE](LICENSE)

## Philosophy

**Observability isn't about storing telemetry. It's about systems understanding themselves.**

Traditional observability treats telemetry as data to be stored and queried by humans. Loop Engineering treats telemetry as **feedback** — systems observe their own behavior, reason about it, form hypotheses, test them, learn, and improve.

The future of software is **self-aware systems** that learn from experience.

obsurve is the first step.

---

<div align="center">

**[Documentation](docs/) • [Roadmap](docs/roadmap.md) • [Contributing](CONTRIBUTING.md)**

Built with ❤️ by the obsurve team

</div>
