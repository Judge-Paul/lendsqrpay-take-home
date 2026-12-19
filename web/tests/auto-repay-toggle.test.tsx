import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { vi } from 'vitest';
import { AutoRepayCard } from '@/components/organisms/auto-repay-card';

vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } };
});

import { api } from '@/lib/api-client';

const mockedGet = vi.mocked(api.get);
const mockedPut = vi.mocked(api.put);

function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('AutoRepayCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('confirms before enabling and does nothing on cancel', async () => {
    mockedGet.mockResolvedValue({ data: { enabled: false, nextAttempt: null } });
    render(<AutoRepayCard loanId={1} />, { wrapper: Wrapper });

    const toggle = await screen.findByRole('switch', { name: 'Auto-repay' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockedPut).not.toHaveBeenCalled();
  });

  it('shows the next attempt and enables auto-repay on confirm', async () => {
    mockedGet.mockResolvedValue({
      data: { enabled: false, nextAttempt: { at: '2030-03-10T07:00:00.000Z', amount: 11_750 } },
    });
    mockedPut.mockResolvedValue({
      data: { enabled: true, nextAttempt: { at: '2030-03-10T07:00:00.000Z', amount: 11_750 } },
    });

    render(<AutoRepayCard loanId={1} />, { wrapper: Wrapper });

    fireEvent.click(await screen.findByRole('switch', { name: 'Auto-repay' }));
    expect(await screen.findByText(/10 Mar/)).toBeInTheDocument();
    expect(screen.getByText(/11,750\.00/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));

    await waitFor(() => expect(mockedPut).toHaveBeenCalledWith('/loans/1/auto-repay', { enabled: true }));
    expect(await screen.findByText(/Next attempt:/)).toBeInTheDocument();
  });
});
