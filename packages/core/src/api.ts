import express from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { Storage } from './storage';
import { LoopDetector } from './loop-detector';
import { loadPricing } from './pricing';
import { authMiddleware } from './auth';
import { loadComparison, UserError } from './compare';
import { enrichSimilar, incidentSummary, SimilarDetail } from './incident';
import { DeployCheckRow, DeployRow, Incident, IncidentSummary, Verdict } from './types';

export type IncidentDetail = Incident & { similarDetails: SimilarDetail[] };

export interface StatusResponse {
  services: Array<{
    service: string; environment: string; requests24h: number; lastSeenMs: number;
    /** The deploy of the version serving most of the newest 200 requests (else the newest deploy); null if unversioned. */
    latestDeploy: (DeployRow & { verdict: Verdict }) | null;
  }>;
  incidents: IncidentSummary[];
}

/** Any endpoint regressed → regressed; else any healthy → healthy (low-traffic endpoints don't hold it back); else watching. */
export function deployVerdict(checks: DeployCheckRow[]): Verdict {
  if (checks.some((c) => c.status === 'regressed')) return 'regressed';
  if (checks.some((c) => c.status === 'healthy')) return 'healthy';
  return 'watching';
}

const DAY = 24 * 3_600_000;
const STATUS_TTL_MS = 10_000;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * JSON API used by the web UI, optionally token-protected, plus the built UI when `webDir` has an index.html.
 * Agent traces are re-analysed on read with the same LoopDetector that `loop agent:analyze` uses.
 */
export function createApiApp(storage: Storage, opts: { token?: string; webDir?: string; minRequests?: number } = {}): express.Application {
  const app = express();
  const loopDetector = new LoopDetector();
  const pricing = loadPricing();
  const auth = authMiddleware(opts.token, true);

  app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'obsurve-api' }));
  app.use(auth); // API and UI alike; Basic lets browsers prompt natively

  const deployWithChecks = (d: DeployRow) => {
    const checks = storage.listDeployChecks(d.service, d.environment, d.version);
    return { ...d, verdict: deployVerdict(checks), checks };
  };

  /** GET handler that maps thrown errors to a generic 500 (no stack traces); `fn` may send 4xx itself. */
  const route = (p: string, fn: (req: express.Request, res: express.Response) => unknown) => {
    app.get(p, (req, res) => {
      try {
        const out = fn(req, res);
        if (!res.headersSent) res.json(out);
      } catch (error) {
        console.error(`API error on ${req.path}:`, error);
        res.status(500).json({ error: 'Internal error' });
      }
    });
  };
  const notFound = (res: express.Response, what: string) => { res.status(404).json({ error: `${what} not found` }); };

  /** The version serving most of a service's newest 200 requests (ties go to the newer one), so a rollback shows the old version. */
  const servingVersion = (service: string, environment: string): string | undefined => {
    const counts = new Map<string, number>(); // insertion order is newest first
    for (const r of storage.listRequests({ service, environment, limit: 200 })) counts.set(r.version, (counts.get(r.version) ?? 0) + 1);
    let best: string | undefined, most = 0;
    for (const [version, n] of counts) if (n > most) { best = version; most = n; }
    return best;
  };

  // UI tabs poll this: one computation per 10 s however many pollers, so polling can't stack database work
  let status: { atMs: number; body: StatusResponse } | undefined;
  route('/api/status', (): StatusResponse => {
    const now = Date.now();
    if (status && now - status.atMs < STATUS_TTL_MS) return status.body;
    const deploys = storage.listDeploys(); // newest first
    const open = storage.listIncidents(100, { status: 'open' });
    // no "not open" filter in storage: take 10 of each closed status, newest 10 overall
    const recent = [...storage.listIncidents(10, { status: 'fixed' }), ...storage.listIncidents(10, { status: 'rolled_back' })]
      .sort((a, b) => b.timestamp - a.timestamp).slice(0, 10);
    const body: StatusResponse = {
      services: storage.activeServices(now - DAY).map((s) => {
        const mine = deploys.filter((x) => x.service === s.service && x.environment === s.environment);
        const version = servingVersion(s.service, s.environment);
        const d = mine.find((x) => x.version === version) ?? mine[0];
        return {
          service: s.service, environment: s.environment, requests24h: s.requests, lastSeenMs: s.lastSeenMs,
          latestDeploy: d ? { ...d, verdict: deployVerdict(storage.listDeployChecks(d.service, d.environment, d.version)) } : null,
        };
      }),
      incidents: [...open, ...recent].map(incidentSummary),
    };
    status = { atMs: now, body };
    return body;
  });
  route('/api/deploys', (req) => {
    const n = Number(req.query.limit);
    const limit = Number.isInteger(n) && n >= 1 ? Math.min(n, 500) : 50;
    return storage.listDeploys({ service: str(req.query.service), limit }).map(deployWithChecks);
  });
  route('/api/incidents', () => storage.listIncidents().map(incidentSummary));
  route('/api/incidents/:id', (req, res) => {
    const incident = storage.getIncident(req.params.id as string);
    return incident ? { ...incident, similarDetails: enrichSimilar(incident, (id) => storage.getIncident(id)) } : notFound(res, 'Incident');
  });

  app.post('/api/incidents/:id/note', express.json({ limit: '16kb' }), (req, res) => {
    try {
      const incident = storage.getIncident(req.params.id as string);
      if (!incident) return notFound(res, 'Incident');
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (text.length < 1 || text.length > 2000) return void res.status(400).json({ error: 'Note text must be 1-2000 characters' });
      // ponytail: read-modify-write; a concurrent writer in another process can lose a note. Add an atomic append if that matters.
      const updated = { ...incident, notes: [...(incident.notes ?? []), { atMs: Date.now(), text }] };
      storage.saveIncident(updated);
      res.json(updated);
    } catch (error) {
      console.error('API error on note:', error);
      res.status(500).json({ error: 'Failed to save note' });
    }
  });

  app.get('/api/compare', (req, res) => {
    const q = req.query;
    const service = str(q.service);
    if (!service) return void res.status(400).json({ error: 'service is required' });
    let sinceMs: number | undefined;
    if (q.since !== undefined) {
      sinceMs = typeof q.since === 'string' && /^\d+$/.test(q.since) ? Number(q.since) : NaN;
      if (!Number.isSafeInteger(sinceMs)) return void res.status(400).json({ error: 'since must be a ms epoch number' });
    }
    try {
      res.json(loadComparison(storage, {
        service, environment: str(q.environment), endpoint: str(q.endpoint),
        baseline: str(q.baseline), candidate: str(q.candidate), sinceMs, minRequests: opts.minRequests,
      }));
    } catch (error) {
      if (error instanceof UserError) return void res.status(400).json({ error: error.message });
      console.error('API error on compare:', error);
      res.status(500).json({ error: 'Internal error' });
    }
  });

  route('/api/traces/:traceId/spans', (req, res) => {
    const spans = storage.getTraceSpans([req.params.traceId as string]);
    return spans.length ? spans : notFound(res, 'Trace');
  });
  route('/api/traces', () =>
    storage.listAgentTraces().map((trace) => {
      loopDetector.calculateMetrics(trace, pricing);
      return trace;
    }),
  );
  route('/api/policies', () => storage.listPolicies());
  route('/api/firewall/warnings', () => storage.getCardinalityWarnings());
  route('/api/firewall/metrics', () => storage.getMetricCardinality());

  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }); });

  if (opts.webDir && fs.existsSync(path.join(opts.webDir, 'index.html'))) {
    const index = path.resolve(opts.webDir, 'index.html');
    app.use(express.static(opts.webDir));
    app.use((req, res, next) => (req.method === 'GET' ? res.sendFile(index) : next()));
  }

  // Never leak stack traces (e.g. malformed JSON bodies).
  app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
    res.status(status).json({ error: status === 500 ? 'Internal error' : 'Bad request' });
  });

  return app;
}
