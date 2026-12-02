import { formatIncidentList, IncidentSummary } from '@obsurve/core';
import { apiGet, apiPost } from '../client.js';

export async function incidentsCommand() {
  console.log(formatIncidentList(await apiGet<IncidentSummary[]>('/api/incidents')));
}

export async function incidentNoteCommand(id: string, text: string[]) {
  await apiPost(`/api/incidents/${encodeURIComponent(id)}/note`, { text: text.join(' ') });
  console.log(`Note added to ${id.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')}.`);
}
