import type { Storage } from './storage';
import { DeployRow, Incident } from './types';
import { profileSettled } from './profile';
import { checkRegression, isRecovered, toSample } from './detect';
import { loadComparison, versionSamples } from './compare';
import { buildIncident, enrichSimilar, verifyIncident } from './incident';
import { notify } from './notify';

export interface WatcherOptions {
  intervalMs?: number; settleMs: number; minRequests: number; spanRetentionMs: number; retentionMs: number; pruneEveryMs: number;
  webhookUrl?: string; publicUrl?: string; log?: (msg: string) => void;
}

export interface TickResult { profiled: number; opened: string[]; resolved: string[] }

const HOUR = 3_600_000, DAY = 24 * HOUR;
const MAX_ENDPOINTS = 50; // Review Focus 4: checks per deploy, busiest first
const MAX_EXAMPLE_SPANS = 1000; // an example trace is frozen into the incident JSON; bound untrusted trace size
// ponytail: verifies the 1,000 newest open incidents per tick; page through them if more ever stay open.
const MAX_OPEN = 1000;
const PROFILE_BATCH = 5000; // entry spans per profiling pass
// ponytail: profiling gets at most 2 s of each tick (it shares the ingest thread); a worker thread if that is not enough.
const PROFILE_BUDGET_MS = 2000;
const PRUNE_SLICE_BATCHES = 2; // 2 × 5,000 rows per synchronous prune call: tens of ms of blocked ingest at most
// ponytail: pruning gets at most 1 s of each tick, in slices; a larger backlog (after downtime) takes several ticks.
const PRUNE_BUDGET_MS = 1000;

/** Lets pending I/O (OTLP exports, API requests) run between two slices of watcher work. */
const yieldToIngest = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A finite env number ≥ `min`, else the default (unset, blank, garbage, too small, Infinity). */
function num(v: string | undefined, fallback: number, min = 0): number {
  const n = v?.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function watcherOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): WatcherOptions {
  return {
    intervalMs: num(env.OBSURVE_WATCH_INTERVAL_MS, 30_000, 1),
    settleMs: num(env.OBSURVE_SETTLE_MS, 20_000),
    minRequests: num(env.OBSURVE_MIN_REQUESTS, 50, 1),
    // floors: shorter retention deletes spans before they settle, or requests before a deploy's 24 h watch ends
    spanRetentionMs: num(env.OBSURVE_SPAN_RETENTION_HOURS, 48, 1) * HOUR,
    retentionMs: num(env.OBSURVE_RETENTION_DAYS, 14, 1) * DAY,
    pruneEveryMs: HOUR,
    webhookUrl: env.OBSURVE_WEBHOOK_URL || undefined,
    publicUrl: env.OBSURVE_PUBLIC_URL || undefined,
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class Watcher {
  private readonly log: (msg: string) => void;
  private lastPrune = -Infinity;
  private pruneBacklog = false;
  /** open incident id → start of the newest request it was last verified against (in memory: a restart re-verifies once) */
  private readonly verifiedUpTo = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private inFlight?: Promise<TickResult>;

  constructor(private readonly storage: Storage, private readonly opts: WatcherOptions) {
    this.log = opts.log ?? ((m) => console.warn(m));
  }

  /** One detection pass. A call while a tick is running returns that tick's promise (and result) instead of starting another. */
  tick(nowMs = Date.now()): Promise<TickResult> {
    this.inFlight ??= this.run(nowMs).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async run(nowMs: number): Promise<TickResult> {
    const { storage, opts } = this;
    const opened: string[] = [], resolved: string[] = [];
    const webhooks: Promise<void>[] = [];
    const send = (incident: Incident, event: 'opened' | 'fixed' | 'rolled_back') => {
      if (opts.webhookUrl) webhooks.push(notify(opts.webhookUrl, incident, event, opts.publicUrl, this.log, event === 'opened' ? enrichSimilar(incident, (id) => storage.getIncident(id)) : []));
    };
    const profiled = await this.profile(nowMs);

    const deploys = storage.listDeploys({ sinceMs: nowMs - DAY });
    for (const d of deploys) {
      if (d.baselineVersion) continue;
      try {
        const prev = storage.versionCounts(d.service, d.environment, d.firstSeenMs - HOUR, d.firstSeenMs)
          .find((v) => v.version !== d.version && v.requests > 0); // sorted busiest first
        if (prev) {
          storage.setBaselineVersion(d.service, d.environment, d.version, prev.version);
          d.baselineVersion = prev.version;
        }
      } catch (err) {
        this.log(`watcher: baseline for ${d.service} ${d.version} failed: ${message(err)}`);
      }
    }

    for (const d of deploys) {
      if (!d.baselineVersion) continue;
      let endpoints: string[];
      try {
        endpoints = storage.endpointsFor(d.service, d.environment, d.version).slice(0, MAX_ENDPOINTS).map((e) => e.endpoint);
      } catch (err) {
        this.log(`watcher: listing endpoints of ${d.service} ${d.version} failed: ${message(err)}`);
        continue;
      }
      for (const endpoint of endpoints) {
        try {
          const incident = this.check(d, d.baselineVersion, endpoint, nowMs);
          if (incident) { opened.push(incident.id); send(incident, 'opened'); }
        } catch (err) {
          this.log(`watcher: checking ${d.service} ${d.version} ${endpoint} failed: ${message(err)}`);
        }
      }
    }

    for (const incident of storage.listIncidents(MAX_OPEN, { status: 'open' })) {
      try {
        const next = this.verify(incident, nowMs);
        if (next && next.status !== 'open') { resolved.push(next.id); send(next, next.status); }
      } catch (err) {
        this.log(`watcher: verifying ${incident.id} failed: ${message(err)}`);
      }
    }

    if (this.pruneBacklog || nowMs - this.lastPrune >= opts.pruneEveryMs) {
      this.lastPrune = nowMs;
      await this.prune(nowMs);
    }
    await Promise.allSettled(webhooks); // in parallel: one slow receiver costs at most one 5 s timeout per tick
    return { profiled, opened, resolved };
  }

  /** Profiles settled requests batch by batch, yielding to ingest between batches, until caught up or out of time. */
  private async profile(nowMs: number): Promise<number> {
    const started = performance.now();
    let total = 0;
    for (;;) {
      const n = profileSettled(this.storage, nowMs, this.opts.settleMs, PROFILE_BATCH);
      total += n;
      if (n < PROFILE_BATCH) return total;
      if (performance.now() - started >= PROFILE_BUDGET_MS) {
        const left = this.storage.countUnprofiled(nowMs - this.opts.settleMs);
        this.log(`watcher: profiling backlog: ${left} settled requests left for the next tick (${total} profiled in this one)`);
        return total;
      }
      await yieldToIngest();
    }
  }

  /** Deletes expired rows in small slices, yielding to ingest between them; what the budget leaves waits for the next tick. */
  private async prune(nowMs: number): Promise<void> {
    const { spanRetentionMs, retentionMs } = this.opts;
    const started = performance.now();
    for (;;) {
      this.pruneBacklog = this.storage.prune(nowMs, { spanRetentionMs, retentionMs, maxBatches: PRUNE_SLICE_BATCHES }).more;
      if (!this.pruneBacklog || performance.now() - started >= PRUNE_BUDGET_MS) return;
      await yieldToIngest();
    }
  }

  /** Checks one endpoint of a deploy; returns a newly opened incident. */
  private check(d: DeployRow, baselineVersion: string, endpoint: string, nowMs: number): Incident | undefined {
    const { storage, opts } = this;
    const { service, environment, version } = d;
    const { baseline, candidate } = versionSamples(storage, {
      service, environment, endpoint, baseline: baselineVersion, candidate: version, minRequests: opts.minRequests,
    });
    const check = checkRegression(toSample(baseline), toSample(candidate), opts.minRequests);
    storage.saveDeployCheck({ service, environment, version, endpoint, status: check.status, checkedMs: nowMs, check });
    // Review Focus 5: any status, so a restart or a fixed incident never reopens the same regression
    if (check.status !== 'regressed' || storage.listIncidents(1, { service, environment, endpoint, candidateVersion: version }).length) return;

    const analysis = loadComparison(storage, {
      service, environment, endpoint, baseline: baselineVersion, candidate: version, minRequests: opts.minRequests,
    });
    const spans = (traceId?: string) => (traceId ? storage.getTraceSpans([traceId]).slice(0, MAX_EXAMPLE_SPANS) : []);
    const exampleSpans = { baseline: spans(analysis.examples.baselineTraceId), candidate: spans(analysis.examples.candidateTraceId) };
    const past = storage.listIncidents();
    // ids are minted only here (one watcher per database), atomically with the save
    return storage.transaction(() => {
      const incident = buildIncident({ id: storage.nextIncidentId(), analysis, baseline, candidate, exampleSpans, past });
      storage.saveIncident(incident);
      return incident;
    });
  }

  /** Re-checks an open incident once its bad version has stopped serving; returns the incident if it was saved changed. */
  private verify(incident: Incident, nowMs: number): Incident | undefined {
    const { storage, opts } = this;
    const where = { service: incident.service, environment: incident.environment, endpoint: incident.endpoint };
    const recent = storage.listRequests({ ...where, limit: 200 });
    if (recent.length < opts.minRequests || recent.some((r) => r.version === incident.candidateVersion)) return;
    // no new request on the endpoint since the last verification: the verdict cannot have changed
    if (this.verifiedUpTo.get(incident.id) === recent[0].startMs) return;
    this.verifiedUpTo.set(incident.id, recent[0].startMs);
    const badLast = storage.listRequests({ ...where, version: incident.candidateVersion, limit: 1 })[0];
    const q = { ...where, fromMs: badLast ? badLast.startMs + 1 : undefined, limit: 2000 };
    let current = storage.listRequests(q);
    if (current.length < opts.minRequests) return;
    // profiles (the heavy part) are needed only to confirm causes, i.e. once the durations say recovered
    if (isRecovered(incident.baselineSample, toSample(current), opts.minRequests)) current = storage.listRequests({ ...q, withProfile: true });

    // a resolved incident drops any earlier "still regressed in" line
    const next: Incident = { ...incident, stillRegressedIn: undefined, ...verifyIncident(incident, current, nowMs, opts.minRequests) };
    if (next.status !== 'open') this.verifiedUpTo.delete(incident.id);
    if (next.status === incident.status && next.stillRegressedIn === incident.stillRegressedIn) return;
    storage.saveIncident(next); // a new still-regressed version is recorded, not announced (the caller sends only status changes)
    return next;
  }

  /** Ticks every `intervalMs`; a beat is skipped while a tick still runs. Never throws. */
  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.inFlight) return;
      this.tick().catch((err) => this.log(`watcher: tick failed: ${message(err)}`));
    }, intervalMs);
  }

  /** Stops ticking; resolves once any running tick has finished, so storage can be closed safely. */
  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight?.catch(() => {}); // its failure is reported to whoever started it
  }
}
