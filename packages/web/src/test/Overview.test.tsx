import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Overview from '../pages/Overview';
import { status } from './fixtures';

function renderWith(body: unknown) {
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch;
  return render(<MemoryRouter><Overview /></MemoryRouter>);
}

describe('Overview', () => {
  it('shows each service with its latest deploy verdict and links open incidents', async () => {
    renderWith(status);
    const services = await screen.findByRole('table', { name: 'Services' });
    const row = within(services).getByText('checkout').closest('tr')!;
    expect(within(row).getByText('regressed')).toBeInTheDocument();
    expect(within(row).getByText('817')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /INC-0001/ })).toHaveAttribute('href', '/incidents/INC-0001');
    expect(global.fetch).toHaveBeenCalledWith('/api/status', expect.anything());
  });

  it('says no regressions were detected, and does not pulse a deploy whose 24 h watch ended unjudged (R16)', async () => {
    const svc = status.services[0];
    const old = { ...svc.latestDeploy!, verdict: 'watching' as const, firstSeenMs: Date.now() - 25 * 3_600_000 };
    const { container } = renderWith({ services: [{ ...svc, latestDeploy: old }], incidents: [] });
    expect(await screen.findByText('No regressions detected in recent deploys.')).toBeInTheDocument();
    expect(screen.getByText('not judged')).toBeInTheDocument();
    expect(container.querySelector('.watching')).toBeNull();
  });

  it('explains how to send data when no service has reported yet', async () => {
    renderWith({ services: [], incidents: [] });
    expect(await screen.findByText(/OTEL_EXPORTER_OTLP_ENDPOINT=/)).toBeInTheDocument();
    expect(screen.getByText(/OTEL_RESOURCE_ATTRIBUTES=service.version=/)).toBeInTheDocument();
  });
});
