import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { SpanRow } from '@obsurve/core';
import IncidentPage from '../pages/Incident';
import Waterfall from '../components/Waterfall';
import { incident } from './fixtures';

const ok = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body });

function renderIncident() {
  return render(
    <MemoryRouter initialEntries={['/incidents/INC-0001']}>
      <Routes>
        <Route path="/incidents/:id" element={<IncidentPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Incident page', () => {
  beforeEach(() => {
    global.fetch = vi.fn((url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? ok({ ...incident, notes: [...incident.notes, { atMs: Date.now(), text: JSON.parse(init.body as string).text }] })
        : ok(incident)) as unknown as typeof fetch;
  });

  it('tells the whole story: headline, where the time went, ruled out, verification', async () => {
    renderIncident();
    expect(await screen.findByRole('heading', { level: 1, name: incident.title })).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith('/api/incidents/INC-0001', expect.anything());

    const where = screen.getByRole('region', { name: 'Where the time went' });
    expect(within(where).getAllByRole('listitem')[0]).toHaveTextContent('redis GET cart');
    expect(within(where).getByText(/Explained/)).toHaveTextContent('Explained 880ms of 890ms');

    const ruledOut = screen.getByRole('region', { name: 'Ruled out' });
    expect(within(ruledOut).getByText('More traffic')).toBeInTheDocument();

    expect(screen.getByText('Fixed in 818')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /INC-0002/ })).toHaveAttribute('href', '/incidents/INC-0002');
    expect(screen.getByText(/inventory GET \/stock · fixed in 43 · note: “dropped the redis call”/)).toBeInTheDocument();
  });

  it('posts a note and shows the saved one', async () => {
    renderIncident();
    fireEvent.change(await screen.findByLabelText('Add a note'), { target: { value: 'Rolled forward to 818' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(screen.getByText('Rolled forward to 818')).toBeInTheDocument());
    expect(global.fetch).toHaveBeenCalledWith('/api/incidents/INC-0001/note', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ text: 'Rolled forward to 818' }),
    }));
  });

  it('draws time saved and unattributed time with true signs', async () => {
    renderIncident();
    const where = await screen.findByRole('region', { name: 'Where the time went' });
    const saved = within(where).getByText('SELECT promo_codes').closest('li')!;
    expect(saved).toHaveTextContent('−12ms');
    expect(saved).toHaveTextContent('−1%');
    expect(within(where).getByText('everything else').closest('div')).toHaveTextContent('+22ms');
  });

  it('says "not confirmed" for findings the fix did not confirm, and flags only the percentile that rose', async () => {
    const partial = {
      ...incident,
      verification: { ...incident.verification!, confirmed: ['redis GET cart'] },
      analysis: { ...incident.analysis, candidate: { ...incident.analysis.candidate, p50: 60 } },
    };
    global.fetch = vi.fn(() => ok(partial)) as unknown as typeof fetch;
    renderIncident();
    const v = await screen.findByRole('region', { name: 'Verification' });
    expect(within(v).getByText('SELECT carts').closest('li')).toHaveTextContent('not confirmed');
    const after = (label: string) => screen.getByText(label).closest('.stat-tile')!.querySelector('.after');
    expect(after('p95 latency')).toHaveClass('bad');
    expect(after('p50 latency')).not.toHaveClass('bad'); // 56ms → 60ms is under the 20% / 5 ms bar
  });

  it('describes an errors-only fix and a still-failing successor in error terms, not latency (M6)', async () => {
    const errors = { ...incident, kind: 'errors' as const, verification: { ...incident.verification!, errorRate: 0.012 } };
    global.fetch = vi.fn(() => ok(errors)) as unknown as typeof fetch;
    const { unmount } = renderIncident();
    const v = await screen.findByRole('region', { name: 'Verification' });
    expect(v).toHaveTextContent('error rate now 1.2% (was 0.20% on 817, 0.00% on 816)');
    expect(v).not.toHaveTextContent('p95 now');
    unmount();

    const still = { ...errors, status: 'open' as const, verification: undefined, stillRegressedIn: '819' };
    global.fetch = vi.fn(() => ok(still)) as unknown as typeof fetch;
    renderIncident();
    expect(await screen.findByText(/819 is still failing more often than 816/)).toBeInTheDocument();
  });

  it('does not carry a note draft over to another incident', async () => {
    global.fetch = vi.fn((url: string) => ok({ ...incident, id: url.split('/').pop(), title: `title of ${url.split('/').pop()}` })) as unknown as typeof fetch;
    renderIncident();
    fireEvent.change(await screen.findByLabelText('Add a note'), { target: { value: 'meant for INC-0001' } });
    fireEvent.click(screen.getByRole('link', { name: /INC-0002/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'title of INC-0002' })).toBeInTheDocument();
    expect(screen.getByLabelText('Add a note')).toHaveValue('');
  });

  it('keeps the last data and says so when a refresh fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderIncident();
      await screen.findByRole('heading', { level: 1, name: incident.title });
      global.fetch = vi.fn(() => Promise.reject(new Error('Network down'))) as unknown as typeof fetch;
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(await screen.findByText(/Refresh failed/)).toHaveTextContent('Network down');
      expect(screen.getByRole('heading', { level: 1, name: incident.title })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows an error, not an endless spinner, when the server answers with HTML', async () => {
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError('Unexpected token <')) })) as unknown as typeof fetch;
    renderIncident();
    expect(await screen.findByText(/Unexpected response from server/)).toBeInTheDocument();
  });

  it('shows the API error instead of a blank page', async () => {
    global.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 404, json: async () => ({ error: 'Incident not found' }) })) as unknown as typeof fetch;
    renderIncident();
    expect(await screen.findByText(/Incident not found/)).toBeInTheDocument();
  });
});

describe('Waterfall', () => {
  const s = (spanId: string, parentSpanId: string | undefined, startMs = 0, endMs = 10): SpanRow => ({
    traceId: 't', spanId, parentSpanId, service: 'checkout', version: '1', environment: 'default', name: spanId, kind: 1,
    startMs, endMs, durationMs: endMs - startMs, isError: false, isEntry: spanId === 'root', endpoint: spanId === 'root' ? 'POST /checkout' : undefined,
    category: 'internal', attributes: {}, events: [],
  });

  it('survives cycles and self-parenting, and caps long traces', () => {
    const spans = [
      { ...s('root', 'root', 0, 100) }, s('a', 'root'), s('b', 'a'), { ...s('a2', 'b2') }, s('b2', 'a2'), // a2 ⇄ b2 cycle
      ...Array.from({ length: 400 }, (_, i) => s(`k${i}`, 'root', i % 100, (i % 100) + 1)),
    ];
    render(<Waterfall spans={spans} endpoint="POST /checkout" service="checkout" scaleMs={100} highlight={new Set()} label="candidate" />);
    expect(screen.getByText('+103 more spans')).toBeInTheDocument(); // 403 reachable, 300 shown
    expect(screen.queryByText('a2')).toBeNull();
  });
});
