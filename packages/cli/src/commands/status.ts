import { formatStatus, StatusResponse } from '@obsurve/core';
import { apiGet } from '../client.js';

export async function statusCommand() {
  console.log(formatStatus(await apiGet<StatusResponse>('/api/status')));
}
