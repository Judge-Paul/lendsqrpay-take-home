'use client';

import { useState } from 'react';
import { Money } from '@/components/atoms/money';
import { Skeleton } from '@/components/atoms/skeleton';
import { Switch } from '@/components/atoms/switch';
import { ConfirmDialog } from '@/components/molecules/confirm-dialog';
import { ErrorState } from '@/components/molecules/error-state';
import { useAutoRepay, useSetAutoRepay } from '@/hooks/use-auto-repay';
import { ApiError } from '@/lib/api-client';
import { formatDateTime, formatNaira } from '@/lib/format';

export function AutoRepayCard({ loanId }: { loanId: number }) {
  const settings = useAutoRepay(loanId);
  const setAutoRepay = useSetAutoRepay(loanId);
  const [pendingToggle, setPendingToggle] = useState<boolean | null>(null);

  if (settings.isError) {
    if (settings.error instanceof ApiError && settings.error.status === 404) {
      return null;
    }
    return (
      <section className="rounded-2xl border">
        <ErrorState message="We could not load Auto-repay." onRetry={() => settings.refetch()} />
      </section>
    );
  }

  if (settings.isPending) {
    return (
      <section className="grid gap-4 rounded-2xl border p-6">
        <Skeleton className="h-6 w-36" />
        <Skeleton className="h-10 w-full" />
      </section>
    );
  }

  const enabled = settings.data?.enabled ?? false;
  const next = settings.data?.nextAttempt ?? null;
  const inProgress = enabled && next !== null && new Date(next.at).getTime() <= Date.now();

  return (
    <section id="auto-repay" className="grid gap-4 rounded-2xl border p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold">Auto-repay</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Let us collect your instalment from your wallet automatically.
          </p>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={setPendingToggle}
          disabled={setAutoRepay.isPending}
          label="Auto-repay"
        />
      </div>

      {enabled ? (
        <p className="text-sm">
          {inProgress ? (
            'An automatic collection is in progress.'
          ) : next ? (
            <>
              Next attempt: <strong>{formatDateTime(next.at)}</strong> · <Money amount={next.amount} />
            </>
          ) : (
            'No attempt scheduled right now.'
          )}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">Automatic collection is off for this loan.</p>
      )}

      {setAutoRepay.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {setAutoRepay.error.message}
        </p>
      ) : null}

      <ConfirmDialog
        open={pendingToggle !== null}
        title={pendingToggle ? 'Turn on Auto-repay?' : 'Turn off Auto-repay?'}
        confirmLabel={pendingToggle ? 'Turn on' : 'Turn off'}
        pending={setAutoRepay.isPending}
        onCancel={() => setPendingToggle(null)}
        onConfirm={() => {
          if (pendingToggle === null) {
            return;
          }
          setAutoRepay.mutate(pendingToggle, { onSuccess: () => setPendingToggle(null) });
        }}
        description={
          pendingToggle ? (
            next ? (
              <>
                We will collect <strong>{formatNaira(next.amount)}</strong> from your wallet on{' '}
                <strong>{formatDateTime(next.at)}</strong> (Africa/Lagos), and on later attempt times
                until the instalment is cleared.
              </>
            ) : (
              'We will collect your instalment automatically when it is due.'
            )
          ) : (
            'Future automatic collections will stop. An attempt already in progress will still complete.'
          )
        }
      />
    </section>
  );
}
