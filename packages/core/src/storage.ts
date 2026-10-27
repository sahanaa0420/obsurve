import Database from 'better-sqlite3';
import {
  ProductionSnapshot,
  Incident,
  Hypothesis,
  AgentTrace,
  CardinalityReport,
  Policy,
} from './types';

import { getDbPath, ensureDbDir } from './db';
import { CardinalityFirewall, MetricData } from './firewall';
export class Storage {
  private db: Database.Database;

  constructor(path?: string) {
    if (!path) {
      ensureDbDir();
      path = getDbPath();
    }
    this.db = new Database(path);
    this.initSchema();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY,
        commit_hash TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        severity TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hypotheses (
        id TEXT PRIMARY KEY,
        incident_id TEXT,
        agent TEXT NOT NULL,
        claim TEXT NOT NULL,
        confidence REAL NOT NULL,
        verified INTEGER NOT NULL,
        data TEXT NOT NULL,
        FOREIGN KEY (incident_id) REFERENCES incidents(id)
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

      CREATE TABLE IF NOT EXISTS cardinality_reports (
        id TEXT PRIMARY KEY,
        timestamp INTEGER NOT NULL,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS policies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        data TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_snapshots_timestamp ON snapshots(timestamp);
      CREATE INDEX IF NOT EXISTS idx_incidents_timestamp ON incidents(timestamp);
      CREATE INDEX IF NOT EXISTS idx_incidents_fingerprint ON incidents(fingerprint);
      CREATE INDEX IF NOT EXISTS idx_agent_traces_timestamp ON agent_traces(timestamp);
      CREATE INDEX IF NOT EXISTS idx_signals_timestamp ON signals(timestamp);
      CREATE INDEX IF NOT EXISTS idx_signals_type ON signals(type);
    `);
  }

  saveSnapshot(snapshot: ProductionSnapshot): void {
    const stmt = this.db.prepare(`
      INSERT INTO snapshots (id, commit_hash, timestamp, data)
      VALUES (?, ?, ?, ?)
    `);
    stmt.run(snapshot.id, snapshot.commitHash, snapshot.timestamp, JSON.stringify(snapshot));
  }

  getSnapshot(id: string): ProductionSnapshot | null {
    const stmt = this.db.prepare('SELECT data FROM snapshots WHERE id = ?');
    const row = stmt.get(id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  listSnapshots(limit: number = 100): ProductionSnapshot[] {
    const stmt = this.db.prepare(`
      SELECT data FROM snapshots
      ORDER BY timestamp DESC
      LIMIT ?
    `);
    const rows = stmt.all(limit) as { data: string }[];
    return rows.map(row => JSON.parse(row.data));
  }

  saveIncident(incident: Incident): void {
    const stmt = this.db.prepare(`
      INSERT INTO incidents (id, title, timestamp, severity, fingerprint, data)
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

  findSimilarIncidents(fingerprint: string, limit: number = 10): Incident[] {
    const stmt = this.db.prepare(`
      SELECT data FROM incidents
      WHERE fingerprint = ?
      ORDER BY timestamp DESC
      LIMIT ?
    `);
    const rows = stmt.all(fingerprint, limit) as { data: string }[];
    return rows.map(row => JSON.parse(row.data));
  }

  listIncidents(limit: number = 100): Incident[] {
    const stmt = this.db.prepare(`
      SELECT data FROM incidents
      ORDER BY timestamp DESC
      LIMIT ?
    `);
    const rows = stmt.all(limit) as { data: string }[];
    return rows.map(row => JSON.parse(row.data));
  }

  saveHypothesis(hypothesis: Hypothesis, incidentId?: string): void {
    const stmt = this.db.prepare(`
      INSERT INTO hypotheses (id, incident_id, agent, claim, confidence, verified, data)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      hypothesis.id,
      incidentId || null,
      hypothesis.agent,
      hypothesis.claim,
      hypothesis.confidence,
      hypothesis.verified ? 1 : 0,
      JSON.stringify(hypothesis)
    );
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

  saveCardinalityReport(report: CardinalityReport): void {
    const stmt = this.db.prepare(`
      INSERT INTO cardinality_reports (id, timestamp, data)
      VALUES (?, ?, ?)
    `);
    const id = `report-${report.timestamp}`;
    stmt.run(id, report.timestamp, JSON.stringify(report));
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
