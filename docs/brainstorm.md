> Historical: the original v0 vision. Current design: docs/superpowers/specs/2026-12-02-regression-detective-design.md

# obsurve Brainstorm: Loop Engineering

## The Core Insight

**Traditional observability is broken**. We instrument systems, emit telemetry, store it, visualize it, and then... humans stare at dashboards trying to find patterns. The feedback loop is:
1. System behaves
2. Telemetry emitted
3. Human investigates (maybe)
4. Human hypothesizes (slowly)
5. Human tests hypothesis (if they have time)
6. Eventually someone maybe learns something

**The revolution**: Close the loop. Software should observe, understand, and learn from itself.

## The Vision: Loop Engineering

A new category where systems don't just emit telemetry—they actively reason about their own behavior. The loop:

```
OBSERVE → UNDERSTAND → HYPOTHESIZE → EXPERIMENT → DECIDE → SIMULATE → ACT → VERIFY → LEARN
    ↑                                                                                    ↓
    └────────────────────────────────────────────────────────────────────────────────────┘
```

### Core Primitives

Instead of `log()`, `metric()`, `span()`, we provide:
- `observe()` — capture runtime behavior
- `reason()` — structural understanding of what's happening
- `experiment()` — test hypotheses with evidence
- `act()` — take action based on learning
- `verify()` — prove actions worked
- `learn()` — encode knowledge for reuse

## Challenging Assumptions

### ❌ "Observability = Telemetry Storage"
**Wrong.** Observability should mean the system can observe *itself* and learn. Storage is just infrastructure.

### ❌ "Humans should investigate incidents"
**Partial.** Humans should make final decisions, but machines should do the groundwork: structural analysis, hypothesis generation, evidence gathering, pattern matching.

### ❌ "More metrics = better observability"
**Dangerous.** More often = cardinality explosion, cost explosion, PII leaks. We need **intelligent telemetry**—know what to keep and what to drop.

### ❌ "Observability tools are for ops teams"
**Limiting.** Developers, AI agents, and even the running software itself should be first-class consumers.

### ❌ "Each incident is unique"
**False.** Incidents have structural patterns. `deployment → cache miss → DB saturation → latency` is a *pattern* that recurs. We should match by structure, not keywords.

## v0 Scope: Five Flagship Features

We can't build everything at once. These five features demonstrate the core thesis with working, impressive code:

### 1. Observability Git
**Thesis:** Production state should be versioned like code.

**What it does:**
- Snapshot runtime behavior as "production commits"
- Each commit captures: dependencies, model versions, feature flags, traffic patterns, p50/p95/p99 latencies, memory, CPU, error rates
- `loop diff prod@A prod@B` shows what changed between deployments
- `loop log --production` shows production timeline

**Why it matters:** When latency spikes, instantly see what changed: "deployment 817 added 3 new dependencies, bumped model from v2 to v3, enabled flag `experimental_cache`"

**Technical approach:**
- Define `ProductionSnapshot` schema
- Collectors gather data (could be OTLP, Prometheus scrape, k8s API)
- Store snapshots with commit-like hashes
- Diff engine compares snapshots structurally
- CLI renders diffs

### 2. Incident Genome
**Thesis:** Incidents have structural DNA. Match by causal graph similarity, not text search.

**What it does:**
- Convert incidents into causal graphs: `A → B → C → D`
- Fingerprint the structure (graph isomorphism)
- When new anomaly detected, find similar past incidents
- "This looks 91% like Incident #812" with visual graph comparison

**Why it matters:** You've seen this before. System tells you immediately, with evidence.

**Technical approach:**
- Define `CausalChain` as directed graph
- Build graph from telemetry: correlations, time ordering, domain heuristics
- Graph similarity algorithm (subgraph matching, edit distance)
- Store incident fingerprints
- Real-time matching

### 3. Hypothesis Tournament
**Thesis:** Multiple hypotheses compete with evidence. Unverified claims are labeled as such.

**What it does:**
- Multiple "hypothesis agents" (pluggable; v0 = deterministic heuristics)
- Each proposes cause with confidence: "95% confident: cache hit rate dropped"
- Must link to supporting evidence: logs, metrics, traces
- Judge evaluates evidence quality and picks winner
- Output shows: hypothesis, confidence, evidence links, verdict
- Unverified claims explicitly labeled: `⚠️ UNVERIFIED HYPOTHESIS`

**Why it matters:** No more "I think maybe it's the cache?" with zero data. Every claim has receipts.

**Technical approach:**
- Define `HypothesisAgent` interface
- Default agents: LatencyHypothesizer, ErrorRateHypothesizer, ResourceHypothesizer, DependencyHypothesizer
- Evidence retrieval from telemetry backend
- Judge scores evidence (coverage, recency, statistical significance)
- Optional: LLM backend via plugin

**Bonus:** Falsifiable predictions: "If hypothesis X is true, then when we compare cohort v816 vs v817, we should see Y." Then run matched cohort analysis.

### 4. Agent Flight Recorder + Loop Detector
**Thesis:** AI agents need observability too. Loops = wasted tokens = wasted money.

**What it does:**
- Instrument AI agents with OTel GenAI semantic conventions
- Record: goal, plan, model, memory accesses, retrieval queries, tool calls, tokens, cost
- Detect loops:
  - Tool call repeated with same inputs → no progress
  - Context size growing unbounded
  - Retry loops (failed → retry → failed → retry)
  - Handoff loops (agent A → B → A → B)
- Report: "Agent wasted 23K tokens in retrieval loop; same query 7 times"

**Why it matters:** Agents are expensive and opaque. Make them observable. Save money. Debug failures.

**Technical approach:**
- OTel exporter for agent instrumentation
- Span schema: `invoke_agent`, `invoke_workflow`, `plan`, `retrieval`, `memory`, `execute_tool`
- Loop detectors:
  - Cycle detection in call graph
  - Similarity hash for tool call inputs
  - Context size tracking
  - Retry pattern matching
- Report tokens, cost, wasted resources

### 5. Cardinality Firewall
**Thesis:** Telemetry enters your system → inspect it → prevent disasters.

**What it does:**
- Intercept telemetry before storage (OTLP pipeline or SDK)
- Analyze for:
  - **Cardinality explosion**: "Adding `session.id` will create 10M new series"
  - **PII**: Detect emails, IPs, tokens in attribute values
  - **Cost**: Estimate storage cost of new series
- Apply policies:
  - Drop high-cardinality attributes from metrics (keep in logs/traces)
  - Redact PII
  - Sample aggressively
- CLI: `loop firewall analyze` shows high-cardinality attributes

**Why it matters:** Prevent the "$100K telemetry bill" incident. Prevent the "we leaked customer emails in metrics" incident.

**Technical approach:**
- OTLP processor (transform pipeline)
- Cardinality estimator: HyperLogLog, bloom filters
- PII detector: regex patterns + optional ML model
- Policy engine: rules in YAML/TypeScript
- Real-time enforcement

### Bonus: `loop lint`
**If time permits:** ESLint for observability.
- Detect missing error spans
- Warn about high-cardinality attribute usage
- Flag missing trace context propagation
- Suggest better span names

## Architecture: Modular & Pluggable

We're building a **platform**, not a monolith.

### Core Modules
1. **Signals** — Telemetry ingestion (OTLP, JSON, Prometheus, logs)
2. **Intelligence** — Reasoning engines (hypothesis agents, anomaly detection, causal analysis)
3. **Experiments** — Hypothesis testing, simulation, counterfactuals
4. **Control** — Decision making, policy enforcement
5. **Actions** — Executors (alerts, rollbacks, scaling, firewall rules)
6. **Learning** — Knowledge graph, pattern storage, feedback loop

### Plugin SDK
```typescript
definePlugin({
  name: 'custom-detector',
  signals: ['metrics', 'logs'],
  detectors: [myAnomalyDetector],
  hypotheses: [myHypothesizer],
  experiments: [myExperiment],
  actions: [myAction]
})
```

Plugins are **executable operational knowledge**. A "cache incident" plugin encodes: how to detect cache issues, what hypotheses to test, what evidence to gather, how to mitigate.

### Tech Stack (Proposal)

**Language:** TypeScript
- Strong typing for complex data structures
- Excellent tooling
- Node.js ecosystem for integrations
- Easy to write plugins

**Monorepo:** Turborepo or Nx
- `packages/core` — Core engine
- `packages/cli` — CLI tool
- `packages/sdk` — Plugin SDK
- `packages/plugins` — Built-in plugins
- `packages/ui` — Web UI (optional)
- `packages/demo` — Synthetic demo

**Telemetry:** OpenTelemetry SDK + Collector
- Native OTLP support
- Leverage OTel ecosystem
- GenAI semantic conventions

**Storage:** Pluggable backends
- Default: SQLite (simple, embedded, good for demos)
- Production: TimescaleDB, ClickHouse, Prometheus, Tempo, Loki
- Graph: Neo4j for causal chains (optional)

**AI:** Pluggable
- Default: No LLM required (deterministic agents)
- Optional: OpenAI, Anthropic, local LLM via plugin

**CLI:** Commander.js or oclif
- `loop demo` — Run synthetic demo
- `loop diff` — Compare production snapshots
- `loop incident` — Analyze incident
- `loop agent` — Analyze agent trace
- `loop firewall` — Inspect telemetry
- `loop lint` — Lint observability

**UI:** (Bonus) React + TanStack Router + Recharts
- Timeline view
- Incident replay
- Graph visualization

## Demo Scenario: Checkout Latency Incident

**Storyline:**
1. E-commerce site running fine (deployment 816)
2. Deploy v817: added experimental caching layer
3. Latency spikes on `/checkout` endpoint (p99: 200ms → 2000ms)
4. SLO violation alert fires
5. obsurve kicks in:
   - **Observability Git:** `loop diff 816 817` shows cache layer added, model upgraded
   - **Incident Genome:** Matches past incident #412: "cache miss storm"
   - **Hypothesis Tournament:** 
     - Agent A: "Cache config wrong" (85% confidence, shows config diff)
     - Agent B: "DB connection pool saturated" (75% confidence, shows pool metrics)
     - Agent C: "New model slower" (40% confidence, shows inference time)
     - **Winner:** Agent A with evidence links
   - **Cardinality Firewall:** Flags that new cache layer emits `cache.key` attribute → 100K series
   - **Agent Flight Recorder:** (Bonus) Shows debugging agent looped on cache investigation

**Plus:** AI agent trace showing loop:
- Agent goal: "Find why cache missing"
- Retrieves cache metrics (7 times, identical query)
- Context grows: 4K → 12K → 28K tokens
- Wasted 23K tokens, $0.85
- Loop detector flags it

## Roadmap: The Full Vision

**Phase 1 (v0):** Five flagship features above

**Phase 2: More Loop Engineering Primitives**
- **Production Time Machine:** Replay production traffic against old versions
- **Counterfactual Debugger:** "What if we hadn't deployed v817?"
- **Shadow Reality:** Run experiments in parallel universe
- **Self-Healing With Proof:** Auto-remediate + verify it worked
- **Telemetry Economics:** Cost-aware sampling, ROI of telemetry
- **Architecture Drift:** Detect when deployed system diverges from design
- **Prompt Regression Observatory:** Track LLM prompt performance over time
- **SLO Autogenesis:** Generate SLOs from observed behavior
- **Reliability Knowledge Graph:** Encode operational knowledge as graph
- **Software Nervous System:** Full closed-loop autonomy

**Phase 3: Enterprise**
- Multi-tenant
- SSO, RBAC
- Compliance (SOC2, GDPR)
- Enterprise integrations (PagerDuty, Jira, Slack)
- Hosted offering

## Key Decisions

### ✅ TypeScript monorepo
- Pro: Excellent DX, strong typing, ecosystem
- Con: Not Rust-level performance
- Decision: Start with TypeScript. Can rewrite hot paths in Rust later.

### ✅ SQLite for v0
- Pro: Zero-config, embedded, fast enough for demo
- Con: Not production-scale
- Decision: Pluggable backend. SQLite for v0, easy to swap.

### ✅ Deterministic agents first, LLMs optional
- Pro: No API keys, deterministic, fast, cheap
- Con: Less flexible than LLMs
- Decision: Deterministic agents are core. LLMs are plugins. Shows we don't need AI hype.

### ✅ CLI-first, UI bonus
- Pro: Scriptable, testable, demo-able without frontend work
- Con: Less visual
- Decision: CLI + tests are MVP. UI is bonus if time permits.

### ✅ OTLP native
- Pro: Standard protocol, vendor-neutral, ecosystem
- Con: More complex than custom JSON
- Decision: Be a good OTel citizen. Interop matters.

### ✅ Plugins as TypeScript/JavaScript
- Pro: Easy to write, leverage existing ecosystem
- Con: Less sandboxed than WASM
- Decision: Trust model = plugins have full access. Document security. WASM later if needed.

## Success Criteria

**For v0 to be impressive:**
1. ✅ All 5 features work end-to-end, not stubs
2. ✅ Demo runs in one command: `loop demo`
3. ✅ Output is striking, visual, clear
4. ✅ Tests pass
5. ✅ README sells the vision (with visuals)
6. ✅ Code is clean, modular, extensible
7. ✅ Roadmap is ambitious and inspiring

**After v0:**
- GitHub stars
- HN front page
- Community plugins
- Production adoption
- "Loop Engineering" becomes a recognized category

## Risks & Mitigations

**Risk:** Too ambitious, never ship
- **Mitigation:** Ruthless scope cut. Five features, working. No more.

**Risk:** "Yet another observability tool"
- **Mitigation:** Differentiate hard. This is not monitoring. This is learning.

**Risk:** No one understands "Loop Engineering"
- **Mitigation:** Show, don't tell. Demo makes it click.

**Risk:** Deterministic agents too simple, need LLMs
- **Mitigation:** Prove deterministic works for v0. LLMs are additive.

**Risk:** Cardinality explosion in obsurve itself
- **Mitigation:** Dog-food our own firewall.

## Execution Plan

**Step 1:** Brainstorm (this doc) ✅
**Step 2:** Design doc (architecture, schemas, APIs)
**Step 3:** Scaffold project (monorepo, packages, CI)
**Step 4:** Implement core primitives
**Step 5:** Implement five features (parallel-ish)
**Step 6:** Build demo scenario
**Step 7:** Write tests
**Step 8:** Polish CLI output (colors, formatting)
**Step 9:** README with vision, diagrams, examples
**Step 10:** (Bonus) Simple web UI
**Step 11:** Ship 🚀

Let's build it.
