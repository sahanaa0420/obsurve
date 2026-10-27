# Quick Start Guide

Get started with obsurve in 5 minutes.

## Installation

### Option 1: Run the Demo (Easiest)

```bash
git clone https://github.com/sahanaa0420/obsurve.git
cd obsurve
npm install
npm run build
npm run demo
```

The demo showcases all five flagship features with a realistic synthetic scenario.

### Option 2: Global Installation (Coming Soon)

```bash
npm install -g obsurve
loop demo
```

## Your First Commands

### 1. See the Demo

```bash
npm run demo
```

This runs a complete scenario:
- Deployment 816 (healthy) → 817 (incident)
- Cache configuration error
- Latency spike
- All five features in action

### 2. Diff Production Snapshots

The demo creates two snapshots. After running it, you can explore:

```bash
# Start a shell in the project
node -e "
const { Storage } = require('./packages/core/dist');
const storage = new Storage('.obsurve/demo.db');
console.log('Snapshots:', storage.listSnapshots().map(s => s.id));
"
```

### 3. Analyze Incidents

```bash
# The demo creates INC-DEMO-001
# In a future version, you'll be able to query it via CLI
```

### 4. Analyze Agent Traces

```bash
# The demo creates TRACE-DEMO-001
# Shows retrieval loop with 7 iterations
# 20,400 tokens wasted, $0.61 cost
```

### 5. Check Cardinality

```bash
# Firewall analysis runs in the demo
# Detects PII (user_email)
# Projects series explosion
```

## Understanding the Output

### ✅ Success Indicators
- Green checkmarks for verified hypotheses
- Green for good metric changes (lower latency)
- "Strong evidence with N supporting data points"

### ⚠️  Warnings
- Yellow for unverified claims
- Yellow for high cardinality (not critical yet)
- "Likely consequence, not root cause"

### ❌ Failures / Critical Issues
- Red for rejected hypotheses
- Red for bad metric changes (higher latency)
- Red for PII detection
- Red for critical cardinality issues

## Next Steps

### For Developers
1. Explore the codebase: `packages/core/src/`
2. Read the architecture: `docs/design.md`
3. Run tests: `npm test`
4. Add a hypothesis agent: see `packages/core/src/hypothesis.ts`

### For SREs
1. Understand incident matching: `docs/examples.md#incident-genome`
2. Learn about cardinality firewall: `docs/examples.md#cardinality-firewall`
3. Plan integration with your stack
4. Read the roadmap: `docs/roadmap.md`

### For AI Engineers
1. Check agent observability: `docs/examples.md#agent-flight-recorder`
2. Learn about loop detection
3. Instrument your agents with OTel GenAI conventions
4. Track token costs

## Common Use Cases

### "What changed between deployments?"
```bash
loop diff snapshot-816 snapshot-817
```

### "Have we seen this incident before?"
```bash
loop incident:match INC-2024-001
# Returns: "91% similar to Incident #812"
```

### "Why is my AI agent so expensive?"
```bash
loop agent:analyze TRACE-2024-001
# Shows: "Retrieval loop, 7 iterations, $0.61 wasted"
```

### "Will this new metric explode our costs?"
```bash
loop firewall:analyze
# Warns: "session_id will create 10K series"
```

## Integrating with Your System

### 1. Production Snapshots

Capture snapshots from your deployment pipeline:

```typescript
import { Storage, ProductionSnapshot } from '@obsurve/core';

const snapshot: ProductionSnapshot = {
  id: `snapshot-${deploymentId}`,
  commitHash: gitCommit,
  timestamp: Date.now(),
  deployment: {
    version: deploymentVersion,
    commit: gitCommit,
    environment: 'production',
  },
  dependencies: getDependencies(),
  models: getModelVersions(),
  featureFlags: getFeatureFlags(),
  metrics: await getMetrics(),
  resources: await getResourceUsage(),
};

const storage = new Storage('.obsurve/data.db');
storage.saveSnapshot(snapshot);
```

### 2. Incident Recording

When an incident occurs:

```typescript
import { Incident, CausalNode } from '@obsurve/core';

const incident: Incident = {
  id: `INC-${Date.now()}`,
  title: 'Latency Spike',
  timestamp: Date.now(),
  severity: 'high',
  causalChain: buildCausalChain(signals),
  fingerprint: genome.generateFingerprint(causalChain),
  hypotheses: [],
};

storage.saveIncident(incident);
```

### 3. Agent Instrumentation

Instrument your AI agents:

```typescript
import { AgentTrace, AgentSpan } from '@obsurve/core';

const trace: AgentTrace = {
  traceId: generateTraceId(),
  agentId: 'my-agent',
  goal: 'Debug production issue',
  plan: ['Analyze metrics', 'Check logs', 'Propose fix'],
  model: 'gpt-4',
  spans: [],
  metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
  loops: [],
};

// Add spans as agent executes
trace.spans.push({
  spanId: generateSpanId(),
  name: 'Retrieve metrics',
  type: 'retrieval',
  startTime: Date.now(),
  endTime: Date.now() + 1000,
  attributes: { query: 'latency metrics' },
  tokens: 1000,
  cost: 0.03,
});

// Detect loops
const detector = new LoopDetector();
detector.calculateMetrics(trace);

storage.saveAgentTrace(trace);
```

### 4. Cardinality Monitoring

Monitor incoming telemetry:

```typescript
import { CardinalityFirewall } from '@obsurve/core';

const firewall = new CardinalityFirewall();

// Add policy
firewall.addPolicy({
  id: 'no-session-id',
  name: 'Drop session_id from metrics',
  condition: { type: 'cardinality', threshold: 1000 },
  action: { type: 'drop' },
});

// Process metrics
const metric = { name: 'http.duration', attributes: { session_id: '...' }, value: 100, timestamp: Date.now() };
const processed = firewall.applyPolicies(metric);
// processed = null (dropped)
```

## Configuration (Coming Soon)

```yaml
# .obsurve/config.yml
storage:
  type: sqlite
  path: .obsurve/data.db

cardinality:
  thresholds:
    warning: 1000
    critical: 10000
  policies:
    - drop: session_id
    - redact: user_email

agents:
  - LatencyHypothesizer
  - ErrorRateHypothesizer
  - ResourceHypothesizer
  - DependencyHypothesizer
```

## Troubleshooting

### Build Errors
```bash
npm clean-install
npm run build
```

### Demo Not Working
```bash
rm -rf node_modules package-lock.json
npm install
npm run build
npm run demo
```

### Tests Failing
```bash
cd packages/core
npm test -- --verbose
```

## Learn More

- [Architecture](design.md)
- [Examples](examples.md)
- [Roadmap](roadmap.md)
- [Contributing](../CONTRIBUTING.md)

## Get Help

- [Open an issue](https://github.com/sahanaa0420/obsurve/issues)
- Read the docs: `docs/`
- Check examples: `docs/examples.md`

---

**Ready to close the loop?** 🚀
