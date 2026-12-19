import { isPastDue, toDateString } from '../../lib/dates';
import { fromKobo, roundMoney } from '../../lib/money';
import type { Instalment, LoanRow } from './loan.types';
import { clock } from '../../lib/clock';

export interface InstalmentFeeState {
  accruedByInstalment: Map<number, number>;
  paidByInstalment: Map<number, number>;
}

export function parseSchedule(schedule: LoanRow['schedule']): Instalment[] {
  return typeof schedule === 'string' ? (JSON.parse(schedule) as Instalment[]) : schedule;
}

export function normaliseDate(value: string | Date | null): string | null {
  if (!value) {
    return null;
  }
  return value instanceof Date ? toDateString(value) : value;
}

export function presentLoanSummary(loan: LoanRow) {
  const feeOutstanding = roundMoney(loan.fee_accrued - loan.fee_paid);
  return {
    id: loan.id,
    reference: loan.reference,
    principal: loan.principal,
    totalRepayable: loan.total_repayable,
    amountPaid: loan.amount_paid,
    outstanding: roundMoney(loan.total_repayable - loan.amount_paid + feeOutstanding),
    fees: {
      accrued: loan.fee_accrued,
      paid: loan.fee_paid,
      outstanding: feeOutstanding,
    },
    tenureMonths: loan.tenure_months,
    status: loan.status,
    nextDueDate: normaliseDate(loan.next_due_date),
    disbursedAt: loan.disbursed_at,
  };
}

export function presentLoanDetail(loan: LoanRow, feeState?: InstalmentFeeState, now: Date = clock.now()) {
  const schedule = parseSchedule(loan.schedule);
  return {
    ...presentLoanSummary(loan),
    interestRate: loan.interest_rate,
    interest: loan.interest,
    closedAt: loan.closed_at,
    schedule: schedule.map((instalment) => {
      const interestKobo = Math.round(instalment.interest * 100);
      const principalKobo = Math.round(instalment.principal * 100);
      const paidKobo = Math.round(instalment.amountPaid * 100);
      const interestPaidKobo = Math.min(paidKobo, interestKobo);
      const principalPaidKobo = Math.min(principalKobo, Math.max(0, paidKobo - interestKobo));

      return {
        ...instalment,
        overdue: instalment.status !== 'paid' && isPastDue(instalment.dueDate, now),
        lateFee: fromKobo(feeState?.accruedByInstalment.get(instalment.number) ?? 0),
        lateFeePaid: fromKobo(feeState?.paidByInstalment.get(instalment.number) ?? 0),
        interestPaid: fromKobo(interestPaidKobo),
        principalPaid: fromKobo(principalPaidKobo),
      };
    }),
  };
}
