import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import { useLoan, useRepayLoan } from '@/hooks/use-loans';
import type { LoanDetail } from '@/lib/types';

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

import { api } from '@/lib/api-client';

function makeLoan(id: number): LoanDetail {
  return {
    id,
    reference: `LN-${id}`,
    principal: 100_000,
    totalRepayable: 115_000,
    amountPaid: 0,
    outstanding: 115_000,
    tenureMonths: 3,
    status: 'active',
    nextDueDate: '2026-01-01',
    disbursedAt: '2025-10-01T10:00:00.000Z',
    interestRate: 0.05,
    interest: 15_000,
    closedAt: null,
    schedule: [],
  };
}

function createWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('loan query cache', () => {
  it('does not reuse another loan detail when the loan id changes', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = makeLoan(1);
    const second = makeLoan(2);
    let releaseSecond!: () => void;
    const secondResponse = new Promise<{ data: LoanDetail }>((resolve) => {
      releaseSecond = () => resolve({ data: second });
    });

    vi.mocked(api.get).mockImplementation(((path: string) => {
      if (path === '/loans/1') {
        return Promise.resolve({ data: first });
      }
      if (path === '/loans/2') {
        return secondResponse;
      }
      return Promise.reject(new Error(`Unexpected path: ${path}`));
    }) as typeof api.get);

    const { result, rerender } = renderHook(({ loanId }) => useLoan(loanId), {
      initialProps: { loanId: 1 },
      wrapper: createWrapper(client),
    });

    await waitFor(() => expect(result.current.data?.id).toBe(1));

    rerender({ loanId: 2 });

    expect(result.current.data?.id).not.toBe(1);

    releaseSecond();
    await waitFor(() => expect(result.current.data?.id).toBe(2));
  });

  it('invalidates loan, wallet, and transaction queries after a repayment', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['loan', 1], makeLoan(1));
    client.setQueryData(['wallet'], { id: 1, balance: 100_000 });
    client.setQueryData(['transactions', 1, 10], []);
    vi.mocked(api.post).mockResolvedValue({
      data: { reference: 'RPY-1', amount: 1_000, loan: makeLoan(1) },
    } as never);

    const { result } = renderHook(() => useRepayLoan(1), {
      wrapper: createWrapper(client),
    });

    act(() => {
      result.current.mutate(1_000);
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(client.getQueryState(['loan', 1])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['wallet'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['transactions', 1, 10])?.isInvalidated).toBe(true);
  });
});
