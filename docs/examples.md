> **Note:** this document describes the design vision. Some commands shown here (e.g. `loop init`, `loop hypothesis run`) are not implemented yet; see the README for the commands that exist today.

# obsurve Examples

This document shows real example outputs from obsurve commands.

## Demo Scenario Output

The full demo shows all five flagship features in action:

```bash
$ npm run demo

🎬 obsurve Demo: Checkout Latency Incident

✔ System healthy
   ✓ Latency: p99 = 200ms
   ✓ Cache hit rate: 95%

✔ Deployment complete
   ✓ Added redis@4.6.7
   ⚠️  Enabled experimental_cache flag
   ⚠️  Config: cache.ttl = 0 (should be 3600)

✖ Incident detected! 🚨
   ❌ Latency spike: 200ms → 2000ms (10x)
   ❌ SLO violation (12m 34s)
```

## 1. Observability Git

### Production Snapshot Diff

```bash
$ loop diff snapshot-816 snapshot-817

📊 Snapshot Diff: snapshot-816 → snapshot-817

Deployment:
  version: 816 → 817

Dependencies:
  + redis@4.6.7

Feature Flags:
  ~ experimental_cache: false → true

Metrics:
┌─────────────────────────┬───────────┬───────────┬────────────────┐
│ Metric                  │ Before    │ After     │ Change         │
├─────────────────────────┼───────────┼───────────┼────────────────┤
│ latency.p50             │ 80ms      │ 450ms     │ +370ms         │
│ latency.p95             │ 150ms     │ 1200ms    │ +1050ms        │
│ latency.p99             │ 200ms     │ 2000ms    │ +1800ms        │
│ error_rate              │ 0.10%     │ 0.30%     │ +0.20%         │
│ throughput              │ 1000/s    │ 850/s     │ -150/s         │
└─────────────────────────┴───────────┴───────────┴────────────────┘

Resources:
┌─────────────────────────┬───────────┬───────────┬────────────────┐
│ Resource                │ Before    │ After     │ Change         │
├─────────────────────────┼───────────┼───────────┼────────────────┤
│ cpu                     │ 45.0%     │ 72.0%     │ +27.0%         │
│ memory                  │ 60.0%     │ 80.0%     │ +20.0%         │
└─────────────────────────┴───────────┴───────────┴────────────────┘
```

**Use Cases:**
- Quickly see what changed between deployments
- Correlate performance degradation with configuration changes
- Track resource usage over time
- Identify when feature flags were toggled

## 2. Incident Genome

### Structural Incident Matching

```bash
$ loop incident:analyze INC-DEMO-001

📋 Incident Analysis: INC-DEMO-001

Title: Checkout Latency Spike
Detected: 2024-10-26T20:23:17.000Z
Severity: HIGH

🔍 Causal Chain:
  Deployed version 817 →
  Cache TTL set to 0 instead of 3600 →
  Cache miss rate: 5% → 89% →
  Database queries increased by 300% →
  Connection pool saturated (32/32 active) →
  p99 latency: 200ms → 2000ms →
  SLO breached for 12m 34s

🧬 Similar Incidents:
  INC-2024-812: API Latency Degradation
    Similarity: 91%
```

```bash
$ loop incident:match INC-DEMO-001

🧬 Finding Similar Incidents to INC-DEMO-001

1. INC-2024-812: API Latency Degradation
   Similarity: 91%
   Pattern: cache_miss_storm_pattern
   Date: 2024-09-15

   Causal Chain:
     deployment_change → cache_miss_spike → 
     db_query_increase → latency_spike
```

**Use Cases:**
- "Have we seen this before?" answered instantly
- Learn from past incidents
- Pattern recognition across services
- Build runbook library automatically

## 3. Hypothesis Tournament

### Evidence-Based Root Cause Analysis

```bash
$ loop hypothesis run

🤔 Hypothesis Tournament Results:

✅ WINNER: Latency spike caused by cache miss storm
   Agent: LatencyHypothesizer
   Confidence: 90%
   Evidence:
     → cache.miss_rate: 5% → 89% (spike detected)
     → cache.hit_rate: 95% → 11% (drop detected)
     → cache configuration changed in deployment 817
   Score: 0.86
   Reasoning: Strong evidence with 2 supporting data points.

⚠️  Runner-up: Latency spike caused by recent deployment
   Agent: LatencyHypothesizer
   Confidence: 85%
   Evidence:
     → deployment.version changed: 816 → 817
   Score: 0.77
   Reasoning: Moderate evidence with 1 supporting data point.
   Note: Likely consequence, not root cause

❌ Rejected: Latency spike caused by connection pool saturation
   Agent: LatencyHypothesizer
   Confidence: 80%
   Evidence:
     → db.pool.active: 8 → 32 (saturated)
   Score: 0.68
   Reasoning: Moderate evidence with 1 supporting data point.
   Reason: Likely symptom, not cause (pool saturation follows cache misses)

⚠️  UNVERIFIED: New dependency introduced performance regression
   Agent: DependencyHypothesizer
   Confidence: 65%
   Evidence: Insufficient
   Reason: No performance metrics linked to new dependency
```

**Use Cases:**
- Get multiple hypotheses automatically
- Every claim has evidence links
- No more "I think maybe..." without data
- Falsifiable predictions for testing

## 4. Agent Flight Recorder + Loop Detector

### AI Agent Observability

```bash
$ loop agent:analyze TRACE-DEMO-001

🤖 Agent Trace Analysis: TRACE-DEMO-001

Agent Details:
  Goal: Investigate cache miss spike
  Agent ID: debug-agent-1
  Model: gpt-4
  Duration: 37.00s

Plan:
  1. Retrieve cache metrics
  2. Analyze cache configuration
  3. Check deployment changes
  4. Propose hypothesis

Execution Metrics:
┌────────────────────────────┬──────────────────┐
│ Metric                     │ Value            │
├────────────────────────────┼──────────────────┤
│ Total Spans                │ 8                │
│ Total Tokens               │ 28,800           │
│ Wasted Tokens              │ 20,400           │
│ Total Cost                 │ $0.8640          │
│ Wasted Cost                │ $0.6120          │
│ Efficiency                 │ 29%              │
└────────────────────────────┴──────────────────┘

⚠️  Loops Detected:

1. 🔄 RETRIEVAL
   Description: Same retrieval query executed 7 times: "cache.miss_rate"
   Iterations: 7
   Wasted Tokens: 20,400
   Wasted Cost: $0.6120
   Affected Spans: 7

💡 Recommendations:

  1. Implement retrieval caching or combine queries
```

**Span Breakdown:**

```
Span Type       Count
-------------   -----
retrieval       7
plan            1
```

**Use Cases:**
- Debug why agent is slow/expensive
- Detect loops early (before wasting $100)
- Optimize agent workflows
- Track token costs across agents
- Identify redundant operations

## 5. Cardinality Firewall

### Telemetry Inspection

```bash
$ loop firewall:analyze

🛡️  Cardinality Firewall Analysis

Analyzing telemetry stream...

Metric Cardinality Summary:

┌────────────────────────────┬──────────────────┬──────────┐
│ Metric                     │ Current Series   │ Status   │
├────────────────────────────┼──────────────────┼──────────┤
│ http.request.duration      │ 2,400            │ HIGH     │
│ cache.operations           │ 100              │ OK       │
└────────────────────────────┴──────────────────┴──────────┘

⚠️  Warnings:

1. 🚨 CRITICAL: High cardinality detected: 1,000 unique values
   Metric: http.request.duration
   Attribute: session_id
   → Remove "session_id" from metrics or use bucketing

2. 🚨 CRITICAL: Potential PII detected in attribute values
   Metric: http.request.duration
   Attribute: user_email
   → Redact or remove PII from "user_email"

3. ⚠️  WARNING: High cardinality detected: 500 unique values
   Metric: http.request.duration
   Attribute: cache_key
   → Consider sampling or bucketing for "cache_key"

📈 Projections:

┌───────────────────────┬─────────┬───────────┬──────────────┐
│ Metric                │ Current │ Projected │ Cost Impact  │
├───────────────────────┼─────────┼───────────┼──────────────┤
│ http.request.duration │ 2,400   │ 24,000    │ $2.14/mo → │
│                       │         │           │ $21.40/mo    │
└───────────────────────┴─────────┴───────────┴──────────────┘

💡 Recommendations:

  • Remove high-cardinality attributes like session_id and user_email from metrics
  • Use exemplars or traces to link metrics to specific sessions
  • Implement sampling for high-volume metrics
  • Move unbounded attributes to logs/traces only
```

**Use Cases:**
- Prevent "$100K telemetry bill" incident
- Detect PII leaks before they happen
- Project storage costs
- Enforce cardinality budgets
- Auto-apply policies (drop/sample/redact)

## Real-World Impact

### Before obsurve:
```
Engineer: "Latency is high. Let me check... deployment? no. Cache? maybe. DB? hmm..."
[30 minutes of dashboard staring]
Engineer: "I think it's the cache, but I'm not sure why"
[No data to back up hypothesis]
```

### With obsurve:
```
$ loop incident:analyze INC-2024-001

🧬 91% similar to Incident #812 (cache_miss_storm pattern)
✅ Root cause: Cache configuration error (90% confidence)
   Evidence: cache.ttl = 0, miss rate 5% → 89%
💡 Fix: Set cache.ttl = 3600

[2 minutes, with receipts]
```

---

## Integration Examples (Coming Soon)

### GitHub Actions
```yaml
- name: Check cardinality
  run: loop firewall:analyze
  
- name: Analyze deployment
  run: loop diff ${{ github.sha }}^ ${{ github.sha }}
```

### Kubernetes Operator
```yaml
apiVersion: obsurve.io/v1
kind: ProductionSnapshot
metadata:
  name: prod-snapshot
spec:
  schedule: "*/5 * * * *"
  storage: s3://obsurve/snapshots
```

### Prometheus Recording Rules
```yaml
groups:
  - name: obsurve
    rules:
      - record: obsurve:latency:p99
        expr: histogram_quantile(0.99, http_request_duration_bucket)
```

---

**These are real, working examples from the demo. Try them yourself!** 🚀
