import Database from 'better-sqlite3';
import {
  Incident,
  SpanRow,
  RequestRow,
  DeployRow,
  DeployCheckRow,
  AgentTrace,
  CardinalityReport,
  Policy,
} from './types';

import { getDbPath, ensureDbDir } from './db';
import { CardinalityFirewall, MetricData } from './firewall';

// fixed allowlist: keys are interpolated into JSON paths, values are bound
const INCIDENT_FILTER_KEYS = ['status', 'service', 'environment', 'endpoint', 'candidateVersion'] as const;
export type IncidentFilter = Partial<Pick<Incident, (typeof INCIDENT_FILTER_KEYS)[number]>>;

export class Storage {
  private db: Database.Database;

  constructor(path?: string) {
    if (!path) {
      ensureDbDir();
      path = getDbPath();
    }
    this.db = new Database(path);
    this.db.pragma('busy_timeout = 5000');
    if (path !== ':memory:') this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.initSchema();
    this.db.pragma('user_version = 2');
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        severity TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_traces (
        trace_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        goal TEXT NOT NULL,
        model TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS signals (
        id TEXT PRIMARY KEY,
        timestamp INTEGER NOT NULL,
        type TEXT NOT NULL,
        source TEXT NOT NULL,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS policies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        data TEXT NOT NULL
      );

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
      -- every hot query is an index search (pinned by an EXPLAIN QUERY PLAN test); the watcher shares the ingest thread
      CREATE INDEX IF NOT EXISTS idx_requests_endpoint_time ON requests(service, environment, endpoint, start_ms);
      CREATE INDEX IF NOT EXISTS idx_requests_version ON requests(service, environment, version, endpoint, start_ms);
      CREATE INDEX IF NOT EXISTS idx_requests_service_time ON requests(service, environment, start_ms, version);
      CREATE INDEX IF NOT EXISTS idx_requests_recent ON requests(start_ms, service, environment);
      DROP INDEX IF EXISTS idx_requests_lookup;
      DROP INDEX IF EXISTS idx_requests_start;
      CREATE TABLE IF NOT EXISTS deploys (service TEXT NOT NULL, environment TEXT NOT NULL, version TEXT NOT NULL,
        baseline_version TEXT, first_seen_ms REAL NOT NULL, last_seen_ms REAL NOT NULL, resource TEXT NOT NULL,
        PRIMARY KEY (service, environment, version));
      CREATE TABLE IF NOT EXISTS deploy_checks (service TEXT NOT NULL, environment TEXT NOT NULL, version TEXT NOT NULL,
        endpoint TEXT NOT NULL, status TEXT NOT NULL, checked_ms REAL NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY (service, environment, version, endpoint));
      CREATE TABLE IF NOT EXISTS flag_evaluations (service TEXT NOT NULL, environment TEXT NOT NULL, version TEXT NOT NULL,
        key TEXT NOT NULL, variant TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (service, environment, version, key, variant));

      CREATE INDEX IF NOT EXISTS idx_incidents_timestamp ON incidents(timestamp);
      CREATE INDEX IF NOT EXISTS idx_incidents_fingerprint ON incidents(fingerprint);
      -- expression indexes for listIncidents filters: the expressions must match its json_extract(data, '$.key') text
      CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(json_extract(data, '$.status'), timestamp);
      CREATE INDEX IF NOT EXISTS idx_incidents_scope ON incidents(json_extract(data, '$.service'),
        json_extract(data, '$.environment'), json_extract(data, '$.endpoint'), json_extract(data, '$.candidateVersion'));
      CREATE INDEX IF NOT EXISTS idx_agent_traces_timestamp ON agent_traces(timestamp);
      CREATE INDEX IF NOT EXISTS idx_signals_timestamp ON signals(timestamp);
      CREATE INDEX IF NOT EXISTS idx_signals_type ON signals(type);
    `);
  }

  saveIncident(incident: Incident): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO incidents (id, title, timestamp, severity, fingerprint, data)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      incident.id,
      incident.title,
      incident.timestamp,
      incident.severity,
      incident.fingerprint,
      JSON.stringify(incident)
    );
  }

  getIncident(id: string): Incident | null {
    const stmt = this.db.prepare('SELECT data FROM incidents WHERE id = ?');
    const row = stmt.get(id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  listIncidents(limit: number = 100, where: IncidentFilter = {}): Incident[] {
    // Rows written by the pre-regression-detective format have no `analysis`; filter in SQL so LIMIT can't be starved by them.
    const clauses = [`json_extract(data, '$.analysis') IS NOT NULL`];
    const args: unknown[] = [];
    // status and service/environment/endpoint/candidateVersion filters are served by expression indexes (initSchema)
    for (const key of INCIDENT_FILTER_KEYS) {
      if (where[key] === undefined) continue;
      clauses.push(`json_extract(data, '$.${key}') = ?`);
      args.push(where[key]);
    }
    const rows = this.db.prepare(`
      SELECT data FROM incidents
      WHERE ${clauses.join(' AND ')}
      ORDER BY timestamp DESC
      LIMIT ?
    `).all(...args, limit) as { data: string }[];
    return rows.map(row => JSON.parse(row.data) as Incident);
  }

  saveAgentTrace(trace: AgentTrace): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO agent_traces (trace_id, agent_id, goal, model, timestamp, data)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      trace.traceId,
      trace.agentId,
      trace.goal,
      trace.model,
      trace.spans[0]?.startTime || Date.now(),
      JSON.stringify(trace)
    );
  }

  getAgentTrace(traceId: string): AgentTrace | null {
    const stmt = this.db.prepare('SELECT data FROM agent_traces WHERE trace_id = ?');
    const row = stmt.get(traceId) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  listAgentTraces(limit: number = 100): AgentTrace[] {
    const stmt = this.db.prepare(`
      SELECT data FROM agent_traces
      ORDER BY timestamp DESC
      LIMIT ?
    `);
    const rows = stmt.all(limit) as { data: string }[];
    return rows.map(row => JSON.parse(row.data));
  }

  /**
   * Cardinality/PII analysis over ingested metric data points and log records.
   * Shared by `loop firewall:analyze` and the /api/firewall/* endpoints.
   */
  getCardinalityReport(limit: number = 10000): CardinalityReport {
    const points: MetricData[] = [];
    for (const signal of this.getSignals('metric', limit)) {
      const d = signal.data || {};
      if (!d.name) continue;
      points.push({
        name: d.name,
        attributes: stringifyAttributes(d.attributes),
        value: typeof d.value === 'number' ? d.value : 0,
        timestamp: signal.timestamp,
      });
    }
    for (const signal of this.getSignals('log', limit)) {
      const d = signal.data || {};
      points.push({
        name: `log:${d.resource?.['service.name'] ?? 'unknown'}`,
        attributes: stringifyAttributes(d.attributes),
        value: 1,
        timestamp: signal.timestamp,
      });
    }
    return new CardinalityFirewall().analyze(points);
  }

  getCardinalityWarnings(): CardinalityReport['warnings'] {
    return this.getCardinalityReport().warnings;
  }

  getMetricCardinality(): CardinalityReport['metrics'] {
    return this.getCardinalityReport().metrics;
  }

  savePolicy(policy: Policy): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO policies (id, name, data)
      VALUES (?, ?, ?)
    `);
    stmt.run(policy.id, policy.name, JSON.stringify(policy));
  }

  listPolicies(): Policy[] {
    const stmt = this.db.prepare('SELECT data FROM policies');
    const rows = stmt.all() as { data: string }[];
    return rows.map(row => JSON.parse(row.data));
  }

  saveSignal(signal: any): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO signals (id, timestamp, type, source, data)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(signal.id, signal.timestamp, signal.type, signal.source, JSON.stringify(signal));
  }

  getSignals(type?: string, limit: number = 1000): any[] {
    let stmt;
    if (type) {
      stmt = this.db.prepare(`
        SELECT data FROM signals
        WHERE type = ?
        ORDER BY timestamp DESC
        LIMIT ?
      `);
      const rows = stmt.all(type, limit) as { data: string }[];
      return rows.map(row => JSON.parse(row.data));
    } else {
      stmt = this.db.prepare(`
        SELECT data FROM signals
        ORDER BY timestamp DESC
        LIMIT ?
      `);
      const rows = stmt.all(limit) as { data: string }[];
      return rows.map(row => JSON.parse(row.data));
    }
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  insertSpans(spans: SpanRow[]): void {
    const stmt = this.db.prepare(`INSERT OR REPLACE INTO spans
      (trace_id, span_id, parent_span_id, service, version, environment, name, kind, start_ms, end_ms, duration_ms,
       is_error, is_entry, endpoint, category, attributes, events, profiled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`);
    this.transaction(() => {
      for (const s of spans) {
        stmt.run(s.traceId, s.spanId, s.parentSpanId ?? null, s.service, s.version, s.environment, s.name, s.kind,
          s.startMs, s.endMs, s.durationMs, s.isError ? 1 : 0, s.isEntry ? 1 : 0, s.endpoint ?? null, s.category,
          JSON.stringify(s.attributes), JSON.stringify(s.events));
      }
    });
  }

  getTraceSpans(traceIds: string[]): SpanRow[] {
    const out: SpanRow[] = [];
    for (let i = 0; i < traceIds.length; i += 500) {
      const ids = traceIds.slice(i, i + 500);
      const rows = this.db.prepare(
        `SELECT * FROM spans WHERE trace_id IN (${ids.map(() => '?').join(',')}) ORDER BY start_ms`
      ).all(...ids) as SpanDbRow[];
      for (const r of rows) out.push(toSpan(r));
    }
    return out;
  }

  unprofiledEntries(endedBeforeMs: number, limit: number): SpanRow[] {
    const rows = this.db.prepare(
      'SELECT * FROM spans WHERE is_entry = 1 AND profiled = 0 AND end_ms < ? ORDER BY end_ms LIMIT ?'
    ).all(endedBeforeMs, limit) as SpanDbRow[];
    return rows.map(toSpan);
  }

  countUnprofiled(endedBeforeMs: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM spans WHERE is_entry = 1 AND profiled = 0 AND end_ms < ?')
      .get(endedBeforeMs) as { n: number }).n;
  }

  saveRequests(rows: RequestRow[]): void {
    const ins = this.db.prepare(`INSERT OR REPLACE INTO requests
      (trace_id, span_id, service, environment, version, endpoint, start_ms, duration_ms, is_error, profile)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const mark = this.db.prepare('UPDATE spans SET profiled = 1 WHERE trace_id = ? AND span_id = ?');
    this.transaction(() => {
      for (const r of rows) {
        ins.run(r.traceId, r.spanId, r.service, r.environment, r.version, r.endpoint, r.startMs, r.durationMs,
          r.isError ? 1 : 0, JSON.stringify(r.profile ?? {}));
        mark.run(r.traceId, r.spanId);
      }
    });
  }

  listRequests(q: {
    service: string; environment: string; endpoint?: string; version?: string;
    fromMs?: number; toMs?: number; limit: number; withProfile?: boolean;
  }): RequestRow[] {
    const where = ['service = ?', 'environment = ?'];
    const args: unknown[] = [q.service, q.environment];
    if (q.endpoint !== undefined) { where.push('endpoint = ?'); args.push(q.endpoint); }
    if (q.version !== undefined) { where.push('version = ?'); args.push(q.version); }
    if (q.fromMs !== undefined) { where.push('start_ms >= ?'); args.push(q.fromMs); }
    if (q.toMs !== undefined) { where.push('start_ms <= ?'); args.push(q.toMs); }
    const rows = this.db.prepare(
      `SELECT trace_id, span_id, service, environment, version, endpoint, start_ms, duration_ms, is_error,
       ${q.withProfile ? 'profile' : 'NULL AS profile'}
       FROM requests WHERE ${where.join(' AND ')} ORDER BY start_ms DESC LIMIT ?`
    ).all(...args, q.limit) as Array<Record<string, any>>;
    return rows.map(r => {
      const row: RequestRow = {
        traceId: r.trace_id, spanId: r.span_id, service: r.service, environment: r.environment, version: r.version,
        endpoint: r.endpoint, startMs: r.start_ms, durationMs: r.duration_ms, isError: !!r.is_error,
      };
      if (q.withProfile) row.profile = JSON.parse(r.profile);
      return row;
    });
  }

  endpointsFor(service: string, environment: string, version: string): Array<{ endpoint: string; requests: number }> {
    return this.db.prepare(`SELECT endpoint, COUNT(*) AS requests FROM requests
      WHERE service = ? AND environment = ? AND version = ? GROUP BY endpoint ORDER BY requests DESC, endpoint`
    ).all(service, environment, version) as Array<{ endpoint: string; requests: number }>;
  }

  versionCounts(service: string, environment: string, fromMs: number, toMs: number): Array<{ version: string; requests: number }> {
    return this.db.prepare(`SELECT version, COUNT(*) AS requests FROM requests
      WHERE service = ? AND environment = ? AND start_ms >= ? AND start_ms <= ? GROUP BY version ORDER BY requests DESC, version`
    ).all(service, environment, fromMs, toMs) as Array<{ version: string; requests: number }>;
  }

  activeServices(sinceMs: number): Array<{ service: string; environment: string; requests: number; lastSeenMs: number }> {
    // INDEXED BY: unhinted, SQLite scans a whole (service, ...) index to group without sorting.
    // ponytail: still counts every request in the window; keep per-minute rollups if 24 h of rows gets too many to count.
    return this.db.prepare(`SELECT service, environment, COUNT(*) AS requests, MAX(start_ms) AS lastSeenMs
      FROM requests INDEXED BY idx_requests_recent
      WHERE start_ms >= ? GROUP BY service, environment ORDER BY requests DESC`
    ).all(sinceMs) as Array<{ service: string; environment: string; requests: number; lastSeenMs: number }>;
  }

  recordSeen(rows: Array<{ service: string; environment: string; version: string; resource: Record<string, unknown>; seenMs: number }>): void {
    const stmt = this.db.prepare(`INSERT INTO deploys (service, environment, version, first_seen_ms, last_seen_ms, resource)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (service, environment, version) DO UPDATE SET
        first_seen_ms = MIN(first_seen_ms, excluded.first_seen_ms),
        last_seen_ms = MAX(last_seen_ms, excluded.last_seen_ms)`);
    this.transaction(() => {
      for (const r of rows) {
        if (r.version === 'unversioned') continue;
        stmt.run(r.service, r.environment, r.version, r.seenMs, r.seenMs, JSON.stringify(r.resource));
      }
    });
  }

  getDeploy(service: string, environment: string, version: string): DeployRow | null {
    const r = this.db.prepare('SELECT * FROM deploys WHERE service = ? AND environment = ? AND version = ?')
      .get(service, environment, version) as DeployDbRow | undefined;
    return r ? toDeploy(r) : null;
  }

  /** Newest first; `limit` caps the rows (default all). */
  listDeploys(opts: { service?: string; sinceMs?: number; limit?: number } = {}): DeployRow[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.service !== undefined) { where.push('service = ?'); args.push(opts.service); }
    if (opts.sinceMs !== undefined) { where.push('first_seen_ms >= ?'); args.push(opts.sinceMs); }
    const rows = this.db.prepare(
      `SELECT * FROM deploys ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY first_seen_ms DESC LIMIT ?`
    ).all(...args, opts.limit ?? -1) as DeployDbRow[];
    return rows.map(toDeploy);
  }

  setBaselineVersion(service: string, environment: string, version: string, baseline: string): void {
    this.db.prepare('UPDATE deploys SET baseline_version = ? WHERE service = ? AND environment = ? AND version = ?')
      .run(baseline, service, environment, version);
  }

  saveDeployCheck(row: DeployCheckRow): void {
    this.db.prepare(`INSERT OR REPLACE INTO deploy_checks (service, environment, version, endpoint, status, checked_ms, data)
      VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(row.service, row.environment, row.version, row.endpoint, row.status, row.checkedMs, JSON.stringify(row.check));
  }

  listDeployChecks(service: string, environment: string, version: string): DeployCheckRow[] {
    const rows = this.db.prepare(
      'SELECT * FROM deploy_checks WHERE service = ? AND environment = ? AND version = ? ORDER BY endpoint'
    ).all(service, environment, version) as Array<Record<string, any>>;
    return rows.map(r => ({
      service: r.service, environment: r.environment, version: r.version, endpoint: r.endpoint,
      status: r.status, checkedMs: r.checked_ms, check: JSON.parse(r.data),
    }));
  }

  addFlagEvaluations(rows: Array<{ service: string; environment: string; version: string; key: string; variant: string; count: number }>): void {
    const stmt = this.db.prepare(`INSERT INTO flag_evaluations (service, environment, version, key, variant, count)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (service, environment, version, key, variant) DO UPDATE SET count = count + excluded.count`);
    this.transaction(() => {
      for (const r of rows) stmt.run(r.service, r.environment, r.version, r.key, r.variant, r.count);
    });
  }

  flagVariants(service: string, environment: string, version: string): Record<string, Record<string, number>> {
    const rows = this.db.prepare(
      'SELECT key, variant, count FROM flag_evaluations WHERE service = ? AND environment = ? AND version = ?'
    ).all(service, environment, version) as Array<{ key: string; variant: string; count: number }>;
    const out: Record<string, Record<string, number>> = Object.create(null);
    for (const r of rows) (out[r.key] ??= Object.create(null))[r.variant] = r.count;
    return out;
  }

  nextIncidentId(): string {
    const r = this.db.prepare(
      `SELECT MAX(CAST(SUBSTR(id, 5) AS INTEGER)) AS n FROM incidents WHERE id GLOB 'INC-[0-9]*' AND id NOT GLOB 'INC-*[^0-9]*'`
    ).get() as { n: number | null };
    return `INC-${String((r.n ?? 0) + 1).padStart(4, '0')}`;
  }

  metricValues(service: string, name: RegExp, fromMs: number, toMs: number): number[] {
    // ponytail: scans only the 20,000 newest metric signals in the window (then filters by service); add a metrics table if that is not enough.
    const rows = this.db.prepare(`SELECT data FROM (
        SELECT data FROM signals WHERE type = 'metric' AND timestamp >= ? AND timestamp <= ?
        ORDER BY timestamp DESC LIMIT 20000)
      WHERE json_extract(data, '$.data.resource."service.name"') = ?`).all(fromMs, toMs, service) as { data: string }[];
    const out: number[] = [];
    for (const row of rows) {
      const d = JSON.parse(row.data).data;
      if (d && typeof d.value === 'number' && typeof d.name === 'string' && name.test(d.name)) out.push(d.value);
    }
    return out;
  }

  /**
   * Deletes rows past retention in `batch`-row statements, at most `maxBatches` per call, so a backlog (say, after
   * downtime) is spread over calls instead of blocking ingest; `more` means expired rows remain for the next call.
   */
  prune(nowMs: number, opts: { spanRetentionMs: number; retentionMs: number; batch?: number; maxBatches?: number }):
    { spans: number; requests: number; signals: number; agentTraces: number; more: boolean } {
    const batch = Math.max(1, Math.floor(opts.batch ?? 5000));
    let budget = Math.max(1, Math.floor(opts.maxBatches ?? 20));
    // agent traces can carry prompt content: they age out with requests
    const tables: Array<[string, string, number]> = [['spans', 'start_ms', nowMs - opts.spanRetentionMs],
      ['requests', 'start_ms', nowMs - opts.retentionMs], ['signals', 'timestamp', nowMs - opts.retentionMs],
      ['agent_traces', 'timestamp', nowMs - opts.retentionMs]];
    const [spans, requests, signals, agentTraces] = tables.map(([table, col, cutoff]) => {
      const stmt = this.db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${col} < ? LIMIT ?)`);
      let total = 0;
      while (budget > 0) {
        budget--;
        const n = stmt.run(cutoff, batch).changes;
        total += n;
        if (n < batch) break;
      }
      return total;
    });
    const more = tables.some(([table, col, cutoff]) =>
      this.db.prepare(`SELECT 1 FROM ${table} WHERE ${col} < ? LIMIT 1`).get(cutoff) !== undefined);
    return { spans, requests, signals, agentTraces, more };
  }

  close(): void {
    this.db.close();
  }
}

function stringifyAttributes(attrs: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs || {})) {
    out[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }
  return out;
}

type SpanDbRow = Record<string, any>;
type DeployDbRow = Record<string, any>;

function toSpan(r: SpanDbRow): SpanRow {
  const s: SpanRow = {
    traceId: r.trace_id, spanId: r.span_id, service: r.service, version: r.version, environment: r.environment,
    name: r.name, kind: r.kind, startMs: r.start_ms, endMs: r.end_ms, durationMs: r.duration_ms,
    isError: !!r.is_error, isEntry: !!r.is_entry, category: r.category,
    attributes: JSON.parse(r.attributes), events: JSON.parse(r.events),
  };
  if (r.parent_span_id !== null) s.parentSpanId = r.parent_span_id;
  if (r.endpoint !== null) s.endpoint = r.endpoint;
  return s;
}

function toDeploy(r: DeployDbRow): DeployRow {
  return {
    service: r.service, environment: r.environment, version: r.version, baselineVersion: r.baseline_version,
    firstSeenMs: r.first_seen_ms, lastSeenMs: r.last_seen_ms, resource: JSON.parse(r.resource),
  };
}
