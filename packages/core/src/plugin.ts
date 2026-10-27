import {
  Signal,
  HypothesisAgent,
  Context,
  Hypothesis,
  AgentTrace,
  Loop,
} from './types';

export interface Detector {
  name: string;
  detect(signals: Signal[]): Anomaly[];
}

export interface Anomaly {
  id: string;
  type: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  signals: Signal[];
  timestamp: number;
}

export interface ExperimentRunner {
  name: string;
  run(hypothesis: Hypothesis, context: Context): Promise<ExperimentResult>;
}

export interface ExperimentResult {
  hypothesisId: string;
  outcome: 'confirmed' | 'rejected' | 'inconclusive';
  confidence: number;
  data: unknown;
}

export interface PluginAction {
  type: string;
  execute(context: Context): Promise<ActionResult>;
  verify?(): Promise<boolean>;
}

export interface ActionResult {
  success: boolean;
  message: string;
  data?: unknown;
}

export interface PluginConfig {
  name: string;
  version: string;
  description?: string;
  author?: string;
  detectors?: Detector[];
  hypothesizers?: HypothesisAgent[];
  experiments?: ExperimentRunner[];
  actions?: PluginAction[];
  hooks?: PluginHooks;
}

export interface PluginHooks {
  onSignal?(signal: Signal): Promise<void> | void;
  onAnomaly?(anomaly: Anomaly): Promise<void> | void;
  onHypothesis?(hypothesis: Hypothesis): Promise<void> | void;
  onAction?(action: PluginAction, result: ActionResult): Promise<void> | void;
  onAgentTrace?(trace: AgentTrace): Promise<void> | void;
  onLoop?(loop: Loop): Promise<void> | void;
}

export class Plugin {
  constructor(public config: PluginConfig) {}

  getName(): string {
    return this.config.name;
  }

  getVersion(): string {
    return this.config.version;
  }

  getDetectors(): Detector[] {
    return this.config.detectors || [];
  }

  getHypothesizers(): HypothesisAgent[] {
    return this.config.hypothesizers || [];
  }

  getExperiments(): ExperimentRunner[] {
    return this.config.experiments || [];
  }

  getActions(): PluginAction[] {
    return this.config.actions || [];
  }

  getHooks(): PluginHooks {
    return this.config.hooks || {};
  }
}

export function definePlugin(config: PluginConfig): Plugin {
  // Validate plugin configuration
  if (!config.name || !config.version) {
    throw new Error('Plugin must have a name and version');
  }

  // Validate semver
  const semverRegex = /^\d+\.\d+\.\d+$/;
  if (!semverRegex.test(config.version)) {
    throw new Error('Plugin version must follow semver (e.g., 1.0.0)');
  }

  return new Plugin(config);
}

export class PluginRegistry {
  private plugins = new Map<string, Plugin>();

  register(plugin: Plugin): void {
    const key = `${plugin.getName()}@${plugin.getVersion()}`;
    if (this.plugins.has(key)) {
      throw new Error(`Plugin ${key} is already registered`);
    }
    this.plugins.set(key, plugin);
  }

  unregister(name: string, version: string): void {
    const key = `${name}@${version}`;
    this.plugins.delete(key);
  }

  get(name: string, version?: string): Plugin | undefined {
    if (version) {
      return this.plugins.get(`${name}@${version}`);
    }

    // Find latest version
    const matching = Array.from(this.plugins.values()).filter(
      p => p.getName() === name
    );

    if (matching.length === 0) return undefined;

    // Sort by version descending
    matching.sort((a, b) => {
      const vA = a.getVersion().split('.').map(Number);
      const vB = b.getVersion().split('.').map(Number);
      for (let i = 0; i < 3; i++) {
        if (vA[i] > vB[i]) return -1;
        if (vA[i] < vB[i]) return 1;
      }
      return 0;
    });

    return matching[0];
  }

  list(): Plugin[] {
    return Array.from(this.plugins.values());
  }

  getAllDetectors(): Detector[] {
    return this.list().flatMap(p => p.getDetectors());
  }

  getAllHypothesizers(): HypothesisAgent[] {
    return this.list().flatMap(p => p.getHypothesizers());
  }

  getAllExperiments(): ExperimentRunner[] {
    return this.list().flatMap(p => p.getExperiments());
  }

  getAllActions(): PluginAction[] {
    return this.list().flatMap(p => p.getActions());
  }
}
