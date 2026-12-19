import type { Knex } from 'knex';
import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { toBusinessDateString } from '../../lib/dates';
import { BusinessRuleError, NotFoundError } from '../../lib/errors';
import { generateReference } from '../../lib/ids';
import { roundMoney } from '../../lib/money';
import type { AuthenticatedUser } from '../auth/auth.types';
import { feeOutstandingByInstalment, loadFeeState } from '../fees/fee.repository';
import { ensureFeesCurrent } from '../fees/fee.service';
import { parseSchedule } from '../loans/loan.presenter';
import type { LoanRow } from '../loans/loan.types';
import { allocateRepaymentWithFees, nextDueDate } from '../loans/schedule';
import type { RepaymentInput } from '../loans/loan.schemas';
import { getLoan } from '../loans/loan.service';
import { insertLedgerEntries } from '../wallets/ledger.repository';
import { lockWalletById, setWalletBalance, type WalletRow } from '../wallets/wallet.repository';

export type RepaymentSource = 'manual' | 'auto_collect';

export interface SettlementResult {
  reference: string;
  feeAllocated: number;
  interestAllocated: number;
  principalAllocated: number;
}

export async function settleLoan(
  trx: Knex.Transaction,
  loan: LoanRow,
  wallet: WalletRow,
  amount: number,
  source: RepaymentSource,
): Promise<SettlementResult> {
  const paidAt = clock.now();
  const schedule = parseSchedule(loan.schedule);
  const feeState = await loadFeeState(loan, trx);
  const allocation = allocateRepaymentWithFees(schedule, amount, paidAt, feeOutstandingByInstalment(feeState));

  if (roundMoney(allocation.allocated) < roundMoney(amount)) {
    throw new BusinessRuleError('REPAYMENT_EXCEEDS_OUTSTANDING', 'The repayment is more than the outstanding balance');
  }

  const amountPaid = roundMoney(loan.amount_paid + allocation.interestAllocated + allocation.principalAllocated);
  const feePaid = roundMoney(loan.fee_paid + allocation.feeAllocated);
  const principalOutstanding = roundMoney(loan.total_repayable - amountPaid);
  const feeOutstanding = roundMoney(loan.fee_accrued - feePaid);
  const fullyRepaid = principalOutstanding <= 0 && feeOutstanding <= 0;
  const upcoming = nextDueDate(allocation.schedule);
  const today = toBusinessDateString(paidAt);
  const status = fullyRepaid
    ? 'closed'
    : loan.status === 'overdue' && feeOutstanding <= 0 && upcoming && upcoming > today
      ? 'active'
      : loan.status;
  const reference = generateReference('RPY');

  await setWalletBalance(wallet.id, roundMoney(wallet.balance - amount), trx);
  await insertLedgerEntries(
    [
      {
        wallet_id: wallet.id,
        direction: 'debit',
        amount,
        category: 'loan_repayment',
        reference,
        narration: source === 'auto_collect' ? `Auto-collection for loan ${loan.reference}` : `Repayment for loan ${loan.reference}`,
      },
    ],
    trx,
  );
  await trx('repayments').insert({
    reference,
    loan_id: loan.id,
    wallet_id: wallet.id,
    amount,
    source,
    fee_amount: allocation.feeAllocated,
  });
  await trx('loans')
    .where({ id: loan.id })
    .update({
      schedule: JSON.stringify(allocation.schedule),
      amount_paid: amountPaid,
      fee_paid: feePaid,
      next_due_date: fullyRepaid ? null : upcoming,
      status,
      closed_at: fullyRepaid ? paidAt : null,
    });

  return {
    reference,
    feeAllocated: allocation.feeAllocated,
    interestAllocated: allocation.interestAllocated,
    principalAllocated: allocation.principalAllocated,
  };
}

export async function repayLoan(user: AuthenticatedUser, loanId: number, input: RepaymentInput) {
  await ensureFeesCurrent(loanId);

  const settlement = await db.transaction(
    async (trx) => {
      const wallet = await lockWalletById(user.walletId, trx);
      if (!wallet) {
        throw new NotFoundError('Wallet');
      }

      const loan = await trx<LoanRow>('loans').where({ id: loanId, user_id: user.id }).forUpdate().first();
      if (!loan || loan.wallet_id !== wallet.id) {
        throw new NotFoundError('Loan');
      }
      if (loan.status === 'closed') {
        throw new BusinessRuleError('LOAN_CLOSED', 'This loan is already fully repaid');
      }

      const feeOutstanding = roundMoney(loan.fee_accrued - loan.fee_paid);
      const principalOutstanding = roundMoney(loan.total_repayable - loan.amount_paid);
      const totalOutstanding = roundMoney(principalOutstanding + feeOutstanding);
      if (input.amount > totalOutstanding) {
        throw new BusinessRuleError('OVERPAYMENT', `You only owe NGN ${totalOutstanding.toFixed(2)} on this loan`);
      }

      if (wallet.balance < input.amount) {
        throw new BusinessRuleError('INSUFFICIENT_FUNDS', 'Your wallet balance is too low for this repayment');
      }

      return settleLoan(trx, loan, wallet, input.amount, 'manual');
    },
    { isolationLevel: 'read committed' },
  );

  return { reference: settlement.reference, amount: input.amount, loan: await getLoan(user, loanId) };
}
