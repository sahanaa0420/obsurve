import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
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
