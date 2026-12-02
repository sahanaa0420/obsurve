import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { mkdirSync, rmSync } from 'fs';
import {
  Storage, OTLPReceiver, demoDbProblem, enrichSimilar, Watcher, watcherOptionsFromEnv, syntheticTraces, formatIncident,
  type SyntheticVersion, type SyntheticCall, type Incident,
} from '@obsurve/core';
import { serveCommand } from './serve.js';

export interface DemoOptions {
  serve?: boolean; // commander --no-serve sets false
  apiPort?: string;
  db?: string;
}

const H = 3_600_000;
const REQUESTS = 600;

const checkout = (version: string, extra: SyntheticCall[] = [], carts = 1, cache = 'off'): SyntheticVersion => ({
  service: 'checkout', version, endpoint: { method: 'POST', route: '/checkout' }, selfMs: 15, flags: { experimental_cache: cache },
  calls: [{ name: 'SELECT carts', category: 'postgresql', medianMs: 40, calls: carts }, ...extra,
    { name: 'POST /charge', category: 'http', medianMs: 60, service: 'payments' }],
});
const cart = (version: string, cache: string): SyntheticVersion => ({
  service: 'checkout', version, endpoint: { method: 'GET', route: '/cart' }, selfMs: 20, calls: [], flags: { experimental_cache: cache },
});
const inventory = (version: string, bad = false): SyntheticVersion => ({
  service: 'inventory', version, endpoint: { method: 'GET', route: '/stock' }, selfMs: 8,
  calls: [{ name: 'SELECT stock', category: 'postgresql', medianMs: 25, calls: bad ? 5 : 1 },
    ...(bad ? [{ name: 'redis GET stock', category: 'redis' as const, medianMs: 400 }] : [])],
});

function fail(msg: string): never {
  console.error(`Error: demo failed: ${msg}`);
  process.exit(1);
}

export async function demoCommand(options: DemoOptions = {}) {
  const db = resolve(options.db || join(homedir(), '.obsurve', 'demo.db'));
  const problem = demoDbProblem(db, process.env, homedir());
  if (problem) fail(problem);
  mkdirSync(dirname(db), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) rmSync(db + suffix, { force: true });

  const storage = new Storage(db);
  const receiver = new OTLPReceiver(storage, 0, { quiet: true });
  const watcher = new Watcher(storage, { ...watcherOptionsFromEnv(), settleMs: 0, minRequests: 50, webhookUrl: undefined });
  const now = Date.now();

  let seed = 1000;
  const phase = async (startH: number, versions: SyntheticVersion[]) => {
    for (const v of versions) {
      await receiver.ingestTraces(syntheticTraces(v, { startMs: now - startH * H, endMs: now - (startH - 1) * H, requests: REQUESTS, seed: seed++ }));
    }
    return watcher.tick(now);
  };
  const cacheCall: SyntheticCall = { name: 'redis GET cart', category: 'redis', medianMs: 600 };

  console.log('obsurve demo: synthetic traffic through the real pipeline (receiver, watcher, verification)\n');
  const t1 = await phase(4, [checkout('816'), cart('816', 'off'), inventory('41')]);
  if (t1.opened.length) fail(`unexpected incident(s) before any deploy: ${t1.opened.join(', ')}`);
  console.log('Hour 1: checkout 816 and inventory 41 run normally; baselines established.');
  const t2 = await phase(3, [checkout('817', [cacheCall], 6, 'on'), cart('817', 'on'), inventory('41')]);
  console.log(`Hour 2: checkout 817 ships; watcher opened ${t2.opened.length} incident(s).`);
  const inc1 = storage.getIncident('INC-0001');
  if (!inc1 || inc1.service !== 'checkout' || inc1.endpoint !== 'POST /checkout') fail(`checkout regression was not detected (tick: ${JSON.stringify(t2)})`);
  const note: Incident = { ...inc1, notes: [...inc1.notes, { atMs: now, text: 'Demo note: disabled experimental_cache (it pointed at an unreachable Redis)' }] };
  storage.saveIncident(note);

  const t3 = await phase(2, [checkout('818'), cart('818', 'off'), inventory('41')]);
  console.log(`Hour 3: checkout 818 ships the fix; watcher resolved ${t3.resolved.length} incident(s).`);
  const fixed = storage.getIncident('INC-0001');
  if (fixed?.verification?.status !== 'fixed' || fixed.verification.version !== '818' || !fixed.verification.confirmed.includes('redis GET cart')) fail(`INC-0001 was not verified fixed in 818 with redis GET cart confirmed (tick: ${JSON.stringify(t3)})`);

  const t4 = await phase(1, [inventory('42', true), checkout('818'), cart('818', 'off')]);
  console.log(`Hour 4: inventory 42 ships; watcher opened ${t4.opened.length} incident(s).\n`);
  const inc2 = storage.getIncident('INC-0002');
  if (!inc2 || inc2.service !== 'inventory' || inc2.endpoint !== 'GET /stock') fail(`inventory regression was not detected (tick: ${JSON.stringify(t4)})`);
  if (inc2.similar[0]?.id !== 'INC-0001') fail(`INC-0002 was not matched to INC-0001 (similar: ${JSON.stringify(inc2.similar)})`);

  console.log(formatIncident(fixed, enrichSimilar(fixed, (id) => storage.getIncident(id))), '\n');
  console.log(formatIncident(inc2, enrichSimilar(inc2, (id) => storage.getIncident(id))), '\n');
  storage.close();

  const port = options.apiPort || '8080';
  console.log(`Explore: loop why INC-0001, loop status${options.serve === false ? '' : ` (use --server http://localhost:${port})`}`);
  if (options.serve === false) return;
  console.log(`\nOpen http://localhost:${port}\n`);
  await serveCommand({ db, apiPort: port, webhooks: false });
}
