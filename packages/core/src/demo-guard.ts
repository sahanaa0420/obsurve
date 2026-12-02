import { statSync } from 'fs';
import { basename, join, resolve } from 'path';

/** Why `loop demo` must not wipe `path` (it deletes the file and its WAL siblings), or null when it is safe. */
export function demoDbProblem(path: string, env: Record<string, string | undefined>, home: string): string | null {
  const p = resolve(path);
  if (p === resolve(join(home, '.obsurve', 'data.db'))) return `refusing to overwrite ${p}: that is your real obsurve database`;
  if (env.OBSURVE_DB_PATH && p === resolve(env.OBSURVE_DB_PATH)) return `refusing to overwrite ${p}: it is OBSURVE_DB_PATH`;
  let st;
  try { st = statSync(p); } catch { return null; } // missing: nothing to lose
  if (st.isDirectory()) return `refusing to use ${p}: it is a directory`;
  if (!basename(p).includes('demo')) return `refusing to overwrite ${p}; use a path containing 'demo'`;
  return null;
}
