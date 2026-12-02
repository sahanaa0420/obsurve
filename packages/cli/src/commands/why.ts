import { Analysis, IncidentDetail, isIncidentId, formatAnalysis, formatIncident, parseSince } from '@obsurve/core';
import { apiGet } from '../client.js';

export interface WhyOptions { endpoint?: string; env?: string; baseline?: string; candidate?: string; since?: string }

/** `loop why INC-12` prints the stored incident; `loop why <service>` runs a live comparison. */
export async function whyCommand(target: string, o: WhyOptions) {
  if (isIncidentId(target)) {
    const inc = await apiGet<IncidentDetail>(`/api/incidents/${encodeURIComponent(target)}`);
    console.log(formatIncident(inc, inc.similarDetails));
    return;
  }
  const q = new URLSearchParams({ service: target });
  if (o.endpoint) q.set('endpoint', o.endpoint);
  if (o.env) q.set('environment', o.env);
  if (o.baseline) q.set('baseline', o.baseline);
  if (o.candidate) q.set('candidate', o.candidate);
  if (o.since) q.set('since', String(parseSince(o.since, Date.now())));
  console.log(formatAnalysis(await apiGet<Analysis>(`/api/compare?${q}`)));
}
