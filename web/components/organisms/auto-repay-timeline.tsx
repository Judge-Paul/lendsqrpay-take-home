'use client';

import { CalendarClock } from 'lucide-react';
import { Badge } from '@/components/atoms/badge';
import { Money } from '@/components/atoms/money';
import { Skeleton } from '@/components/atoms/skeleton';
import { EmptyState } from '@/components/molecules/empty-state';
import { ErrorState } from '@/components/molecules/error-state';
import { useAutoRepayAttempts } from '@/hooks/use-auto-repay';
import { formatDateTime } from '@/lib/format';
import type { AutoRepayResult } from '@/lib/types';

const RESULT: Record<AutoRepayResult, { label: string; variant: 'success' | 'warning' | 'secondary' | 'destructive' }> = {
  collected: { label: 'Collected', variant: 'success' },
  partial: { label: 'Partial', variant: 'warning' },
  nothing_collected: { label: 'Nothing collected', variant: 'secondary' },
  failed: { label: 'Failed', variant: 'destructive' },
};

const REASONS: Record<string, string> = {
  FULL_PAYMENT: 'Full payment',
  INSUFFICIENT_FUNDS: 'Insufficient wallet balance',
  NO_LONGER_DUE: 'Already settled',
  LOAN_CLOSED: 'Loan already repaid',
  AUTO_REPAY_DISABLED: 'Auto-repay was turned off',
  WALLET_FROZEN: 'Wallet is frozen',
  WALLET_NOT_FOUND: 'Wallet not found',
  LOAN_NOT_FOUND: 'Loan not found',
  INSTALMENT_NOT_FOUND: 'Instalment not found',
};

function reasonLabel(reason: string | null): string {
  if (!reason) {
    return 'No reason recorded';
  }
  return REASONS[reason] ?? reason.replaceAll('_', ' ').toLowerCase();
}

export function AutoRepayTimeline({ loanId }: { loanId: number }) {
  const attempts = useAutoRepayAttempts(loanId);

  return (
    <section className="rounded-2xl border">
      <h2 className="px-6 pt-5 pb-2 text-base font-semibold">Auto-repay attempts</h2>

      {attempts.isPending ? (
        <div className="space-y-3 p-6">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : attempts.isError ? (
        <ErrorState message="We could not load your Auto-repay attempts." onRetry={() => attempts.refetch()} />
      ) : attempts.data.length === 0 ? (
        <EmptyState
          icon={CalendarClock}
          title="No attempts yet"
          description="When we try to collect automatically, each attempt will appear here."
        />
      ) : (
        <ul className="divide-y">
          {attempts.data.map((attempt) => {
            const result = RESULT[attempt.result];
            return (
              <li key={attempt.id} className="flex items-start justify-between gap-4 px-6 py-4">
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-medium">{formatDateTime(attempt.scheduledAt)}</p>
                  <p className="text-[13px] text-muted-foreground">{reasonLabel(attempt.reason)}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                  <Badge variant={result.variant}>{result.label}</Badge>
                  <p className="text-sm font-medium">
                    <Money amount={attempt.amountCollected} />
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    of <Money amount={attempt.amountAttempted} />
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
