import { ProductionSnapshot, Dependency, FeatureFlag } from './types';

export interface SnapshotDiff {
  deployment: {
    versionChanged: boolean;
    old: string;
    new: string;
  };
  dependencies: {
    added: Dependency[];
    removed: Dependency[];
    updated: Dependency[];
  };
  featureFlags: {
    added: FeatureFlag[];
    removed: FeatureFlag[];
    changed: FeatureFlag[];
  };
  metrics: {
    latency: {
      p50: { old: number; new: number; change: number };
      p95: { old: number; new: number; change: number };
      p99: { old: number; new: number; change: number };
    };
    errorRate: { old: number; new: number; change: number };
    throughput: { old: number; new: number; change: number };
  };
  resources: {
    cpu: { old: number; new: number; change: number };
    memory: { old: number; new: number; change: number };
  };
}

export class DiffEngine {
  diff(snapshotA: ProductionSnapshot, snapshotB: ProductionSnapshot): SnapshotDiff {
    return {
      deployment: {
        versionChanged: snapshotA.deployment.version !== snapshotB.deployment.version,
        old: snapshotA.deployment.version,
        new: snapshotB.deployment.version,
      },
      dependencies: this.diffDependencies(snapshotA.dependencies, snapshotB.dependencies),
      featureFlags: this.diffFeatureFlags(snapshotA.featureFlags, snapshotB.featureFlags),
      metrics: {
        latency: {
          p50: this.diffValue(snapshotA.metrics.latency.p50, snapshotB.metrics.latency.p50),
          p95: this.diffValue(snapshotA.metrics.latency.p95, snapshotB.metrics.latency.p95),
          p99: this.diffValue(snapshotA.metrics.latency.p99, snapshotB.metrics.latency.p99),
        },
        errorRate: this.diffValue(snapshotA.metrics.errorRate, snapshotB.metrics.errorRate),
        throughput: this.diffValue(snapshotA.metrics.throughput, snapshotB.metrics.throughput),
      },
      resources: {
        cpu: this.diffValue(snapshotA.resources.cpu, snapshotB.resources.cpu),
        memory: this.diffValue(snapshotA.resources.memory, snapshotB.resources.memory),
      },
    };
  }

  private diffDependencies(
    oldDeps: Dependency[],
    newDeps: Dependency[]
  ): { added: Dependency[]; removed: Dependency[]; updated: Dependency[] } {
    const oldMap = new Map(oldDeps.map(d => [d.name, d]));
    const newMap = new Map(newDeps.map(d => [d.name, d]));

    const added: Dependency[] = [];
    const removed: Dependency[] = [];
    const updated: Dependency[] = [];

    for (const dep of newDeps) {
      const oldDep = oldMap.get(dep.name);
      if (!oldDep) {
        added.push(dep);
      } else if (oldDep.version !== dep.version) {
        updated.push({ ...dep, previous: oldDep.version });
      }
    }

    for (const dep of oldDeps) {
      if (!newMap.has(dep.name)) {
        removed.push(dep);
      }
    }

    return { added, removed, updated };
  }

  private diffFeatureFlags(
    oldFlags: FeatureFlag[],
    newFlags: FeatureFlag[]
  ): { added: FeatureFlag[]; removed: FeatureFlag[]; changed: FeatureFlag[] } {
    const oldMap = new Map(oldFlags.map(f => [f.name, f]));
    const newMap = new Map(newFlags.map(f => [f.name, f]));

    const added: FeatureFlag[] = [];
    const removed: FeatureFlag[] = [];
    const changed: FeatureFlag[] = [];

    for (const flag of newFlags) {
      const oldFlag = oldMap.get(flag.name);
      if (!oldFlag) {
        added.push(flag);
      } else if (oldFlag.enabled !== flag.enabled || oldFlag.rollout !== flag.rollout) {
        changed.push(flag);
      }
    }

    for (const flag of oldFlags) {
      if (!newMap.has(flag.name)) {
        removed.push(flag);
      }
    }

    return { added, removed, changed };
  }

  private diffValue(oldVal: number, newVal: number): { old: number; new: number; change: number } {
    return {
      old: oldVal,
      new: newVal,
      change: newVal - oldVal,
    };
  }
}
