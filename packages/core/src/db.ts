import { homedir } from 'os';
import { join } from 'path';
import { mkdirSync, existsSync } from 'fs';

export function getDbPath(): string {
  if (process.env.OBSURVE_DB_PATH) {
    return process.env.OBSURVE_DB_PATH;
  }
  
  const obsurveDir = join(homedir(), '.obsurve');
  return join(obsurveDir, 'data.db');
}

export function ensureDbDir(): void {
  const dbPath = getDbPath();
  const dbDir = join(dbPath, '..');
  
  if (!existsSync(dbDir)) {
    mkdirSync(dbDir, { recursive: true });
  }
}
