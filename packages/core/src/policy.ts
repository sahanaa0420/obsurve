import { randomUUID } from 'crypto';
import { Policy } from './types';

const CONDITION_TYPES = ['cardinality', 'pii', 'cost', 'pattern'];
const ACTION_TYPES = ['drop', 'sample', 'redact', 'alert'];

/** Validate a parsed policy document (the JSON file given to `loop firewall:policy add`). */
export function parsePolicy(data: unknown): Policy {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('policy must be a JSON object');
  }
  const d = data as Record<string, any>;
  if (typeof d.name !== 'string' || d.name.trim() === '') {
    throw new Error('policy.name must be a non-empty string');
  }
  if (!d.condition || !CONDITION_TYPES.includes(d.condition.type)) {
    throw new Error(`policy.condition.type must be one of: ${CONDITION_TYPES.join(', ')}`);
  }
  if (!d.action || !ACTION_TYPES.includes(d.action.type)) {
    throw new Error(`policy.action.type must be one of: ${ACTION_TYPES.join(', ')}`);
  }
  if (d.condition.threshold !== undefined && typeof d.condition.threshold !== 'number') {
    throw new Error('policy.condition.threshold must be a number');
  }
  if (d.action.rate !== undefined && (typeof d.action.rate !== 'number' || d.action.rate < 0 || d.action.rate > 1)) {
    throw new Error('policy.action.rate must be a number between 0 and 1');
  }
  return {
    id: typeof d.id === 'string' && d.id ? d.id : `policy-${randomUUID()}`,
    name: d.name,
    condition: d.condition,
    action: d.action,
  };
}
