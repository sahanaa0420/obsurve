> Historical: the original v0 vision. Current design: docs/superpowers/specs/2026-12-02-regression-detective-design.md

> **Note:** this document describes the design vision. Some commands shown here (e.g. `loop init`, `loop hypothesis run`) are not implemented yet; see the README for the commands that exist today.

# obsurve Design Document

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                         CLI / UI                            │
│                    (User Interface)                         │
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
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│              Telemetry Backends & Systems                   │
│  (OTLP, Prometheus, Logs, Traces, k8s API, etc.)           │
└─────────────────────────────────────────────────────────────┘
```

## Module Architecture

### 1. Signals Module
**Purpose:** Ingest and normalize telemetry from multiple sources.

**Components:**
- `OTLPCollector` — OpenTelemetry Protocol
- `PrometheusCollector` — Prometheus metrics
- `LogCollector` — Structured logs
- `TraceCollector` — Distributed traces
- `ProductionSnapshotCollector` — Runtime state

**Interfaces:**
```typescript
interface Signal {
  id: string;
  timestamp: number;
  type: 'metric' | 'log' | 'trace' | 'snapshot';
  source: string;
  data: unknown;
}

interface Collector {
  collect(): AsyncIterable<Signal>;
  subscribe(handler: (signal: Signal) => void): () => void;
}
```

### 2. Intelligence Module
**Purpose:** Reason about signals, detect patterns, generate hypotheses.

**Components:**
- `AnomalyDetector` — Statistical + rule-based anomaly detection
- `CausalAnalyzer` — Build causal chains from correlations
- `HypothesisEngine` — Tournament of hypothesis agents
- `PatternMatcher` — Structural similarity matching

**Hypothesis Agents (v0):**
1. `LatencyHypothesizer` — Analyzes latency spikes
   - Checks: deployment changes, traffic spikes, resource saturation, dependency latency
2. `ErrorRateHypothesizer` — Analyzes error rate increases
   - Checks: new errors, error distribution, stack traces, dependency errors
3. `ResourceHypothesizer` — Analyzes resource issues
   - Checks: CPU, memory, disk, network saturation
4. `DependencyHypothesizer` — Analyzes dependency changes
   - Checks: version changes, new dependencies, API changes

**Interfaces:**
```typescript
interface Hypothesis {
  id: string;
  agent: string;
  claim: string;
  confidence: number; // 0-1
  evidence: Evidence[];
  predictions?: Prediction[];
  verified: boolean;
}

interface Evidence {
  type: 'metric' | 'log' | 'trace' | 'snapshot';
  query: string;
  data: unknown;
  timestamp: number;
  relevance: number;
}

interface HypothesisAgent {
  name: string;
  analyze(context: Context): Promise<Hypothesis[]>;
}

interface Judge {
  evaluate(hypotheses: Hypothesis[]): ScoredHypothesis[];
}
```

### 3. Experiments Module
**Purpose:** Test hypotheses, run simulations, verify outcomes.

**Components:**
- `CohortAnalyzer` — Compare metrics between cohorts (e.g., v816 vs v817)
- `SimulationRunner` — Run what-if scenarios
- `ExperimentDesigner` — Design falsifiable tests
- `ResultVerifier` — Verify experiment outcomes

**Interfaces:**
```typescript
interface Experiment {
  id: string;
  hypothesis: string;
  design: ExperimentDesign;
  results?: ExperimentResults;
}

interface ExperimentDesign {
  type: 'cohort_analysis' | 'simulation' | 'canary';
  parameters: Record<string, unknown>;
}

interface ExperimentResults {
  outcome: 'confirmed' | 'rejected' | 'inconclusive';
  confidence: number;
  data: unknown;
}
```

### 4. Control Module
**Purpose:** Decision making and policy enforcement.

**Components:**
- `CardinalityFirewall` — Prevent telemetry explosions
- `PIIDetector` — Detect sensitive data
- `PolicyEngine` — Apply transformation rules
- `CostEstimator` — Estimate storage/processing costs

**Interfaces:**
```typescript
interface Policy {
  id: string;
  name: string;
  condition: Condition;
  action: Action;
}

interface Condition {
  type: 'cardinality' | 'pii' | 'cost' | 'pattern';
  threshold?: number;
  pattern?: string;
}

interface Action {
  type: 'drop' | 'sample' | 'redact' | 'alert';
  rate?: number;
}
```

### 5. Actions Module
**Purpose:** Execute decisions (alerts, remediations, policy enforcement).

**Components:**
- `AlertDispatcher` — Send alerts
- `TelemetryTransformer` — Apply transformations
- `RemediationExecutor` — Auto-remediate issues

**Interfaces:**
```typescript
interface Action {
  id: string;
  type: string;
  execute(context: Context): Promise<ActionResult>;
  verify(): Promise<boolean>;
}
```

### 6. Learning Module
**Purpose:** Store knowledge, build patterns, close the loop.

**Components:**
- `KnowledgeGraph` — Store causal relationships
- `PatternLibrary` — Store incident fingerprints
- `FeedbackLoop` — Learn from outcomes

**Interfaces:**
```typescript
interface IncidentFingerprint {
  id: string;
  causalChain: CausalNode[];
  hash: string;
  metadata: Record<string, unknown>;
}

interface CausalNode {
  id: string;
  type: string;
  description: string;
  children: string[];
  evidence: Evidence[];
}
```

## Data Schemas

### Production Snapshot
```typescript
interface ProductionSnapshot {
  id: string;
  commitHash: string;
  timestamp: number;
  deployment: {
    version: string;
    commit: string;
    environment: string;
  };
  dependencies: Dependency[];
  models: ModelVersion[];
  featureFlags: FeatureFlag[];
  metrics: MetricSnapshot;
  resources: ResourceSnapshot;
}

interface Dependency {
  name: string;
  version: string;
  previous?: string;
}

interface ModelVersion {
  name: string;
  version: string;
  provider: string;
}

interface FeatureFlag {
  name: string;
  enabled: boolean;
  rollout?: number;
}

interface MetricSnapshot {
  latency: Percentiles;
  errorRate: number;
  throughput: number;
  availability: number;
}

interface Percentiles {
  p50: number;
  p95: number;
  p99: number;
  p999?: number;
}

interface ResourceSnapshot {
  cpu: number;
  memory: number;
  disk?: number;
  network?: number;
}
```

### Incident Structure
```typescript
interface Incident {
  id: string;
  title: string;
  timestamp: number;
  severity: 'low' | 'medium' | 'high' | 'critical';
  causalChain: CausalNode[];
  fingerprint: string;
  hypotheses: Hypothesis[];
  resolution?: Resolution;
}

interface Resolution {
  hypothesis: string;
  action: string;
  verified: boolean;
  outcome: string;
}
```

### Agent Execution Trace
```typescript
interface AgentTrace {
  traceId: string;
  agentId: string;
  goal: string;
  plan: string[];
  model: string;
  spans: AgentSpan[];
  metrics: AgentMetrics;
  loops: Loop[];
}

interface AgentSpan {
  spanId: string;
  parentSpanId?: string;
  name: string;
  type: 'invoke_agent' | 'invoke_workflow' | 'plan' | 'retrieval' | 'memory' | 'execute_tool';
  startTime: number;
  endTime: number;
  attributes: Record<string, unknown>;
  tokens?: number;
  cost?: number;
}

interface AgentMetrics {
  totalTokens: number;
  totalCost: number;
  wastedTokens: number;
  wastedCost: number;
  duration: number;
}

interface Loop {
  type: 'tool_call' | 'retrieval' | 'retry' | 'handoff' | 'context_explosion';
  spans: string[];
  iterations: number;
  wastedTokens: number;
  description: string;
}
```

### Cardinality Analysis
```typescript
interface CardinalityReport {
  timestamp: number;
  metrics: MetricCardinality[];
  warnings: CardinalityWarning[];
  projections: CardinalityProjection[];
}

interface MetricCardinality {
  name: string;
  currentSeries: number;
  attributes: AttributeCardinality[];
}

interface AttributeCardinality {
  name: string;
  uniqueValues: number;
  type: 'low' | 'medium' | 'high' | 'unbounded';
  examples: string[];
}

interface CardinalityWarning {
  severity: 'warning' | 'critical';
  metric: string;
  attribute: string;
  issue: string;
  recommendation: string;
}

interface CardinalityProjection {
  metric: string;
  currentSeries: number;
  projectedSeries: number;
  costImpact: number;
}
```

## Plugin SDK

### Plugin Interface
```typescript
interface Plugin {
  name: string;
  version: string;
  signals?: SignalDefinition[];
  detectors?: Detector[];
  hypothesizers?: HypothesisAgent[];
  experiments?: ExperimentRunner[];
  actions?: Action[];
}

function definePlugin(config: Plugin): Plugin {
  // Validate and register plugin
  return config;
}
```

### Example Plugin
```typescript
// @obsurve/plugin-cache-detector
export default definePlugin({
  name: 'cache-detector',
  version: '1.0.0',
  
  detectors: [{
    name: 'cache-miss-spike',
    detect(signals) {
      // Detect cache miss rate anomalies
      return anomalies;
    }
  }],
  
  hypothesizers: [{
    name: 'cache-hypothesizer',
    async analyze(context) {
      // Generate cache-related hypotheses
      return hypotheses;
    }
  }],
  
  actions: [{
    type: 'flush-cache',
    async execute(context) {
      // Execute cache flush
      return result;
    }
  }]
});
```

## CLI Design

### Commands

```bash
# Demo
loop demo                           # Run synthetic demo scenario

# Production Snapshots (Observability Git)
loop snapshot create                # Create production snapshot
loop snapshot list                  # List snapshots
loop diff <snapshot-a> <snapshot-b> # Diff two snapshots
loop log --production               # Show production timeline

# Incidents (Incident Genome)
loop incident analyze <id>          # Analyze incident
loop incident match <id>            # Find similar incidents
loop incident list                  # List incidents

# Hypothesis Tournament
loop hypothesis run                 # Run hypothesis tournament
loop hypothesis show <id>           # Show hypothesis details

# Agent Analysis (Agent Flight Recorder)
loop agent analyze <trace-id>       # Analyze agent trace
loop agent loops <trace-id>         # Show detected loops
loop agent cost <trace-id>          # Show token/cost analysis

# Cardinality Firewall
loop firewall analyze               # Analyze incoming telemetry
loop firewall policy list           # List policies
loop firewall policy add <file>     # Add policy
loop firewall inspect <metric>      # Inspect specific metric

# General
loop init                           # Initialize configuration
loop serve                          # Start server
loop config                         # Show configuration
```

### Output Format

**Colors & Formatting:**
- ✅ Green for success, confirmed hypotheses
- ⚠️  Yellow for warnings, unverified claims
- ❌ Red for errors, rejected hypotheses
- 📊 Charts using ASCII art (blessed, cli-ux)
- 🔗 Evidence links with `→`

**Example Output:**
```
$ loop incident analyze INC-2024-001

📋 Incident: Checkout Latency Spike
   Detected: 2024-10-26 14:23:17 UTC
   Severity: HIGH
   Duration: 12m 34s

🔍 Causal Chain:
   deployment_change → cache_config_error → cache_miss_spike → db_query_increase → pool_saturation → latency_spike → slo_violation

🧬 Structural Match:
   Resembles Incident #812 (2024-09-15) — 91% similarity
   Pattern: cache_miss_storm

🤔 Hypothesis Tournament:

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
      Evidence:
        → db.pool.active: 8 → 32 (saturated)
        → db.query_time: +300% increase
      Note: Likely consequence, not root cause

   ❌ Rejected: Model inference slowdown
      Agent: DependencyHypothesizer
      Confidence: 40%
      Evidence: Insufficient (model not in request path)

📈 Impact Analysis:
   Affected: /checkout endpoint
   Requests: 12,847 requests (p99 > 2000ms)
   SLO breach: 734 seconds

✨ Recommendation:
   Revert cache configuration OR
   Fix cache.ttl (currently: 0, should be: 3600)
```

## Technology Choices

### TypeScript Monorepo
- **Tool:** Turborepo
- **Structure:**
  ```
  packages/
    core/           # Core engine
    cli/            # CLI tool
    sdk/            # Plugin SDK
    plugins/        # Built-in plugins
    demo/           # Demo scenario
    ui/             # Web UI (optional)
  ```

### Dependencies
- `@opentelemetry/sdk-node` — OTel instrumentation
- `@opentelemetry/exporter-otlp-grpc` — OTLP export
- `commander` — CLI framework
- `chalk` — Terminal colors
- `ora` — Spinners
- `cli-table3` — Tables
- `blessed` — Interactive TUI
- `recharts` — Charts (UI)
- `sqlite3` / `better-sqlite3` — Storage
- `zod` — Schema validation
- `temporal-polyfill` — Time travel (optional)

### Storage Strategy
**v0: SQLite**
- Tables:
  - `snapshots` — Production snapshots
  - `incidents` — Incident records
  - `causal_chains` — Causal graph nodes/edges
  - `hypotheses` — Hypothesis records
  - `evidence` — Evidence links
  - `agent_traces` — Agent execution traces
  - `agent_spans` — Agent spans
  - `policies` — Firewall policies
  - `telemetry` — Recent telemetry (ring buffer)

**Future: Pluggable**
- TimescaleDB for time-series
- ClickHouse for analytics
- Neo4j for graph queries
- S3 for archival

## Demo Scenario Implementation

### Synthetic Data Generation

**Step 1: Baseline (deployment 816)**
- Latency: p99 = 200ms
- Error rate: 0.1%
- Cache hit rate: 95%
- DB pool: 8/32 active

**Step 2: Deploy v817**
- Add cache dependency: `redis-client@3.2.1`
- Enable feature flag: `experimental_cache: true`
- Config error: `cache.ttl = 0` (should be 3600)

**Step 3: Incident**
- Cache misses spike: 5% → 89%
- DB queries increase: +300%
- Connection pool saturates: 8 → 32
- Latency spikes: p99 = 200ms → 2000ms
- SLO violation

**Step 4: AI Agent Trace**
- Goal: "Investigate cache miss spike"
- Agent retrieves cache metrics (7 times, identical query)
- Context grows: 4K → 12K → 28K tokens
- Loop detected: retrieval loop
- Wasted: 23K tokens, $0.85

### Demo Flow
```bash
$ loop demo

🎬 obsurve Demo: Checkout Latency Incident

1️⃣  Setting up baseline (deployment 816)...
   ✓ System healthy
   ✓ Latency: p99 = 200ms
   ✓ Cache hit rate: 95%

2️⃣  Deploying v817...
   ✓ Added redis-client@3.2.1
   ✓ Enabled experimental_cache flag
   ⚠️  Config: cache.ttl = 0

3️⃣  Incident detected! 🚨
   ❌ Latency spike: 200ms → 2000ms
   ❌ SLO violation

4️⃣  Running Observability Git...
   $ loop diff 816 817
   [shows diff output]

5️⃣  Running Incident Genome...
   🧬 Matches Incident #812 (91% similarity)

6️⃣  Running Hypothesis Tournament...
   [shows tournament output]
   ✅ Winner: Cache configuration error

7️⃣  Analyzing AI Agent...
   [shows agent trace with loop detection]

8️⃣  Running Cardinality Firewall...
   ⚠️  Warning: cache.key has high cardinality (100K series)

✨ Demo complete! Explore with:
   - loop incident analyze INC-DEMO-001
   - loop agent analyze TRACE-DEMO-001
   - loop firewall analyze
```

## Testing Strategy

### Unit Tests
- Each module: 80%+ coverage
- Hypothesis agents: test with mock telemetry
- Diff engine: test with snapshot pairs
- Loop detector: test with synthetic traces

### Integration Tests
- End-to-end CLI commands
- Plugin loading
- OTLP ingestion
- Storage persistence

### Demo Tests
- Verify demo runs without errors
- Check output formatting
- Validate all features demonstrated

### CI Pipeline
```yaml
name: CI
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - uses: actions/setup-node@v3
      - run: npm ci
      - run: npm run build
      - run: npm test
      - run: npm run lint
      - run: npm run demo
```

## Implementation Phases

### Phase 1: Foundation (Day 1)
- ✅ Monorepo setup
- ✅ Core types & interfaces
- ✅ SQLite storage layer
- ✅ Basic CLI skeleton

### Phase 2: Observability Git (Day 1-2)
- ✅ ProductionSnapshot schema
- ✅ Snapshot collector
- ✅ Diff engine
- ✅ CLI: `diff`, `log`

### Phase 3: Incident Genome (Day 2)
- ✅ CausalChain graph
- ✅ Fingerprinting algorithm
- ✅ Similarity matching
- ✅ CLI: `incident analyze`, `incident match`

### Phase 4: Hypothesis Tournament (Day 2-3)
- ✅ HypothesisAgent interface
- ✅ 4 deterministic agents
- ✅ Evidence retrieval
- ✅ Judge scoring
- ✅ CLI: `hypothesis run`

### Phase 5: Agent Flight Recorder (Day 3)
- ✅ OTel GenAI spans
- ✅ AgentTrace schema
- ✅ Loop detectors
- ✅ CLI: `agent analyze`

### Phase 6: Cardinality Firewall (Day 3-4)
- ✅ OTLP processor
- ✅ Cardinality estimator
- ✅ PII detector
- ✅ Policy engine
- ✅ CLI: `firewall analyze`

### Phase 7: Demo & Polish (Day 4)
- ✅ Synthetic scenario
- ✅ `loop demo` command
- ✅ Output formatting
- ✅ Tests

### Phase 8: Documentation (Day 4)
- ✅ README with vision
- ✅ Architecture diagrams
- ✅ Example outputs
- ✅ Roadmap

### Phase 9: Bonus (If Time)
- 🎁 Web UI
- 🎁 `loop lint`
- 🎁 More plugins

## Success Metrics

**Qualitative:**
- ✅ Demo is striking and clear
- ✅ Code is clean and modular
- ✅ Documentation sells the vision
- ✅ Tests pass

**Quantitative:**
- ✅ 5 features implemented
- ✅ >70% test coverage
- ✅ Demo runs in <30 seconds
- ✅ CLI commands <500ms response time

**External:**
- 🎯 100+ GitHub stars (week 1)
- 🎯 HN front page
- 🎯 First community plugin
- 🎯 First production adoption

Let's ship it. 🚀
