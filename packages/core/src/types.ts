export interface Signal {
  id: string;
  timestamp: number;
  type: 'metric' | 'log' | 'trace' | 'snapshot';
  source: string;
  data: unknown;
}

export interface ProductionSnapshot {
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

export interface Dependency {
  name: string;
  version: string;
  previous?: string;
}

export interface ModelVersion {
  name: string;
  version: string;
  provider: string;
}

export interface FeatureFlag {
  name: string;
  enabled: boolean;
  rollout?: number;
}

export interface MetricSnapshot {
  latency: Percentiles;
  errorRate: number;
  throughput: number;
  availability: number;
}

export interface Percentiles {
  p50: number;
  p95: number;
  p99: number;
  p999?: number;
}

export interface ResourceSnapshot {
  cpu: number;
  memory: number;
  disk?: number;
  network?: number;
}

export interface CausalNode {
  id: string;
  type: string;
  description: string;
  children: string[];
  evidence: Evidence[];
}

export interface Incident {
  id: string;
  title: string;
  timestamp: number;
  severity: 'low' | 'medium' | 'high' | 'critical';
  causalChain: CausalNode[];
  fingerprint: string;
  hypotheses: Hypothesis[];
  resolution?: Resolution;
}

export interface Resolution {
  hypothesis: string;
  action: string;
  verified: boolean;
  outcome: string;
}

export interface Hypothesis {
  id: string;
  agent: string;
  claim: string;
  confidence: number;
  evidence: Evidence[];
  predictions?: Prediction[];
  verified: boolean;
}

export interface Evidence {
  type: 'metric' | 'log' | 'trace' | 'snapshot';
  query: string;
  data: unknown;
  timestamp: number;
  relevance: number;
}

export interface Prediction {
  claim: string;
  testable: boolean;
  test?: string;
}

export interface Context {
  incident?: Incident;
  snapshot?: ProductionSnapshot;
  signals: Signal[];
  metadata: Record<string, unknown>;
}

export interface HypothesisAgent {
  name: string;
  analyze(context: Context): Promise<Hypothesis[]>;
}

export interface ScoredHypothesis extends Hypothesis {
  score: number;
  reasoning: string;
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
  cost?: number;
}

export interface AgentMetrics {
  totalTokens: number;
  totalCost: number;
  wastedTokens: number;
  wastedCost: number;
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
