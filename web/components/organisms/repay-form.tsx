'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/atoms/button';
import { Input } from '@/components/atoms/input';
import { Spinner } from '@/components/atoms/spinner';
import { FormField } from '@/components/molecules/form-field';
import { useRepayLoan } from '@/hooks/use-loans';
import { formatNaira } from '@/lib/format';
import type { LoanDetail } from '@/lib/types';

export function RepayForm({ loan }: { loan: LoanDetail }) {
  const repay = useRepayLoan(loan.id);
  const nextInstalment = loan.schedule.find(
    (instalment) => instalment.status !== 'paid' || (instalment.lateFee ?? 0) > (instalment.lateFeePaid ?? 0),
  );
  const suggested = nextInstalment
    ? Math.round(
        ((nextInstalment.amount - nextInstalment.amountPaid) +
          ((nextInstalment.lateFee ?? 0) - (nextInstalment.lateFeePaid ?? 0))) *
          100,
      ) / 100
    : loan.outstanding;
  const [amount, setAmount] = useState(suggested.toFixed(2));
  const [error, setError] = useState<string>();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      setError('Enter an amount to repay');
      return;
    }
    if (value > loan.outstanding) {
      setError(`You only owe ${formatNaira(loan.outstanding)}`);
      return;
    }
    setError(undefined);
    repay.mutate(Math.round(value * 100) / 100, {
      onSuccess: (result) => toast.success(`Repayment of ${formatNaira(result.amount)} received`),
      onError: (mutationError) => toast.error(mutationError.message),
    });
  };

  return (
    <form onSubmit={submit} noValidate className="grid gap-5 rounded-2xl border p-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">Make a repayment</h2>
        <p className="text-sm text-muted-foreground">Paid from your wallet balance.</p>
      </div>
      <FormField id="repay-amount" label="Amount" error={error}>
        <Input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
      </FormField>
      <div className="flex flex-wrap gap-2">
        {nextInstalment ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => setAmount(suggested.toFixed(2))}>
            Next instalment
          </Button>
        ) : null}
        <Button type="button" variant="secondary" size="sm" onClick={() => setAmount(loan.outstanding.toFixed(2))}>
          Pay in full
        </Button>
      </div>
      <Button type="submit" size="lg" variant="brand" disabled={repay.isPending}>
        {repay.isPending ? <Spinner /> : null}
        Repay {Number(amount) > 0 ? formatNaira(Number(amount)) : ''}
      </Button>
    </form>
  );
}
