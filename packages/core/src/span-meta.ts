type Attrs = Record<string, unknown>;

export function resourceIdentity(resource: Attrs): { service: string; version: string; environment: string } {
  return {
    service: String(resource['service.name'] ?? 'unknown'),
    version: String(resource['service.version'] ?? 'unversioned'),
    environment: String(resource['deployment.environment.name'] ?? resource['deployment.environment'] ?? 'default'),
  };
}

export function spanCategory(attrs: Attrs, kind: number): string {
  const db = attrs['db.system.name'] ?? attrs['db.system'];
  if (db !== undefined) return String(db).toLowerCase();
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
  return method !== undefined ? `${method} ${route}` : String(route);
}

export function isEntrySpan(parentSpanId: string | undefined, kind: number): boolean {
  return !parentSpanId || kind === 2 || kind === 5;
}

const NOISE = /^(service\.instance\.id|service\.version|host\..*|process\.pid|process\.command.*|container\.id|k8s\.pod\..*)$/;

export function cleanResource(resource: Attrs): Attrs {
  return Object.fromEntries(Object.entries(resource).filter(([k]) => !NOISE.test(k)));
}
