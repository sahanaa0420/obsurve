import { Storage } from '../storage';
import { ProductionSnapshot, Incident, Hypothesis, AgentTrace, CardinalityReport, Policy, Signal } from '../types';
import { tmpdir } from 'os';
import { join } from 'path';
import { unlinkSync } from 'fs';

describe('Storage', () => {
  let storage: Storage;
  let tempDbPath: string;

  beforeEach(() => {
    storage = new Storage(':memory:');
  });

  afterEach(() => {
    storage.close();
    if (tempDbPath) {
      try {
        unlinkSync(tempDbPath);
      } catch (e) {
        // Ignore
      }
    }
  });

  describe('Snapshot Management', () => {
    const createSnapshot = (id: string): ProductionSnapshot => ({
      id,
      commitHash: `commit-${id}`,
      timestamp: Date.now(),
      deployment: {
        version: '1.0.0',
        commit: `commit-${id}`,
        environment: 'prod',
      },
      dependencies: [
        { name: 'express', version: '4.18.0' },
      ],
      models: [],
      featureFlags: [],
      metrics: {
        latency: { p50: 100, p95: 200, p99: 300 },
        errorRate: 0.01,
        throughput: 1000,
        availability: 0.999,
      },
      resources: {
        cpu: 0.5,
        memory: 0.6,
      },
    });

    it('should save and retrieve a snapshot', () => {
      const snapshot = createSnapshot('snap-1');
      storage.saveSnapshot(snapshot);

      const retrieved = storage.getSnapshot('snap-1');
      expect(retrieved).toBeDefined();
      expect(retrieved?.id).toBe('snap-1');
      expect(retrieved?.commitHash).toBe('commit-snap-1');
    });

    it('should return null for non-existent snapshot', () => {
      const retrieved = storage.getSnapshot('non-existent');
      expect(retrieved).toBeNull();
    });

    it('should list snapshots in descending order', () => {
      const snap1 = createSnapshot('snap-1');
      snap1.timestamp = Date.now() - 2000;
      const snap2 = createSnapshot('snap-2');
      snap2.timestamp = Date.now() - 1000;
      const snap3 = createSnapshot('snap-3');
      snap3.timestamp = Date.now();

      storage.saveSnapshot(snap1);
      storage.saveSnapshot(snap2);
      storage.saveSnapshot(snap3);

      const snapshots = storage.listSnapshots();
      expect(snapshots).toHaveLength(3);
      expect(snapshots[0].id).toBe('snap-3');
      expect(snapshots[1].id).toBe('snap-2');
      expect(snapshots[2].id).toBe('snap-1');
    });

    it('should respect limit when listing snapshots', () => {
      for (let i = 0; i < 10; i++) {
        storage.saveSnapshot(createSnapshot(`snap-${i}`));
      }

      const snapshots = storage.listSnapshots(5);
      expect(snapshots).toHaveLength(5);
    });
  });

  describe('Incident Management', () => {
    const createIncident = (id: string, fingerprint: string = 'fp-1'): Incident => ({
      id,
      title: `Incident ${id}`,
      timestamp: Date.now(),
      severity: 'high',
      fingerprint,
      causalChain: [
        { id: '1', type: 'deployment', description: 'Deploy', children: [], evidence: [] },
      ],
      hypotheses: [],
    });

    it('should save and retrieve an incident', () => {
      const incident = createIncident('INC-1');
      storage.saveIncident(incident);

      const retrieved = storage.getIncident('INC-1');
      expect(retrieved).toBeDefined();
      expect(retrieved?.id).toBe('INC-1');
      expect(retrieved?.title).toBe('Incident INC-1');
    });

    it('should return null for non-existent incident', () => {
      const retrieved = storage.getIncident('non-existent');
      expect(retrieved).toBeNull();
    });

    it('should find similar incidents by fingerprint', () => {
      const inc1 = createIncident('INC-1', 'fp-cache-miss');
      const inc2 = createIncident('INC-2', 'fp-cache-miss');
      const inc3 = createIncident('INC-3', 'fp-other');

      storage.saveIncident(inc1);
      storage.saveIncident(inc2);
      storage.saveIncident(inc3);

      const similar = storage.findSimilarIncidents('fp-cache-miss');
      expect(similar).toHaveLength(2);
      expect(similar.map(i => i.id).sort()).toEqual(['INC-1', 'INC-2']);
    });

    it('should list incidents in descending order', () => {
      const inc1 = createIncident('INC-1');
      inc1.timestamp = Date.now() - 2000;
      const inc2 = createIncident('INC-2');
      inc2.timestamp = Date.now() - 1000;
      const inc3 = createIncident('INC-3');
      inc3.timestamp = Date.now();

      storage.saveIncident(inc1);
      storage.saveIncident(inc2);
      storage.saveIncident(inc3);

      const incidents = storage.listIncidents();
      expect(incidents).toHaveLength(3);
      expect(incidents[0].id).toBe('INC-3');
    });

    it('should respect limit when finding similar incidents', () => {
      for (let i = 0; i < 15; i++) {
        storage.saveIncident(createIncident(`INC-${i}`, 'common-fp'));
      }

      const similar = storage.findSimilarIncidents('common-fp', 5);
      expect(similar).toHaveLength(5);
    });
  });

  describe('Hypothesis Management', () => {
    const createHypothesis = (id: string): Hypothesis => ({
      id,
      agent: 'TestAgent',
      claim: `Hypothesis ${id}`,
      confidence: 0.85,
      evidence: [],
      verified: false,
    });

    it('should save hypothesis with incident association', () => {
      // First create an incident
      const incident: Incident = {
        id: 'INC-1',
        title: 'Test Incident',
        timestamp: Date.now(),
        severity: 'high',
        fingerprint: 'test-fp',
        causalChain: [],
        hypotheses: [],
      };
      storage.saveIncident(incident);

      const hypothesis = createHypothesis('hyp-1');
      
      expect(() => storage.saveHypothesis(hypothesis, 'INC-1')).not.toThrow();
    });

    it('should save hypothesis without incident association', () => {
      const hypothesis = createHypothesis('hyp-2');

      expect(() => storage.saveHypothesis(hypothesis)).not.toThrow();
    });
  });

  describe('Agent Trace Management', () => {
    const createTrace = (traceId: string): AgentTrace => ({
      traceId,
      agentId: 'agent-1',
      goal: 'Test goal',
      plan: ['step1', 'step2'],
      model: 'gpt-4',
      spans: [
        {
          spanId: 'span-1',
          name: 'Execute',
          type: 'execute_tool',
          startTime: Date.now(),
          endTime: Date.now() + 1000,
          attributes: {},
          tokens: 100,
        },
      ],
      metrics: {
        totalTokens: 100,
        totalCost: 0.01,
        wastedTokens: 0,
        wastedCost: 0,
        duration: 1000,
      },
      loops: [],
    });

    it('should save and retrieve agent trace', () => {
      const trace = createTrace('trace-1');
      storage.saveAgentTrace(trace);

      const retrieved = storage.getAgentTrace('trace-1');
      expect(retrieved).toBeDefined();
      expect(retrieved?.traceId).toBe('trace-1');
      expect(retrieved?.goal).toBe('Test goal');
    });

    it('should return null for non-existent trace', () => {
      const retrieved = storage.getAgentTrace('non-existent');
      expect(retrieved).toBeNull();
    });

    it('should handle traces with empty spans', () => {
      const trace = createTrace('trace-2');
      trace.spans = [];

      expect(() => storage.saveAgentTrace(trace)).not.toThrow();
    });
  });

  describe('Cardinality Report Management', () => {
    const createReport = (): CardinalityReport => ({
      timestamp: Date.now(),
      metrics: [
        {
          name: 'http.request.duration',
          currentSeries: 100,
          attributes: [
            {
              name: 'method',
              uniqueValues: 5,
              type: 'low',
              examples: ['GET', 'POST'],
            },
          ],
        },
      ],
      warnings: [],
      projections: [],
    });

    it('should save cardinality report', () => {
      const report = createReport();

      expect(() => storage.saveCardinalityReport(report)).not.toThrow();
    });
  });

  describe('Policy Management', () => {
    const createPolicy = (id: string): Policy => ({
      id,
      name: `Policy ${id}`,
      condition: { type: 'cardinality', threshold: 1000 },
      action: { type: 'drop' },
    });

    it('should save and list policies', () => {
      const policy1 = createPolicy('policy-1');
      const policy2 = createPolicy('policy-2');

      storage.savePolicy(policy1);
      storage.savePolicy(policy2);

      const policies = storage.listPolicies();
      expect(policies).toHaveLength(2);
      expect(policies.map(p => p.id).sort()).toEqual(['policy-1', 'policy-2']);
    });

    it('should update existing policy', () => {
      const policy = createPolicy('policy-1');
      storage.savePolicy(policy);

      policy.name = 'Updated Policy';
      storage.savePolicy(policy);

      const policies = storage.listPolicies();
      expect(policies).toHaveLength(1);
      expect(policies[0].name).toBe('Updated Policy');
    });
  });

  describe('Persistence', () => {
    it('should persist data across database instances', () => {
      tempDbPath = join(tmpdir(), `obsurve-test-${Date.now()}.db`);

      const storage1 = new Storage(tempDbPath);
      const snapshot: ProductionSnapshot = {
        id: 'snap-persist',
        commitHash: 'commit-persist',
        timestamp: Date.now(),
        deployment: {
          version: '1.0.0',
          commit: 'commit-persist',
          environment: 'prod',
        },
        dependencies: [],
        models: [],
        featureFlags: [],
        metrics: {
          latency: { p50: 100, p95: 200, p99: 300 },
          errorRate: 0.01,
          throughput: 1000,
          availability: 0.999,
        },
        resources: { cpu: 0.5, memory: 0.6 },
      };

      storage1.saveSnapshot(snapshot);
      storage1.close();

      const storage2 = new Storage(tempDbPath);
      const retrieved = storage2.getSnapshot('snap-persist');

      expect(retrieved).toBeDefined();
      expect(retrieved?.id).toBe('snap-persist');

      storage2.close();
    });
  });

  describe('Schema Initialization', () => {
    it('should create all necessary tables', () => {
      const tables = storage['db']
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as { name: string }[];

      const tableNames = tables.map(t => t.name);

      expect(tableNames).toContain('snapshots');
      expect(tableNames).toContain('incidents');
      expect(tableNames).toContain('hypotheses');
      expect(tableNames).toContain('agent_traces');
      expect(tableNames).toContain('signals');
      expect(tableNames).toContain('cardinality_reports');
      expect(tableNames).toContain('policies');
    });

    it('should create necessary indexes', () => {
      const indexes = storage['db']
        .prepare("SELECT name FROM sqlite_master WHERE type='index'")
        .all() as { name: string }[];

      const indexNames = indexes.map(i => i.name);

      expect(indexNames).toContain('idx_snapshots_timestamp');
      expect(indexNames).toContain('idx_incidents_timestamp');
      expect(indexNames).toContain('idx_incidents_fingerprint');
      expect(indexNames).toContain('idx_signals_timestamp');
      expect(indexNames).toContain('idx_signals_type');
    });
  });
  
  describe('Signal Management', () => {
    it('should save and retrieve signals', () => {
      const signal: Signal = {
        id: 'signal-1',
        timestamp: Date.now(),
        type: 'trace',
        source: 'otlp',
        data: {
          traceId: 'trace-123',
          spanId: 'span-456',
          name: 'test span',
        },
      };
      
      storage.saveSignal(signal);
      
      const signals = storage.getSignals('trace', 10);
      expect(signals.length).toBeGreaterThan(0);
      expect(signals[0].id).toBe('signal-1');
      expect(signals[0].type).toBe('trace');
    });
    
    it('should filter signals by type', () => {
      storage.saveSignal({
        id: 'signal-trace',
        timestamp: Date.now(),
        type: 'trace',
        source: 'otlp',
        data: {},
      });
      
      storage.saveSignal({
        id: 'signal-metric',
        timestamp: Date.now(),
        type: 'metric',
        source: 'otlp',
        data: {},
      });
      
      const traceSignals = storage.getSignals('trace', 10);
      const metricSignals = storage.getSignals('metric', 10);
      
      expect(traceSignals.length).toBe(1);
      expect(metricSignals.length).toBe(1);
      expect(traceSignals[0].id).toBe('signal-trace');
      expect(metricSignals[0].id).toBe('signal-metric');
    });
    
    it('should retrieve all signals when no type filter', () => {
      storage.saveSignal({
        id: 'signal-1',
        timestamp: Date.now(),
        type: 'trace',
        source: 'otlp',
        data: {},
      });
      
      storage.saveSignal({
        id: 'signal-2',
        timestamp: Date.now(),
        type: 'metric',
        source: 'otlp',
        data: {},
      });
      
      const allSignals = storage.getSignals(undefined, 100);
      expect(allSignals.length).toBe(2);
    });
  });
});
