import crypto from 'crypto';
import { AgentTrace, AgentSpan, Loop } from './types';
import { ModelPrice, loadPricing, priceFor } from './pricing';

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
    // Longest run of strictly growing prompt (input) sizes across LLM calls, in start order.
    const calls = trace.spans.filter(s => (s.inputTokens || 0) > 0).sort((a, b) => a.startTime - b.startTime);
    // O(n): track the run as [runStart, i], never copy it.
    let bestStart = 0, bestLen = 0, runStart = 0;
    for (let i = 0; i < calls.length; i++) {
      if (i > 0 && calls[i].inputTokens! <= calls[i - 1].inputTokens!) runStart = i;
      if (i - runStart + 1 > bestLen) { bestLen = i - runStart + 1; bestStart = runStart; }
    }
    if (bestLen < 3) return [];
    const best = calls.slice(bestStart, bestStart + bestLen);
    const first = best[0].inputTokens!;
    const last = best[best.length - 1].inputTokens!;
    if (last < 20000 || last < 3 * first) return [];
    return [{
      type: 'context_explosion',
      spans: best.map(s => s.spanId),
      iterations: best.length,
      wastedTokens: best.slice(1).reduce((sum, s) => sum + s.inputTokens! - first, 0),
      description: `Prompt size grew from ${first} to ${last} input tokens across ${best.length} LLM calls`,
    }];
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

  calculateMetrics(trace: AgentTrace, pricing: Record<string, ModelPrice> = loadPricing()): void {
    const loops = this.detect(trace);
    trace.loops = loops;

    const byId = new Map(trace.spans.map(s => [s.spanId, s]));
    // Each span is wasted at most once, even if several loops cover it. Context-explosion waste is the
    // growth over the first prompt, not the span's whole tokens.
    const wasted = new Map<string, number>();
    for (const loop of loops) {
      const first = loop.type === 'context_explosion' ? byId.get(loop.spans[0])?.inputTokens || 0 : 0;
      for (let i = 1; i < loop.spans.length; i++) {
        const span = byId.get(loop.spans[i]);
        if (!span || wasted.has(span.spanId)) continue;
        const t = loop.type === 'context_explosion' ? (span.inputTokens || 0) - first : span.tokens || 0;
        wasted.set(span.spanId, Math.min(Math.max(t, 0), span.tokens || 0));
      }
    }

    let totalTokens = 0, wastedTokens = 0;
    let totalCost: number | null = 0, wastedCost: number | null = 0;
    for (const s of trace.spans) {
      const tokens = s.tokens || 0;
      const w = wasted.get(s.spanId) || 0;
      totalTokens += tokens;
      wastedTokens += w;
      if (!tokens) continue;
      const price = priceFor(s.model || trace.model, pricing);
      // Spans without an in/out split (old stored traces) can't be priced honestly.
      if (!price || s.inputTokens === undefined || s.outputTokens === undefined) { totalCost = wastedCost = null; continue; }
      const cost = (s.inputTokens / 1e6) * price.inputPerM + (s.outputTokens / 1e6) * price.outputPerM;
      if (totalCost !== null) totalCost += cost;
      if (wastedCost !== null) wastedCost += (w / tokens) * cost;
    }
    trace.metrics.totalTokens = totalTokens;
    trace.metrics.wastedTokens = Math.min(wastedTokens, totalTokens);
    trace.metrics.totalCost = totalCost;
    trace.metrics.wastedCost = wastedCost;
    trace.metrics.duration = trace.spans.length
      ? Math.max(...trace.spans.map(s => s.endTime)) - Math.min(...trace.spans.map(s => s.startTime))
      : 0;
  }
}
