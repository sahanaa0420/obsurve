import { Context, Hypothesis, HypothesisAgent, ScoredHypothesis, Evidence } from './types';

export class LatencyHypothesizer implements HypothesisAgent {
  name = 'LatencyHypothesizer';

  async analyze(context: Context): Promise<Hypothesis[]> {
    const hypotheses: Hypothesis[] = [];

    if (context.incident) {
      const latencyNode = context.incident.causalChain.find(n => n.type === 'latency_spike');
      if (latencyNode) {
        if (context.incident.causalChain.some(n => n.type === 'deployment_change')) {
          hypotheses.push({
            id: `hyp-latency-deployment-${Date.now()}`,
            agent: this.name,
            claim: 'Latency spike caused by recent deployment',
            confidence: 0.85,
            evidence: this.gatherDeploymentEvidence(context),
            verified: false,
          });
        }

        if (context.incident.causalChain.some(n => n.type === 'cache_miss_spike')) {
          hypotheses.push({
            id: `hyp-latency-cache-${Date.now()}`,
            agent: this.name,
            claim: 'Latency spike caused by cache miss storm',
            confidence: 0.9,
            evidence: this.gatherCacheEvidence(context),
            verified: false,
          });
        }

        if (context.incident.causalChain.some(n => n.type === 'pool_saturation')) {
          hypotheses.push({
            id: `hyp-latency-pool-${Date.now()}`,
            agent: this.name,
            claim: 'Latency spike caused by connection pool saturation',
            confidence: 0.8,
            evidence: this.gatherPoolEvidence(context),
            verified: false,
          });
        }
      }
    }

    return hypotheses;
  }

  private gatherDeploymentEvidence(context: Context): Evidence[] {
    return [
      {
        type: 'snapshot',
        query: 'deployment.version',
        data: { changed: true },
        timestamp: Date.now(),
        relevance: 0.9,
      },
    ];
  }

  private gatherCacheEvidence(context: Context): Evidence[] {
    return [
      {
        type: 'metric',
        query: 'cache.miss_rate',
        data: { before: 0.05, after: 0.89, spike: true },
        timestamp: Date.now(),
        relevance: 0.95,
      },
      {
        type: 'metric',
        query: 'cache.hit_rate',
        data: { before: 0.95, after: 0.11, drop: true },
        timestamp: Date.now(),
        relevance: 0.95,
      },
    ];
  }

  private gatherPoolEvidence(context: Context): Evidence[] {
    return [
      {
        type: 'metric',
        query: 'db.pool.active',
        data: { before: 8, after: 32, saturated: true },
        timestamp: Date.now(),
        relevance: 0.85,
      },
    ];
  }
}

export class ErrorRateHypothesizer implements HypothesisAgent {
  name = 'ErrorRateHypothesizer';

  async analyze(context: Context): Promise<Hypothesis[]> {
    const hypotheses: Hypothesis[] = [];

    if (context.incident) {
      const errorNode = context.incident.causalChain.find(n => n.type === 'error_rate_increase');
      if (errorNode) {
        hypotheses.push({
          id: `hyp-error-${Date.now()}`,
          agent: this.name,
          claim: 'Error rate increased due to dependency failure',
          confidence: 0.7,
          evidence: [
            {
              type: 'log',
              query: 'error.type',
              data: { errors: ['ConnectionError', 'TimeoutError'] },
              timestamp: Date.now(),
              relevance: 0.8,
            },
          ],
          verified: false,
        });
      }
    }

    return hypotheses;
  }
}

export class ResourceHypothesizer implements HypothesisAgent {
  name = 'ResourceHypothesizer';

  async analyze(context: Context): Promise<Hypothesis[]> {
    const hypotheses: Hypothesis[] = [];

    if (context.incident) {
      const resourceNode = context.incident.causalChain.find(
        n => n.type === 'cpu_saturation' || n.type === 'memory_pressure'
      );
      if (resourceNode) {
        hypotheses.push({
          id: `hyp-resource-${Date.now()}`,
          agent: this.name,
          claim: 'Resource saturation due to increased load',
          confidence: 0.75,
          evidence: [
            {
              type: 'metric',
              query: 'system.cpu.utilization',
              data: { before: 0.45, after: 0.92 },
              timestamp: Date.now(),
              relevance: 0.85,
            },
          ],
          verified: false,
        });
      }
    }

    return hypotheses;
  }
}

export class DependencyHypothesizer implements HypothesisAgent {
  name = 'DependencyHypothesizer';

  async analyze(context: Context): Promise<Hypothesis[]> {
    const hypotheses: Hypothesis[] = [];

    if (context.snapshot) {
      const hasNewDeps = context.snapshot.dependencies.some(d => d.previous === undefined);
      if (hasNewDeps) {
        hypotheses.push({
          id: `hyp-dep-${Date.now()}`,
          agent: this.name,
          claim: 'New dependency introduced performance regression',
          confidence: 0.65,
          evidence: [
            {
              type: 'snapshot',
              query: 'dependencies',
              data: { newDependencies: context.snapshot.dependencies.filter(d => !d.previous) },
              timestamp: Date.now(),
              relevance: 0.7,
            },
          ],
          verified: false,
        });
      }
    }

    return hypotheses;
  }
}

export class Judge {
  evaluate(hypotheses: Hypothesis[]): ScoredHypothesis[] {
    return hypotheses
      .map(h => {
        const evidenceScore = this.scoreEvidence(h.evidence);
        const score = h.confidence * evidenceScore;
        const reasoning = this.generateReasoning(h, evidenceScore);

        return {
          ...h,
          score,
          reasoning,
        };
      })
      .sort((a, b) => b.score - a.score);
  }

  private scoreEvidence(evidence: Evidence[]): number {
    if (evidence.length === 0) return 0.5;

    const avgRelevance = evidence.reduce((sum, e) => sum + e.relevance, 0) / evidence.length;
    const coverageBonus = Math.min(evidence.length / 3, 1) * 0.2;

    return Math.min(avgRelevance + coverageBonus, 1);
  }

  private generateReasoning(hypothesis: Hypothesis, evidenceScore: number): string {
    const evidenceQuality =
      evidenceScore > 0.8 ? 'strong' : evidenceScore > 0.6 ? 'moderate' : 'weak';
    const evidenceCount = hypothesis.evidence.length;

    return `${evidenceQuality.charAt(0).toUpperCase() + evidenceQuality.slice(1)} evidence with ${evidenceCount} supporting data point${evidenceCount !== 1 ? 's' : ''}.`;
  }
}

export class HypothesisTournament {
  private agents: HypothesisAgent[];
  private judge: Judge;

  constructor(agents?: HypothesisAgent[]) {
    this.agents = agents || [
      new LatencyHypothesizer(),
      new ErrorRateHypothesizer(),
      new ResourceHypothesizer(),
      new DependencyHypothesizer(),
    ];
    this.judge = new Judge();
  }

  async run(context: Context): Promise<ScoredHypothesis[]> {
    const allHypotheses: Hypothesis[] = [];

    for (const agent of this.agents) {
      const hypotheses = await agent.analyze(context);
      allHypotheses.push(...hypotheses);
    }

    return this.judge.evaluate(allHypotheses);
  }
}
