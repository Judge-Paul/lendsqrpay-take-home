import type { Knex } from 'knex';
import { db } from '../../db/knex';
import { toDateOnly } from '../../lib/dates';
import { toKobo } from '../../lib/money';
import type { LoanRow } from '../loans/loan.types';
import type { LateFeePolicy } from './late-fee.policy';

export type Executor = Knex | Knex.Transaction;

export interface FeeAccrualRow {
  id: number;
  loan_id: number;
  instalment_number: number;
  business_date: string | Date;
  fee_kind: 'late_fee';
  rule_version: number;
  days_overdue: number;
  basis_amount: number;
  fee_accrued_before: number;
  loan_fee_accrued_before: number;
  fee_raw: number;
  fee_amount: number;
  cap_amount: number | null;
  policy_params: string | LateFeePolicy;
  input_hash: string;
  origin: 'job' | 'settlement';
  reference: string;
  created_at: Date;
}

export interface FeeState {
  accruedByInstalment: Map<number, number>;
  paidByInstalment: Map<number, number>;
  unappliedKobo: number;
}

export function listFeeAccruals(loanId: number, conn: Executor = db): Promise<FeeAccrualRow[]> {
  return conn<FeeAccrualRow>('loan_fee_accruals')
    .where('loan_id', loanId)
    .orderBy([{ column: 'instalment_number' }, { column: 'business_date' }, { column: 'id' }]);
}

export async function sumFeeAccrualsByInstalment(
  loanId: number,
  conn: Executor,
): Promise<Map<number, number>> {
  const rows = (await conn('loan_fee_accruals')
    .where('loan_id', loanId)
    .groupBy('instalment_number')
    .select('instalment_number')
    .sum({ total: 'fee_amount' })) as Array<{ instalment_number: number; total: number | string | null }>;

  return new Map(rows.map((row) => [Number(row.instalment_number), toKobo(Number(row.total ?? 0))]));
}

export function deriveFeeState(accruals: FeeAccrualRow[], feePaid: number): FeeState {
  const accruedByInstalment = new Map<number, number>();
  for (const row of accruals) {
    const accrued = accruedByInstalment.get(row.instalment_number) ?? 0;
    accruedByInstalment.set(row.instalment_number, accrued + toKobo(row.fee_amount));
  }

  const ordered = [...accruals].sort((left, right) => {
    if (left.instalment_number !== right.instalment_number) {
      return left.instalment_number - right.instalment_number;
    }
    const leftDate = toDateOnly(left.business_date) ?? '';
    const rightDate = toDateOnly(right.business_date) ?? '';
    return leftDate.localeCompare(rightDate) || left.id - right.id;
  });

  let remaining = toKobo(feePaid);
  const paidByInstalment = new Map<number, number>();
  for (const row of ordered) {
    if (remaining <= 0) {
      break;
    }
    const applied = Math.min(remaining, toKobo(row.fee_amount));
    paidByInstalment.set(row.instalment_number, (paidByInstalment.get(row.instalment_number) ?? 0) + applied);
    remaining -= applied;
  }

  return { accruedByInstalment, paidByInstalment, unappliedKobo: remaining };
}

export async function loadFeeState(loan: LoanRow, conn: Executor = db): Promise<FeeState> {
  return deriveFeeState(await listFeeAccruals(loan.id, conn), loan.fee_paid);
}

export function feeOutstandingByInstalment(state: FeeState): Map<number, number> {
  const outstanding = new Map<number, number>();
  for (const [instalment, accrued] of state.accruedByInstalment) {
    const due = accrued - (state.paidByInstalment.get(instalment) ?? 0);
    if (due > 0) {
      outstanding.set(instalment, due / 100);
    }
  }
  return outstanding;
}
