import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Storage } from '../../storage';

export interface TempStorage {
  storage: Storage;
  dbPath: string;
  cleanup(): void;
}

/** Storage backed by a file in a fresh temp dir (never the user's ~/.obsurve DB). */
export function makeTempStorage(): TempStorage {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obsurve-test-'));
  const dbPath = path.join(dir, 'data.db');
  const storage = new Storage(dbPath);
  return {
    storage,
    dbPath,
    cleanup() {
      try {
        storage.close();
      } catch {
        // already closed
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
