import { config } from '../../config';
import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { toBusinessDateString, toDateOnly } from '../../lib/dates';
import { BusinessRuleError, NotFoundError } from '../../lib/errors';
import { generateReference } from '../../lib/ids';
import { logger } from '../../lib/logger';
import { fromKobo, roundMoney } from '../../lib/money';
import type { AuthenticatedUser } from '../auth/auth.types';
import { deriveFeeState, listFeeAccruals, type FeeState } from '../fees/fee.repository';
import { ensureFeesCurrent } from '../fees/fee.service';
import { notifyAttempt } from '../notifications/notification.service';
import { parseSchedule } from '../loans/loan.presenter';
import type { Instalment, LoanRow } from '../loans/loan.types';
import { settleLoan } from '../repayments/repayment.service';
import { lockWalletById } from '../wallets/wallet.repository';
import { lagosSlot, latestEligibleSlot, nextEligibleSlot } from './auto-repay.policy';
import {
  attemptExistsForSlot,
  claimNextAttempt,
  finalizeAttempt,
  findSettings,
  insertPendingAttempt,
  listTerminalAttempts,
} from './auto-repay.repository';
import type {
  AutoRepayAttemptRow,
  AutoRepayAttemptView,
  AutoRepayResult,
  AutoRepaySettingsRow,
  AutoRepaySettingsView,
} from './auto-repay.types';

function feeOutstandingFor(state: FeeState, instalmentNumber: number): number {
  const accrued = state.accruedByInstalment.get(instalmentNumber) ?? 0;
  const paid = state.paidByInstalment.get(instalmentNumber) ?? 0;
  return fromKobo(Math.max(0, accrued - paid));
}

function isUncleared(instalment: Instalment, state: FeeState): boolean {
  const principalAndInterest = roundMoney(instalment.amount - instalment.amountPaid);
  return principalAndInterest > 0 || feeOutstandingFor(state, instalment.number) > 0;
}

async function requireOwnedLoan(user: AuthenticatedUser, loanId: number): Promise<LoanRow> {
  const loan = await db<LoanRow>('loans').where({ id: loanId, user_id: user.id }).first();
  if (!loan) {
    throw new NotFoundError('Loan');
  }
  return loan;
}

async function buildSettingsView(loan: LoanRow, enabled: boolean): Promise<AutoRepaySettingsView> {
  const now = clock.now();
  const today = toBusinessDateString(now);
  const schedule = parseSchedule(loan.schedule);
  const feeState = deriveFeeState(await listFeeAccruals(loan.id), loan.fee_paid);
  const target = schedule.find((instalment) => isUncleared(instalment, feeState));

  if (!target) {
    return { enabled, nextAttempt: null };
  }

  const amount = roundMoney(
    roundMoney(target.amount - target.amountPaid) + feeOutstandingFor(feeState, target.number),
  );

  let at: Date;
  if (target.dueDate > today) {
    at = lagosSlot(target.dueDate, 8);
  } else {
    const latest = latestEligibleSlot(target.dueDate, now);
    const alreadyAttempted = latest
      ? await attemptExistsForSlot(loan.id, target.number, latest)
      : undefined;
    at = latest && !alreadyAttempted ? now : nextEligibleSlot(target.dueDate, now);
  }

  return { enabled, nextAttempt: { at: at.toISOString(), amount } };
}

export async function getAutoRepaySettings(
  user: AuthenticatedUser,
  loanId: number,
): Promise<AutoRepaySettingsView> {
  const loan = await requireOwnedLoan(user, loanId);
  const settings = await findSettings(loanId);
  return buildSettingsView(loan, Boolean(settings?.enabled));
}

export async function setAutoRepay(
  user: AuthenticatedUser,
  loanId: number,
  enabled: boolean,
): Promise<AutoRepaySettingsView> {
  const loan = await requireOwnedLoan(user, loanId);
  if (loan.status === 'closed') {
    throw new BusinessRuleError('LOAN_CLOSED', 'This loan is already fully repaid');
  }

  const now = clock.now();
  await db.transaction(
    async (trx) => {
      const existing = await trx<AutoRepaySettingsRow>('auto_repay_settings')
        .where({ loan_id: loanId })
        .forUpdate()
        .first();

      if (!existing) {
        try {
          await trx('auto_repay_settings').insert({
            loan_id: loanId,
            user_id: user.id,
            enabled,
            enabled_at: enabled ? now : null,
            disabled_at: enabled ? null : now,
          });
          return;
        } catch (error) {
          const candidate = error as { code?: string; errno?: number };
          if (candidate.code !== 'ER_DUP_ENTRY' && candidate.errno !== 1062) {
            throw error;
          }
        }
      }

      const current = await trx<AutoRepaySettingsRow>('auto_repay_settings')
        .where({ loan_id: loanId })
        .forUpdate()
        .first();
      if (!current || Boolean(current.enabled) === enabled) {
        return;
      }
      await trx('auto_repay_settings')
        .where({ id: current.id })
        .update({
          enabled,
          enabled_at: enabled ? now : current.enabled_at,
          disabled_at: enabled ? null : now,
        });
    },
    { isolationLevel: 'read committed' },
  );

  return buildSettingsView(loan, enabled);
}

export async function listAutoRepayAttempts(
  user: AuthenticatedUser,
  loanId: number,
  page: number,
  limit: number,
): Promise<AutoRepayAttemptView[]> {
  await requireOwnedLoan(user, loanId);
  const rows = await listTerminalAttempts(loanId, page, limit);
  return rows.map((row) => ({
    id: row.id,
    scheduledAt: row.scheduled_for.toISOString(),
    amountAttempted: row.amount_attempted,
    amountCollected: row.amount_collected,
    result: row.result as AutoRepayResult,
    reason: row.reason,
  }));
}

async function enqueueDueAttempts(now: Date): Promise<number> {
  const today = toBusinessDateString(now);
  let enqueued = 0;
  let lastLoanId = 0;

  for (;;) {
    const rows = await db('auto_repay_settings as s')
      .join('loans as l', 'l.id', 's.loan_id')
      .where('s.enabled', 1)
      .whereIn('l.status', ['active', 'overdue'])
      .whereNotNull('l.next_due_date')
      .where('l.next_due_date', '<=', today)
      .where('s.loan_id', '>', lastLoanId)
      .orderBy('s.loan_id')
      .limit(200)
      .select(
        's.loan_id',
        's.user_id',
        'l.wallet_id',
        'l.schedule',
        'l.fee_accrued',
        'l.fee_paid',
        'l.fee_accrued_through',
      );

    if (rows.length === 0) {
      break;
    }

    for (const row of rows) {
      lastLoanId = Number(row.loan_id);

      if ((toDateOnly(row.fee_accrued_through) ?? '') < today) {
        try {
          await ensureFeesCurrent(Number(row.loan_id));
        } catch (error) {
          logger.warn({ err: error, loanId: row.loan_id }, 'auto-repay skipped: late fees not current');
          continue;
        }
      }

      const schedule = parseSchedule(row.schedule);
      const loanFeeOutstanding = roundMoney(Number(row.fee_accrued) - Number(row.fee_paid));
      const feeState =
        loanFeeOutstanding > 0
          ? deriveFeeState(await listFeeAccruals(Number(row.loan_id)), Number(row.fee_paid))
          : null;
      const target = schedule.find(
        (instalment) =>
          instalment.dueDate <= today &&
          (roundMoney(instalment.amount - instalment.amountPaid) > 0 ||
            (feeState !== null && feeOutstandingFor(feeState, instalment.number) > 0)),
      );
      if (!target) {
        continue;
      }

      const slot = latestEligibleSlot(target.dueDate, now);
      if (!slot) {
        continue;
      }

      if (await attemptExistsForSlot(Number(row.loan_id), target.number, slot)) {
        continue;
      }

      const inserted = await insertPendingAttempt(db, {
        reference: generateReference('AR'),
        loan_id: Number(row.loan_id),
        wallet_id: Number(row.wallet_id),
        user_id: Number(row.user_id),
        instalment_number: target.number,
        collection_day: toBusinessDateString(slot),
        scheduled_for: slot,
      });
      if (inserted) {
        enqueued += 1;
      }
    }
  }

  return enqueued;
}

async function collectOne(now: Date): Promise<boolean> {
  return db.transaction(
    async (trx) => {
      const attempt = await claimNextAttempt(trx, now);
      if (!attempt) {
        return false;
      }

      const finish = async (patch: Partial<AutoRepayAttemptRow>, result: AutoRepayResult) => {
        await finalizeAttempt(trx, attempt.id, { ...patch, result, finished_at: clock.now() });
        await notifyAttempt(trx, attempt, result, Number(patch.amount_collected ?? 0), patch.reason ?? null);
      };

      const settings = await trx<AutoRepaySettingsRow>('auto_repay_settings')
        .where({ loan_id: attempt.loan_id })
        .forUpdate()
        .first();
      if (!settings || !settings.enabled) {
        await finish({ amount_attempted: 0, amount_collected: 0, reason: 'AUTO_REPAY_DISABLED' }, 'failed');
        return true;
      }

      const wallet = await lockWalletById(attempt.wallet_id, trx);
      if (!wallet) {
        await finish({ reason: 'WALLET_NOT_FOUND' }, 'failed');
        return true;
      }
      if (wallet.status !== 'active') {
        await finish({ reason: 'WALLET_FROZEN' }, 'failed');
        return true;
      }

      const loan = await trx<LoanRow>('loans').where({ id: attempt.loan_id }).forUpdate().first();
      if (!loan || loan.wallet_id !== wallet.id) {
        await finish({ reason: 'LOAN_NOT_FOUND' }, 'failed');
        return true;
      }
      if (loan.status === 'closed') {
        await finish({ reason: 'LOAN_CLOSED' }, 'failed');
        return true;
      }

      const schedule = parseSchedule(loan.schedule);
      const target = schedule.find((instalment) => instalment.number === attempt.instalment_number);
      if (!target) {
        await finish({ reason: 'INSTALMENT_NOT_FOUND' }, 'failed');
        return true;
      }

      const feeState = deriveFeeState(await listFeeAccruals(loan.id, trx), loan.fee_paid);
      const due = roundMoney(
        roundMoney(target.amount - target.amountPaid) + feeOutstandingFor(feeState, target.number),
      );
      if (due <= 0) {
        await finish({ amount_attempted: 0, amount_collected: 0, reason: 'NO_LONGER_DUE' }, 'nothing_collected');
        return true;
      }

      const collectable = roundMoney(Math.min(wallet.balance, due));
      if (collectable <= 0) {
        await finish({ amount_attempted: due, amount_collected: 0, reason: 'INSUFFICIENT_FUNDS' }, 'nothing_collected');
        return true;
      }

      const settlement = await settleLoan(trx, loan, wallet, collectable, 'auto_collect');
      const result: AutoRepayResult = collectable >= due ? 'collected' : 'partial';
      await finish(
        {
          amount_attempted: due,
          amount_collected: collectable,
          fee_collected: settlement.feeAllocated,
          interest_collected: settlement.interestAllocated,
          principal_collected: settlement.principalAllocated,
          repayment_reference: settlement.reference,
          reason: result === 'collected' ? 'FULL_PAYMENT' : 'INSUFFICIENT_FUNDS',
        },
        result,
      );
      return true;
    },
    { isolationLevel: 'read committed' },
  );
}

async function collectLoop(now: Date, concurrency: number): Promise<number> {
  let collected = 0;
  const lane = async () => {
    for (;;) {
      const handled = await collectOne(now);
      if (!handled) {
        return;
      }
      collected += 1;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, lane));
  return collected;
}

export interface RunAutoRepayResult {
  enqueued: number;
  collected: number;
}

export async function runAutoRepay(options: { now?: Date; concurrency?: number } = {}): Promise<RunAutoRepayResult> {
  if (!config.autoRepay.enabled) {
    return { enqueued: 0, collected: 0 };
  }

  const now = options.now ?? clock.now();
  const enqueued = await enqueueDueAttempts(now);
  const collected = await collectLoop(now, options.concurrency ?? config.autoRepay.concurrency);
  return { enqueued, collected };
}
