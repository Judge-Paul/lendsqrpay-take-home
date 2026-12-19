'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import type { AutoRepayAttempt, AutoRepaySettings } from '@/lib/types';

export function useAutoRepay(loanId: number) {
  return useQuery({
    queryKey: ['auto-repay', loanId],
    queryFn: async () => (await api.get<{ data: AutoRepaySettings }>(`/loans/${loanId}/auto-repay`)).data,
    retry: false,
    refetchInterval: (query) => {
      const next = query.state.data?.nextAttempt;
      if (!next) {
        return false;
      }
      return new Date(next.at).getTime() <= Date.now() ? 5_000 : 30_000;
    },
  });
}

export function useSetAutoRepay(loanId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean) =>
      (await api.put<{ data: AutoRepaySettings }>(`/loans/${loanId}/auto-repay`, { enabled })).data,
    onSuccess: (data) => {
      queryClient.setQueryData(['auto-repay', loanId], data);
      void queryClient.invalidateQueries({ queryKey: ['auto-repay-attempts', loanId] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications-unread'] });
      void queryClient.invalidateQueries({ queryKey: ['wallet'] });
      void queryClient.invalidateQueries({ queryKey: ['loan', loanId] });
      void queryClient.invalidateQueries({ queryKey: ['loans'] });
    },
  });
}

export function useAutoRepayAttempts(loanId: number) {
  return useQuery({
    queryKey: ['auto-repay-attempts', loanId],
    queryFn: async () =>
      (await api.get<{ data: AutoRepayAttempt[] }>(`/loans/${loanId}/auto-repay/attempts`)).data,
    refetchInterval: 15_000,
  });
}
