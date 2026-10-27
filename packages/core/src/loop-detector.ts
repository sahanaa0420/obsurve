import crypto from 'crypto';
import { AgentTrace, AgentSpan, Loop } from './types';

export class LoopDetector {
  detect(trace: AgentTrace): Loop[] {
    const loops: Loop[] = [];

    loops.push(...this.detectToolCallLoops(trace));
    loops.push(...this.detectRetrievalLoops(trace));

    // Spans already reported as a tool-call/retrieval loop are not also a "retry loop".
    const covered = new Set(loops.flatMap(l => l.spans));
    loops.push(...this.detectRetryLoops(trace, covered));
    loops.push(...this.detectContextExplosion(trace));

    return loops;
  }

  private detectToolCallLoops(trace: AgentTrace): Loop[] {
    const loops: Loop[] = [];
    const toolCalls = trace.spans.filter(s => s.type === 'execute_tool');

    const signatureMap = new Map<string, AgentSpan[]>();

    for (const span of toolCalls) {
      const signature = this.getToolCallSignature(span);
      if (!signatureMap.has(signature)) {
        signatureMap.set(signature, []);
      }
      signatureMap.get(signature)!.push(span);
    }

    for (const [signature, spans] of signatureMap) {
      if (spans.length >= 3) {
        const wastedTokens = spans.slice(1).reduce((sum, s) => sum + (s.tokens || 0), 0);
        loops.push({
          type: 'tool_call',
          spans: spans.map(s => s.spanId),
          iterations: spans.length,
          wastedTokens,
          description: `Tool call repeated ${spans.length} times with identical inputs: ${this.extractToolName(spans[0])}`,
        });
      }
    }

    return loops;
  }

  private detectRetrievalLoops(trace: AgentTrace): Loop[] {
    const loops: Loop[] = [];
    const retrievals = trace.spans.filter(s => s.type === 'retrieval');

    const queryMap = new Map<string, AgentSpan[]>();

    for (const span of retrievals) {
      const query = this.getRetrievalQuery(span);
      if (!queryMap.has(query)) {
        queryMap.set(query, []);
      }
      queryMap.get(query)!.push(span);
    }

    for (const [query, spans] of queryMap) {
      if (spans.length >= 3) {
        const wastedTokens = spans.slice(1).reduce((sum, s) => sum + (s.tokens || 0), 0);
        loops.push({
          type: 'retrieval',
          spans: spans.map(s => s.spanId),
          iterations: spans.length,
          wastedTokens,
          description: `Same retrieval query executed ${spans.length} times: "${query.substring(0, 50)}${query.length > 50 ? '...' : ''}"`,
        });
      }
    }

    return loops;
  }

  private detectRetryLoops(trace: AgentTrace, covered: Set<string> = new Set()): Loop[] {
    const loops: Loop[] = [];
    const spans = trace.spans.filter(s => !covered.has(s.spanId));

    for (let i = 0; i < spans.length - 1; i++) {
      const sequence: AgentSpan[] = [spans[i]];
      let j = i + 1;

      while (j < spans.length && this.isSimilarSpan(spans[i], spans[j])) {
        sequence.push(spans[j]);
        j++;
      }

      if (sequence.length >= 3) {
        const wastedTokens = sequence.slice(1).reduce((sum, s) => sum + (s.tokens || 0), 0);
        loops.push({
          type: 'retry',
          spans: sequence.map(s => s.spanId),
          iterations: sequence.length,
          wastedTokens,
          description: `Retry loop detected: ${sequence[0].name} failed and retried ${sequence.length} times`,
        });
        i = j - 1;
      }
    }

    return loops;
  }

  private detectContextExplosion(trace: AgentTrace): Loop[] {
    const loops: Loop[] = [];
    const spans = trace.spans.sort((a, b) => a.startTime - b.startTime);

    let contextSize = 0;
    const growthSpans: AgentSpan[] = [];

    for (const span of spans) {
      const tokens = span.tokens || 0;
      contextSize += tokens;

      if (contextSize > 20000 && tokens > 4000) {
        growthSpans.push(span);
      }
    }

    if (growthSpans.length >= 3) {
      const wastedTokens = growthSpans.reduce((sum, s) => sum + (s.tokens || 0), 0) * 0.7;
      loops.push({
        type: 'context_explosion',
        spans: growthSpans.map(s => s.spanId),
        iterations: growthSpans.length,
        wastedTokens: Math.floor(wastedTokens),
        description: `Context size exploded to ${contextSize} tokens across ${growthSpans.length} operations`,
      });
    }

    return loops;
  }

  private getToolCallSignature(span: AgentSpan): string {
    const name = this.extractToolName(span);
    const args = JSON.stringify(span.attributes.arguments || {});
    return crypto.createHash('md5').update(`${name}:${args}`).digest('hex');
  }

  private getRetrievalQuery(span: AgentSpan): string {
    return (span.attributes.query as string) || span.name;
  }

  private extractToolName(span: AgentSpan): string {
    return (span.attributes.tool_name as string) || span.name;
  }

  private isSimilarSpan(a: AgentSpan, b: AgentSpan): boolean {
    return a.name === b.name && a.type === b.type;
  }

  calculateMetrics(trace: AgentTrace): void {
    const loops = this.detect(trace);
    trace.loops = loops;

    trace.metrics.totalTokens = trace.spans.reduce((sum, s) => sum + (s.tokens || 0), 0);
    
    // Track which spans have been counted to avoid double-counting across different loop types
    const countedSpanIds = new Set<string>();
    let totalWastedTokens = 0;
    
    // Each loop already has wastedTokens calculated (excluding the first span)
    // We need to make sure spans aren't counted in multiple loops
    for (const loop of loops) {
      let loopWastedTokens = 0;
      
      // Skip first span in the loop (it's not wasted, only repetitions are)
      for (let i = 1; i < loop.spans.length; i++) {
        const spanId = loop.spans[i];
        if (!countedSpanIds.has(spanId)) {
          const span = trace.spans.find(s => s.spanId === spanId);
          if (span) {
            loopWastedTokens += span.tokens || 0;
            countedSpanIds.add(spanId);
          }
        }
      }
      
      totalWastedTokens += loopWastedTokens;
    }
    
    // Wasted tokens cannot exceed total tokens
    trace.metrics.wastedTokens = Math.min(totalWastedTokens, trace.metrics.totalTokens);
    trace.metrics.totalCost = trace.metrics.totalTokens * 0.00003;
    trace.metrics.wastedCost = trace.metrics.wastedTokens * 0.00003;
    trace.metrics.duration = Math.max(...trace.spans.map(s => s.endTime)) - Math.min(...trace.spans.map(s => s.startTime));
  }
}
