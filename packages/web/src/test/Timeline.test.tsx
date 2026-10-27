import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import Timeline from '../pages/Timeline';

describe('Timeline', () => {
  beforeEach(() => {
    global.fetch = vi.fn();
  });

  it('shows loading state initially', () => {
    (global.fetch as any).mockImplementation(() => new Promise(() => {}));
    render(
      <BrowserRouter>
        <Timeline />
      </BrowserRouter>
    );
    expect(screen.getByText('Loading snapshots...')).toBeInTheDocument();
  });

  it('shows error state on fetch failure', async () => {
    (global.fetch as any).mockRejectedValue(new Error('Network error'));
    render(
      <BrowserRouter>
        <Timeline />
      </BrowserRouter>
    );
    await waitFor(() => {
      expect(screen.getByText(/Error:/)).toBeInTheDocument();
    });
  });

  it('shows empty state when no snapshots', async () => {
    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => [],
    });
    render(
      <BrowserRouter>
        <Timeline />
      </BrowserRouter>
    );
    await waitFor(() => {
      expect(screen.getByText(/No snapshots yet/)).toBeInTheDocument();
    });
  });

  it('renders snapshots from API', async () => {
    const mockSnapshots = [
      {
        id: 'snap-1',
        timestamp: Date.now(),
        commitHash: 'abc123',
        deployment: { version: '1.0', environment: 'prod' },
        dependencies: [],
        metrics: {
          latency: { p50: 100, p95: 200, p99: 300 },
          errorRate: 0.01,
          throughput: 1000,
        },
      },
    ];
    (global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => mockSnapshots,
    });
    render(
      <BrowserRouter>
        <Timeline />
      </BrowserRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('snap-1')).toBeInTheDocument();
    });
  });
});
