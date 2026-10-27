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

### 1. 📊 Observability Git

**Version production state like code.**

```bash
$ loop diff snapshot-816 snapshot-817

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

Snapshot runtime behavior (dependencies, models, feature flags, p50/p95/p99, memory, CPU, error rates) as "production commits." When latency spikes, instantly see what changed.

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
$ loop hypothesis run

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

Record AI agent executions (goal/plan/model/memory/retrieval/tool calls) as OpenTelemetry GenAI-style spans. Detect agentic loops:
- Repeated tool calls with identical inputs
- Context explosion
- Retry/handoff loops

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

Intercept telemetry before storage, predict series explosion, flag PII (emails, IPs, tokens), and apply transform policies. Prevent:
- The "$100K telemetry bill" incident
- The "we leaked customer emails in metrics" incident

## Quick Start

### Using Docker (Recommended)

```bash
# Run the server
docker-compose up

# The following ports will be available:
# - 4318: OTLP receiver
# - 8080: REST API
# - 4173: Web UI (run `docker exec -it obsurve node packages/cli/dist/index.js ui`)
```

### From Source

```bash
# Clone repository
git clone https://github.com/sahanaa0420/obsurve.git
cd obsurve

# Install dependencies
npm install

# Build packages
npm run build

# Run demo
npm run demo

# Run tests
npm test

# Start OTLP receiver and API server
npx loop serve

# In another terminal, start web UI
npx loop ui
```

## New in v0.1

### 🎨 Web Timeline UI

Beautiful, polished dashboard for visualizing all obsurve features:

```bash
loop ui
# Opens at http://localhost:4173
```

- **Timeline page**: Production snapshots with visual diffs
- **Incidents page**: Causal chain visualization and hypothesis tournament results
- **Agent Traces page**: Flight recorder with loop detection and cost analysis
- **Firewall page**: Cardinality warnings and PII detection

### 🔌 OTLP Receiver

Real OpenTelemetry ingestion feeding the core engine:

```bash
loop serve
# Listens on http://localhost:4318
```

Supports:
- **OTLP/HTTP traces** with GenAI semantic conventions
- **OTLP/HTTP metrics** with automatic cardinality analysis
- **OTLP/HTTP logs** with severity parsing
- Automatic agent trace detection from GenAI spans
- Token counting and cost calculation

Configure your app:
```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
# Note: http/protobuf support is under development
```

### 📝 Additional CLI Commands

```bash
# Manage production snapshots
loop snapshot create
loop snapshot list
loop log  # Show production timeline

# Manage firewall policies
loop firewall:policy list
loop firewall:policy add <file>
```

## Installation

This project is currently available from source. To use it:

```bash
# Clone the repository
git clone https://github.com/sahanaa0420/obsurve.git
cd obsurve

# Install and build
npm install
npm run build

# Run commands
npx loop demo
npx loop serve
npx loop ui
```

### Run the Demo

```bash
loop demo
```

This runs a realistic synthetic scenario: a checkout latency incident caused by deployment 817, plus a looping agent trace. All five features demonstrated live in your terminal.

### Real Usage

```bash
# Initialize
loop init

# Create production snapshots
loop snapshot create

# Diff snapshots
loop diff prod@2024-01-15 prod@2024-01-16

# Analyze incidents
loop incident:analyze INC-2024-001

# Find similar past incidents
loop incident:match INC-2024-001

# Analyze agent traces
loop agent:analyze TRACE-2024-001

# Monitor telemetry cardinality
loop firewall:analyze
```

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

- `invoke_agent` — Agent invocation
- `invoke_workflow` — Workflow execution
- `plan` — Planning phase
- `retrieval` — Information retrieval
- `memory` — Memory operations
- `execute_tool` — Tool execution

Native OTLP ingestion. Works with your existing observability stack.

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
  core/           # Core engine (signals, intelligence, learning)
  cli/            # CLI tool
  sdk/            # Plugin SDK
  plugins/        # Built-in plugins
  demo/           # Demo scenario
  ui/             # Web UI (coming soon)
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

**[Documentation](docs/) • [Roadmap](docs/roadmap.md) • [Contributing](CONTRIBUTING.md) • [Discord](https://discord.gg/obsurve)**

Built with ❤️ by the obsurve team

</div>
