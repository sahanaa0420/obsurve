# Regression Detective Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn obsurve into a deploy regression detective: from real OTLP traces it detects deploys, flags statistically significant per-endpoint regressions, explains them with critical-path attribution, verifies fixes, and matches similar past incidents.

**Architecture:** Ingest writes raw spans (48 h) to SQLite. A watcher inside `loop serve` profiles settled requests into compact `requests` rows, checks each recent deploy per endpoint with non-parametric tests, and on a regression builds an `Analysis` (findings, rejections, changes) that is frozen into an incident. CLI, API and web UI all read from one server. The logic lives in pure modules (`stats`, `detect`, `profile`, `compare`, `incident`, `report`) with unit tests. `storage`, the receiver and the watcher are integration-tested with a seeded synthetic OTLP generator, which also powers `loop demo`.

**Tech Stack:** TypeScript (strict), Node ≥ 18, better-sqlite3, Express 5, React 18 + Vite + recharts + react-router-dom, jest (core), vitest (web), bash e2e with the official OpenTelemetry SDK serializers.

**Spec:** `docs/superpowers/specs/2026-12-02-regression-detective-design.md` (read it before any task).

## Global Constraints

- Every number shown anywhere derives from ingested data. No hardcoded evidence, metrics or hypotheses (the demo only generates OTLP traffic plus one labelled human note).
- No new runtime dependencies. Statistics are hand-written; webhooks use global `fetch`.
- `packages/core` is CommonJS (`module: commonjs`); `packages/cli` and `packages/web` are ESM. Strict TS everywhere.
- Env vars (exact names and defaults): `OBSURVE_DB_PATH` (`~/.obsurve/data.db`), `OBSURVE_TOKEN` (unset), `OBSURVE_URL` (`http://localhost:8080`), `OBSURVE_WEBHOOK_URL`, `OBSURVE_PUBLIC_URL`, `OBSURVE_RETENTION_DAYS` (14), `OBSURVE_SPAN_RETENTION_HOURS` (48), `OBSURVE_SETTLE_MS` (20000), `OBSURVE_WATCH_INTERVAL_MS` (30000), `OBSURVE_MIN_REQUESTS` (50), `OBSURVE_OTLP_PORT` (4318), `OBSURVE_API_PORT` (8080), `OBSURVE_HOST` (`127.0.0.1`), `OBSURVE_PRICING`.
- Detection constants (verbatim from spec): alpha `0.001`; min requests `50` per side; median rise `≥ 20%` and `≥ 5 ms`; tail share `≥ 10%`; p95 rise `≥ 20%` and `≥ 5 ms`; error rise `≥ 1 percentage point`; recovered p95 slack `+10%`; per-side cap `2,000` requests; baseline window starts `1 h` before the candidate's first-seen time; deploys watched for `24 h`; settle time `20 s`.
- Tests never touch `~/.obsurve`: use `makeTempStorage()` (`packages/core/src/__tests__/helpers/tmp-db.ts`) or `':memory:'`, and port `0`.
- Commits are authored by the git user only: no `Co-Authored-By` or "Generated with" lines. Work on branch `regression-detective`.
- Lean code: no abstractions beyond this plan. Known ceilings get a `// ponytail:` comment naming the limit and the upgrade path.
- Run commands from the repo root unless a step says otherwise. Core tests: `cd packages/core && npx jest <path>`. Web tests: `cd packages/web && npx vitest run <path>`.

## Shared types (written by Task 1 into `packages/core/src/types.ts`; every later task uses these names)

```ts
// Kept as-is from today's types.ts: Signal, CausalNode, Evidence, AgentTrace, AgentSpan, AgentMetrics, Loop,
// CardinalityReport, MetricCardinality, AttributeCardinality, CardinalityWarning, CardinalityProjection,
// Policy, Condition, Action. Removed: ProductionSnapshot, Dependency, ModelVersion, FeatureFlag,
// MetricSnapshot, Percentiles, ResourceSnapshot, old Incident, Resolution, Hypothesis, Prediction, Context,
// HypothesisAgent, ScoredHypothesis.

export interface SpanEvent { name: string; timestamp?: number; attributes: Record<string, unknown> }
export interface SpanRow {
  traceId: string; spanId: string; parentSpanId?: string;
  service: string; version: string; environment: string;
  name: string; kind: number; startMs: number; endMs: number; durationMs: number;
  isError: boolean; isEntry: boolean; endpoint?: string; category: string;
  attributes: Record<string, unknown>; events: SpanEvent[];
}
/** op key → [criticalMs, calls, totalMs, errors, category] */
export type OpStatsTuple = [number, number, number, number, string];
export type Profile = Record<string, OpStatsTuple>;
export interface RequestRow {
  traceId: string; spanId: string; service: string; environment: string; version: string; endpoint: string;
  startMs: number; durationMs: number; isError: boolean; profile?: Profile;
}
export interface DeployRow {
  service: string; environment: string; version: string; baselineVersion: string | null;
  firstSeenMs: number; lastSeenMs: number; resource: Record<string, unknown>;
}
export type CheckStatus = 'insufficient_data' | 'healthy' | 'regressed';
export interface RegressionCheck {
  status: CheckStatus; latencyRegressed: boolean; errorsRegressed: boolean;
  baselineRequests: number; candidateRequests: number;
  baselineP50: number; baselineP95: number; candidateP50: number; candidateP95: number;
  baselineErrorRate: number; candidateErrorRate: number;
  mannWhitneyP: number; tailShare: number; tailP: number; errorP: number;
}
export interface DeployCheckRow {
  service: string; environment: string; version: string; endpoint: string;
  status: CheckStatus; checkedMs: number; check: RegressionCheck;
}
export interface OpStats { presence: number; callsPerRequest: number; perCallMs: number; meanCriticalMs: number; errorRate: number }
export type FindingKind = 'new_operation' | 'more_calls' | 'slower_calls' | 'new_errors' | 'self_time' | 'removed_operation' | 'changed';
export interface Finding {
  op: string; category: string; kind: FindingKind;
  impactMs: number;   // added mean critical-path ms per request (negative = time saved)
  share: number;      // impactMs / totalDeltaMs, 0 when totalDeltaMs <= 0
  baseline: OpStats; candidate: OpStats;
  slowShare: number;  // share of slow candidate requests (> baseline p95) that call this op
  fastShare: number;  // share of fast candidate requests (<= baseline p50) that call this op
  summary: string;
}
export interface SideSummary {
  version: string; requests: number; p50: number; p95: number; p99: number; meanMs: number;
  errorRate: number; perMinute: number; fromMs: number; toMs: number;
}
export interface Rejection { claim: string; reason: string }
export interface Change { key: string; before?: string; after?: string }
export interface Analysis {
  service: string; environment: string; endpoint: string;
  baseline: SideSummary; candidate: SideSummary; check: RegressionCheck;
  totalDeltaMs: number; explainedMs: number; otherMs: number;
  findings: Finding[];          // latency findings by impactMs desc, then new_errors findings
  rejected: Rejection[]; notes: string[];
  changes: { resource: Change[]; flags: Change[] };
  examples: { baselineTraceId?: string; candidateTraceId?: string };
}
export type IncidentStatus = 'open' | 'fixed' | 'rolled_back';
export interface Incident {
  id: string; title: string; timestamp: number; severity: 'medium' | 'high' | 'critical'; status: IncidentStatus;
  service: string; environment: string; endpoint: string; baselineVersion: string; candidateVersion: string;
  kind: 'latency' | 'errors' | 'latency+errors';
  fingerprint: string; causalChain: CausalNode[];
  analysis: Analysis;
  baselineSample: { durations: number[]; errors: number };
  candidateSample: { durations: number[]; errors: number };
  exampleSpans: { baseline: SpanRow[]; candidate: SpanRow[] };
  similar: Array<{ id: string; similarity: number }>;
  verification?: { atMs: number; version: string; status: 'fixed' | 'rolled_back'; p95: number; confirmed: string[] };
  stillRegressedIn?: string;
  notes: Array<{ atMs: number; text: string }>;
}
export type IncidentSummary = Pick<Incident, 'id' | 'title' | 'timestamp' | 'severity' | 'status' | 'service' |
  'environment' | 'endpoint' | 'baselineVersion' | 'candidateVersion' | 'similar'>;
export type Verdict = 'watching' | 'healthy' | 'regressed';
```

## File map

| File | Responsibility | Task |
|---|---|---|
| `core/src/types.ts` | shared types above | 1 |
| `core/src/random.ts` | seeded PRNG + lognormal (demo, tests) | 2 |
| `core/src/stats.ts` | quantile, mean, p-values | 2 |
| `core/src/detect.ts` | regression decision per endpoint | 3 |
| `core/src/span-meta.ts` | per-span derived fields at ingest | 4 |
| `core/src/profile.ts` | critical path, request profile, `profileSettled` job | 4, 7 |
| `core/src/storage.ts` | SQLite schema + queries | 5 |
| `core/src/otlp-receiver.ts` | OTLP ingest → spans/deploys/flags, auth | 6 |
| `core/src/synthetic.ts` | seeded OTLP/JSON traffic generator | 7 |
| `core/src/compare.ts` | comparison engine → `Analysis` | 8 |
| `core/src/report.ts` | text formatting (CLI, webhook) | 8, 12 |
| `core/src/incident.ts` | incident building, severity, genome chain, verification | 9 |
| `core/src/watcher.ts`, `core/src/notify.ts` | the loop inside `serve`; webhooks | 10 |
| `core/src/auth.ts`, `core/src/api.ts` | token auth; JSON API + static UI | 11 |
| `cli/src/client.ts`, `cli/src/commands/*` | CLI over the API | 12 |
| `web/src/**` | UI | 13 |
| `cli/src/commands/demo.ts` | real-pipeline demo | 14 |
| `core/src/pricing.ts`, `core/src/loop-detector.ts` | agent cost fixes | 15 |
| `scripts/e2e.sh`, `core/test-support/otlp-fixtures.js`, docs, Docker, CI | end-to-end + docs | 16 |

## Review Focus

1. **One trace split across several export requests** (SDK batch processors do this): the profile must include children that arrived in a later request before the settle time. Pinned in Task 7.
2. **Clock skew** (child spans starting before or ending after their parent): critical-path attribution must still sum exactly to the entry span's duration. Pinned in Task 4.
3. **Services without `service.version`**: no deploys and no incidents, no crash, and `why --since` still works. Pinned in Tasks 6 and 10.
4. **High-cardinality span names** (IDs in names, hundreds of endpoints): checks capped to the 50 busiest endpoints per deploy, and comparisons capped to 200 operations with the rest folded into "other". Pinned in Tasks 8 and 10.
5. **`loop serve` restart mid-deploy**: `first_seen_ms` and baselines survive. A restart never creates a second deploy or a duplicate incident. Pinned in Tasks 6 and 10.

---

### Task 1: Cut dead features and define the new domain types

Remove everything the spec deletes, keep the build and tests green, and put the shared types in place.

**Files:**
- Delete: `packages/core/src/{hypothesis,snapshot,diff,plugin,migrations}.ts`, `packages/core/src/__tests__/{hypothesis,snapshot,diff}.test.ts`, `packages/plugins/` (whole), `packages/demo/` (whole), `packages/cli/src/commands/{diff,incident,demo}.ts`, `packages/web/src/pages/Timeline.tsx`, `packages/web/src/test/Timeline.test.tsx`
- Modify: `packages/core/src/types.ts` (Shared types), `packages/core/src/index.ts` (drop deleted exports), `packages/core/src/storage.ts` (drop `snapshots`, `hypotheses`, `cardinality_reports` tables and their methods, drop `findSimilarIncidents(fingerprint)`; incidents use the new `Incident` type; `listIncidents` skips stored rows without an `analysis` field, i.e. old-format rows), `packages/core/src/api.ts` (drop `/api/snapshots`, `/api/incidents` stays), `packages/cli/src/commands/snapshot.ts` → move `policyCommand` into `firewall.ts`, then delete `snapshot.ts`, `packages/cli/src/index.ts` (remove `demo`, `snapshot`, `log`, `diff`, `incident*` commands), `packages/cli/package.json` + `tsconfig.json` (drop `@obsurve/demo`), root `package.json` (drop `demo` script), `.github/workflows/ci.yml` (drop "Run demo" step; make Lint step `run: npm run lint --if-present`), `Dockerfile` (drop demo/plugins lines), `packages/web/src/App.tsx` (drop Timeline tab; default tab `incidents`), `scripts/e2e.sh` (drop checks for removed commands and `/api/snapshots`), `packages/core/src/__tests__/{storage,genome}.test.ts`
- Create: `packages/core/src/__tests__/helpers/incident.ts`

**Interfaces:**
- Produces: all Shared types; `makeIncident(overrides?: Partial<Incident>): Incident` (test helper; a valid minimal incident with an empty-findings `Analysis`, `status: 'open'`, `causalChain` of one `deploy` node).

- [ ] **Step 1:** Delete the files listed above and apply the modifications. `genome.ts` stays unchanged; its tests build incidents via `makeIncident({ causalChain, fingerprint })`.
- [ ] **Step 2:** Update `storage.test.ts`: remove snapshot/hypothesis/cardinality-report tests; incident tests use `makeIncident`. Add `it('skips old-format incidents when listing')`: insert a raw old row (`INSERT INTO incidents ... data = '{"id":"INC-DEMO-001","causalChain":[]}'`), then assert `listIncidents()` returns only the `makeIncident` one.
- [ ] **Step 3:** Run `npm install` (refreshes the lockfile after the removed workspaces), then `npm run build && npm test`. Expected: build succeeds; all remaining tests pass.
- [ ] **Step 4:** Run `E2E_SKIP_BUILD=1 npm run e2e`. Expected: `E2E` passes with the remaining checks.
- [ ] **Step 5:** Commit: `git add -A && git commit -m "Remove demo-only features and define regression detective types"`

---

### Task 2: Statistics and seeded randomness

**Files:**
- Create: `packages/core/src/stats.ts`, `packages/core/src/random.ts`
- Test: `packages/core/src/__tests__/stats.test.ts`

**Interfaces:**
- Produces:
  - `mean(xs: number[]): number` (0 for empty)
  - `quantile(sorted: number[], q: number): number` (nearest rank: `sorted[ceil(q*n)-1]` clamped; 0 for empty)
  - `upperTailP(z: number): number` (= 1 − Φ(z), via the Abramowitz–Stegun 7.1.26 erf)
  - `mannWhitneyGreaterP(baseline: number[], candidate: number[]): number` (one-sided p that candidate is stochastically greater; average ranks for ties; tie-corrected variance; continuity 0.5; returns 1 when either side is empty or the variance is 0)
  - `binomialGreaterP(k: number, n: number, p0: number): number` (normal approximation with continuity correction; 1 when n = 0)
  - `twoProportionGreaterP(xb: number, nb: number, xc: number, nc: number): number` (one-sided pooled z; 1 when n = 0 or the pooled rate is 0 or 1)
  - `seededRandom(seed: number): () => number` (mulberry32)
  - `lognormal(rand: () => number, median: number, sigma: number): number` (Box–Muller)
  - All exported from `index.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
it('upperTailP matches the normal table', () => {
  expect(upperTailP(0)).toBeCloseTo(0.5, 6);
  expect(upperTailP(1.96)).toBeCloseTo(0.025, 3);
  expect(Math.abs(upperTailP(3.09) - 0.001)).toBeLessThan(5e-5);
});
it('quantile uses nearest rank', () => {
  expect(quantile([10, 20, 30, 40], 0.5)).toBe(20);
  expect(quantile([10, 20, 30, 40], 0.95)).toBe(40);
  expect(quantile([], 0.5)).toBe(0);
});
it('mannWhitneyGreaterP: shifted up is significant, same/down is not', () => {
  const lo = Array.from({ length: 50 }, (_, i) => i + 1), hi = lo.map((x) => x + 50);
  expect(mannWhitneyGreaterP(lo, hi)).toBeLessThan(1e-4);
  expect(mannWhitneyGreaterP(hi, lo)).toBeGreaterThan(0.99);
  expect(mannWhitneyGreaterP(lo, lo)).toBeGreaterThan(0.4);
  expect(mannWhitneyGreaterP([5, 5, 5], [5, 5, 5])).toBe(1);
  expect(mannWhitneyGreaterP([], [1])).toBe(1);
});
it('binomialGreaterP', () => {
  expect(binomialGreaterP(5, 100, 0.05)).toBeGreaterThan(0.4);
  expect(binomialGreaterP(31, 100, 0.05)).toBeLessThan(1e-4);
  expect(binomialGreaterP(0, 0, 0.05)).toBe(1);
});
it('twoProportionGreaterP', () => {
  expect(twoProportionGreaterP(1, 1000, 1, 1000)).toBeGreaterThan(0.4);
  expect(twoProportionGreaterP(2, 1000, 60, 1000)).toBeLessThan(1e-4);
  expect(twoProportionGreaterP(0, 100, 0, 100)).toBe(1);
});
it('seededRandom is deterministic and lognormal centres on the median', () => {
  const a = seededRandom(42), b = seededRandom(42);
  expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  const r = seededRandom(7), xs = Array.from({ length: 4000 }, () => lognormal(r, 100, 0.5)).sort((x, y) => x - y);
  expect(quantile(xs, 0.5)).toBeGreaterThan(90);
  expect(quantile(xs, 0.5)).toBeLessThan(110);
});
```

- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/stats.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `stats.ts` and `random.ts` with the signatures above.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -am "Add statistics helpers and seeded randomness"` (add the new files first).

---

### Task 3: Regression decision

**Files:**
- Create: `packages/core/src/detect.ts`
- Test: `packages/core/src/__tests__/detect.test.ts`

**Interfaces:**
- Consumes: `stats.ts`, `random.ts` (tests only).
- Produces:
  - `interface Sample { durations: number[]; errors: number }`
  - `const DETECTION = { alpha: 0.001, minRequests: 50, medianRise: 0.2, p95Rise: 0.2, minAbsMs: 5, tailShare: 0.1, errorRise: 0.01, recoveredP95Slack: 0.1 }`
  - `checkRegression(baseline: Sample, candidate: Sample, minRequests = DETECTION.minRequests): RegressionCheck`
  - `isRecovered(baseline: Sample, current: Sample, minRequests = DETECTION.minRequests): boolean` (true iff `checkRegression(...).status === 'healthy'` and `candidateP95 <= baselineP95 * 1.1`)

Decision rules, verbatim from the spec: `insufficient_data` if either side has fewer than `minRequests` requests. Latency regressed if (`mannWhitneyGreaterP < alpha` **and** p50 up ≥ 20% **and** ≥ 5 ms) **or** (`tailShare` = the share of candidate requests with duration > baseline p95; `binomialGreaterP(k, n, 0.05) < alpha` **and** `tailShare ≥ 0.10` **and** p95 up ≥ 20% **and** ≥ 5 ms). Errors regressed if `twoProportionGreaterP < alpha` **and** error rate up ≥ 0.01. Otherwise `healthy`.

- [ ] **Step 1: Write the failing tests** (helper `draw(seed, n, median, sigma = 0.4)` returns `n` lognormal durations via `seededRandom(seed)`).

```ts
it('needs 50 requests per side', () => {
  expect(checkRegression({ durations: draw(1, 200, 100), errors: 0 }, { durations: draw(2, 49, 300), errors: 0 }).status).toBe('insufficient_data');
});
it('never flags same-distribution pairs (false-positive guard, 200 seeds)', () => {
  let flagged = 0;
  for (let s = 1; s <= 200; s++) {
    const c = checkRegression({ durations: draw(s, 300, 100), errors: 3 }, { durations: draw(s + 1000, 300, 100), errors: 3 });
    if (c.status === 'regressed') flagged++;
  }
  expect(flagged).toBe(0);
});
it('flags a +50% median shift', () => {
  const c = checkRegression({ durations: draw(3, 400, 100), errors: 0 }, { durations: draw(4, 400, 150), errors: 0 });
  expect(c.status).toBe('regressed'); expect(c.latencyRegressed).toBe(true);
});
it('ignores a statistically significant but tiny shift (+3%)', () => {
  expect(checkRegression({ durations: draw(5, 5000, 100), errors: 0 }, { durations: draw(6, 5000, 103), errors: 0 }).status).toBe('healthy');
});
it('flags a tail-only regression (15% of requests 10x slower)', () => {
  const base = draw(7, 1000, 100);
  const cand = draw(8, 1000, 100).map((d, i) => (i % 100 < 15 ? d * 10 : d));
  const c = checkRegression({ durations: base, errors: 0 }, { durations: cand, errors: 0 });
  expect(c.latencyRegressed).toBe(true); expect(c.tailShare).toBeGreaterThan(0.1);
});
it('flags errors 0.5% -> 5%, not 0.5% -> 1.0%', () => {
  const d = draw(9, 1000, 100), d2 = draw(10, 1000, 100);
  expect(checkRegression({ durations: d, errors: 5 }, { durations: d2, errors: 50 }).errorsRegressed).toBe(true);
  expect(checkRegression({ durations: d, errors: 5 }, { durations: d2, errors: 10 }).status).toBe('healthy');
});
it('isRecovered', () => {
  const base = { durations: draw(11, 500, 100), errors: 0 };
  expect(isRecovered(base, { durations: draw(12, 500, 100), errors: 0 })).toBe(true);
  expect(isRecovered(base, { durations: draw(13, 500, 160), errors: 0 })).toBe(false);
});
```

- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/detect.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `detect.ts`. Add `// ponytail: repeated checks every tick inflate false positives; strict alpha + practical thresholds keep it acceptable; switch to always-valid sequential tests if users see noise`.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: `git add packages/core/src/detect.ts packages/core/src/__tests__/detect.test.ts && git commit -m "Add per-endpoint regression decision"`

---

### Task 4: Span metadata and critical-path request profiles

**Files:**
- Create: `packages/core/src/span-meta.ts`, `packages/core/src/profile.ts`
- Test: `packages/core/src/__tests__/profile.test.ts`

**Interfaces:**
- Produces (`span-meta.ts`):
  - `resourceIdentity(resource: Record<string, unknown>): { service: string; version: string; environment: string }`: `service.name` (default `unknown`), `service.version` (default `unversioned`), `deployment.environment.name` ?? `deployment.environment` (default `default`).
  - `spanCategory(attrs: Record<string, unknown>, kind: number): string`: `db.system.name` ?? `db.system` value (lower-case); else `http` for kind 3 (CLIENT) with `http.request.method`/`http.method`; else `rpc` if `rpc.system`; `messaging` if `messaging.system`; `llm` if any `gen_ai.*` key; else `internal`.
  - `entryEndpoint(name: string, attrs: Record<string, unknown>): string`: `"{method} {http.route}"` when `http.route` exists (method from `http.request.method` ?? `http.method`; omit the method if absent), else `name`.
  - `isEntrySpan(parentSpanId: string | undefined, kind: number): boolean`: no parent, or kind 2 (SERVER) / 5 (CONSUMER).
  - `cleanResource(resource: Record<string, unknown>): Record<string, unknown>`: removes `service.instance.id`, `service.version`, `host.*`, `process.pid`, `process.command*`, `container.id`, `k8s.pod.*`.
- Produces (`profile.ts`):
  - `criticalPath(root: SpanRow, childrenOf: Map<string, SpanRow[]>): Map<string, number>` (spanId → attributed ms; the values sum to `root.endMs - root.startMs`)
  - `buildProfile(entry: SpanRow, traceSpans: SpanRow[]): Profile`

Critical path (the signature does not determine it; implement exactly this):

```ts
function walk(s: SpanRow, lo: number, hi: number) {      // attributes exactly hi - lo ms to s and its descendants
  let cursor = hi;
  for (const kid of [...(childrenOf.get(s.spanId) ?? [])].sort((a, b) => b.endMs - a.endMs)) {
    const kEnd = Math.min(kid.endMs, cursor), kStart = Math.max(kid.startMs, lo);
    if (kEnd <= kStart) continue;
    add(s, cursor - kEnd);
    walk(kid, kStart, kEnd);
    cursor = kStart;
    if (cursor <= lo) break;
  }
  add(s, cursor - lo);
}
walk(root, root.startMs, root.endMs);
```

`buildProfile` rules: the subtree is descendants of `entry` via parent links, excluding (with their subtrees) spans that are entry spans of the same service as `entry`. Op key = `self:${entry.endpoint}` for the entry span itself, else the span name, prefixed `"${span.service} › "` when `span.service !== entry.service`. Per key: criticalMs = Σ attributed ms, calls = number of spans, totalMs = Σ durationMs, errors = number of `isError` spans, category = the first span's category.

- [ ] **Step 1: Write the failing tests** (helper `span(id, parent, start, end, extra?)` builds a `SpanRow` with service `checkout`, version `1`, category `internal`).

```ts
it('sequential children', () => {
  const p = buildProfile(entry(0, 100), [entry(0, 100), span('a', 'e', 10, 40, { name: 'A' }), span('b', 'e', 50, 90, { name: 'B' })]);
  expect(p['self:POST /checkout'][0]).toBe(30); expect(p.A[0]).toBe(30); expect(p.B[0]).toBe(40);
});
it('parallel child fully covered by a longer sibling gets no critical time', () => {
  const p = buildProfile(entry(0, 100), [entry(0, 100), span('a', 'e', 10, 90, { name: 'A' }), span('b', 'e', 20, 60, { name: 'B' })]);
  expect(p.A[0]).toBe(80); expect(p.B[0]).toBe(0); expect(p.B[1]).toBe(1); expect(p['self:POST /checkout'][0]).toBe(20);
});
it('overlapping siblings split the window', () => {
  const p = buildProfile(entry(0, 100), [entry(0, 100), span('a', 'e', 0, 60, { name: 'A' }), span('b', 'e', 50, 100, { name: 'B' })]);
  expect(p.B[0]).toBe(50); expect(p.A[0]).toBe(50);
});
it('clock skew: children outside the parent are clipped and totals still equal the duration', () => {   // Review Focus 2
  const p = buildProfile(entry(0, 100), [entry(0, 100), span('a', 'e', -20, 30, { name: 'A' }), span('b', 'e', 90, 130, { name: 'B' })]);
  const total = Object.values(p).reduce((t, v) => t + v[0], 0);
  expect(total).toBe(100); expect(p.A[0]).toBe(30); expect(p.B[0]).toBe(10);
});
it('nested spans, repeated calls, downstream service prefix, same-service entry excluded', () => {
  const spans = [entry(0, 100), span('c', 'e', 10, 50, { name: 'cart.load' }),
    ...[0, 1, 2].map((i) => span(`q${i}`, 'c', 12 + i * 10, 20 + i * 10, { name: 'SELECT carts', category: 'postgresql' })),
    span('h', 'e', 55, 95, { name: 'POST', kind: 3 }), span('s', 'h', 60, 90, { name: 'POST /charge', service: 'payments', kind: 2, isEntry: true }),
    span('x', 'e', 96, 99, { name: 'POST /checkout', kind: 2, isEntry: true })];          // nested entry of the same service: its own request
  const p = buildProfile(entry(0, 100), spans);
  expect(p['SELECT carts'][1]).toBe(3); expect(p['SELECT carts'][4]).toBe('postgresql');
  expect(p['payments › POST /charge'][0]).toBe(30);
  expect(p['POST /checkout']).toBeUndefined();
  expect(Object.values(p).reduce((t, v) => t + v[0], 0)).toBe(100);
});
it('span metadata helpers', () => {
  expect(resourceIdentity({})).toEqual({ service: 'unknown', version: 'unversioned', environment: 'default' });
  expect(resourceIdentity({ 'service.name': 's', 'service.version': '9', 'deployment.environment.name': 'prod' })).toEqual({ service: 's', version: '9', environment: 'prod' });
  expect(entryEndpoint('POST', { 'http.request.method': 'POST', 'http.route': '/checkout' })).toBe('POST /checkout');
  expect(entryEndpoint('GET /x', {})).toBe('GET /x');
  expect(spanCategory({ 'db.system.name': 'Redis' }, 3)).toBe('redis');
  expect(spanCategory({ 'http.request.method': 'GET' }, 3)).toBe('http');
  expect(spanCategory({ 'gen_ai.request.model': 'm' }, 1)).toBe('llm');
  expect(isEntrySpan(undefined, 1)).toBe(true); expect(isEntrySpan('p', 2)).toBe(true); expect(isEntrySpan('p', 3)).toBe(false);
  expect(cleanResource({ 'host.name': 'h', 'service.instance.id': 'i', 'feature.x': 'y' })).toEqual({ 'feature.x': 'y' });
});
```

- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/profile.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `span-meta.ts` and `profile.ts` (`criticalPath`, `buildProfile`; `profileSettled` comes in Task 7). Export both from `index.ts`.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: `git add packages/core/src/{span-meta,profile,index}.ts packages/core/src/__tests__/profile.test.ts && git commit -m "Add span metadata and critical-path request profiles"`

---

### Task 5: Storage v2

**Files:**
- Modify: `packages/core/src/storage.ts`
- Test: `packages/core/src/__tests__/storage.test.ts`

**Interfaces:**
- Consumes: Shared types.
- Produces (new `Storage` methods; existing agent/policy/signal/firewall methods unchanged):
  - constructor sets `journal_mode=WAL` (skipped for `':memory:'`), `synchronous=NORMAL`, `busy_timeout=5000`, `user_version=2`
  - `transaction<T>(fn: () => T): T`
  - `insertSpans(spans: SpanRow[]): void` (INSERT OR REPLACE; resets `profiled` to 0)
  - `getTraceSpans(traceIds: string[]): SpanRow[]` (batches of 500)
  - `unprofiledEntries(endedBeforeMs: number, limit: number): SpanRow[]`
  - `saveRequests(rows: RequestRow[]): void` (INSERT OR REPLACE, and marks the matching span rows `profiled = 1`, in one transaction)
  - `listRequests(q: { service: string; environment: string; endpoint?: string; version?: string; fromMs?: number; toMs?: number; limit: number; withProfile?: boolean }): RequestRow[]` (newest first; `profile` is parsed only when `withProfile`)
  - `endpointsFor(service: string, environment: string, version: string): Array<{ endpoint: string; requests: number }>` (descending by count)
  - `versionCounts(service: string, environment: string, fromMs: number, toMs: number): Array<{ version: string; requests: number }>`
  - `activeServices(sinceMs: number): Array<{ service: string; environment: string; requests: number; lastSeenMs: number }>`
  - `recordSeen(rows: Array<{ service: string; environment: string; version: string; resource: Record<string, unknown>; seenMs: number }>): void` (skips version `unversioned`; inserts with `first_seen_ms = last_seen_ms = seenMs`; on conflict keeps `MIN(first_seen_ms)` and `MAX(last_seen_ms)`)
  - `getDeploy(service: string, environment: string, version: string): DeployRow | null`; `listDeploys(opts?: { service?: string; sinceMs?: number }): DeployRow[]` (newest `firstSeenMs` first); `setBaselineVersion(service: string, environment: string, version: string, baseline: string): void`
  - `saveDeployCheck(row: DeployCheckRow): void`; `listDeployChecks(service: string, environment: string, version: string): DeployCheckRow[]`
  - `addFlagEvaluations(rows: Array<{ service: string; environment: string; version: string; key: string; variant: string; count: number }>): void` (adds to existing counts); `flagVariants(service: string, environment: string, version: string): Record<string, Record<string, number>>`
  - `nextIncidentId(): string` (`INC-0001`, `INC-0002`, …, from the max existing `INC-<digits>` id)
  - `saveIncident(incident: Incident): void` (now INSERT OR REPLACE); `getIncident(id: string): Incident | null`; `listIncidents(limit = 100): Incident[]`
  - `metricValues(service: string, name: RegExp, fromMs: number, toMs: number): number[]` (metric signals whose `data.resource['service.name'] === service` within the window, numeric `data.value`, at most 20,000 rows scanned)
  - `prune(nowMs: number, opts: { spanRetentionMs: number; retentionMs: number; batch?: number }): { spans: number; requests: number; signals: number }` (deletes in rowid batches, default 5,000, until a batch comes back short)

DDL (column names are an interface for later SQL):

```sql
CREATE TABLE IF NOT EXISTS spans (trace_id TEXT NOT NULL, span_id TEXT NOT NULL, parent_span_id TEXT,
  service TEXT NOT NULL, version TEXT NOT NULL, environment TEXT NOT NULL, name TEXT NOT NULL, kind INTEGER NOT NULL,
  start_ms REAL NOT NULL, end_ms REAL NOT NULL, duration_ms REAL NOT NULL, is_error INTEGER NOT NULL,
  is_entry INTEGER NOT NULL, endpoint TEXT, category TEXT NOT NULL, attributes TEXT NOT NULL, events TEXT NOT NULL,
  profiled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (trace_id, span_id));
CREATE INDEX IF NOT EXISTS idx_spans_start ON spans(start_ms);
CREATE INDEX IF NOT EXISTS idx_spans_unprofiled ON spans(is_entry, profiled, end_ms);
CREATE TABLE IF NOT EXISTS requests (trace_id TEXT NOT NULL, span_id TEXT NOT NULL, service TEXT NOT NULL,
  environment TEXT NOT NULL, version TEXT NOT NULL, endpoint TEXT NOT NULL, start_ms REAL NOT NULL,
  duration_ms REAL NOT NULL, is_error INTEGER NOT NULL, profile TEXT NOT NULL, PRIMARY KEY (trace_id, span_id));
CREATE INDEX IF NOT EXISTS idx_requests_lookup ON requests(service, environment, endpoint, version, start_ms);
CREATE INDEX IF NOT EXISTS idx_requests_start ON requests(start_ms);
CREATE TABLE IF NOT EXISTS deploys (service TEXT NOT NULL, environment TEXT NOT NULL, version TEXT NOT NULL,
  baseline_version TEXT, first_seen_ms REAL NOT NULL, last_seen_ms REAL NOT NULL, resource TEXT NOT NULL,
  PRIMARY KEY (service, environment, version));
CREATE TABLE IF NOT EXISTS deploy_checks (service TEXT NOT NULL, environment TEXT NOT NULL, version TEXT NOT NULL,
  endpoint TEXT NOT NULL, status TEXT NOT NULL, checked_ms REAL NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (service, environment, version, endpoint));
CREATE TABLE IF NOT EXISTS flag_evaluations (service TEXT NOT NULL, environment TEXT NOT NULL, version TEXT NOT NULL,
  key TEXT NOT NULL, variant TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (service, environment, version, key, variant));
```

- [ ] **Step 1: Write the failing tests** in `storage.test.ts` (new `describe('Regression data')`; helper `row(i, over)` builds a `SpanRow`/`RequestRow`).
  - `insertSpans` + `getTraceSpans` round-trip, including attributes and events; re-inserting the same span is idempotent (count unchanged).
  - `unprofiledEntries(endedBefore)` returns only entry spans with `end_ms < endedBefore` and `profiled = 0`; after `saveRequests` for one of them it is no longer returned.
  - `listRequests` filters by version, endpoint and time window, returns newest first and respects `limit`; `profile` is undefined unless `withProfile`.
  - `endpointsFor` returns counts in descending order; `versionCounts` respects the window; `activeServices` groups by service and environment.
  - `recordSeen` skips `unversioned`; calling it twice with seenMs 200 then 100 gives `firstSeenMs` 100 and `lastSeenMs` 200.
  - **Restart (Review Focus 5):** `recordSeen` and `setBaselineVersion`, then `close()`, open a new `Storage` on the same file and `recordSeen` the same version at a later time. Expect `firstSeenMs` unchanged and `baselineVersion` kept.
  - `addFlagEvaluations` twice sums the counts; `flagVariants` returns `{ experimental_cache: { on: 7 } }`.
  - `nextIncidentId()` returns `INC-0001` on an empty DB and `INC-0003` after saving `INC-0002`.
  - `prune`: spans older than `spanRetentionMs` and requests/signals older than `retentionMs` are removed with `batch: 2`; the returned counts match; deploys and incidents are kept.
  - `metricValues` returns only values for that service in the window.
- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/storage.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3:** Implement the methods and DDL.
- [ ] **Step 4:** Run `cd packages/core && npx jest`. Expected: all PASS.
- [ ] **Step 5:** Commit: `git commit -am "Add span, request, deploy and flag storage"`

---

### Task 6: Ingest traces into spans, deploys and flags; OTLP auth

**Files:**
- Modify: `packages/core/src/otlp-receiver.ts`
- Test: `packages/core/src/__tests__/otlp-receiver.test.ts`, `packages/core/src/__tests__/otlp-protobuf.test.ts`

**Interfaces:**
- Consumes: `span-meta.ts`, Storage v2.
- Produces:
  - `new OTLPReceiver(storage, port = 4318, options: { quiet?: boolean; token?: string; host?: string } = {})` (listens on `host`, default `127.0.0.1`)
  - `ingestTraces(body: OTLPTrace): Promise<void>` (public; same path as `POST /v1/traces`)
  - When `token` is set, `/v1/*` requires `Authorization: Bearer <token>` and otherwise returns 401 `{ error: 'Unauthorized' }`. `/health` stays open.

Behaviour: for each export request, in one `storage.transaction`:
- Build a `SpanRow` per span. An empty-string `parentSpanId` counts as none. `kind` defaults to 0. Times use `nanosToMillis`; when start is missing, use `Date.now()` for both start and end. `isError` = status code 2. `endpoint` is set only for entry spans.
- `storage.insertSpans(rows)`.
- `storage.recordSeen` once per (service, environment, version) in the request, with `seenMs` = the earliest span start and `resource = cleanResource(resourceAttrs)`.
- Aggregate span events named `feature_flag.evaluation` or `feature_flag`: key = `feature_flag.key`; variant = `feature_flag.result.variant` ?? `feature_flag.variant` ?? `String(feature_flag.result.value)`. Write them with `storage.addFlagEvaluations`.
- Trace spans are no longer written to `signals`. The agent-trace path (`updateAgentTrace`) is unchanged.

- [ ] **Step 1: Write the failing tests** (OTLP/JSON bodies built inline).
  - `stores spans with identity, entry flag, endpoint and category`: a SERVER root with `http.route` `/checkout` + `http.request.method` `POST`, plus a CLIENT child with `db.system.name: 'redis'`, all under resource `{service.name: checkout, service.version: 817, deployment.environment.name: prod}`. Expect `getTraceSpans([traceId])`: root `isEntry` true, `endpoint` `'POST /checkout'`; child `category` `'redis'`, `isEntry` false; both `version: '817'`, `environment: 'prod'`.
  - `records a deploy with cleaned resource`: `getDeploy('checkout','prod','817')` has `firstSeenMs` = root start and `resource` without `host.name`.
  - `unversioned services record no deploy (Review Focus 3)`: no `service.version` gives spans with version `'unversioned'` and `listDeploys()` returns `[]`.
  - `aggregates feature flag evaluations`: two spans with a `feature_flag.evaluation` event (`feature_flag.key: experimental_cache`, `feature_flag.result.variant: on`) give `flagVariants(...)` → `{ experimental_cache: { on: 2 } }`.
  - `requires the bearer token when configured`: receiver with `token: 's3cret'`. No header → 401; `Bearer s3cret` → 200; `/health` → 200.
  - `ingestTraces` stores the same rows as the HTTP route.
  - Update the existing tests that read `getSignals('trace')` (`otlp-receiver.test.ts` lines ~55 and ~302, `otlp-protobuf.test.ts` ~74) to assert on `getTraceSpans` instead, keeping their intent (ids, times, parent links, typed attributes, events, status, all spans kept).
- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/otlp-receiver.test.ts src/__tests__/otlp-protobuf.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `cd packages/core && npx jest`. Expected: all PASS.
- [ ] **Step 5:** Commit: `git commit -am "Ingest traces into spans, deploys and flag evaluations; optional OTLP token"`

---

### Task 7: Synthetic traffic generator and settled-request profiling

**Files:**
- Create: `packages/core/src/synthetic.ts`
- Modify: `packages/core/src/profile.ts` (add `profileSettled`)
- Test: `packages/core/src/__tests__/profiling.test.ts`

**Interfaces:**
- Consumes: `random.ts`, `profile.ts` (`buildProfile`), Storage v2, `OTLPReceiver.ingestTraces`.
- Produces:
  - `interface SyntheticCall { name: string; category: 'postgresql' | 'redis' | 'http' | 'internal'; medianMs: number; calls?: number; errorRate?: number; service?: string }`. `service` set means a downstream call: emit a CLIENT span (kind 3, `http.request.method`) in the caller plus a SERVER span (kind 2, `http.route`, same name) in `service`, in a second `resourceSpans` entry.
  - `interface SyntheticVersion { service: string; version: string; environment?: string; endpoint: { method: string; route: string }; selfMs: number; calls: SyntheticCall[]; errorRate?: number; resource?: Record<string, string>; flags?: Record<string, string> }`
  - `syntheticTraces(v: SyntheticVersion, opts: { startMs: number; endMs: number; requests: number; seed: number }): OTLPTrace`
    - Requests are evenly spaced over `[startMs, endMs)`.
    - Each request: a SERVER root named `"{method} {route}"` with `http.route` and `http.request.method`. Self time = `selfMs / 2` before the first call and `selfMs / 2` after the last.
    - Calls run sequentially, each repeated `calls` times (default 1). Durations are `lognormal(rand, medianMs, 0.25)`. DB/redis spans get `db.system.name` set to the category.
    - The root gets status ERROR with probability `errorRate`, and so does a call with its own `errorRate`.
    - `flags` become `feature_flag.evaluation` events on the root.
    - Resource = `{ service.name, service.version, deployment.environment.name, ...resource }`.
    - Trace and span ids are deterministic hex from `seed`.
  - `profileSettled(storage: Storage, nowMs: number, settleMs: number, limit = 5000): number`. Loads `unprofiledEntries(nowMs - settleMs, limit)` and their traces' spans, builds `RequestRow`s (`isError` from the entry span, `profile` from `buildProfile`), calls `saveRequests`, and returns the count.

- [ ] **Step 1: Write the failing tests**
  - `profiles settled requests from synthetic traffic`: ingest `syntheticTraces({ service: 'checkout', version: '1', endpoint: { method: 'POST', route: '/checkout' }, selfMs: 10, calls: [{ name: 'SELECT carts', category: 'postgresql', medianMs: 40, calls: 2 }] }, { startMs: T0, endMs: T0 + 60_000, requests: 100, seed: 1 })`. Then `profileSettled(storage, T0 + 120_000, 20_000)` returns 100; `listRequests({ service: 'checkout', environment: 'default', limit: 1000, withProfile: true })` has 100 rows; each profile has `'SELECT carts'` with calls 2 and the critical-path sum equal to `durationMs` (±0.001).
  - `skips requests that have not settled`: with `nowMs = T0 + 60_000 + 5_000` and `settleMs` 20,000, only requests ending before `T0 + 45_000` are profiled; a second call later profiles the rest, with no duplicates.
  - `includes children that arrived in a later export request (Review Focus 1)`: split one synthetic trace's OTLP body into two requests (root first, then children). Both are ingested before settle; after `profileSettled` the profile contains the child op.
  - `downstream calls are attributed to the other service`: a call with `service: 'payments'` gives profile key `'payments › POST /charge'`, and the `payments` service gets its own request rows.
  - `is deterministic`: same seed → identical OTLP bodies (`JSON.stringify` equal).
- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/profiling.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `synthetic.ts` and `profileSettled`. Export them from `index.ts`.
- [ ] **Step 4:** Run `cd packages/core && npx jest`. Expected: all PASS.
- [ ] **Step 5:** Commit: `git add -A packages/core && git commit -m "Add synthetic OTLP traffic and settled-request profiling"`

---

### Task 8: Comparison engine

**Files:**
- Create: `packages/core/src/compare.ts`, `packages/core/src/report.ts`
- Test: `packages/core/src/__tests__/compare.test.ts`

**Interfaces:**
- Consumes: `stats.ts`, `detect.ts`, `span-meta.ts`, Storage v2.
- Produces:
  - `report.ts`: `formatMs(ms: number): string` (`< 1000` → `"${Math.round(ms)}ms"`, else `"${(ms / 1000).toFixed(2)}s"`); `formatPct(rate: number): string` (`"${(rate * 100).toFixed(rate < 0.01 ? 2 : 1)}%"`)
  - `opStats(rows: RequestRow[]): Record<string, OpStats & { category: string }>`: presence = share of rows with calls > 0; callsPerRequest = Σcalls / n; perCallMs = ΣtotalMs / Σcalls; meanCriticalMs = ΣcriticalMs / n; errorRate = Σerrors / Σcalls (0 when there are no calls)
  - `interface CompareInput { service: string; environment: string; endpoint: string; baselineVersion: string; candidateVersion: string; baseline: RequestRow[]; candidate: RequestRow[]; baselineResource?: Record<string, unknown>; candidateResource?: Record<string, unknown>; baselineFlags?: Record<string, Record<string, number>>; candidateFlags?: Record<string, Record<string, number>>; cpu?: [number[], number[]]; memory?: [number[], number[]] }` (rows carry profiles; `cpu`/`memory` are [baseline, candidate] utilization values)
  - `compareRequests(input: CompareInput): Analysis`
  - `interface CompareQuery { service: string; environment?: string; endpoint?: string; baseline?: string; candidate?: string; sinceMs?: number; limit?: number; minRequests?: number }`
  - `loadComparison(storage: Storage, q: CompareQuery): Analysis`. Throws `Error` with a user-facing message (`No deploys seen for service "x"`, `No baseline version yet for x 817`, `Not enough requests: 12 on 817 (need 50)`).

Rules (`compareRequests`):
- `totalDeltaMs` = mean(candidate durations) − mean(baseline durations). `check = checkRegression(...)`.
- Per op in the union: `delta = C.meanCriticalMs − B.meanCriticalMs`. Kind is the first match:
  - `self:` prefix → `self_time`
  - `B.presence ≤ 0.05 && C.presence ≥ 0.5` → `new_operation`
  - `B.presence ≥ 0.5 && C.presence ≤ 0.05` → `removed_operation`
  - `C.cpr / B.cpr ≥ 1.5` and `|C.perCall / B.perCall − 1| ≤ 0.25` → `more_calls`
  - `C.perCall / B.perCall ≥ 1.3` → `slower_calls`
  - otherwise `changed`
- Latency findings: `delta > 0` and `delta ≥ 0.02 × totalDeltaMs` (when `totalDeltaMs > 0`, else `delta ≥ 5`). Also `removed_operation` with `|delta| ≥ 0.02 × |totalDeltaMs|`. Order by `impactMs` desc.
- `explainedMs` = Σ positive impacts listed; `otherMs = totalDeltaMs − Σ listed impacts`.
- Error findings (`new_errors`): ops where C has ≥ 20 calls, `twoProportionGreaterP(Berr, Bcalls, Cerr, Ccalls) < 0.001`, and the error rate is up ≥ 0.01; ranked by rise, appended after the latency findings.
- More than 200 ops: keep the 200 with the largest `|delta|`; the rest only contribute to `otherMs` (Review Focus 4).
- `slowShare`/`fastShare` per the Shared types comments.
- Summaries, exact:
  - new_operation: `new in ${C}: ${cpr.toFixed(1)}× per request, ${formatMs(perCall)} per call`
  - more_calls: `called ${b.toFixed(1)}× → ${c.toFixed(1)}× per request; each call ${formatMs(bp)} → ${formatMs(cp)}`
  - slower_calls: `each call ${formatMs(bp)} → ${formatMs(cp)} (${(cp / bp).toFixed(1)}×)`
  - self_time: `time added inside ${endpoint}'s own code, not in any call it makes`
  - removed_operation: `no longer called in ${C}`
  - changed: `critical-path time ${formatMs(b)} → ${formatMs(c)} per request`
  - new_errors: `errors ${formatPct(b)} → ${formatPct(c)} of calls`
- Rejections (latency ones only when `check.latencyRegressed`):
  - Each `more_calls` finding: `{ claim: '${op} got slower', reason: 'each call takes ${formatMs(bp)} vs ${formatMs(cp)}; only the number of calls changed (${b}× → ${c}×)' }`.
  - Traffic: `perMinute = n / max(1, (toMs − fromMs) / 60000)` for each side, ratio = C / B. If `0.8 ≤ ratio ≤ 1.25`, add `{ claim: 'More traffic', reason: '${B} vs ${C} requests/min' }` (rounded). If `ratio > 1.5`, add a note `Traffic rose ${ratio.toFixed(1)}× (${B} → ${C} requests/min); load may contribute.`
  - cpu/memory, when both arrays are non-empty (values > 1 and ≤ 100 are divided by 100): if the |mean difference| < 0.1, add `{ claim: 'CPU pressure' | 'Memory pressure', reason: 'average ${formatPct(b)} vs ${formatPct(c)}' }`; otherwise a note.
  - Errors: if latency regressed, errors did not regress, and |rise| < 0.01, add `{ claim: 'Errors or timeouts', reason: 'error rate ${formatPct(b)} vs ${formatPct(c)}' }`.
- Changes:
  - `resource`: keys differing between the two resources (both cleaned; `service.version` excluded).
  - `flags`: dominant (max-count) variant per key, differing keys only (including added and removed).
- Examples: the candidate row closest to candidate p95 and the baseline row closest to baseline p50.

`loadComparison` resolution:
- Environment defaults to that of the service's most recent deploy, else `default`.
- Version mode (no `sinceMs`): candidate = `q.candidate` ?? the latest deploy's version; baseline = `q.baseline` ?? that deploy's `baselineVersion`.
- Endpoint = `q.endpoint` ?? the regressed endpoint from `listDeployChecks` ?? the busiest from `endpointsFor`.
- Candidate rows = `listRequests({ version: C, limit })`. Baseline rows = `listRequests({ version: B, fromMs: deploy(C).firstSeenMs − 3_600_000, limit })`; if that gives fewer than `minRequests`, retry without `fromMs`. `limit` defaults to 2,000.
- `sinceMs` mode: baseline = requests with `start < since` from `since − 24 h`; candidate = `start ≥ since`; version labels `before`/`after`.
- Also loads resources from deploys, `flagVariants`, and `metricValues(service, /cpu/i | /memory|mem\./i, window)`.

- [ ] **Step 1: Write the failing tests** (build `RequestRow`s via `profileSettled` on synthetic traffic, or with a tiny `req(duration, profile)` helper):
  - `explains a new redis call plus N+1 selects`: baseline from synthetic v816 (self 15, `SELECT carts` 40 ms × 1); candidate v817 (`redis GET cart` 600 ms new, `SELECT carts` × 6). Expect: `findings[0]` is `new_operation` on `'redis GET cart'` with category `redis`; a `more_calls` finding on `'SELECT carts'`; `explainedMs + otherMs ≈ totalDeltaMs` (±1 ms); `rejected` contains claim `'SELECT carts got slower'` and `'More traffic'`; `findings[0].slowShare > 0.9`; `examples.candidateTraceId` defined.
  - `flags a slower dependency`: per-call 40 ms → 120 ms gives `slower_calls` with summary containing `(3.0×)`.
  - `reports self time`: only `selfMs` grows → `self_time` finding on `self:POST /checkout`.
  - `reports new errors`: a call's errorRate 0 → 0.2 over 300 requests → `new_errors` finding.
  - `diffs resource attributes and flags`: `candidateFlags { experimental_cache: { on: 5 } }` vs baseline `{ off: 5 }` → `changes.flags` = `[{ key: 'experimental_cache', before: 'off', after: 'on' }]`; a host key difference is not listed.
  - `folds ops beyond 200 into other (Review Focus 4)`: 300 distinct op names → ≤ 200 ops considered; totals still reconcile.
  - `loadComparison` errors: unknown service → throws `No deploys seen`; `sinceMs` mode works for an `unversioned` service (Review Focus 3).
  - `formatMs(48.4) === '48ms'`, `formatMs(1940) === '1.94s'`, `formatPct(0.002) === '0.20%'`, `formatPct(0.25) === '25.0%'`.
- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/compare.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement and export from `index.ts`.
- [ ] **Step 4:** Run `cd packages/core && npx jest`. Expected: all PASS.
- [ ] **Step 5:** Commit: `git add -A packages/core && git commit -m "Add comparison engine with data-driven findings and rejections"`

---

### Task 9: Incident building, genome and verification

**Files:**
- Create: `packages/core/src/incident.ts`
- Test: `packages/core/src/__tests__/incident.test.ts` (plus `genome.test.ts` if similarity needs coverage for the new chain)

**Interfaces:**
- Consumes: `Analysis`, `IncidentGenome` (unchanged), `detect.ts`, `compare.ts` (`opStats`), `report.ts`.
- Produces:
  - `severityOf(check: RegressionCheck): Incident['severity']`. Latency ratio = candidateP95 / max(baselineP95, 1), counted only when latency regressed; error rise counted only when errors regressed. `critical` if ratio ≥ 3 or rise ≥ 0.10; `high` if ratio ≥ 2 or rise ≥ 0.05; else `medium`.
  - `incidentTitle(a: Analysis): string`:
    - latency: `${service}: ${endpoint} slower since ${C} (p95 ${formatMs} → ${formatMs})`
    - errors: `${service}: ${endpoint} errors up since ${C} (${formatPct} → ${formatPct})`
    - both: `${service}: ${endpoint} slower and failing since ${C}`
  - `causalChain(a: Analysis): CausalNode[]`. Node `deploy` → one node per finding except `removed_operation` (id `f<i>`, type `${kind}:${category}`, description = summary) → symptom node (id `symptom`, type `latency_regression` | `error_regression` | `latency_error_regression`). With no findings, `deploy` → `symptom`. `evidence: []`.
  - `buildIncident(args: { id: string; analysis: Analysis; baseline: RequestRow[]; candidate: RequestRow[]; exampleSpans: Incident['exampleSpans']; past: Incident[] }): Incident`. `timestamp = analysis.candidate.toMs`, `status 'open'`, samples frozen (≤ 2,000 durations + error counts), fingerprint from `IncidentGenome.generateFingerprint`, `similar` = top 3 of `findSimilarIncidents` mapped to `{ id, similarity }` rounded to 2 decimals, `notes: []`.
  - `confirmedCauses(findings: Finding[], now: Record<string, OpStats>): string[]` (a missing op counts as presence/calls 0):
    - new_operation → `now.presence ≤ 0.05`
    - more_calls → `cpr ≤ baseline.cpr × 1.2`
    - slower_calls → `perCall ≤ baseline.perCall × 1.15`
    - self_time and changed → `meanCrit ≤ baseline.meanCrit + max(5, 0.1 × baseline.meanCrit)`
    - new_errors → `errorRate ≤ baseline.errorRate + 0.005`
    - removed_operation → never confirmed
  - `verifyIncident(incident: Incident, current: RequestRow[], atMs: number, minRequests = 50): Pick<Incident, 'status' | 'verification' | 'stillRegressedIn'>`. `current` = the requests served after the bad version stopped. Dominant version = the most frequent. If `isRecovered(incident.baselineSample, sample)`: status `rolled_back` when every current row's version is `baselineVersion`, else `fixed`; verification `{ atMs, version: dominant, status, p95, confirmed: confirmedCauses(findings, opStats(current)) }`. If not recovered: `{ status: 'open', stillRegressedIn: dominant }`.

- [ ] **Step 1: Write the failing tests** (build `Analysis` via `compareRequests` on synthetic data, as in Task 8):
  - `severityOf`: p95 ×3.2 → critical; ×2.1 → high; ×1.4 → medium; errors +6 pp → high.
  - `incidentTitle` for the latency case equals `'checkout: POST /checkout slower since 817 (p95 …)'` (use a `toMatch(/^checkout: POST \/checkout slower since 817 \(p95 \d+ms → [\d.]+s\)$/)`).
  - `causalChain` types are `['deploy', 'new_operation:redis', 'more_calls:postgresql', 'latency_regression']` for the redis/N+1 analysis.
  - `buildIncident` on a second service with the same pattern, given `past = [first]`, gives `similar[0]` = `{ id: first.id, similarity: 1 }`.
  - `verifyIncident`:
    - current = v818 with the v816 shape → `fixed`, `confirmed` includes `'redis GET cart'` and `'SELECT carts'`
    - current = v816 rows → `rolled_back`
    - current = v818 still slow → `{ status: 'open', stillRegressedIn: '818' }`
- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/incident.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement and export.
- [ ] **Step 4:** Run `cd packages/core && npx jest`. Expected: all PASS.
- [ ] **Step 5:** Commit: `git add -A packages/core && git commit -m "Build incidents with genome fingerprints and verification"`

---

### Task 10: The watcher and webhooks

**Files:**
- Create: `packages/core/src/watcher.ts`, `packages/core/src/notify.ts`
- Test: `packages/core/src/__tests__/watcher.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 3–9.
- Produces:
  - `interface WatcherOptions { settleMs: number; minRequests: number; spanRetentionMs: number; retentionMs: number; pruneEveryMs: number; webhookUrl?: string; publicUrl?: string; log?: (msg: string) => void }`
  - `watcherOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): WatcherOptions` (defaults from Global Constraints; `pruneEveryMs` 3,600,000)
  - `class Watcher { constructor(storage: Storage, opts: WatcherOptions); tick(nowMs = Date.now()): Promise<{ profiled: number; opened: string[]; resolved: string[] }>; start(intervalMs: number): void; stop(): void }`. `start` runs `tick` on an interval, never overlapping; errors are logged and never thrown.
  - `incidentText(incident: Incident, event: 'opened' | 'fixed' | 'rolled_back', publicUrl?: string): string` (in `notify.ts`; one line + the link `${publicUrl}/incidents/${id}` when set)
  - `notify(url: string, incident: Incident, event: 'opened' | 'fixed' | 'rolled_back', publicUrl?: string): Promise<void>`. URLs on host `hooks.slack.com` get `{ text }`; others get `{ event, text, incident }`. 5 s timeout. Never throws (it logs).

`tick(now)` order:
1. `profileSettled(storage, now, settleMs)`.
2. For deploys with `firstSeenMs ≥ now − 24 h` and no baseline: `versionCounts(service, env, first − 3_600_000, first)` excluding itself; the max with > 0 requests → `setBaselineVersion`.
3. For each deploy in the window with a baseline, for the 50 busiest endpoints (Review Focus 4):
   - Candidate sample = `listRequests({ version, endpoint, limit: 2000 })`. Baseline sample per Task 8's window rule.
   - Run `checkRegression` and save the result with `saveDeployCheck`.
   - If regressed and no incident exists, in any status, for (service, env, endpoint, candidate version) (Review Focus 5): run `loadComparison` and `buildIncident` (examples' spans via `getTraceSpans`; `past` = `listIncidents()`), save it, add its id to `opened`, and `notify` when a `webhookUrl` is set.
4. For each open incident: `recent = listRequests({ endpoint, limit: 200 })`. Skip it if `recent` contains the candidate version or has fewer than `minRequests` rows.
   - Otherwise, `badLast` = the start of the newest request of the bad version; `current = listRequests({ endpoint, fromMs: badLast + 1, limit: 2000, withProfile: true })`.
   - Skip if `current` has fewer than `minRequests` rows. Otherwise apply `verifyIncident` and save.
   - On a status change, add the id to `resolved` and notify. A `stillRegressedIn` change is saved without notifying.
5. If `now − lastPrune ≥ pruneEveryMs`: `prune(now, …)`.

- [ ] **Step 1: Write the failing tests.** Fixed `NOW = Date.parse('2026-06-01T12:00:00Z')`, `opts = { settleMs: 0, minRequests: 50, … }`, traffic via `receiver.ingestTraces(syntheticTraces(...))` on a receiver that is never started.
  - `opens one incident when 817 regresses and verifies the fix in 818`:
    - Ingest 816 over `[NOW−3h, NOW−2h]` (300 requests) and 817 (redis + N+1) over `[NOW−2h, NOW−1h]` (300), then `tick(NOW)`. Expect `opened` = `['INC-0001']`, `getIncident` has `status 'open'`, `analysis.findings[0].op === 'redis GET cart'`, a `regressed` deploy check for 817 `POST /checkout`, and a `healthy` check for an unaffected `GET /cart` endpoint generated alongside.
    - A second `tick(NOW)` opens nothing.
    - Ingest 818 (816 shape) over `[NOW−1h, NOW]` and `tick(NOW)`. Expect `resolved` = `['INC-0001']`, status `fixed`, `verification.confirmed` contains `'redis GET cart'`.
  - `marks a rollback`: same as above, but 816 is served again in the last hour → `rolled_back`.
  - `stays quiet for a healthy deploy`: 816 → 817 with an identical shape and different seeds → no incidents and every check `healthy`.
  - `ignores unversioned services (Review Focus 3)`: traffic without `service.version` → `tick` opens nothing and does not throw.
  - `does not duplicate incidents after a restart (Review Focus 5)`: after the first incident opens, close the storage, reopen the same file with a new `Watcher`, and `tick(NOW)` → `opened` is `[]`.
  - `links a similar incident in another service`: a second service `inventory` 41 → 42 with a new redis call + N+1 `SELECT stock` over the last hour → its incident's `similar[0].id === 'INC-0001'`.
  - `sends webhooks`: a local `http.createServer` capturing bodies; `webhookUrl` pointed at it → one `opened` POST whose JSON has `event: 'opened'` and `text` containing `POST /checkout`.
  - `caps endpoint checks at 50 per deploy (Review Focus 4)`: 60 synthetic endpoints → at most 50 deploy checks for that version.
- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/watcher.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement and export.
- [ ] **Step 4:** Run `cd packages/core && npx jest`. Expected: all PASS.
- [ ] **Step 5:** Commit: `git add -A packages/core && git commit -m "Add the deploy watcher with verification and webhooks"`

---

### Task 11: API, auth and static UI serving

**Files:**
- Create: `packages/core/src/auth.ts`
- Modify: `packages/core/src/api.ts`
- Test: `packages/core/src/__tests__/api.test.ts` (keep `api-firewall.test.ts` passing)

**Interfaces:**
- Consumes: Storage v2, `compare.ts` (`loadComparison`), Shared types.
- Produces:
  - `authMiddleware(token: string | undefined, allowBasic: boolean): express.RequestHandler`. No-op when there is no token. Otherwise it accepts `Bearer <token>`, or Basic with any user and password = token when `allowBasic`. Otherwise 401 `{ error: 'Unauthorized' }`, plus `WWW-Authenticate: Basic realm="obsurve"` when `allowBasic`.
  - `deployVerdict(checks: DeployCheckRow[]): Verdict`: `regressed` if any check regressed; `healthy` if at least one check is healthy and none is insufficient; else `watching`.
  - `createApiApp(storage: Storage, opts: { token?: string; webDir?: string } = {}): express.Application`. The wildcard CORS header is removed. Routes:
    - `GET /api/health` (open)
    - `GET /api/status` → `StatusResponse` (exported type) `= { services: Array<{ service: string; environment: string; requests24h: number; lastSeenMs: number; latestDeploy: (DeployRow & { verdict: Verdict }) | null }>; incidents: IncidentSummary[] }` (open incidents first, then the 10 most recent)
    - `GET /api/deploys?service=` → `Array<DeployRow & { verdict: Verdict; checks: DeployCheckRow[] }>`
    - `GET /api/incidents` → `IncidentSummary[]`
    - `GET /api/incidents/:id` → `Incident` | 404 `{ error }`
    - `POST /api/incidents/:id/note` with JSON `{ text }` (1–2,000 chars after trim, else 400) → updated `Incident`
    - `GET /api/compare?service&environment&endpoint&baseline&candidate&since` (`since` = ms epoch) → `Analysis` | 400 `{ error: message }`
    - `GET /api/traces/:traceId/spans` → `SpanRow[]` | 404
    - existing `/api/traces`, `/api/policies`, `/api/firewall/*`
  - When `webDir/index.html` exists: `express.static(webDir)` plus an SPA fallback for GET requests not under `/api`.

- [ ] **Step 1: Write the failing tests** (listen on port 0 and use `fetch`; seed data via the watcher flow from Task 10 or direct storage writes):
  - With a token: `/api/status` without auth → 401 with a `WWW-Authenticate` header; with `Bearer t` → 200; with `Basic base64('x:t')` → 200; `/api/health` → 200 without auth.
  - `/api/status` lists `checkout` with `latestDeploy.verdict === 'regressed'` and the open incident first.
  - `/api/incidents/INC-0001` returns the incident; an unknown id → 404.
  - `POST note` with `{ text: '  ' }` → 400; with `'Reverted the cache flag'` → 200, and `notes[0].text` matches.
  - `/api/compare?service=nope` → 400 `{ error: 'No deploys seen for service "nope"' }`.
  - `/api/traces/<id>/spans` returns the stored spans.
  - Given a temp `webDir` with `index.html`: `GET /incidents/INC-0001` → 200 HTML; `GET /api/unknown` → 404 JSON (not HTML).
  - `deployVerdict` table: [] → watching; [healthy] → healthy; [healthy, insufficient_data] → watching; [healthy, regressed] → regressed.
- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/api.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement and export.
- [ ] **Step 4:** Run `cd packages/core && npx jest`. Expected: all PASS.
- [ ] **Step 5:** Commit: `git add -A packages/core && git commit -m "Add regression API, token auth and UI hosting"`

---

### Task 12: CLI over the API

**Files:**
- Create: `packages/cli/src/client.ts`, `packages/cli/src/commands/{status,why,incidents,deploys}.ts`
- Modify: `packages/cli/src/commands/serve.ts`, `packages/cli/src/index.ts`, `packages/core/src/report.ts`
- Delete: `packages/cli/src/commands/ui.ts` (and the `http-proxy-middleware` dependency if nothing else uses it)
- Test: `packages/core/src/__tests__/report.test.ts`

**Interfaces:**
- Consumes: the API from Task 11, `Watcher`/`watcherOptionsFromEnv`, `report.ts`.
- Produces:
  - `report.ts` adds `formatAnalysis(a: Analysis): string`, `formatIncident(i: Incident): string` (header, status, verification or still-regressed line, `formatAnalysis`, similar incidents, notes), `formatStatus(s: StatusResponse): string`, `parseSince(input: string, nowMs: number): number` (`30m`/`2h`/`1d` relative, else `Date.parse`; throws on invalid). `StatusResponse` is the `/api/status` shape, exported from `api.ts`.
  - `client.ts`: `apiGet<T>(path: string): Promise<T>`, `apiPost<T>(path: string, body: unknown): Promise<T>`. Base URL from `--server` (global option) ?? `OBSURVE_URL` ?? `http://localhost:8080`; token from `--token` ?? `OBSURVE_TOKEN`. On a connection error, throw `Cannot reach obsurve at <url>. Is \`loop serve\` running? (set OBSURVE_URL or --server)`. On a non-2xx response, throw the API's `error` message.
  - Commands:
    - `loop serve [--otlp-port] [--api-port] [--host] [--db <path>]`: starts the receiver (with token and host), the API with `webDir` = `packages/web/dist` resolved from the CLI file (warns, without failing, if it isn't built), and `new Watcher(...).start(OBSURVE_WATCH_INTERVAL_MS)`. Warns when there is no token and `host` isn't `127.0.0.1`/`localhost`. Prints the OTLP endpoint, the UI URL and the two env lines the app needs. Clean shutdown also stops the watcher.
    - `loop status`, `loop why <INC-id | service> [--endpoint] [--env] [--baseline] [--candidate] [--since]`, `loop incidents`, `loop incident:note <id> <text...>`, `loop deploys [service]`.
    - Errors print in red and exit with code 1.

`formatAnalysis` must contain these sections in order (exact wording of headings; layout is the builder's):

```
checkout · POST /checkout · 816 → 817
p95 212ms → 1.94s · p50 140ms → 780ms · errors 0.20% → 0.25%
1,200 requests on 817 vs 1,800 on 816

Where the time went (+1.62s per request)
  + 1.38s  redis GET cart  new in 817: 1.0× per request, 1.38s per call
           in 97% of slow requests, 4% of fast ones
  …
  Explained 1.59s of 1.62s

Ruled out
  ✗ SELECT carts got slower: each call takes 41ms vs 42ms; only the number of calls changed (1.0× → 6.0×)

What changed between 816 and 817
  flag experimental_cache: off → on

Example traces: 817 <traceId> · 816 <traceId>
```

- [ ] **Step 1: Write the failing tests** in `report.test.ts`:
  - `formatAnalysis` on the redis/N+1 analysis contains `'Where the time went'`, `'redis GET cart'`, `'Ruled out'`, `'SELECT carts got slower'` and `'Explained'`, and omits `'What changed'` when there are no changes.
  - `formatIncident` for a fixed incident contains `'fixed in 818'` and `'confirmed cause: redis GET cart'`.
  - `parseSince('2h', NOW) === NOW - 7_200_000`; `parseSince('2026-06-01T10:00:00Z', NOW)` → that epoch; `parseSince('soon', NOW)` throws.
- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/report.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the report functions, then the CLI client and commands.
- [ ] **Step 4:** Run `npm run build && cd packages/core && npx jest`. Expected: build OK, tests PASS. Manual smoke: run `OBSURVE_DB_PATH=$(mktemp -d)/d.db node packages/cli/dist/index.js serve --api-port 18080 --otlp-port 14318 &`, then `OBSURVE_URL=http://127.0.0.1:18080 node packages/cli/dist/index.js status` prints an empty status (no crash), and `loop why INC-9999` exits 1 with the API's 404 message. Kill the server.
- [ ] **Step 5:** Commit: `git add -A && git commit -m "Add status, why, incidents and deploys commands over the API; serve runs everything"`

---

### Task 13: Web UI

Build pages that make the scenario visible. If the Skill tool is available, load `frontend-design` first. Keep the dark theme, make it sharp and readable, and use no new dependencies (recharts and react-router-dom are already installed).

**Files:**
- Create: `packages/web/src/api.ts` (typed `getJson<T>(path)`, `postJson<T>(path, body)`; types imported with `import type` from `@obsurve/core`), `packages/web/src/pages/{Overview,Incident,Deploys}.tsx`, `packages/web/src/components/{Waterfall,TimeBars,LatencyCompare}.tsx`, `packages/web/src/test/{Incident,Overview}.test.tsx`
- Modify: `packages/web/src/App.tsx` (BrowserRouter with routes `/`, `/incidents`, `/incidents/:id`, `/deploys`, `/agents`, `/firewall`; nav links), `packages/web/src/pages/Incidents.tsx` (list of `IncidentSummary` linking to `/incidents/:id`), `packages/web/src/index.css`, `packages/web/vite.config.ts` (dev proxy `/api` → `http://localhost:8080`)

**Interfaces:**
- Consumes: `/api/status`, `/api/deploys`, `/api/incidents`, `/api/incidents/:id`, `POST /api/incidents/:id/note` (Task 11).
- Produces: pages per spec §Web UI.
  - **Overview:** a services table with the latest deploy and verdict badge, plus the incidents list. Empty state shows the two env lines from `loop serve`.
  - **Incident:**
    - headline: title, status/severity badges, versions, p95/p50/errors with arrows, sample sizes
    - `LatencyCompare`: overlaid histograms of `baselineSample.durations` vs `candidateSample.durations`, log-spaced buckets
    - `TimeBars`: findings as horizontal bars of `impactMs`, with an "Explained X of Y" line
    - finding cards with summary, slow/fast share and baseline → candidate numbers
    - Ruled out; What changed; Similar incidents (links); Verification panel (fixed / rolled back / still regressed); notes with an add form
    - `Waterfall`: side by side for `exampleSpans.baseline` and `.candidate`; bars offset from the entry start, indented by depth, coloured by category, finding ops highlighted
  - **Deploys:** history per service with per-endpoint check chips.

- [ ] **Step 1: Write the failing tests** (mock `fetch` as the existing tests do):
  - `Incident` renders the title, `'Where the time went'`, the top finding op `'redis GET cart'`, a `'Ruled out'` item, `'Explained'`, and a verification panel `'Fixed in 818'` for a fixed incident fixture. Submitting a note calls `fetch` with `POST /api/incidents/INC-0001/note`.
  - `Overview` renders `checkout` with a `regressed` badge and the incident link `/incidents/INC-0001`; with no services it shows `OTEL_EXPORTER_OTLP_ENDPOINT`.
  - Fixtures live in `packages/web/src/test/fixtures.ts`, typed as `Incident` / `StatusResponse`.
- [ ] **Step 2:** Run `cd packages/web && npx vitest run`. Expected: new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `cd packages/web && npx vitest run && cd ../.. && npm run build`. Expected: PASS and build OK.
- [ ] **Step 5:** Commit: `git add -A packages/web && git commit -m "Rebuild the web UI around deploys and incidents"`

---

### Task 14: `loop demo` on the real pipeline

**Files:**
- Create: `packages/cli/src/commands/demo.ts`
- Modify: `packages/cli/src/index.ts`, root `package.json` (`"demo": "npm run build && node packages/cli/dist/index.js demo"`), `.github/workflows/ci.yml` (step `npm run build && node packages/cli/dist/index.js demo --no-serve`)

**Interfaces:**
- Consumes: `syntheticTraces`, `OTLPReceiver.ingestTraces` (receiver not started), `Watcher.tick`, `Storage`, the API by reusing `serveCommand` with `--db`.
- Produces: `loop demo [--no-serve] [--api-port <p>] [--db <path>]`. The DB defaults to `~/.obsurve/demo.db`; it is deleted and recreated on each run; it is never `OBSURVE_DB_PATH`.

Story (all timestamps relative to `now`, seeds fixed; `opts = { settleMs: 0, minRequests: 50 }`):
1. Over `[now−4h, now−3h)`: checkout 816 (`POST /checkout`: self 15 ms; `SELECT carts` postgresql 40 ms; downstream `payments` `POST /charge` 60 ms; flag `experimental_cache=off`; plus `GET /cart` 20 ms) and inventory 41 (`GET /stock`: self 8, `SELECT stock` 25 ms). Then `tick(now)`.
2. Over `[now−3h, now−2h)`: checkout 817 (adds `redis GET cart` redis 600 ms; `SELECT carts` × 6; `experimental_cache=on`; `GET /cart` unchanged) + inventory 41. Then `tick` → INC-0001 opens. Add note `"Demo note: disabled experimental_cache (it pointed at an unreachable Redis)"`.
3. Over `[now−2h, now−1h)`: checkout 818 (816 shape, flag off) + inventory 41. Then `tick` → INC-0001 fixed.
4. Over `[now−1h, now)`: inventory 42 (adds `redis GET stock` 400 ms; `SELECT stock` × 5) + checkout 818. Then `tick` → INC-0002 opens, similar to INC-0001.
5. Use about 600 requests per phase per endpoint. Print a short narrated story with the `formatIncident` output for both incidents. Unless `--no-serve`, print `Open http://localhost:<port>` and run `serveCommand({ db, apiPort })`.

- [ ] **Step 1:** Implement `demo.ts`. Every printed number comes from the stored incidents.
- [ ] **Step 2:** Run `npm run build && node packages/cli/dist/index.js demo --no-serve`. Expected output includes `INC-0001`, `redis GET cart`, `fixed in 818`, and `INC-0002` with `Similar to INC-0001`. Exit code 0. It finishes in under 20 s.
- [ ] **Step 3:** Run `node packages/cli/dist/index.js demo --api-port 18090 &`, then `curl -s localhost:18090/api/status` lists `checkout` and `inventory`, and `curl -s localhost:18090/` returns HTML. Kill it.
- [ ] **Step 4:** Commit: `git add -A && git commit -m "Run loop demo through the real ingest, detection and verification pipeline"`

---

### Task 15: Agent cost and context-explosion fixes

**Files:**
- Create: `packages/core/src/pricing.ts`
- Modify: `packages/core/src/loop-detector.ts`, `packages/core/src/otlp-receiver.ts` (agent path only: keep `inputTokens`/`outputTokens` per span; remove `calculateCost`), `packages/core/src/types.ts` (`AgentSpan` gains `inputTokens?: number; outputTokens?: number; model?: string`; `AgentMetrics.totalCost`/`wastedCost` become `number | null`), `packages/web/src/pages/AgentTraces.tsx` (shows "cost unknown" for null), `packages/cli/src/commands/agent.ts`
- Test: `packages/core/src/__tests__/loop-detector.test.ts`, `packages/core/src/__tests__/pricing.test.ts`, `otlp-receiver.test.ts` (drop the "Cost Calculation" block)

**Interfaces:**
- Produces:
  - `interface ModelPrice { inputPerM: number; outputPerM: number }`
  - `PRICING_AS_OF: string` and `DEFAULT_PRICING: Record<string, ModelPrice>`. Keys are model-name prefixes for current OpenAI, Anthropic and Google models. **Verify every price against the provider's pricing page at implementation time** and put the source URLs in a comment.
  - `loadPricing(path = process.env.OBSURVE_PRICING): Record<string, ModelPrice>` (file entries override the defaults)
  - `priceFor(model: string, table: Record<string, ModelPrice>): ModelPrice | null` (longest matching prefix, case-insensitive)
  - `LoopDetector.calculateMetrics(trace, pricing = loadPricing())`:
    - Per-span cost = `in/1e6 × inputPerM + out/1e6 × outputPerM`, using the span's model or the trace's model.
    - `totalCost` = the sum, or `null` if any span with tokens has an unknown price.
    - `wastedCost` = Σ (the span's wasted tokens / its tokens × the span's cost), or `null` likewise.
    - Never sorts `trace.spans` in place.
  - Context explosion: walk the LLM-call spans (`inputTokens > 0`) in start order. Find the longest run where `inputTokens` strictly increases. Flag it when its length is ≥ 3, its last input is ≥ 20,000, and its last input is ≥ 3 × its first. Wasted tokens for the span at index i ≥ 1 = `input_i − input_first`.

- [ ] **Step 1: Write the failing tests:**
  - `priceFor('gpt-4o-mini-2024-07-18', table)` picks the `gpt-4o-mini` entry, not `gpt-4o`; an unknown model → null.
  - A trace with an unknown model has `totalTokens` > 0 and `totalCost === null`.
  - A known model's cost equals the hand computation from a fixture table `{ 'm': { inputPerM: 1, outputPerM: 2 } }`: 1,000 in + 500 out → `0.002`.
  - Context explosion: inputs `[5k, 9k, 14k, 22k]` → one loop with `wastedTokens = 4k + 9k + 17k = 30000`. A long run of flat 6k inputs → no loop. A healthy long run with a total over 20k but no growth → no loop.
  - `calculateMetrics` leaves the order of `trace.spans` unchanged.
- [ ] **Step 2:** Run `cd packages/core && npx jest src/__tests__/loop-detector.test.ts src/__tests__/pricing.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement; update the UI and CLI to show "unknown" for null costs.
- [ ] **Step 4:** Run `npm run build && npm test`. Expected: all PASS.
- [ ] **Step 5:** Commit: `git add -A && git commit -m "Price agent tokens per model and fix context-explosion detection"`

---

### Task 16: End-to-end, docs, Docker, CI

**Files:**
- Modify: `packages/core/test-support/otlp-fixtures.js` (add `buildServiceTraces({ service, version, startMs, requests, slow })` using the official SDK + `ProtobufTraceSerializer`: SERVER root `POST /checkout` with `http.route`; children `SELECT carts` (postgresql) and, when `slow`, a new `redis GET cart` (redis, ~300 ms) plus 5 extra `SELECT carts`), `scripts/e2e.sh`, `README.md`, `docs/quickstart.md`, `docs/roadmap.md`, `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml`
- Delete: `docs/visual-guide.md`, `docs/examples.md`. Add the line `> Historical: the original v0 vision. Current design: docs/superpowers/specs/2026-12-02-regression-detective-design.md` at the top of `docs/design.md` and `docs/brainstorm.md`.

**Interfaces:**
- Consumes: everything.

- [ ] **Step 1:** Extend `scripts/e2e.sh` (keep its helpers and temp DB / free ports):
  - Start `loop serve` with `OBSURVE_WATCH_INTERVAL_MS=500 OBSURVE_SETTLE_MS=0 OBSURVE_TOKEN=e2e-token`.
  - POST protobuf for v1 (200 requests over the last 30 min) and v2 slow (200 requests over the last 10 min) with the bearer token. Without the token → 401.
  - Poll `/api/incidents` (Basic auth) until one incident exists (timeout 20 s). Assert its `analysis.findings[0].op === 'redis GET cart'`.
  - `loop why INC-0001` (with `OBSURVE_URL` and `OBSURVE_TOKEN`) contains `Where the time went` and `redis GET cart`. `loop status` contains `checkout`.
  - POST v3 (fast, 200 requests, newer timestamps) and poll until the incident status is `fixed`.
  - `GET /` on the API port returns HTML containing `<div id="root">`.
  - Keep the existing firewall, agent and protobuf checks.
- [ ] **Step 2:** Run `npm run build && npm test && npm run e2e`. Expected: `E2E PASSED` (or the script's success line) and exit 0.
- [ ] **Step 3:** Rewrite `README.md` around the scenario from the spec. Sections:
  - one-paragraph pitch
  - 2-minute setup (`loop serve` + the two env lines)
  - what happens on a deploy, with real `loop why` output copied from `loop demo --no-serve`
  - how it decides: tests, thresholds and critical path, in plain words
  - the verify and learn loop
  - honest limits: needs version tags; head sampling only, not tail; ~1,000 spans/s per instance; spans after the settle time are not counted; time inside one function is shown as self time
  - security (`OBSURVE_TOKEN`, `--host`)
  - config env table (Global Constraints)
  - secondary features (agent waste, firewall)
  - CLI reference
  - development

  Rewrite `docs/quickstart.md` as a short "your own service in 5 minutes" guide (Node OTel SDK snippet setting `service.version`). Rewrite `docs/roadmap.md` as a short list: tail-sampling weights, deploy markers from CI with commit ranges, always-valid sequential tests, a gRPC receiver, rollback-as-event history.
- [ ] **Step 4:** Docker:
  - Drop the plugins/demo lines.
  - Change the CMD to `node packages/cli/dist/index.js serve --host 0.0.0.0`.
  - Ports: 4318 and 8080 only.
  - `docker-compose.yml`: matching ports and `OBSURVE_TOKEN` passed through from the environment.
  - CI: build, test, e2e, `demo --no-serve`.
- [ ] **Step 5:** Commit: `git add -A && git commit -m "End-to-end regression story, docs and deployment updates"`
