import { Incident } from './types';
import { formatMs } from './report';

export type IncidentEvent = 'opened' | 'fixed' | 'rolled_back';

/** One line, then the incident link when `publicUrl` is set. */
export function incidentText(incident: Incident, event: IncidentEvent, publicUrl?: string): string {
  const v = incident.verification;
  const what = event === 'opened' ? `opened (${incident.severity})`
    : v ? `${event === 'fixed' ? 'fixed in' : 'rolled back to'} ${v.version} (p95 now ${formatMs(v.p95)})`
    : event.replace('_', ' ');
  const line = `${incident.id} ${what}: ${incident.title}`;
  return publicUrl ? `${line}\n${publicUrl.replace(/\/+$/, '')}/incidents/${incident.id}` : line;
}

// Slack parses <...> as links and mentions (<!channel>); titles carry untrusted span and service names
const slackEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** POSTs the event to a webhook. Slack incoming webhooks get `{ text }`, anything else `{ event, text, incident }`. Never throws. */
export async function notify(
  url: string, incident: Incident, event: IncidentEvent, publicUrl?: string,
  log: (msg: string) => void = (m) => console.warn(m),
): Promise<void> {
  try {
    const text = incidentText(incident, event, publicUrl);
    const slack = new URL(url).hostname === 'hooks.slack.com';
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(slack ? { text: slackEscape(text) } : { event, text, incident }),
      signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel(); // release the connection; the reply is not used
    if (!res.ok) log(`webhook for ${incident.id} (${event}) failed: HTTP ${res.status}`);
  } catch (err) {
    log(`webhook for ${incident.id} (${event}) failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
