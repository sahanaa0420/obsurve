import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { DeployCheckRow } from '@obsurve/core';
import Deploys from '../pages/Deploys';
import { incident, status } from './fixtures';

const check = (endpoint: string, s: DeployCheckRow['status']): DeployCheckRow =>
  ({ service: 'checkout', environment: 'default', version: '818', endpoint, status: s, checkedMs: Date.now(), check: incident.analysis.check });

describe('Deploys', () => {
  it('lists low-traffic endpoints apart from the judged ones (R16)', async () => {
    const deploy = { ...status.services[0].latestDeploy!, version: '818', baselineVersion: '817', firstSeenMs: Date.now() - 3_600_000, verdict: 'healthy',
      checks: [check('POST /checkout', 'healthy'), check('GET /a', 'insufficient_data'), check('GET /b', 'insufficient_data')] };
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: async () => [deploy] })) as unknown as typeof fetch;
    render(<MemoryRouter><Deploys /></MemoryRouter>);
    const judged = await screen.findByRole('list', { name: 'Endpoint checks for 818' });
    expect(within(judged).getAllByRole('listitem')).toHaveLength(1);
    expect(within(judged).getByText('POST /checkout')).toBeInTheDocument();
    expect(screen.getByText('Not enough traffic to judge: 2 endpoints')).toBeInTheDocument();
    expect(screen.getByText('healthy', { selector: '.badge' })).toBeInTheDocument(); // the deploy's verdict
  });
});
