import {
  CardinalityReport,
  MetricCardinality,
  AttributeCardinality,
  CardinalityWarning,
  CardinalityProjection,
  Policy,
} from './types';

export interface MetricData {
  name: string;
  attributes: Record<string, string>;
  value: number;
  timestamp: number;
}

export class CardinalityFirewall {
  private attributeValues = new Map<string, Map<string, Set<string>>>();
  private policies: Policy[] = [];

  analyze(metrics: MetricData[]): CardinalityReport {
    this.updateCardinality(metrics);

    const metricCards: MetricCardinality[] = [];
    const warnings: CardinalityWarning[] = [];
    const projections: CardinalityProjection[] = [];

    for (const [metricName, attrs] of this.attributeValues) {
      const attributes: AttributeCardinality[] = [];

      for (const [attrName, values] of attrs) {
        const uniqueValues = values.size;
        const type = this.classifyCardinality(uniqueValues);
        const examples = Array.from(values).slice(0, 5);

        attributes.push({
          name: attrName,
          uniqueValues,
          type,
          examples,
        });

        if (type === 'high' || type === 'unbounded') {
          warnings.push({
            severity: type === 'unbounded' ? 'critical' : 'warning',
            metric: metricName,
            attribute: attrName,
            issue: `High cardinality detected: ${uniqueValues} unique values`,
            recommendation:
              type === 'unbounded'
                ? `Remove "${attrName}" from metrics or use bucketing`
                : `Consider sampling or bucketing for "${attrName}"`,
          });
        }

        if (this.isPII(attrName, examples)) {
          warnings.push({
            severity: 'critical',
            metric: metricName,
            attribute: attrName,
            issue: 'Potential PII detected in attribute values',
            recommendation: `Redact or remove PII from "${attrName}"`,
          });
        }
      }

      const currentSeries = this.estimateSeries(attributes);
      metricCards.push({
        name: metricName,
        currentSeries,
        attributes,
      });

      const projectedSeries = this.projectSeries(attributes);
      if (projectedSeries > currentSeries * 2) {
        projections.push({
          metric: metricName,
          currentSeries,
          projectedSeries,
          costImpact: (projectedSeries - currentSeries) * 0.0001,
        });
      }
    }

    return {
      timestamp: Date.now(),
      metrics: metricCards,
      warnings,
      projections,
    };
  }

  applyPolicies(metric: MetricData): MetricData | null {
    for (const policy of this.policies) {
      if (this.matchesCondition(metric, policy.condition)) {
        return this.applyAction(metric, policy.action);
      }
    }
    return metric;
  }

  addPolicy(policy: Policy): void {
    this.policies.push(policy);
  }

  setPolicies(policies: Policy[]): void {
    this.policies = [...policies];
  }

  /** Record attribute values for cardinality tracking without producing a report. */
  observe(metrics: MetricData[]): void {
    this.updateCardinality(metrics);
  }

  private updateCardinality(metrics: MetricData[]): void {
    for (const metric of metrics) {
      if (!this.attributeValues.has(metric.name)) {
        this.attributeValues.set(metric.name, new Map());
      }

      const metricAttrs = this.attributeValues.get(metric.name)!;

      for (const [key, value] of Object.entries(metric.attributes)) {
        if (!metricAttrs.has(key)) {
          metricAttrs.set(key, new Set());
        }
        metricAttrs.get(key)!.add(value);
      }
    }
  }

  private classifyCardinality(count: number): 'low' | 'medium' | 'high' | 'unbounded' {
    if (count < 10) return 'low';
    if (count < 100) return 'medium';
    if (count < 10000) return 'high';
    return 'unbounded';
  }

  private isPII(attrName: string, examples: string[]): boolean {
    const piiPatterns = [
      /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/,
      /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/,
      /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/,
    ];

    const lowerName = attrName.toLowerCase();
    if (
      lowerName.includes('email') ||
      lowerName.includes('ip') ||
      lowerName.includes('user') ||
      lowerName.includes('session')
    ) {
      return true;
    }

    for (const example of examples) {
      for (const pattern of piiPatterns) {
        if (pattern.test(example)) {
          return true;
        }
      }
    }

    return false;
  }

  private estimateSeries(attributes: AttributeCardinality[]): number {
    return attributes.reduce((product, attr) => product * Math.max(attr.uniqueValues, 1), 1);
  }

  private projectSeries(attributes: AttributeCardinality[]): number {
    return attributes.reduce((product, attr) => {
      const projected =
        attr.type === 'unbounded'
          ? attr.uniqueValues * 10
          : attr.type === 'high'
            ? attr.uniqueValues * 2
            : attr.uniqueValues;
      return product * Math.max(projected, 1);
    }, 1);
  }

  private matchesCondition(metric: MetricData, condition: any): boolean {
    if (condition.type === 'cardinality') {
      const attrs = this.attributeValues.get(metric.name);
      if (!attrs) return false;

      for (const values of attrs.values()) {
        if (values.size > (condition.threshold || 1000)) {
          return true;
        }
      }
    }

    if (condition.type === 'pii') {
      for (const [key, value] of Object.entries(metric.attributes)) {
        if (this.isPII(key, [value])) {
          return true;
        }
      }
    }

    return false;
  }

  private applyAction(metric: MetricData, action: any): MetricData | null {
    if (action.type === 'drop') {
      return null;
    }

    if (action.type === 'sample') {
      if (Math.random() > (action.rate || 0.1)) {
        return null;
      }
    }

    if (action.type === 'redact') {
      const redacted = { ...metric, attributes: { ...metric.attributes } };
      for (const [key, value] of Object.entries(redacted.attributes)) {
        if (this.isPII(key, [value])) {
          redacted.attributes[key] = '[REDACTED]';
        }
      }
      return redacted;
    }

    return metric;
  }
}
