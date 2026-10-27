import {
  definePlugin,
  Detector,
  Anomaly,
  Signal,
  HypothesisAgent,
  Context,
  Hypothesis,
  Evidence,
} from '@obsurve/core';

class CacheMissDetector implements Detector {
  name = 'cache-miss-detector';

  detect(signals: Signal[]): Anomaly[] {
    const anomalies: Anomaly[] = [];

    // Look for cache miss rate spikes
    const cacheMetrics = signals.filter(
      s => s.type === 'metric' && typeof s.data === 'object' && s.data !== null && 'cache.miss_rate' in s.data
    );

    for (let i = 1; i < cacheMetrics.length; i++) {
      const prev = cacheMetrics[i - 1].data as any;
      const curr = cacheMetrics[i].data as any;

      if (curr['cache.miss_rate'] > prev['cache.miss_rate'] * 5) {
        anomalies.push({
          id: `anomaly-cache-miss-${Date.now()}`,
          type: 'cache_miss_spike',
          severity: 'high',
          description: `Cache miss rate spiked from ${prev['cache.miss_rate']} to ${curr['cache.miss_rate']}`,
          signals: [cacheMetrics[i - 1], cacheMetrics[i]],
          timestamp: cacheMetrics[i].timestamp,
        });
      }
    }

    return anomalies;
  }
}

class CacheHypothesizer implements HypothesisAgent {
  name = 'CacheHypothesizer';

  async analyze(context: Context): Promise<Hypothesis[]> {
    const hypotheses: Hypothesis[] = [];

    if (!context.incident) return hypotheses;

    // Check for cache-related nodes in causal chain
    const hasCacheIssue = context.incident.causalChain.some(
      node =>
        node.type.includes('cache') ||
        node.description.toLowerCase().includes('cache')
    );

    if (!hasCacheIssue) return hypotheses;

    // Generate hypotheses for cache issues
    if (context.incident.causalChain.some(n => n.type === 'cache_miss_spike')) {
      const evidence: Evidence[] = [
        {
          type: 'metric',
          query: 'cache.miss_rate',
          data: { spike: true, severity: 'high' },
          timestamp: Date.now(),
          relevance: 0.95,
        },
        {
          type: 'metric',
          query: 'cache.hit_rate',
          data: { drop: true },
          timestamp: Date.now(),
          relevance: 0.9,
        },
      ];

      // Hypothesis 1: Cache configuration error
      if (context.snapshot) {
        const hasCacheDep = context.snapshot.dependencies.some(d =>
          d.name.toLowerCase().includes('cache') ||
          d.name.toLowerCase().includes('redis') ||
          d.name.toLowerCase().includes('memcache')
        );

        if (hasCacheDep) {
          hypotheses.push({
            id: `hyp-cache-config-${Date.now()}`,
            agent: this.name,
            claim: 'Cache misconfiguration after recent dependency update',
            confidence: 0.88,
            evidence: [
              ...evidence,
              {
                type: 'snapshot',
                query: 'dependencies',
                data: { cacheLibraryChanged: true },
                timestamp: Date.now(),
                relevance: 0.85,
              },
            ],
            verified: false,
          });
        }
      }

      // Hypothesis 2: Cache warming failure
      hypotheses.push({
        id: `hyp-cache-warming-${Date.now()}`,
        agent: this.name,
        claim: 'Cache warming process failed after deployment',
        confidence: 0.82,
        evidence,
        verified: false,
      });

      // Hypothesis 3: Cache key pattern change
      hypotheses.push({
        id: `hyp-cache-keys-${Date.now()}`,
        agent: this.name,
        claim: 'Cache key pattern changed, causing cache invalidation',
        confidence: 0.75,
        evidence,
        verified: false,
      });
    }

    return hypotheses;
  }
}

export default definePlugin({
  name: 'cache-detector',
  version: '1.0.0',
  description: 'Detects cache-related anomalies and generates cache-specific hypotheses',
  author: 'obsurve team',
  detectors: [new CacheMissDetector()],
  hypothesizers: [new CacheHypothesizer()],
  hooks: {
    onAnomaly(anomaly) {
      if (anomaly.type.includes('cache')) {
        console.log(`🔍 Cache anomaly detected: ${anomaly.description}`);
      }
    },
    onHypothesis(hypothesis) {
      if (hypothesis.agent === 'CacheHypothesizer') {
        console.log(`💡 Cache hypothesis generated: ${hypothesis.claim}`);
      }
    },
  },
});
