import express from 'express';
import { Storage } from './storage';
import { LoopDetector } from './loop-detector';

/**
 * Read-only JSON API used by the web UI. Traces are re-analysed on read with the same
 * LoopDetector that `loop agent:analyze` uses, so loops/wastedTokens always agree with the CLI.
 */
export function createApiApp(storage: Storage): express.Application {
  const app = express();
  const loopDetector = new LoopDetector();

  app.use((_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    next();
  });

  const route = (path: string, fn: () => unknown) => {
    app.get(path, (_req, res) => {
      try {
        res.json(fn());
      } catch (error) {
        console.error(`API error on ${path}:`, error);
        res.status(500).json({ error: `Failed to fetch ${path}` });
      }
    });
  };

  route('/api/health', () => ({ status: 'ok', service: 'obsurve-api' }));
  route('/api/snapshots', () => storage.listSnapshots());
  route('/api/incidents', () => storage.listIncidents());
  route('/api/traces', () =>
    storage.listAgentTraces().map((trace) => {
      loopDetector.calculateMetrics(trace);
      return trace;
    }),
  );
  route('/api/policies', () => storage.listPolicies());
  route('/api/firewall/warnings', () => storage.getCardinalityWarnings());
  route('/api/firewall/metrics', () => storage.getMetricCardinality());

  return app;
}
