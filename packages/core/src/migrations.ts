import Database from 'better-sqlite3';

export interface Migration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
  down: (db: Database.Database) => void;
}

export class MigrationRunner {
  private db: Database.Database;
  private migrations: Migration[];

  constructor(db: Database.Database) {
    this.db = db;
    this.migrations = [];
    this.initMigrationsTable();
  }

  private initMigrationsTable() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `);
  }

  addMigration(migration: Migration) {
    this.migrations.push(migration);
  }

  getCurrentVersion(): number {
    const result = this.db
      .prepare('SELECT MAX(version) as version FROM migrations')
      .get() as { version: number | null };
    return result.version || 0;
  }

  getPendingMigrations(): Migration[] {
    const currentVersion = this.getCurrentVersion();
    return this.migrations
      .filter((m) => m.version > currentVersion)
      .sort((a, b) => a.version - b.version);
  }

  migrate(targetVersion?: number) {
    const pending = this.getPendingMigrations();
    const toApply = targetVersion
      ? pending.filter((m) => m.version <= targetVersion)
      : pending;

    if (toApply.length === 0) {
      console.log('No migrations to apply');
      return;
    }

    console.log(`Applying ${toApply.length} migration(s)...`);

    for (const migration of toApply) {
      console.log(`  → ${migration.version}: ${migration.name}`);
      migration.up(this.db);

      this.db
        .prepare(
          'INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)'
        )
        .run(migration.version, migration.name, Date.now());
    }

    console.log('✓ Migrations complete');
  }

  rollback(steps: number = 1) {
    const currentVersion = this.getCurrentVersion();
    if (currentVersion === 0) {
      console.log('No migrations to rollback');
      return;
    }

    const applied = this.db
      .prepare('SELECT * FROM migrations ORDER BY version DESC LIMIT ?')
      .all(steps) as Array<{ version: number; name: string }>;

    console.log(`Rolling back ${applied.length} migration(s)...`);

    for (const record of applied) {
      const migration = this.migrations.find((m) => m.version === record.version);
      if (!migration) {
        throw new Error(`Migration ${record.version} not found`);
      }

      console.log(`  ← ${migration.version}: ${migration.name}`);
      migration.down(this.db);

      this.db
        .prepare('DELETE FROM migrations WHERE version = ?')
        .run(migration.version);
    }

    console.log('✓ Rollback complete');
  }
}

// Define initial migrations
export const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    up: (db) => {
      db.exec(`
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
      `);
    },
    down: (db) => {
      db.exec(`
        DROP TABLE IF EXISTS policies;
        DROP TABLE IF EXISTS cardinality_reports;
        DROP TABLE IF EXISTS agent_traces;
        DROP TABLE IF EXISTS hypotheses;
        DROP TABLE IF EXISTS incidents;
        DROP TABLE IF EXISTS snapshots;
      `);
    },
  },
  {
    version: 2,
    name: 'add_signals_table',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS signals (
          id TEXT PRIMARY KEY,
          timestamp INTEGER NOT NULL,
          type TEXT NOT NULL,
          source TEXT NOT NULL,
          data TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_signals_timestamp ON signals(timestamp);
        CREATE INDEX IF NOT EXISTS idx_signals_type ON signals(type);
      `);
    },
    down: (db) => {
      db.exec('DROP TABLE IF EXISTS signals;');
    },
  },
];
