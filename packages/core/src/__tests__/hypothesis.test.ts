import {
  LatencyHypothesizer,
  ErrorRateHypothesizer,
  ResourceHypothesizer,
  DependencyHypothesizer,
  Judge,
  HypothesisTournament,
} from '../hypothesis';
import { Context, Incident, CausalNode, ProductionSnapshot, Hypothesis } from '../types';

describe('LatencyHypothesizer', () => {
  const agent = new LatencyHypothesizer();

  it('should generate hypothesis for deployment-related latency spike', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-1',
        title: 'Latency spike',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'deployment_change', description: 'Deploy', children: ['2'], evidence: [] },
          { id: '2', type: 'latency_spike', description: 'Latency', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(1);
    expect(hypotheses[0].claim).toContain('deployment');
    expect(hypotheses[0].confidence).toBe(0.85);
    expect(hypotheses[0].evidence).toHaveLength(1);
  });

  it('should generate hypothesis for cache-related latency spike', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-2',
        title: 'Cache issue',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'cache_miss_spike', description: 'Cache', children: ['2'], evidence: [] },
          { id: '2', type: 'latency_spike', description: 'Latency', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(1);
    expect(hypotheses[0].claim).toContain('cache miss storm');
    expect(hypotheses[0].confidence).toBe(0.9);
    expect(hypotheses[0].evidence).toHaveLength(2);
  });

  it('should generate hypothesis for pool saturation', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-3',
        title: 'Pool issue',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'pool_saturation', description: 'Pool', children: ['2'], evidence: [] },
          { id: '2', type: 'latency_spike', description: 'Latency', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(1);
    expect(hypotheses[0].claim).toContain('connection pool saturation');
    expect(hypotheses[0].confidence).toBe(0.8);
  });

  it('should return empty array when no latency spike', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-4',
        title: 'Other issue',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'deployment_change', description: 'Deploy', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(0);
  });

  it('should return empty array when no incident context', async () => {
    const context: Context = { signals: [], metadata: {} };
    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(0);
  });
});

describe('ErrorRateHypothesizer', () => {
  const agent = new ErrorRateHypothesizer();

  it('should generate hypothesis for error rate increase', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-1',
        title: 'Error spike',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'error_rate_increase', description: 'Errors', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(1);
    expect(hypotheses[0].claim).toContain('dependency failure');
    expect(hypotheses[0].confidence).toBe(0.7);
    expect(hypotheses[0].evidence).toHaveLength(1);
    expect(hypotheses[0].evidence[0].type).toBe('log');
  });

  it('should return empty array when no error rate increase', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-2',
        title: 'Other issue',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'latency_spike', description: 'Latency', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(0);
  });
});

describe('ResourceHypothesizer', () => {
  const agent = new ResourceHypothesizer();

  it('should generate hypothesis for CPU saturation', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-1',
        title: 'CPU spike',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'cpu_saturation', description: 'CPU', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(1);
    expect(hypotheses[0].claim).toContain('Resource saturation');
    expect(hypotheses[0].confidence).toBe(0.75);
  });

  it('should generate hypothesis for memory pressure', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-2',
        title: 'Memory issue',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'memory_pressure', description: 'Memory', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(1);
    expect(hypotheses[0].evidence[0].query).toBe('system.cpu.utilization');
  });
});

describe('DependencyHypothesizer', () => {
  const agent = new DependencyHypothesizer();

  it('should generate hypothesis for new dependencies', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      snapshot: {
        id: 'snap-1',
        commitHash: 'abc',
        timestamp: Date.now(),
        deployment: { version: '1.0.0', commit: 'abc', environment: 'prod' },
        dependencies: [
          { name: 'express', version: '4.18.0', previous: '4.17.0' },
          { name: 'redis', version: '4.6.0' },
        ],
        models: [],
        featureFlags: [],
        metrics: {
          latency: { p50: 100, p95: 200, p99: 300 },
          errorRate: 0.01,
          throughput: 1000,
          availability: 0.999,
        },
        resources: { cpu: 0.5, memory: 0.6 },
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(1);
    expect(hypotheses[0].claim).toContain('New dependency');
    expect(hypotheses[0].confidence).toBe(0.65);
  });

  it('should return empty when no new dependencies', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      snapshot: {
        id: 'snap-1',
        commitHash: 'abc',
        timestamp: Date.now(),
        deployment: { version: '1.0.0', commit: 'abc', environment: 'prod' },
        dependencies: [
          { name: 'express', version: '4.18.0', previous: '4.17.0' },
        ],
        models: [],
        featureFlags: [],
        metrics: {
          latency: { p50: 100, p95: 200, p99: 300 },
          errorRate: 0.01,
          throughput: 1000,
          availability: 0.999,
        },
        resources: { cpu: 0.5, memory: 0.6 },
      },
    };

    const hypotheses = await agent.analyze(context);
    expect(hypotheses).toHaveLength(0);
  });
});

describe('Judge', () => {
  const judge = new Judge();

  it('should score hypotheses based on confidence and evidence', () => {
    const hypotheses: Hypothesis[] = [
      {
        id: 'hyp-1',
        agent: 'TestAgent',
        claim: 'Claim 1',
        confidence: 0.9,
        evidence: [
          { type: 'metric', query: 'test', data: {}, timestamp: Date.now(), relevance: 0.9 },
          { type: 'log', query: 'test', data: {}, timestamp: Date.now(), relevance: 0.8 },
        ],
        verified: false,
      },
      {
        id: 'hyp-2',
        agent: 'TestAgent',
        claim: 'Claim 2',
        confidence: 0.7,
        evidence: [
          { type: 'metric', query: 'test', data: {}, timestamp: Date.now(), relevance: 0.6 },
        ],
        verified: false,
      },
    ];

    const scored = judge.evaluate(hypotheses);
    expect(scored).toHaveLength(2);
    expect(scored[0].score).toBeGreaterThan(scored[1].score);
    expect(scored[0].reasoning).toBeDefined();
    expect(scored[0].reasoning).toContain('evidence');
  });

  it('should handle empty evidence gracefully', () => {
    const hypotheses: Hypothesis[] = [
      {
        id: 'hyp-1',
        agent: 'TestAgent',
        claim: 'Claim with no evidence',
        confidence: 0.8,
        evidence: [],
        verified: false,
      },
    ];

    const scored = judge.evaluate(hypotheses);
    expect(scored).toHaveLength(1);
    expect(scored[0].score).toBeLessThan(0.8);
    expect(scored[0].reasoning).toContain('Weak');
  });

  it('should sort hypotheses by score descending', () => {
    const hypotheses: Hypothesis[] = [
      {
        id: 'hyp-1',
        agent: 'TestAgent',
        claim: 'Low confidence',
        confidence: 0.5,
        evidence: [
          { type: 'metric', query: 'test', data: {}, timestamp: Date.now(), relevance: 0.5 },
        ],
        verified: false,
      },
      {
        id: 'hyp-2',
        agent: 'TestAgent',
        claim: 'High confidence',
        confidence: 0.9,
        evidence: [
          { type: 'metric', query: 'test', data: {}, timestamp: Date.now(), relevance: 0.9 },
          { type: 'log', query: 'test', data: {}, timestamp: Date.now(), relevance: 0.8 },
        ],
        verified: false,
      },
    ];

    const scored = judge.evaluate(hypotheses);
    expect(scored[0].id).toBe('hyp-2');
    expect(scored[1].id).toBe('hyp-1');
  });

  it('should give coverage bonus for multiple evidence', () => {
    const hypotheses: Hypothesis[] = [
      {
        id: 'hyp-1',
        agent: 'TestAgent',
        claim: 'Many evidence',
        confidence: 0.7,
        evidence: [
          { type: 'metric', query: 'test1', data: {}, timestamp: Date.now(), relevance: 0.7 },
          { type: 'metric', query: 'test2', data: {}, timestamp: Date.now(), relevance: 0.7 },
          { type: 'log', query: 'test3', data: {}, timestamp: Date.now(), relevance: 0.7 },
        ],
        verified: false,
      },
      {
        id: 'hyp-2',
        agent: 'TestAgent',
        claim: 'Single evidence',
        confidence: 0.7,
        evidence: [
          { type: 'metric', query: 'test', data: {}, timestamp: Date.now(), relevance: 0.7 },
        ],
        verified: false,
      },
    ];

    const scored = judge.evaluate(hypotheses);
    expect(scored[0].id).toBe('hyp-1');
  });
});

describe('HypothesisTournament', () => {
  it('should run tournament with all agents', async () => {
    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-1',
        title: 'Complex incident',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'deployment_change', description: 'Deploy', children: ['2'], evidence: [] },
          { id: '2', type: 'cache_miss_spike', description: 'Cache', children: ['3'], evidence: [] },
          { id: '3', type: 'latency_spike', description: 'Latency', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
      snapshot: {
        id: 'snap-1',
        commitHash: 'abc',
        timestamp: Date.now(),
        deployment: { version: '1.0.0', commit: 'abc', environment: 'prod' },
        dependencies: [
          { name: 'redis', version: '4.6.0' },
        ],
        models: [],
        featureFlags: [],
        metrics: {
          latency: { p50: 100, p95: 200, p99: 300 },
          errorRate: 0.01,
          throughput: 1000,
          availability: 0.999,
        },
        resources: { cpu: 0.5, memory: 0.6 },
      },
    };

    const tournament = new HypothesisTournament();
    const results = await tournament.run(context);

    expect(results.length).toBeGreaterThan(0);
    expect(results[0].score).toBeGreaterThanOrEqual(results[results.length - 1].score);
    expect(results[0].reasoning).toBeDefined();
  });

  it('should work with custom agents', async () => {
    const customAgent = new LatencyHypothesizer();
    const tournament = new HypothesisTournament([customAgent]);

    const context: Context = {
      signals: [],
      metadata: {},
      incident: {
        id: 'INC-1',
        title: 'Latency spike',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test',
        causalChain: [
          { id: '1', type: 'latency_spike', description: 'Latency', children: [], evidence: [] },
          { id: '2', type: 'cache_miss_spike', description: 'Cache', children: [], evidence: [] },
        ],
        hypotheses: [],
      },
    };

    const results = await tournament.run(context);
    expect(results.length).toBeGreaterThanOrEqual(0);
  });

  it('should handle context with no incident gracefully', async () => {
    const tournament = new HypothesisTournament();
    const context: Context = { signals: [], metadata: {} };

    const results = await tournament.run(context);
    expect(results).toBeInstanceOf(Array);
  });
});
