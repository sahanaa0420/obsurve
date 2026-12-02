import type { Storage } from './storage';
import { DeployRow, Incident, RequestRow } from './types';
import { profileSettled } from './profile';
import { checkRegression } from './detect';
import { loadComparison, versionSamples } from './compare';
import { buildIncident, verifyIncident } from './incident';
import { notify, IncidentEvent } from './notify';

export interface WatcherOptions {
  settleMs: number; minRequests: number; spanRetentionMs: number; retentionMs: number; pruneEveryMs: number;
  webhookUrl?: string; publicUrl?: string; log?: (msg: string) => void;
}

const HOUR = 3_600_000, DAY = 24 * HOUR;
const MAX_ENDPOINTS = 50; // Review Focus 4: checks per deploy, busiest first
const MAX_EXAMPLE_SPANS = 1000; // an example trace is frozen into the incident JSON; bound untrusted trace size
// ponytail: verifies the 1,000 newest open incidents per tick; page through them if more ever stay open.
const MAX_OPEN = 1000;

/** A finite env number ≥ `min`, else the default (unset, blank, garbage, negative, Infinity). */
function num(v: string | undefined, fallback: number, min = 0): number {
  const n = v?.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function watcherOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): WatcherOptions {
  return {
    settleMs: num(env.OBSURVE_SETTLE_MS, 20_000),
    minRequests: num(env.OBSURVE_MIN_REQUESTS, 50, 1),
    spanRetentionMs: num(env.OBSURVE_SPAN_RETENTION_HOURS, 48) * HOUR,
    retentionMs: num(env.OBSURVE_RETENTION_DAYS, 14) * DAY,
    pruneEveryMs: HOUR,
    webhookUrl: env.OBSURVE_WEBHOOK_URL || undefined,
    publicUrl: env.OBSURVE_PUBLIC_URL || undefined,
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const sample = (rows: RequestRow[]) => ({ durations: rows.map((r) => r.durationMs), errors: rows.filter((r) => r.isError).length });

export class Watcher {
  private readonly log: (msg: string) => void;
  private lastPrune = -Infinity;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly storage: Storage, private readonly opts: WatcherOptions) {
    this.log = opts.log ?? ((m) => console.warn(m));
  }

  async tick(nowMs = Date.now()): Promise<{ profiled: number; opened: string[]; resolved: string[] }> {
    const { storage, opts } = this;
    const opened: string[] = [], resolved: string[] = [];
    const profiled = profileSettled(storage, nowMs, opts.settleMs);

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
          const id = await this.check(d, d.baselineVersion, endpoint, nowMs);
          if (id) opened.push(id);
        } catch (err) {
          this.log(`watcher: checking ${d.service} ${d.version} ${endpoint} failed: ${message(err)}`);
        }
      }
    }

    for (const incident of storage.listIncidents(MAX_OPEN, { status: 'open' })) {
      try {
        if (await this.verify(incident, nowMs)) resolved.push(incident.id);
      } catch (err) {
        this.log(`watcher: verifying ${incident.id} failed: ${message(err)}`);
      }
    }

    if (nowMs - this.lastPrune >= opts.pruneEveryMs) {
      this.lastPrune = nowMs;
      storage.prune(nowMs, { spanRetentionMs: opts.spanRetentionMs, retentionMs: opts.retentionMs });
    }
    return { profiled, opened, resolved };
  }

  /** Checks one endpoint of a deploy; returns the id of a newly opened incident. */
  private async check(d: DeployRow, baselineVersion: string, endpoint: string, nowMs: number): Promise<string | undefined> {
    const { storage, opts } = this;
    const { service, environment, version } = d;
    const { baseline, candidate } = versionSamples(storage, {
      service, environment, endpoint, baseline: baselineVersion, candidate: version, minRequests: opts.minRequests,
    });
    const check = checkRegression(sample(baseline), sample(candidate), opts.minRequests);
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
    const incident = storage.transaction(() => {
      const inc = buildIncident({ id: storage.nextIncidentId(), analysis, baseline, candidate, exampleSpans, past });
      storage.saveIncident(inc);
      return inc;
    });
    await this.send(incident, 'opened');
    return incident.id;
  }

  /** Re-checks an open incident once its bad version has stopped serving; returns true on a status change. */
  private async verify(incident: Incident, nowMs: number): Promise<boolean> {
    const { storage, opts } = this;
    const where = { service: incident.service, environment: incident.environment, endpoint: incident.endpoint };
    const recent = storage.listRequests({ ...where, limit: 200 });
    if (recent.length < opts.minRequests || recent.some((r) => r.version === incident.candidateVersion)) return false;
    const badLast = storage.listRequests({ ...where, version: incident.candidateVersion, limit: 1 })[0];
    const current = storage.listRequests({
      ...where, fromMs: badLast ? badLast.startMs + 1 : undefined, limit: 2000, withProfile: true,
    });
    if (current.length < opts.minRequests) return false;

    const next: Incident = { ...incident, ...verifyIncident(incident, current, nowMs, opts.minRequests) };
    if (next.status === incident.status && next.stillRegressedIn === incident.stillRegressedIn) return false;
    storage.saveIncident(next);
    if (next.status === 'open') return false; // a new still-regressed version is recorded, not announced
    await this.send(next, next.status);
    return true;
  }

  private async send(incident: Incident, event: IncidentEvent): Promise<void> {
    if (this.opts.webhookUrl) await notify(this.opts.webhookUrl, incident, event, this.opts.publicUrl, this.log);
  }

  /** Ticks every `intervalMs`, skipping a beat while the previous tick still runs. Never throws. */
  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.tick()
        .catch((err) => this.log(`watcher: tick failed: ${message(err)}`))
        .finally(() => { this.running = false; });
    }, intervalMs);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }
}
