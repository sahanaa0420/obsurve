import { formatDeploys } from '@obsurve/core';
import { apiGet } from '../client.js';

export async function deploysCommand(service?: string) {
  const q = service ? `?service=${encodeURIComponent(service)}` : '';
  console.log(formatDeploys(await apiGet(`/api/deploys${q}`)));
}
