import { CardinalityFirewall } from '../firewall';
import { Policy } from '../types';

interface MetricData {
  name: string;
  attributes: Record<string, string>;
  value: number;
  timestamp: number;
}

describe('CardinalityFirewall', () => {
  let firewall: CardinalityFirewall;

  beforeEach(() => {
    firewall = new CardinalityFirewall();
  });

  describe('Cardinality Analysis', () => {
    it('should detect low cardinality attributes', () => {
      const metrics: MetricData[] = [
        { name: 'http.request.duration', attributes: { method: 'GET', status: '200' }, value: 100, timestamp: Date.now() },
        { name: 'http.request.duration', attributes: { method: 'POST', status: '201' }, value: 150, timestamp: Date.now() },
        { name: 'http.request.duration', attributes: { method: 'GET', status: '200' }, value: 120, timestamp: Date.now() },
      ];

      const report = firewall.analyze(metrics);

      expect(report.metrics).toHaveLength(1);
      const metric = report.metrics[0];
      expect(metric.name).toBe('http.request.duration');
      expect(metric.attributes.find(a => a.name === 'method')?.type).toBe('low');
      expect(metric.attributes.find(a => a.name === 'status')?.type).toBe('low');
    });

    it('should detect high cardinality attributes', () => {
      const metrics: MetricData[] = [];
      for (let i = 0; i < 500; i++) {
        metrics.push({
          name: 'http.request.duration',
          attributes: { session_id: `session-${i}` },
          value: 100,
          timestamp: Date.now(),
        });
      }

      const report = firewall.analyze(metrics);

      const sessionAttr = report.metrics[0].attributes.find(a => a.name === 'session_id');
      expect(sessionAttr?.type).toBe('high');
      expect(sessionAttr?.uniqueValues).toBe(500);
    });

    it('should detect unbounded cardinality attributes', () => {
      const metrics: MetricData[] = [];
      for (let i = 0; i < 15000; i++) {
        metrics.push({
          name: 'cache.operations',
          attributes: { cache_key: `key-${i}` },
          value: 1,
          timestamp: Date.now(),
        });
      }

      const report = firewall.analyze(metrics);

      const keyAttr = report.metrics[0].attributes.find(a => a.name === 'cache_key');
      expect(keyAttr?.type).toBe('unbounded');
      expect(keyAttr?.uniqueValues).toBe(15000);
    });

    it('should generate warnings for high cardinality', () => {
      const metrics: MetricData[] = [];
      for (let i = 0; i < 500; i++) {
        metrics.push({
          name: 'http.request.duration',
          attributes: { user_id: `user-${i}` },
          value: 100,
          timestamp: Date.now(),
        });
      }

      const report = firewall.analyze(metrics);

      expect(report.warnings.length).toBeGreaterThan(0);
      const warning = report.warnings.find(w => w.attribute === 'user_id');
      expect(warning).toBeDefined();
      expect(warning?.severity).toBe('warning');
      expect(warning?.issue).toContain('High cardinality');
    });

    it('should generate critical warnings for unbounded cardinality', () => {
      const metrics: MetricData[] = [];
      for (let i = 0; i < 15000; i++) {
        metrics.push({
          name: 'http.request.duration',
          attributes: { request_id: `req-${i}` },
          value: 100,
          timestamp: Date.now(),
        });
      }

      const report = firewall.analyze(metrics);

      const warning = report.warnings.find(w => w.attribute === 'request_id');
      expect(warning).toBeDefined();
      expect(warning?.severity).toBe('critical');
      expect(warning?.recommendation).toContain('Remove');
    });

    it('should calculate series estimates correctly', () => {
      const metrics: MetricData[] = [
        { name: 'http.request.duration', attributes: { method: 'GET', status: '200', region: 'us-east' }, value: 100, timestamp: Date.now() },
        { name: 'http.request.duration', attributes: { method: 'POST', status: '201', region: 'us-west' }, value: 150, timestamp: Date.now() },
        { name: 'http.request.duration', attributes: { method: 'PUT', status: '200', region: 'eu-west' }, value: 120, timestamp: Date.now() },
      ];

      const report = firewall.analyze(metrics);

      expect(report.metrics[0].currentSeries).toBeGreaterThan(1);
    });

    it('should generate projections for growing cardinality', () => {
      const metrics: MetricData[] = [];
      for (let i = 0; i < 15000; i++) {
        metrics.push({
          name: 'database.queries',
          attributes: { query_id: `query-${i}` },
          value: 1,
          timestamp: Date.now(),
        });
      }

      const report = firewall.analyze(metrics);

      expect(report.projections.length).toBeGreaterThan(0);
      const projection = report.projections[0];
      expect(projection.projectedSeries).toBeGreaterThan(projection.currentSeries);
      expect(projection.costImpact).toBeGreaterThan(0);
    });

    it('should provide examples of attribute values', () => {
      const metrics: MetricData[] = [
        { name: 'http.request.duration', attributes: { endpoint: '/api/users' }, value: 100, timestamp: Date.now() },
        { name: 'http.request.duration', attributes: { endpoint: '/api/posts' }, value: 150, timestamp: Date.now() },
        { name: 'http.request.duration', attributes: { endpoint: '/api/comments' }, value: 120, timestamp: Date.now() },
      ];

      const report = firewall.analyze(metrics);

      const endpointAttr = report.metrics[0].attributes.find(a => a.name === 'endpoint');
      expect(endpointAttr?.examples).toHaveLength(3);
      expect(endpointAttr?.examples).toContain('/api/users');
    });
  });

  describe('PII Detection', () => {
    it('should detect email addresses in attributes', () => {
      const metrics: MetricData[] = [
        { name: 'user.activity', attributes: { user_email: 'test@example.com' }, value: 1, timestamp: Date.now() },
        { name: 'user.activity', attributes: { user_email: 'another@domain.org' }, value: 1, timestamp: Date.now() },
      ];

      const report = firewall.analyze(metrics);

      const piiWarning = report.warnings.find(w => w.issue.includes('PII'));
      expect(piiWarning).toBeDefined();
      expect(piiWarning?.severity).toBe('critical');
      expect(piiWarning?.attribute).toBe('user_email');
    });

    it('should detect IP addresses in attribute values', () => {
      const metrics: MetricData[] = [
        { name: 'network.traffic', attributes: { client_ip: '192.168.1.1' }, value: 1, timestamp: Date.now() },
        { name: 'network.traffic', attributes: { client_ip: '10.0.0.5' }, value: 1, timestamp: Date.now() },
      ];

      const report = firewall.analyze(metrics);

      const piiWarning = report.warnings.find(w => w.attribute === 'client_ip');
      expect(piiWarning).toBeDefined();
      expect(piiWarning?.issue).toContain('PII');
    });

    it('should detect UUIDs as potential PII', () => {
      const metrics: MetricData[] = [
        { name: 'session.events', attributes: { session_id: '550e8400-e29b-41d4-a716-446655440000' }, value: 1, timestamp: Date.now() },
      ];

      const report = firewall.analyze(metrics);

      const piiWarning = report.warnings.find(w => w.attribute === 'session_id');
      expect(piiWarning).toBeDefined();
    });

    it('should detect PII by attribute name patterns', () => {
      const metrics: MetricData[] = [
        { name: 'user.activity', attributes: { user_name: 'john_doe' }, value: 1, timestamp: Date.now() },
      ];

      const report = firewall.analyze(metrics);

      const piiWarning = report.warnings.find(w => w.attribute === 'user_name');
      expect(piiWarning).toBeDefined();
    });

    it('should not flag non-PII attributes', () => {
      const metrics: MetricData[] = [
        { name: 'http.request.duration', attributes: { method: 'GET', status: '200' }, value: 100, timestamp: Date.now() },
      ];

      const report = firewall.analyze(metrics);

      const piiWarnings = report.warnings.filter(w => w.issue.includes('PII'));
      expect(piiWarnings).toHaveLength(0);
    });
  });

  describe('Policy Engine', () => {
    it('should apply drop policy to high cardinality metrics', () => {
      const policy: Policy = {
        id: 'policy-1',
        name: 'Drop high cardinality',
        condition: { type: 'cardinality', threshold: 100 },
        action: { type: 'drop' },
      };

      firewall.addPolicy(policy);

      const metrics: MetricData[] = [];
      for (let i = 0; i < 200; i++) {
        metrics.push({
          name: 'test.metric',
          attributes: { id: `id-${i}` },
          value: 1,
          timestamp: Date.now(),
        });
      }

      firewall.analyze(metrics);

      const testMetric: MetricData = {
        name: 'test.metric',
        attributes: { id: 'id-999' },
        value: 1,
        timestamp: Date.now(),
      };

      const result = firewall.applyPolicies(testMetric);
      expect(result).toBeNull();
    });

    it('should apply sample policy', () => {
      const policy: Policy = {
        id: 'policy-2',
        name: 'Sample high cardinality',
        condition: { type: 'cardinality', threshold: 100 },
        action: { type: 'sample', rate: 0.1 },
      };

      firewall.addPolicy(policy);

      const metrics: MetricData[] = [];
      for (let i = 0; i < 200; i++) {
        metrics.push({
          name: 'test.metric',
          attributes: { id: `id-${i}` },
          value: 1,
          timestamp: Date.now(),
        });
      }

      firewall.analyze(metrics);

      let droppedCount = 0;
      let keptCount = 0;

      for (let i = 0; i < 100; i++) {
        const testMetric: MetricData = {
          name: 'test.metric',
          attributes: { id: `test-${i}` },
          value: 1,
          timestamp: Date.now(),
        };

        const result = firewall.applyPolicies(testMetric);
        if (result === null) {
          droppedCount++;
        } else {
          keptCount++;
        }
      }

      expect(droppedCount).toBeGreaterThan(50);
      expect(keptCount).toBeLessThan(50);
    });

    it('should apply redact policy to PII', () => {
      const policy: Policy = {
        id: 'policy-3',
        name: 'Redact PII',
        condition: { type: 'pii' },
        action: { type: 'redact' },
      };

      firewall.addPolicy(policy);

      const metric: MetricData = {
        name: 'user.activity',
        attributes: { user_email: 'test@example.com', method: 'GET' },
        value: 1,
        timestamp: Date.now(),
      };

      const result = firewall.applyPolicies(metric);

      expect(result).not.toBeNull();
      expect(result?.attributes.user_email).toBe('[REDACTED]');
      expect(result?.attributes.method).toBe('GET');
    });

    it('should pass through metrics that do not match policies', () => {
      const policy: Policy = {
        id: 'policy-4',
        name: 'Drop high cardinality',
        condition: { type: 'cardinality', threshold: 1000 },
        action: { type: 'drop' },
      };

      firewall.addPolicy(policy);

      const metric: MetricData = {
        name: 'simple.counter',
        attributes: { status: '200' },
        value: 1,
        timestamp: Date.now(),
      };

      const result = firewall.applyPolicies(metric);
      expect(result).toEqual(metric);
    });

    it('should apply first matching policy only', () => {
      const policy1: Policy = {
        id: 'policy-1',
        name: 'Sample PII',
        condition: { type: 'pii' },
        action: { type: 'sample', rate: 0.5 },
      };

      const policy2: Policy = {
        id: 'policy-2',
        name: 'Redact PII',
        condition: { type: 'pii' },
        action: { type: 'redact' },
      };

      firewall.addPolicy(policy1);
      firewall.addPolicy(policy2);

      const metric: MetricData = {
        name: 'user.activity',
        attributes: { user_email: 'test@example.com' },
        value: 1,
        timestamp: Date.now(),
      };

      const result = firewall.applyPolicies(metric);
      expect(result === null || result.attributes.user_email === 'test@example.com').toBe(true);
    });
  });

  describe('Integration Tests', () => {
    it('should handle mixed metric scenarios', () => {
      const metrics: MetricData[] = [
        { name: 'http.request.duration', attributes: { method: 'GET', status: '200' }, value: 100, timestamp: Date.now() },
        { name: 'http.request.duration', attributes: { method: 'POST', status: '201' }, value: 150, timestamp: Date.now() },
      ];

      for (let i = 0; i < 500; i++) {
        metrics.push({
          name: 'cache.operations',
          attributes: { cache_key: `key-${i}`, user_email: `user${i}@example.com` },
          value: 1,
          timestamp: Date.now(),
        });
      }

      const report = firewall.analyze(metrics);

      expect(report.metrics.length).toBeGreaterThanOrEqual(2);
      expect(report.warnings.length).toBeGreaterThan(0);

      const highCardWarnings = report.warnings.filter(w => w.issue.includes('cardinality'));
      const piiWarnings = report.warnings.filter(w => w.issue.includes('PII'));

      expect(highCardWarnings.length).toBeGreaterThan(0);
      expect(piiWarnings.length).toBeGreaterThan(0);
    });

    it('should handle empty metrics gracefully', () => {
      const report = firewall.analyze([]);

      expect(report.metrics).toHaveLength(0);
      expect(report.warnings).toHaveLength(0);
      expect(report.projections).toHaveLength(0);
    });

    it('should handle metrics with no attributes', () => {
      const metrics: MetricData[] = [
        { name: 'simple.counter', attributes: {}, value: 1, timestamp: Date.now() },
      ];

      const report = firewall.analyze(metrics);

      expect(report.metrics).toHaveLength(1);
      expect(report.metrics[0].attributes).toHaveLength(0);
    });

    it('should track attribute values across multiple analyze calls', () => {
      const metrics1: MetricData[] = [
        { name: 'http.request.duration', attributes: { endpoint: '/api/users' }, value: 100, timestamp: Date.now() },
      ];

      const metrics2: MetricData[] = [
        { name: 'http.request.duration', attributes: { endpoint: '/api/posts' }, value: 150, timestamp: Date.now() },
      ];

      firewall.analyze(metrics1);
      const report = firewall.analyze(metrics2);

      const endpointAttr = report.metrics[0].attributes.find(a => a.name === 'endpoint');
      expect(endpointAttr?.uniqueValues).toBe(2);
    });
  });
});
