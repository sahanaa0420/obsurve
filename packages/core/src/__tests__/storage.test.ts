import { Storage } from '../storage';
import { AgentTrace, Policy, Signal } from '../types';
import { makeIncident } from './helpers/incident';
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

  describe('Incident Management', () => {
    it('should save and retrieve an incident', () => {
      const incident = makeIncident({ id: 'INC-1' });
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

    it('should list incidents in descending order', () => {
      const inc1 = makeIncident({ id: 'INC-1' });
      inc1.timestamp = Date.now() - 2000;
      const inc2 = makeIncident({ id: 'INC-2' });
      inc2.timestamp = Date.now() - 1000;
      const inc3 = makeIncident({ id: 'INC-3' });
      inc3.timestamp = Date.now();

      storage.saveIncident(inc1);
      storage.saveIncident(inc2);
      storage.saveIncident(inc3);

      const incidents = storage.listIncidents();
      expect(incidents).toHaveLength(3);
      expect(incidents[0].id).toBe('INC-3');
    });

    it('skips old-format incidents when listing', () => {
      storage.saveIncident(makeIncident({ id: 'INC-1' }));
      storage['db']
        .prepare('INSERT INTO incidents (id, title, timestamp, severity, fingerprint, data) VALUES (?, ?, ?, ?, ?, ?)')
        .run('INC-DEMO-001', 'old', 1, 'high', 'fp', '{"id":"INC-DEMO-001","causalChain":[]}');

      expect(storage.listIncidents().map(i => i.id)).toEqual(['INC-1']);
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
      storage1.saveIncident(makeIncident({ id: 'INC-persist' }));
      storage1.close();

      const storage2 = new Storage(tempDbPath);
      const retrieved = storage2.getIncident('INC-persist');

      expect(retrieved).toBeDefined();
      expect(retrieved?.id).toBe('INC-persist');

      storage2.close();
    });
  });

  describe('Schema Initialization', () => {
    it('should create all necessary tables', () => {
      const tables = storage['db']
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as { name: string }[];

      const tableNames = tables.map(t => t.name);

      expect(tableNames).toContain('incidents');
      expect(tableNames).toContain('agent_traces');
      expect(tableNames).toContain('signals');
      expect(tableNames).toContain('policies');
    });

    it('should create necessary indexes', () => {
      const indexes = storage['db']
        .prepare("SELECT name FROM sqlite_master WHERE type='index'")
        .all() as { name: string }[];

      const indexNames = indexes.map(i => i.name);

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
