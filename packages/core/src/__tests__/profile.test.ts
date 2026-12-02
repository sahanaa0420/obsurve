import { buildProfile } from '../profile';
import { resourceIdentity, entryEndpoint, spanCategory, isEntrySpan, cleanResource } from '../span-meta';
import { SpanRow } from '../types';

const base = { service: 'checkout', version: '1', environment: 'default', traceId: 't', isError: false, attributes: {}, events: [] };
const entry = (start: number, end: number): SpanRow => ({ ...base, spanId: 'e', name: 'POST /checkout', kind: 2, startMs: start, endMs: end, durationMs: end - start, isEntry: true, endpoint: 'POST /checkout', category: 'internal' });
const span = (id: string, parent: string, start: number, end: number, extra: Partial<SpanRow> = {}): SpanRow =>
  ({ ...base, spanId: id, parentSpanId: parent, name: id, kind: 1, startMs: start, endMs: end, durationMs: end - start, isEntry: false, category: 'internal', ...extra });

it('sequential children', () => {
  const p = buildProfile(entry(0, 100), [entry(0, 100), span('a', 'e', 10, 40, { name: 'A' }), span('b', 'e', 50, 90, { name: 'B' })]);
  expect(p['self:POST /checkout'][0]).toBe(30); expect(p.A[0]).toBe(30); expect(p.B[0]).toBe(40);
});
it('parallel child fully covered by a longer sibling gets no critical time', () => {
  const p = buildProfile(entry(0, 100), [entry(0, 100), span('a', 'e', 10, 90, { name: 'A' }), span('b', 'e', 20, 60, { name: 'B' })]);
  expect(p.A[0]).toBe(80); expect(p.B[0]).toBe(0); expect(p.B[1]).toBe(1); expect(p['self:POST /checkout'][0]).toBe(20);
});
it('overlapping siblings split the window', () => {
  const p = buildProfile(entry(0, 100), [entry(0, 100), span('a', 'e', 0, 60, { name: 'A' }), span('b', 'e', 50, 100, { name: 'B' })]);
  expect(p.B[0]).toBe(50); expect(p.A[0]).toBe(50);
});
it('clock skew: children outside the parent are clipped and totals still equal the duration', () => {
  const p = buildProfile(entry(0, 100), [entry(0, 100), span('a', 'e', -20, 30, { name: 'A' }), span('b', 'e', 90, 130, { name: 'B' })]);
  const total = Object.values(p).reduce((t, v) => t + v[0], 0);
  expect(total).toBe(100); expect(p.A[0]).toBe(30); expect(p.B[0]).toBe(10);
});
it('nested spans, repeated calls, downstream service prefix, same-service entry excluded', () => {
  const spans = [entry(0, 100), span('c', 'e', 10, 50, { name: 'cart.load' }),
    ...[0, 1, 2].map((i) => span(`q${i}`, 'c', 12 + i * 10, 20 + i * 10, { name: 'SELECT carts', category: 'postgresql' })),
    span('h', 'e', 55, 95, { name: 'POST', kind: 3 }), span('s', 'h', 60, 90, { name: 'POST /charge', service: 'payments', kind: 2, isEntry: true }),
    span('x', 'e', 96, 99, { name: 'POST /checkout', kind: 2, isEntry: true })];
  const p = buildProfile(entry(0, 100), spans);
  expect(p['SELECT carts'][1]).toBe(3); expect(p['SELECT carts'][4]).toBe('postgresql');
  expect(p['payments › POST /charge'][0]).toBe(30);
  expect(p['POST /checkout']).toBeUndefined();
  expect(Object.values(p).reduce((t, v) => t + v[0], 0)).toBe(100);
});
it('span metadata helpers', () => {
  expect(resourceIdentity({})).toEqual({ service: 'unknown', version: 'unversioned', environment: 'default' });
  expect(resourceIdentity({ 'service.name': 's', 'service.version': '9', 'deployment.environment.name': 'prod' })).toEqual({ service: 's', version: '9', environment: 'prod' });
  expect(entryEndpoint('POST', { 'http.request.method': 'POST', 'http.route': '/checkout' })).toBe('POST /checkout');
  expect(entryEndpoint('GET /x', {})).toBe('GET /x');
  expect(spanCategory({ 'db.system.name': 'Redis' }, 3)).toBe('redis');
  expect(spanCategory({ 'http.request.method': 'GET' }, 3)).toBe('http');
  expect(spanCategory({ 'gen_ai.request.model': 'm' }, 1)).toBe('llm');
  expect(isEntrySpan(undefined, 1)).toBe(true); expect(isEntrySpan('p', 2)).toBe(true); expect(isEntrySpan('p', 3)).toBe(false);
  expect(cleanResource({ 'host.name': 'h', 'service.instance.id': 'i', 'feature.x': 'y' })).toEqual({ 'feature.x': 'y' });
});
