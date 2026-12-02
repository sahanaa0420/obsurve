import { Analysis, CausalNode, Finding, Incident, IncidentStatus, IncidentSummary, OpStats, RegressionCheck, RequestRow } from './types';
import { IncidentGenome } from './genome';
import { isRecovered, toSample } from './detect';
import { opStats } from './compare';
import { quantile } from './stats';
import { cleanText, formatMs, formatPct } from './report';

const SAMPLE_CAP = 2000;

export function severityOf(c: RegressionCheck): Incident['severity'] {
  const ratio = c.latencyRegressed ? c.candidateP95 / Math.max(c.baselineP95, 1) : 0;
  const rise = c.errorsRegressed ? c.candidateErrorRate - c.baselineErrorRate : 0;
  const E = 1e-9; // float slack so an exact 3x / 2x / 10pp / 5pp isn't missed
  if (ratio >= 3 - E || rise >= 0.1 - E) return 'critical';
  if (ratio >= 2 - E || rise >= 0.05 - E) return 'high';
  return 'medium';
}

const kindOf = (c: RegressionCheck): Incident['kind'] =>
  c.latencyRegressed && c.errorsRegressed ? 'latency+errors' : c.errorsRegressed ? 'errors' : 'latency';

export function incidentTitle(a: Analysis): string {
  const { check: c } = a;
  const head = `${a.service}: ${a.endpoint}`, since = `since ${a.candidate.version}`;
  if (c.latencyRegressed && c.errorsRegressed) return `${head} slower and failing ${since}`;
  if (c.errorsRegressed) return `${head} errors up ${since} (${formatPct(c.baselineErrorRate)} → ${formatPct(c.candidateErrorRate)})`;
  return `${head} slower ${since} (p95 ${formatMs(c.baselineP95)} → ${formatMs(c.candidateP95)})`;
}

export function causalChain(a: Analysis): CausalNode[] {
  const kind = kindOf(a.check);
  const symptom: CausalNode = {
    id: 'symptom', type: { latency: 'latency_regression', errors: 'error_regression', 'latency+errors': 'latency_error_regression' }[kind], description: incidentTitle(a), children: [], evidence: [],
  };
  const causes = a.findings.filter((f) => f.kind !== 'removed_operation').map((f, i): CausalNode => ({
    id: `f${i}`, type: `${f.kind}:${f.category}`, description: f.summary, children: ['symptom'], evidence: [],
  }));
  const deploy: CausalNode = {
    id: 'deploy', type: 'deploy', description: `deploy ${a.candidate.version}`,
    children: causes.length ? causes.map((n) => n.id) : ['symptom'], evidence: [],
  };
  return [deploy, ...causes, symptom];
}

/** The shareable headline fields: no frozen samples, spans or analysis. */
export function incidentSummary(i: Incident): IncidentSummary {
  const { id, title, timestamp, severity, status, service, environment, endpoint, baselineVersion, candidateVersion, similar } = i;
  return { id, title, timestamp, severity, status, service, environment, endpoint, baselineVersion, candidateVersion, similar };
}

export interface SimilarDetail {
  id: string; similarity: number; service: string; endpoint: string; title: string; status: IncidentStatus; fixedIn?: string; lastNote?: string;
}

/** What each similar incident turned out to be: its service, status, the version that fixed it and the latest note. Unknown ids are skipped. */
export function enrichSimilar(incident: Incident, lookup: (id: string) => Incident | null): SimilarDetail[] {
  const out: SimilarDetail[] = [];
  for (const s of incident.similar) {
    const o = lookup(s.id);
    if (!o) continue;
    const note = o.notes?.length ? cleanText(o.notes[o.notes.length - 1].text) : undefined;
    out.push({
      id: cleanText(s.id), similarity: s.similarity, service: cleanText(o.service), endpoint: cleanText(o.endpoint), title: cleanText(o.title), status: o.status,
      ...(o.verification?.status === 'fixed' ? { fixedIn: cleanText(o.verification.version) } : {}),
      ...(note ? { lastNote: note } : {}),
    });
  }
  return out;
}

export function buildIncident(args: {
  id: string; analysis: Analysis; baseline: RequestRow[]; candidate: RequestRow[];
  exampleSpans: Incident['exampleSpans']; past: Incident[];
}): Incident {
  const { id, analysis: a } = args;
  const chain = causalChain(a);
  const genome = new IncidentGenome();
  const incident: Incident = {
    id, title: incidentTitle(a), timestamp: a.candidate.toMs, severity: severityOf(a.check), status: 'open',
    service: a.service, environment: a.environment, endpoint: a.endpoint,
    baselineVersion: a.baseline.version, candidateVersion: a.candidate.version, kind: kindOf(a.check),
    fingerprint: genome.generateFingerprint(chain), causalChain: chain, analysis: a,
    baselineSample: toSample(args.baseline, SAMPLE_CAP), candidateSample: toSample(args.candidate, SAMPLE_CAP),
    exampleSpans: args.exampleSpans, similar: [], notes: [],
  };
  // R15: other endpoints of the same deploy are siblings, not history; they would crowd out the incident that teaches something
  const past = args.past.filter((p) => p.id !== id
    && !(p.service === a.service && p.environment === a.environment && p.candidateVersion === a.candidate.version));
  incident.similar = genome.findSimilarIncidents(incident, past).slice(0, 3)
    .map((s) => ({ id: s.incident.id, similarity: Math.round(s.similarity * 100) / 100 }));
  return incident;
}

const ZERO: OpStats = { presence: 0, callsPerRequest: 0, perCallMs: 0, meanCriticalMs: 0, errorRate: 0 };

export function confirmedCauses(findings: Finding[], now: Record<string, OpStats>): string[] {
  return findings.filter((f) => {
    const n = now[f.op] ?? ZERO, b = f.baseline;
    switch (f.kind) {
      case 'new_operation': return n.presence <= 0.05;
      case 'more_calls': return n.callsPerRequest <= b.callsPerRequest * 1.2;
      case 'slower_calls': return n.perCallMs <= b.perCallMs * 1.15;
      case 'self_time': case 'changed': return n.meanCriticalMs <= b.meanCriticalMs + Math.max(5, 0.1 * b.meanCriticalMs);
      case 'new_errors': return n.errorRate <= b.errorRate + 0.005;
      default: return false;
    }
  }).map((f) => f.op);
}

export function verifyIncident(incident: Incident, current: RequestRow[], atMs: number, minRequests = 50):
  Pick<Incident, 'status' | 'verification' | 'stillRegressedIn'> {
  const counts = new Map<string, number>();
  for (const r of current) counts.set(r.version, (counts.get(r.version) ?? 0) + 1);
  const newest = current.reduce<RequestRow | undefined>((m, r) => (!m || r.startMs >= m.startMs ? r : m), undefined);
  let version = newest?.version ?? '', best = 0;
  for (const [v, n] of counts) if (n > best || (n === best && v === newest?.version)) { version = v; best = n; }

  const s = toSample(current, SAMPLE_CAP);
  if (!isRecovered(incident.baselineSample, s, minRequests)) return { status: 'open', stillRegressedIn: version };
  // R17: the version serving most of the current requests decides (a few stragglers of another version don't)
  const status = version === incident.baselineVersion ? 'rolled_back' : 'fixed';
  return {
    status,
    verification: {
      atMs, version, status, p95: quantile([...s.durations].sort((a, b) => a - b), 0.95),
      errorRate: s.durations.length ? s.errors / s.durations.length : 0,
      confirmed: confirmedCauses(incident.analysis.findings, opStats(current)),
    },
  };
}
