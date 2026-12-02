type Attrs = Record<string, unknown>;

/** Untrusted value to text: strings as-is, numbers/booleans stringified, anything else (objects, arrays) the default. */
export function text(v: unknown, dflt = ''): string {
  return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : dflt;
}

export function resourceIdentity(resource: Attrs): { service: string; version: string; environment: string } {
  return {
    service: text(resource['service.name'], 'unknown'),
    version: text(resource['service.version'], 'unversioned'),
    environment: text(resource['deployment.environment.name'] ?? resource['deployment.environment'], 'default'),
  };
}

export function spanCategory(attrs: Attrs, kind: number): string {
  const db = attrs['db.system.name'] ?? attrs['db.system'];
  if (db !== undefined) return text(db, 'internal').toLowerCase();
  if (kind === 3 && (attrs['http.request.method'] ?? attrs['http.method']) !== undefined) return 'http';
  if (attrs['rpc.system'] !== undefined) return 'rpc';
  if (attrs['messaging.system'] !== undefined) return 'messaging';
  if (Object.keys(attrs).some((k) => k.startsWith('gen_ai.'))) return 'llm';
  return 'internal';
}

export function entryEndpoint(name: string, attrs: Attrs): string {
  const route = attrs['http.route'];
  if (route === undefined) return name;
  const method = attrs['http.request.method'] ?? attrs['http.method'];
  return method !== undefined ? `${text(method)} ${text(route)}` : text(route, name);
}

export function isEntrySpan(parentSpanId: string | undefined, kind: number): boolean {
  return !parentSpanId || kind === 2 || kind === 5;
}

const NOISE = /^(service\.instance\.id|service\.version|host\..*|process\.pid|process\.command.*|container\.id|k8s\.pod\..*)$/;

export function cleanResource(resource: Attrs): Attrs {
  return Object.fromEntries(Object.entries(resource).filter(([k]) => !NOISE.test(k)));
}
