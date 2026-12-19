import { Money } from '@/components/atoms/money';
import { StatTile } from '@/components/molecules/stat-tile';
import { LoanStatusBadge } from '@/components/molecules/status-badge';
import { formatDate } from '@/lib/format';
import type { LoanDetail } from '@/lib/types';

export function LoanOverview({ loan }: { loan: LoanDetail }) {
  const progress = loan.totalRepayable > 0 ? Math.min(100, (loan.amountPaid / loan.totalRepayable) * 100) : 0;

  return (
    <section className="grid gap-6 rounded-2xl border p-6">
      <div className="flex items-center justify-between">
        <p className="text-[13px] text-muted-foreground">{loan.reference}</p>
        <LoanStatusBadge status={loan.status} />
      </div>
      <div className="grid gap-6 sm:grid-cols-3">
        <StatTile
          label="Outstanding"
          value={<Money amount={loan.outstanding} />}
          caption={
            loan.fees && loan.fees.outstanding > 0 ? (
              <>
                incl. <Money amount={loan.fees.outstanding} /> late fees
              </>
            ) : undefined
          }
        />
        <StatTile
          label="Repaid"
          value={<Money amount={loan.amountPaid} className="text-muted-foreground" />}
          caption={<>of <Money amount={loan.totalRepayable} /></>}
        />
        <StatTile
          label="Next due"
          value={<span className="text-2xl">{loan.nextDueDate ? formatDate(loan.nextDueDate) : '—'}</span>}
          caption={`${loan.tenureMonths} month plan · ${Math.round(loan.interestRate * 100)}% monthly`}
        />
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${progress}%` }} />
      </div>
    </section>
  );
}
