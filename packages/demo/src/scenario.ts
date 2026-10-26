import {
  ProductionSnapshot,
  Incident,
  AgentTrace,
  AgentSpan,
  Storage,
} from '@obsurve/core';

export class DemoScenario {
  private storage: Storage;

  constructor(storage: Storage) {
    this.storage = storage;
  }

  generateBaseline(): ProductionSnapshot {
    return {
      id: 'snapshot-816',
      commitHash: 'abc123def456',
      timestamp: Date.now() - 3600000,
      deployment: {
        version: '816',
        commit: 'abc123def456',
        environment: 'production',
      },
      dependencies: [
        { name: 'express', version: '4.18.2' },
        { name: 'pg', version: '8.11.0' },
        { name: 'winston', version: '3.10.0' },
      ],
      models: [
        { name: 'checkout-recommender', version: 'v2.1', provider: 'openai' },
      ],
      featureFlags: [
        { name: 'experimental_cache', enabled: false },
        { name: 'new_ui', enabled: true, rollout: 0.5 },
      ],
      metrics: {
        latency: { p50: 80, p95: 150, p99: 200 },
        errorRate: 0.001,
        throughput: 1000,
        availability: 0.9995,
      },
      resources: {
        cpu: 0.45,
        memory: 0.6,
      },
    };
  }

  generateProblematic(): ProductionSnapshot {
    return {
      id: 'snapshot-817',
      commitHash: 'def456ghi789',
      timestamp: Date.now(),
      deployment: {
        version: '817',
        commit: 'def456ghi789',
        environment: 'production',
      },
      dependencies: [
        { name: 'express', version: '4.18.2' },
        { name: 'pg', version: '8.11.0' },
        { name: 'winston', version: '3.10.0' },
        { name: 'redis', version: '4.6.7', previous: undefined },
      ],
      models: [
        { name: 'checkout-recommender', version: 'v3.0', provider: 'openai' },
      ],
      featureFlags: [
        { name: 'experimental_cache', enabled: true },
        { name: 'new_ui', enabled: true, rollout: 0.5 },
      ],
      metrics: {
        latency: { p50: 450, p95: 1200, p99: 2000 },
        errorRate: 0.003,
        throughput: 850,
        availability: 0.994,
      },
      resources: {
        cpu: 0.72,
        memory: 0.8,
      },
    };
  }

  generateIncident(): Incident {
    return {
      id: 'INC-DEMO-001',
      title: 'Checkout Latency Spike',
      timestamp: Date.now(),
      severity: 'high',
      fingerprint: 'cache_miss_storm_pattern',
      causalChain: [
        {
          id: 'node-1',
          type: 'deployment_change',
          description: 'Deployed version 817',
          children: ['node-2'],
          evidence: [],
        },
        {
          id: 'node-2',
          type: 'cache_config_error',
          description: 'Cache TTL set to 0 instead of 3600',
          children: ['node-3'],
          evidence: [],
        },
        {
          id: 'node-3',
          type: 'cache_miss_spike',
          description: 'Cache miss rate: 5% → 89%',
          children: ['node-4'],
          evidence: [],
        },
        {
          id: 'node-4',
          type: 'db_query_increase',
          description: 'Database queries increased by 300%',
          children: ['node-5'],
          evidence: [],
        },
        {
          id: 'node-5',
          type: 'pool_saturation',
          description: 'Connection pool saturated (32/32 active)',
          children: ['node-6'],
          evidence: [],
        },
        {
          id: 'node-6',
          type: 'latency_spike',
          description: 'p99 latency: 200ms → 2000ms',
          children: ['node-7'],
          evidence: [],
        },
        {
          id: 'node-7',
          type: 'slo_violation',
          description: 'SLO breached for 12m 34s',
          children: [],
          evidence: [],
        },
      ],
      hypotheses: [],
    };
  }

  generatePastIncident(): Incident {
    return {
      id: 'INC-2024-812',
      title: 'API Latency Degradation',
      timestamp: Date.now() - 30 * 24 * 3600000,
      severity: 'high',
      fingerprint: 'cache_miss_storm_pattern',
      causalChain: [
        {
          id: 'node-1',
          type: 'deployment_change',
          description: 'Deployed version 743',
          children: ['node-2'],
          evidence: [],
        },
        {
          id: 'node-2',
          type: 'cache_miss_spike',
          description: 'Cache warmer failed',
          children: ['node-3'],
          evidence: [],
        },
        {
          id: 'node-3',
          type: 'db_query_increase',
          description: 'Database load increased',
          children: ['node-4'],
          evidence: [],
        },
        {
          id: 'node-4',
          type: 'latency_spike',
          description: 'p99 latency degraded',
          children: [],
          evidence: [],
        },
      ],
      hypotheses: [],
      resolution: {
        hypothesis: 'Cache warmer failure',
        action: 'Restarted cache warmer service',
        verified: true,
        outcome: 'Latency returned to normal',
      },
    };
  }

  generateAgentTrace(): AgentTrace {
    const baseTime = Date.now();
    const spans: AgentSpan[] = [];

    const cacheQuery = { query: 'cache.miss_rate', timeRange: '1h' };

    for (let i = 0; i < 7; i++) {
      spans.push({
        spanId: `span-retrieval-${i}`,
        name: 'Retrieve cache metrics',
        type: 'retrieval',
        startTime: baseTime + i * 5000,
        endTime: baseTime + i * 5000 + 1200,
        attributes: {
          query: 'cache.miss_rate',
          params: cacheQuery,
        },
        tokens: 3400,
        cost: 0.102,
      });
    }

    spans.push({
      spanId: 'span-plan-1',
      name: 'Plan investigation',
      type: 'plan',
      startTime: baseTime + 35000,
      endTime: baseTime + 37000,
      attributes: {},
      tokens: 5000,
      cost: 0.15,
    });

    return {
      traceId: 'TRACE-DEMO-001',
      agentId: 'debug-agent-1',
      goal: 'Investigate cache miss spike',
      plan: [
        'Retrieve cache metrics',
        'Analyze cache configuration',
        'Check deployment changes',
        'Propose hypothesis',
      ],
      model: 'gpt-4',
      spans,
      metrics: {
        totalTokens: 0,
        totalCost: 0,
        wastedTokens: 0,
        wastedCost: 0,
        duration: 0,
      },
      loops: [],
    };
  }

  setup(): void {
    const baseline = this.generateBaseline();
    const problematic = this.generateProblematic();
    const incident = this.generateIncident();
    const pastIncident = this.generatePastIncident();
    const agentTrace = this.generateAgentTrace();

    this.storage.saveSnapshot(baseline);
    this.storage.saveSnapshot(problematic);
    this.storage.saveIncident(incident);
    this.storage.saveIncident(pastIncident);
    this.storage.saveAgentTrace(agentTrace);
  }
}
