import { Storage } from '../storage';
import { AgentTrace, Policy, Signal, SpanRow, RequestRow } from '../types';
import { makeTempStorage } from './helpers/tmp-db';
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

describe('Regression data', () => {
  let storage: Storage;
  beforeEach(() => { storage = new Storage(':memory:'); });
  afterEach(() => storage.close());

  const span = (i: number, over: Partial<SpanRow> = {}): SpanRow => ({
    traceId: `t${i}`, spanId: `s${i}`, service: 'svc', version: '1', environment: 'prod', name: 'GET /x', kind: 2,
    startMs: 1000 + i, endMs: 1100 + i, durationMs: 100, isError: false, isEntry: true, endpoint: 'GET /x',
    category: 'http', attributes: { a: 1 }, events: [{ name: 'e', timestamp: 5, attributes: { k: 'v' } }], ...over,
  });
  const req = (i: number, over: Partial<RequestRow> = {}): RequestRow => ({
    traceId: `t${i}`, spanId: `s${i}`, service: 'svc', environment: 'prod', version: '1', endpoint: 'GET /x',
    startMs: 1000 + i, durationMs: 10, isError: false, profile: { op: [1, 1, 1, 0, 'db'] }, ...over,
  });
  const count = (t: string) => (storage['db'].prepare(`SELECT COUNT(*) c FROM ${t}`).get() as { c: number }).c;

  it('round-trips spans idempotently', () => {
    storage.insertSpans([span(1, { parentSpanId: 'p' }), span(2)]);
    storage.insertSpans([span(1, { parentSpanId: 'p' })]);
    expect(count('spans')).toBe(2);
    const got = storage.getTraceSpans(['t1']);
    expect(got).toEqual([span(1, { parentSpanId: 'p' })]);
  });

  it('unprofiledEntries excludes profiled, non-entry and late spans', () => {
    storage.insertSpans([span(1), span(2), span(3, { isEntry: false }), span(4, { startMs: 9000, endMs: 9100 })]);
    expect(storage.unprofiledEntries(2000, 10).map(s => s.traceId).sort()).toEqual(['t1', 't2']);
    storage.saveRequests([req(1)]);
    expect(storage.unprofiledEntries(2000, 10).map(s => s.traceId)).toEqual(['t2']);
  });

  it('listRequests filters, orders and omits profile by default', () => {
    storage.saveRequests([req(1), req(2, { version: '2' }), req(3), req(4, { endpoint: 'GET /y' })]);
    const q = { service: 'svc', environment: 'prod', limit: 10 };
    expect(storage.listRequests({ ...q, endpoint: 'GET /x', version: '1' }).map(r => r.traceId)).toEqual(['t3', 't1']);
    expect(storage.listRequests({ ...q, fromMs: 1002, toMs: 1003 }).map(r => r.traceId)).toEqual(['t3', 't2']);
    expect(storage.listRequests({ ...q, limit: 1 })).toHaveLength(1);
    expect(storage.listRequests(q)[0].profile).toBeUndefined();
    expect(storage.listRequests({ ...q, withProfile: true })[0].profile).toEqual({ op: [1, 1, 1, 0, 'db'] });
  });

  it('endpointsFor, versionCounts, activeServices', () => {
    storage.saveRequests([req(1), req(2), req(3, { endpoint: 'GET /y' }), req(4, { version: '2', startMs: 5000 }),
      req(5, { environment: 'stg' })]);
    expect(storage.endpointsFor('svc', 'prod', '1')).toEqual([
      { endpoint: 'GET /x', requests: 2 }, { endpoint: 'GET /y', requests: 1 }]);
    expect(storage.versionCounts('svc', 'prod', 0, 2000)).toEqual([{ version: '1', requests: 3 }]);
    const a = storage.activeServices(0).sort((x, y) => x.environment.localeCompare(y.environment));
    expect(a).toEqual([
      { service: 'svc', environment: 'prod', requests: 4, lastSeenMs: 5000 },
      { service: 'svc', environment: 'stg', requests: 1, lastSeenMs: 1005 }]);
  });

  it('recordSeen skips unversioned and keeps min/max', () => {
    const r = (version: string, seenMs: number) => ({ service: 'svc', environment: 'prod', version, resource: { a: 1 }, seenMs });
    storage.recordSeen([r('unversioned', 1), r('1', 200)]);
    storage.recordSeen([r('1', 100)]);
    expect(storage.listDeploys()).toHaveLength(1);
    expect(storage.getDeploy('svc', 'prod', '1')).toMatchObject({ firstSeenMs: 100, lastSeenMs: 200, baselineVersion: null, resource: { a: 1 } });
  });

  it('survives restart: first seen and baseline kept', () => {
    const t = makeTempStorage();
    try {
      const r = (seenMs: number) => ({ service: 'svc', environment: 'prod', version: '2', resource: {}, seenMs });
      t.storage.recordSeen([r(100)]);
      t.storage.setBaselineVersion('svc', 'prod', '2', '1');
      t.storage.close();
      const again = new Storage(t.dbPath);
      again.recordSeen([r(900)]);
      expect(again.getDeploy('svc', 'prod', '2')).toMatchObject({ firstSeenMs: 100, lastSeenMs: 900, baselineVersion: '1' });
      again.close();
    } finally { t.cleanup(); }
  });

  it('saves and lists deploy checks', () => {
    const check = makeIncident().analysis.check;
    storage.saveDeployCheck({ service: 'svc', environment: 'prod', version: '2', endpoint: 'GET /x', status: 'healthy', checkedMs: 1, check });
    storage.saveDeployCheck({ service: 'svc', environment: 'prod', version: '2', endpoint: 'GET /x', status: 'regressed', checkedMs: 2, check });
    const l = storage.listDeployChecks('svc', 'prod', '2');
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ status: 'regressed', checkedMs: 2, check });
  });

  it('sums flag evaluations into a null-prototype map', () => {
    const f = { service: 'svc', environment: 'prod', version: '1', key: 'experimental_cache', variant: 'on', count: 3 };
    storage.addFlagEvaluations([f]);
    storage.addFlagEvaluations([{ ...f, count: 4 }]);
    const v = storage.flagVariants('svc', 'prod', '1');
    expect(v).toEqual({ experimental_cache: { on: 7 } });
    expect(Object.getPrototypeOf(v)).toBeNull();
    expect(Object.getPrototypeOf(v.experimental_cache)).toBeNull();
  });

  it('nextIncidentId is sequential', () => {
    expect(storage.nextIncidentId()).toBe('INC-0001');
    storage.saveIncident(makeIncident({ id: 'INC-0002' }));
    expect(storage.nextIncidentId()).toBe('INC-0003');
  });

  it('listIncidents is not starved by old-format rows', () => {
    storage.saveIncident(makeIncident({ id: 'INC-1', timestamp: 1 }));
    const ins = storage['db'].prepare('INSERT INTO incidents (id, title, timestamp, severity, fingerprint, data) VALUES (?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < 5; i++) ins.run(`OLD-${i}`, 'old', 100 + i, 'high', 'fp', '{"causalChain":[]}');
    expect(storage.listIncidents(2).map(i => i.id)).toEqual(['INC-1']);
  });

  it('prune deletes old rows in batches and keeps deploys and incidents', () => {
    storage.insertSpans([span(1, { startMs: 10 }), span(2, { startMs: 20 }), span(3, { startMs: 30 }), span(4, { startMs: 990 })]);
    storage.saveRequests([req(1, { startMs: 10 }), req(2, { startMs: 20 }), req(3, { startMs: 500 })]);
    storage.saveSignal({ id: 'a', timestamp: 10, type: 'metric', source: 's', data: {} });
    storage.saveSignal({ id: 'b', timestamp: 990, type: 'metric', source: 's', data: {} });
    storage.recordSeen([{ service: 'svc', environment: 'prod', version: '1', resource: {}, seenMs: 1 }]);
    storage.saveIncident(makeIncident({ id: 'INC-0001', timestamp: 1 }));
    const r = storage.prune(1000, { spanRetentionMs: 500, retentionMs: 900, batch: 2 });
    expect(r).toEqual({ spans: 3, requests: 2, signals: 1 });
    expect(count('spans')).toBe(1);
    expect(count('requests')).toBe(1);
    expect(count('signals')).toBe(1);
    expect(storage.listDeploys()).toHaveLength(1);
    expect(storage.listIncidents()).toHaveLength(1);
  });

  it('prune terminates for batch 0 and -1', () => {
    for (const batch of [0, -1]) {
      storage.saveRequests([req(1, { startMs: 10 }), req(2, { startMs: 20 }), req(3, { startMs: 500 })]);
      const r = storage.prune(1000, { spanRetentionMs: 500, retentionMs: 900, batch });
      expect(r.requests).toBe(2);
      storage.saveRequests([req(1, { startMs: 10 })]);
      expect(storage.prune(1000, { spanRetentionMs: 500, retentionMs: 900, batch }).requests).toBe(1);
    }
  });

  it('metricValues is scoped to service, window, name', () => {
    const m = (id: string, ts: number, service: string, name: string, value: unknown) =>
      storage.saveSignal({ id, timestamp: ts, type: 'metric', source: 's', data: { name, value, resource: { 'service.name': service } } });
    m('1', 100, 'svc', 'http.rss', 5);
    m('2', 100, 'other', 'http.rss', 6);
    m('3', 999, 'svc', 'http.rss', 7);
    m('4', 100, 'svc', 'cpu', 8);
    m('5', 100, 'svc', 'http.rss', 'x');
    expect(storage.metricValues('svc', /rss/, 0, 500)).toEqual([5]);
  });
});
