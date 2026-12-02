import { lognormal, seededRandom } from './random';
import type { OTLPTrace } from './otlp-receiver';

export interface SyntheticCall {
  name: string;
  category: 'postgresql' | 'redis' | 'http' | 'internal';
  medianMs: number;
  calls?: number;
  errorRate?: number;
  /** Downstream service: emits a CLIENT span here plus a SERVER span in that service. The call name is split on its first space into method and route for the downstream SERVER span. */
  service?: string;
}

export interface SyntheticVersion {
  service: string;
  version: string;
  environment?: string;
  endpoint: { method: string; route: string };
  selfMs: number;
  calls: SyntheticCall[];
  errorRate?: number;
  resource?: Record<string, string>;
  flags?: Record<string, string>;
}

type Span = OTLPTrace['resourceSpans'][number] extends infer R
  ? R extends { scopeSpans?: Array<{ spans?: Array<infer S> }> } ? S : never : never;
type KV = { key: string; value: Record<string, unknown> };

const str = (key: string, v: string): KV => ({ key, value: { stringValue: v } });
const nanos = (ms: number) => String(Math.round(ms * 1e6));
const hex = (n: number, w: number) => n.toString(16).padStart(w, '0');

/** Deterministic traffic generator (not a result generator): same seed, same OTLP body. */
export function syntheticTraces(
  v: SyntheticVersion,
  opts: { startMs: number; endMs: number; requests: number; seed: number },
): OTLPTrace {
  const rand = seededRandom(opts.seed);
  const env = v.environment ?? 'default';
  // ids mix a hash of service/version/route with the seed so versions sharing a seed never collide
  let h = 2166136261;
  for (const ch of `${v.service}\0${v.version}\0${env}\0${v.endpoint.method} ${v.endpoint.route}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const seedHex = hex((h ^ Math.imul(opts.seed, 2654435761)) >>> 0, 8);
  const main: Span[] = [];
  const downstream = new Map<string, Span[]>();
  let spanCounter = 0;
  const spanId = () => seedHex + hex(++spanCounter, 8);
  const route = `${v.endpoint.method} ${v.endpoint.route}`;
  const step = (opts.endMs - opts.startMs) / Math.max(1, opts.requests);

  for (let i = 0; i < opts.requests; i++) {
    const traceId = seedHex + hex(i + 1, 24);
    const rootId = spanId();
    const t0 = opts.startMs + i * step;
    let cursor = t0 + v.selfMs / 2;
    for (const c of v.calls) {
      for (let n = 0; n < (c.calls ?? 1); n++) {
        const dur = lognormal(rand, c.medianMs, 0.25);
        const id = spanId();
        const err = c.errorRate !== undefined && rand() < c.errorRate;
        const attrs: KV[] = [];
        if (c.category === 'postgresql' || c.category === 'redis') attrs.push(str('db.system.name', c.category));
        if (c.service) attrs.push(str('http.request.method', c.name.split(' ')[0]));
        main.push({
          traceId, spanId: id, parentSpanId: rootId, name: c.name, kind: c.service ? 3 : 1,
          startTimeUnixNano: nanos(cursor), endTimeUnixNano: nanos(cursor + dur),
          attributes: attrs, ...(err ? { status: { code: 2 } } : {}),
        });
        if (c.service) {
          const pad = Math.min(1, dur / 4);
          const [method, ...rest] = c.name.split(' ');
          (downstream.get(c.service) ?? downstream.set(c.service, []).get(c.service)!).push({
            traceId, spanId: spanId(), parentSpanId: id, name: c.name, kind: 2,
            startTimeUnixNano: nanos(cursor + pad), endTimeUnixNano: nanos(cursor + dur - pad),
            attributes: [str('http.route', rest.join(' ') || method), str('http.request.method', method)],
            ...(err ? { status: { code: 2 } } : {}),
          });
        }
        cursor += dur;
      }
    }
    const end = cursor + v.selfMs / 2;
    main.push({
      traceId, spanId: rootId, name: route, kind: 2,
      startTimeUnixNano: nanos(t0), endTimeUnixNano: nanos(end),
      attributes: [str('http.route', v.endpoint.route), str('http.request.method', v.endpoint.method)],
      events: Object.entries(v.flags ?? {}).map(([k, variant]) => ({
        name: 'feature_flag.evaluation', timeUnixNano: nanos(t0),
        attributes: [str('feature_flag.key', k), str('feature_flag.result.variant', variant)],
      })),
      ...(v.errorRate !== undefined && rand() < v.errorRate ? { status: { code: 2 } } : {}),
    });
  }

  const res = (service: string, version: string, extra?: Record<string, string>, spans: Span[] = []) => ({
    resource: { attributes: Object.entries({
      'service.name': service, 'service.version': version, 'deployment.environment.name': env, ...extra,
    }).map(([k, x]) => str(k, x)) },
    scopeSpans: [{ spans }],
  });
  // ponytail: downstream services always report version '1' in the caller's environment.
  return {
    resourceSpans: [
      res(v.service, v.version, v.resource, main),
      ...[...downstream].map(([s, spans]) => res(s, '1', undefined, spans)),
    ],
  };
}
