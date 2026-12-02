import { Incident } from './types';
import { formatMs } from './report';
import { incidentSummary, SimilarDetail } from './incident';

export type IncidentEvent = 'opened' | 'fixed' | 'rolled_back';

const incidentUrl = (publicUrl: string, id: string) => `${publicUrl.replace(/\/+$/, '')}/incidents/${id}`;

/** One line (control characters in untrusted names collapse to a space), then the incident link when `publicUrl` is set. */
export function incidentText(incident: Incident, event: IncidentEvent, publicUrl?: string, similar: SimilarDetail[] = []): string {
  const v = incident.verification;
  const what = event === 'opened' ? `opened (${incident.severity})`
    : v ? `${event === 'fixed' ? 'fixed in' : 'rolled back to'} ${v.version} (p95 now ${formatMs(v.p95)})`
    : event.replace('_', ' ');
  const m = event === 'opened' ? similar[0] : undefined;
  const same = m ? ` · same pattern as ${m.id}${m.fixedIn ? ` (fixed in ${m.fixedIn})` : ''}` : '';
  const line = `${incident.id} ${what}: ${incident.title}${same}`.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
  return publicUrl ? `${line}\n${incidentUrl(publicUrl, incident.id)}` : line;
}

// Slack parses <...> as links and mentions (<!channel>); titles carry untrusted span and service names
const slackEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * POSTs the event to a webhook. Slack incoming webhooks get `{ text }`; anything else gets
 * `{ event, text, incident: IncidentSummary, url? }` (details stay behind the API, never sent to a third party). Never throws.
 */
export async function notify(
  url: string, incident: Incident, event: IncidentEvent, publicUrl?: string,
  log: (msg: string) => void = (m) => console.warn(m),
  similar: SimilarDetail[] = [],
): Promise<void> {
  try {
    const text = incidentText(incident, event, publicUrl, similar);
    const slack = new URL(url).hostname === 'hooks.slack.com';
    const body = slack ? { text: slackEscape(text) }
      : { event, text, incident: incidentSummary(incident), ...(publicUrl ? { url: incidentUrl(publicUrl, incident.id) } : {}) };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel(); // release the connection; the reply is not used
    if (!res.ok) log(`webhook for ${incident.id} (${event}) failed: HTTP ${res.status}`);
  } catch (err) {
    log(`webhook for ${incident.id} (${event}) failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
