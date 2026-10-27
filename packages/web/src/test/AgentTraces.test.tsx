import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import AgentTraces from '../pages/AgentTraces';

describe('AgentTraces', () => {
  beforeEach(() => {
    global.fetch = vi.fn();
  });

  it('shows loading state initially', () => {
    (global.fetch as any).mockImplementation(() => new Promise(() => {}));
    render(
      <BrowserRouter>
        <AgentTraces />
      </BrowserRouter>
    );
    expect(screen.getByText('Loading traces...')).toBeInTheDocument();
  });

  it('shows error state on fetch failure', async () => {
    (global.fetch as any).mockRejectedValue(new Error('Network error'));
    render(
      <BrowserRouter>
        <AgentTraces />
      </BrowserRouter>
    );
    await waitFor(() => {
      expect(screen.getByText(/Error:/)).toBeInTheDocument();
    });
  });

  it('shows empty state when no traces', async () => {
    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => [],
    });
    render(
      <BrowserRouter>
        <AgentTraces />
      </BrowserRouter>
    );
    await waitFor(() => {
      expect(screen.getByText(/No agent traces yet/)).toBeInTheDocument();
    });
  });

  it('renders traces from API', async () => {
    const mockTraces = [
      {
        traceId: 'trace-1',
        agentId: 'agent-1',
        goal: 'Test goal',
        model: 'gpt-4',
        metrics: {
          totalTokens: 1000,
          wastedTokens: 100,
          totalCost: 0.1,
          wastedCost: 0.01,
          duration: 5000,
        },
        loops: [],
        spans: [{ name: 'test', type: 'plan', startTime: Date.now() }],
      },
    ];
    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => mockTraces,
    });
    render(
      <BrowserRouter>
        <AgentTraces />
      </BrowserRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Test goal')).toBeInTheDocument();
    });
  });
});
