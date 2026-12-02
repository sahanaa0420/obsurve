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

    it('handles a 100,000-span growing trace in O(n)', () => {
      const t = mk(Array.from({ length: 100000 }, (_, i) => llm(i, 1000 + i)));
      const t0 = Date.now();
      detector.calculateMetrics(t, table);
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(t.loops.filter(l => l.type === 'context_explosion')).toHaveLength(1);
      expect(t.loops[0].iterations).toBe(100000);
    });

    it('does not flag growth under 3x or under 20k', () => {
      expect(detector.detect(mk([10000, 15000, 20000, 25000].map((n, i) => llm(i, n))))).toEqual([]);
      expect(detector.detect(mk([2000, 4000, 8000, 16000].map((n, i) => llm(i, n))))).toEqual([]);
    });

    it('counts a span in a tool loop and an explosion run once, with proportional wasted cost', () => {
      const spans = [5000, 9000, 14000, 22000].map((n, i) => ({ ...llm(i, n), type: 'execute_tool' as const, attributes: { tool_name: 'x', arguments: {} } }));
      const t = mk(spans);
      detector.calculateMetrics(t, table);
      expect(t.loops.map(l => l.type).sort()).toEqual(['context_explosion', 'tool_call']);
      // tool loop wastes spans 1..3 whole (45000); explosion adds nothing new
      expect(t.metrics.wastedTokens).toBe(45000);
      expect(t.metrics.wastedCost).toBeCloseTo(45000 / 1e6, 9);
    });

    it('prices wasted cost proportionally to wasted tokens', () => {
      const t = mk([5000, 9000, 14000, 22000].map((n, i) => llm(i, n, 1000)));
      detector.calculateMetrics(t, table);
      const l = t.loops.find(x => x.type === 'context_explosion')!;
      expect(l.wastedTokens).toBe(30000);
      // span i wasted w_i of tokens_i: cost_i*w_i/tokens_i, cost_i = in*1e-6 + out*2e-6
      const exp = [[9000, 4000], [14000, 9000], [22000, 17000]].reduce((a, [n, w]) => a + ((n * 1 + 1000 * 2) / 1e6) * (w / (n + 1000)), 0);
      expect(t.metrics.wastedCost).toBeCloseTo(exp, 9);
    });

    it('uses the span model attribute over the trace model', () => {
      const s = { ...llm(0, 1000, 500), model: 'm' };
      const t = mk([s], 'mystery');
      detector.calculateMetrics(t, table);
      expect(t.metrics.totalCost).toBeCloseTo(0.002, 9);
    });
  });
});
