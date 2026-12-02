import { LoopDetector } from '../loop-detector';
import { AgentTrace, AgentSpan } from '../types';

describe('LoopDetector', () => {
  const detector = new LoopDetector();

  it('should detect tool call loops', () => {
    const spans: AgentSpan[] = [];
    for (let i = 0; i < 5; i++) {
      spans.push({
        spanId: `span-${i}`,
        name: 'Call API',
        type: 'execute_tool',
        startTime: Date.now() + i * 1000,
        endTime: Date.now() + i * 1000 + 500,
        attributes: {
          tool_name: 'api_client',
          arguments: { endpoint: '/data' },
        },
        tokens: 100,
      });
    }

    const trace: AgentTrace = {
      traceId: 'trace-1',
      agentId: 'agent-1',
      goal: 'Fetch data',
      plan: [],
      model: 'gpt-4',
      spans,
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
      loops: [],
    };

    const loops = detector.detect(trace);
    expect(loops.length).toBeGreaterThan(0);
    expect(loops[0].type).toBe('tool_call');
    expect(loops[0].iterations).toBe(5);
  });

  it('should detect retrieval loops', () => {
    const spans: AgentSpan[] = [];
    for (let i = 0; i < 4; i++) {
      spans.push({
        spanId: `span-${i}`,
        name: 'Retrieve docs',
        type: 'retrieval',
        startTime: Date.now() + i * 1000,
        endTime: Date.now() + i * 1000 + 500,
        attributes: {
          query: 'How to configure cache?',
        },
        tokens: 200,
      });
    }

    const trace: AgentTrace = {
      traceId: 'trace-2',
      agentId: 'agent-2',
      goal: 'Research',
      plan: [],
      model: 'gpt-4',
      spans,
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
      loops: [],
    };

    const loops = detector.detect(trace);
    expect(loops.length).toBeGreaterThan(0);
    expect(loops[0].type).toBe('retrieval');
  });

  it('should calculate metrics correctly', () => {
    const spans: AgentSpan[] = [
      {
        spanId: '1',
        name: 'Plan',
        type: 'plan',
        startTime: 1000,
        endTime: 2000,
        attributes: {},
        tokens: 500,
      },
      {
        spanId: '2',
        name: 'Execute',
        type: 'execute_tool',
        startTime: 2000,
        endTime: 3000,
        attributes: { tool_name: 'test' },
        tokens: 300,
      },
    ];

    const trace: AgentTrace = {
      traceId: 'trace-3',
      agentId: 'agent-3',
      goal: 'Test',
      plan: [],
      model: 'gpt-4',
      spans,
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
      loops: [],
    };

    detector.calculateMetrics(trace);
    expect(trace.metrics.totalTokens).toBe(800);
    expect(trace.metrics.duration).toBe(2000);
  });
  
  it('should not double-count wasted tokens (fix for validation issue #7)', () => {
    // Create a trace with loops where the same span might be counted in multiple loop types
    const spans: AgentSpan[] = [];
    
    // Add retrieval loop spans
    for (let i = 0; i < 5; i++) {
      spans.push({
        spanId: `retrieval-${i}`,
        name: 'Retrieve docs',
        type: 'retrieval',
        startTime: 1000 + i * 1000,
        endTime: 1500 + i * 1000,
        attributes: { query: 'same query' },
        tokens: 1000,
      });
    }
    
    const trace: AgentTrace = {
      traceId: 'trace-doublecount',
      agentId: 'agent-test',
      goal: 'Test double counting',
      plan: [],
      model: 'gpt-4',
      spans,
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
      loops: [],
    };
    
    detector.calculateMetrics(trace);
    
    // Total tokens should be 5 * 1000 = 5000
    expect(trace.metrics.totalTokens).toBe(5000);
    
    // Wasted tokens should never exceed total tokens
    expect(trace.metrics.wastedTokens).toBeLessThanOrEqual(trace.metrics.totalTokens);
    
    // With 5 identical retrievals, 4 are wasted (all except the first)
    // But we need to make sure they're not counted multiple times
    expect(trace.metrics.wastedTokens).toBe(4000); // 4 wasted spans * 1000 tokens each
  });

  it('does not report a retry loop for spans already in a retrieval loop', () => {
    const spans: AgentSpan[] = [];
    for (let i = 0; i < 4; i++) {
      spans.push({
        spanId: `r-${i}`,
        name: 'retrieval',
        type: 'retrieval',
        startTime: 1000 + i * 1000,
        endTime: 1500 + i * 1000,
        attributes: { query: 'same' },
        tokens: 100,
      });
    }
    const trace: AgentTrace = {
      traceId: 't', agentId: 'a', goal: 'g', plan: [], model: 'gpt-4', spans, loops: [],
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
    };
    expect(detector.detect(trace).map(l => l.type)).toEqual(['retrieval']);
  });

  it('still reports a retry loop for repeated spans that are not a tool/retrieval loop', () => {
    const spans: AgentSpan[] = [];
    for (let i = 0; i < 3; i++) {
      spans.push({
        spanId: `a-${i}`, name: 'invoke_agent flaky', type: 'invoke_agent',
        startTime: 1000 + i * 1000, endTime: 1500 + i * 1000, attributes: {}, tokens: 10,
      });
    }
    const trace: AgentTrace = {
      traceId: 't', agentId: 'a', goal: 'g', plan: [], model: 'gpt-4', spans, loops: [],
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
    };
    expect(detector.detect(trace).map(l => l.type)).toEqual(['retry']);
  });

  describe('cost and context explosion', () => {
    const llm = (i: number, inputTokens: number, outputTokens = 0, startTime = 1000 + i * 1000): AgentSpan => ({
      spanId: `l-${i}`, name: `chat ${i}`, type: 'invoke_agent', startTime, endTime: startTime + 500, attributes: {},
      tokens: inputTokens + outputTokens, inputTokens, outputTokens,
    });
    const mk = (spans: AgentSpan[], model = 'm'): AgentTrace => ({
      traceId: 't', agentId: 'a', goal: 'g', plan: [], model, spans, loops: [],
      metrics: { totalTokens: 0, totalCost: 0, wastedTokens: 0, wastedCost: 0, duration: 0 },
    });
    const table = { m: { inputPerM: 1, outputPerM: 2 } };

    it('prices known models per input/output token', () => {
      const t = mk([llm(0, 1000, 500)]);
      detector.calculateMetrics(t, table);
      expect(t.metrics.totalCost).toBeCloseTo(0.002, 9);
    });

    it('reports unknown cost (null) for unknown models but still counts tokens', () => {
      const t = mk([llm(0, 1000, 500)], 'mystery');
      detector.calculateMetrics(t, table);
      expect(t.metrics.totalTokens).toBe(1500);
      expect(t.metrics.totalCost).toBeNull();
      expect(t.metrics.wastedCost).toBeNull();
    });

    it('flags a growing prompt and wastes the growth over the first prompt', () => {
      const t = mk([5000, 9000, 14000, 22000].map((n, i) => llm(i, n)));
      const loops = detector.detect(t);
      expect(loops).toHaveLength(1);
      expect(loops[0]).toMatchObject({ type: 'context_explosion', wastedTokens: 30000 });
    });

    it('does not flag flat or healthy-total traces', () => {
      expect(detector.detect(mk(Array.from({ length: 30 }, (_, i) => llm(i, 6000))))).toEqual([]);
      expect(detector.detect(mk([8000, 8000, 8000, 8000].map((n, i) => llm(i, n))))).toEqual([]);
    });

    it('does not reorder trace.spans', () => {
      const spans = [llm(2, 100, 0, 3000), llm(0, 100, 0, 1000), llm(1, 100, 0, 2000)];
      const t = mk(spans);
      detector.calculateMetrics(t, table);
      expect(t.spans.map(s => s.spanId)).toEqual(['l-2', 'l-0', 'l-1']);
    });
  });
});
