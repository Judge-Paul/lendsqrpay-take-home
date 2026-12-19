import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { vi } from 'vitest';
import { AutoRepayTimeline } from '@/components/organisms/auto-repay-timeline';

vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } };
});

import { api } from '@/lib/api-client';

const mockedGet = vi.mocked(api.get);

function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('AutoRepayTimeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a loading state, then the empty state', async () => {
    let resolveAttempts!: (value: unknown) => void;
    mockedGet.mockReturnValue(new Promise((resolve) => {
      resolveAttempts = resolve;
    }) as never);

    render(<AutoRepayTimeline loanId={1} />, { wrapper: Wrapper });

    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);

    resolveAttempts({ data: [] });
    expect(await screen.findByText('No attempts yet')).toBeInTheDocument();
  });

  it('shows an error with retry, then the attempts', async () => {
    mockedGet
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({
        data: [
          {
            id: 2,
            scheduledAt: '2026-03-10T07:00:00.000Z',
            amountAttempted: 12_000,
            amountCollected: 11_750,
            result: 'collected',
            reason: 'FULL_PAYMENT',
          },
        ],
      });

    render(<AutoRepayTimeline loanId={1} />, { wrapper: Wrapper });

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Collected')).toBeInTheDocument();
    expect(screen.getByText('Full payment')).toBeInTheDocument();
    expect(screen.getByText(/11,750\.00/)).toBeInTheDocument();
  });
});
