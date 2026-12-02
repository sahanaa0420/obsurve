export interface Signal {
  id: string;
  timestamp: number;
  type: 'metric' | 'log' | 'trace' | 'snapshot';
  source: string;
  data: unknown;
}

export interface CausalNode {
  id: string;
  type: string;
  description: string;
  children: string[];
  evidence: Evidence[];
}

export interface Evidence {
  type: 'metric' | 'log' | 'trace' | 'snapshot';
  query: string;
  data: unknown;
  timestamp: number;
  relevance: number;
}

export interface AgentTrace {
  traceId: string;
  agentId: string;
  goal: string;
  plan: string[];
  model: string;
  spans: AgentSpan[];
  metrics: AgentMetrics;
  loops: Loop[];
}

export interface AgentSpan {
  spanId: string;
  parentSpanId?: string;
  name: string;
  type: 'invoke_agent' | 'invoke_workflow' | 'plan' | 'retrieval' | 'memory' | 'execute_tool';
  startTime: number;
  endTime: number;
  attributes: Record<string, unknown>;
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  model?: string;
  cost?: number;
}

export interface AgentMetrics {
  totalTokens: number;
  /** null = some span's model has no known price */
  totalCost: number | null;
  wastedTokens: number;
  wastedCost: number | null;
  duration: number;
}

export interface Loop {
  type: 'tool_call' | 'retrieval' | 'retry' | 'handoff' | 'context_explosion';
  spans: string[];
  iterations: number;
  wastedTokens: number;
  description: string;
}

export interface CardinalityReport {
  timestamp: number;
  metrics: MetricCardinality[];
  warnings: CardinalityWarning[];
  projections: CardinalityProjection[];
}

export interface MetricCardinality {
  name: string;
  currentSeries: number;
  attributes: AttributeCardinality[];
}

export interface AttributeCardinality {
  name: string;
  uniqueValues: number;
  type: 'low' | 'medium' | 'high' | 'unbounded';
  examples: string[];
}

export interface CardinalityWarning {
  severity: 'warning' | 'critical';
  metric: string;
  attribute: string;
  issue: string;
  recommendation: string;
}

export interface CardinalityProjection {
  metric: string;
  currentSeries: number;
  projectedSeries: number;
  costImpact: number;
}

export interface Policy {
  id: string;
  name: string;
  condition: Condition;
  action: Action;
}

export interface Condition {
  type: 'cardinality' | 'pii' | 'cost' | 'pattern';
  threshold?: number;
  pattern?: string;
}

export interface Action {
  type: 'drop' | 'sample' | 'redact' | 'alert';
  rate?: number;
}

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
  /** errorRate: absent on incidents verified before it was recorded */
  verification?: { atMs: number; version: string; status: 'fixed' | 'rolled_back'; p95: number; errorRate?: number; confirmed: string[] };
  stillRegressedIn?: string;
  notes: Array<{ atMs: number; text: string }>;
}
export type IncidentSummary = Pick<Incident, 'id' | 'title' | 'timestamp' | 'severity' | 'status' | 'service' |
  'environment' | 'endpoint' | 'baselineVersion' | 'candidateVersion' | 'similar'>;
export type Verdict = 'watching' | 'healthy' | 'regressed';
