import { createHash } from 'node:crypto';
import { createConnection } from 'mysql2/promise';
import type { Knex } from 'knex';
import { config } from '../../config';
import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { addCalendarDays, toBusinessDateString, toDateOnly } from '../../lib/dates';
import { ConflictError } from '../../lib/errors';
import { generateReference } from '../../lib/ids';
import { logger } from '../../lib/logger';
import { fromKobo, roundMoney, toKobo } from '../../lib/money';
import { parseSchedule } from '../loans/loan.presenter';
import type { LoanRow } from '../loans/loan.types';
import {
  dailyLateFeeKobo,
  daysOverdue,
  lateFeeCapKobo,
  resolveLateFeePolicy,
  unpaidPrincipalKobo,
} from './late-fee.policy';
import { sumFeeAccrualsByInstalment } from './fee.repository';

const FEE_KIND = 'late_fee';
const JOB_LOCK_NAME = 'lendsqrpay:accrue-late-fees';
const CHUNK_DAYS = 31;
const BATCH_SIZE = 200;

export interface AccrueLateFeesOptions {
  loanIds?: number[];
  throughDate?: string;
  maxDaysPerLoan?: number;
  origin?: 'job' | 'settlement';
  skipLock?: boolean;
}

export interface AccrueLateFeesResult {
  processedLoans: number;
  processedDays: number;
  feesInserted: number;
  feeTotal: number;
  duplicates: number;
  conflicts: number;
  errors: number;
  locked: boolean;
}

interface LoanAccrualSummary {
  days: number;
  inserted: number;
  feeTotal: number;
  duplicates: number;
  conflicts: number;
}

interface AccrualInsert {
  loan_id: number;
  instalment_number: number;
  business_date: string;
  fee_kind: 'late_fee';
  rule_version: number;
  days_overdue: number;
  basis_amount: number;
  fee_accrued_before: number;
  loan_fee_accrued_before: number;
  fee_raw: number;
  fee_amount: number;
  cap_amount: number;
  policy_params: string;
  input_hash: string;
  origin: 'job' | 'settlement';
  reference: string;
}

function isDuplicateEntry(error: unknown): boolean {
  const candidate = error as { code?: string; errno?: number };
  return candidate.code === 'ER_DUP_ENTRY' || candidate.errno === 1062;
}

async function withNamedLock<T>(name: string, work: () => Promise<T>): Promise<T | null> {
  const connection = await createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
  });

  try {
    const [rows] = await connection.query('SELECT GET_LOCK(?, 0) AS locked', [name]);
    const locked = Array.isArray(rows) && Number((rows[0] as { locked?: number } | undefined)?.locked ?? 0) === 1;
    if (!locked) {
      return null;
    }
    try {
      return await work();
    } finally {
      await connection.query('SELECT RELEASE_LOCK(?)', [name]);
    }
  } finally {
    await connection.end();
  }
}

async function insertAccrual(
  trx: Knex.Transaction,
  row: AccrualInsert,
  summary: LoanAccrualSummary,
): Promise<boolean> {
  try {
    await trx('loan_fee_accruals').insert(row);
    return true;
  } catch (error) {
    if (!isDuplicateEntry(error)) {
      throw error;
    }
    summary.duplicates += 1;
    const existing = await trx('loan_fee_accruals')
      .where({
        loan_id: row.loan_id,
        instalment_number: row.instalment_number,
        business_date: row.business_date,
        fee_kind: row.fee_kind,
      })
      .first<{ input_hash: string }>('input_hash');
    if (existing && existing.input_hash !== row.input_hash) {
      summary.conflicts += 1;
    }
    return false;
  }
}

async function accrueLoanChunk(
  loanId: number,
  throughDate: string,
  maxDays: number,
  origin: 'job' | 'settlement',
  summary: LoanAccrualSummary,
): Promise<{ done: boolean }> {
  return db.transaction(
    async (trx) => {
      const loan = await trx<LoanRow>('loans').where({ id: loanId }).forUpdate().first();
      if (!loan || loan.status === 'closed') {
        return { done: true };
      }

      const schedule = parseSchedule(loan.schedule);
      const cursor = toDateOnly(loan.fee_accrued_through);
      const firstUnpaidDue = schedule.reduce<string | null>((earliest, instalment) => {
        if (unpaidPrincipalKobo(instalment) <= 0) {
          return earliest;
        }
        return earliest === null || instalment.dueDate < earliest ? instalment.dueDate : earliest;
      }, null);
      const startDate = cursor
        ? addCalendarDays(cursor, 1)
        : firstUnpaidDue
          ? addCalendarDays(firstUnpaidDue, 1)
          : throughDate;

      if (startDate > throughDate) {
        if (cursor !== throughDate) {
          await trx('loans').where({ id: loanId }).update({ fee_accrued_through: throughDate });
        }
        return { done: true };
      }

      const endDate = addCalendarDays(startDate, maxDays - 1) < throughDate
        ? addCalendarDays(startDate, maxDays - 1)
        : throughDate;

      const prior = await sumFeeAccrualsByInstalment(loanId, trx);
      let insertedKobo = 0;
      let insertedCount = 0;
      let processedDays = 0;
      let lastDay = startDate;

      for (let day = startDate; day <= endDate; day = addCalendarDays(day, 1)) {
        const policy = resolveLateFeePolicy(day);
        for (const instalment of schedule) {
          if (instalment.dueDate >= day) {
            continue;
          }
          const basisKobo = unpaidPrincipalKobo(instalment);
          if (basisKobo <= 0) {
            continue;
          }
          const accruedBeforeKobo = prior.get(instalment.number) ?? 0;
          const capKobo = lateFeeCapKobo(toKobo(instalment.amount), policy);
          const capRemainingKobo = capKobo - accruedBeforeKobo;
          if (capRemainingKobo <= 0) {
            continue;
          }
          const rawKobo = dailyLateFeeKobo(basisKobo, policy);
          const appliedKobo = Math.min(rawKobo, capRemainingKobo);
          if (appliedKobo <= 0) {
            continue;
          }

          const inputHash = createHash('sha256')
            .update(
              `v1|${loanId}|${instalment.number}|${day}|${basisKobo}|${policy.version}|${policy.dailyRateBps}|${policy.capRatioBps}`,
            )
            .digest('hex');

          const inserted = await insertAccrual(
            trx,
            {
              loan_id: loanId,
              instalment_number: instalment.number,
              business_date: day,
              fee_kind: FEE_KIND,
              rule_version: policy.version,
              days_overdue: daysOverdue(instalment.dueDate, day),
              basis_amount: fromKobo(basisKobo),
              fee_accrued_before: fromKobo(accruedBeforeKobo),
              loan_fee_accrued_before: fromKobo(toKobo(loan.fee_accrued) + insertedKobo),
              fee_raw: fromKobo(rawKobo),
              fee_amount: fromKobo(appliedKobo),
              cap_amount: fromKobo(capRemainingKobo),
              policy_params: JSON.stringify(policy),
              input_hash: inputHash,
              origin,
              reference: generateReference('LF'),
            },
            summary,
          );

          if (inserted) {
            prior.set(instalment.number, accruedBeforeKobo + appliedKobo);
            insertedKobo += appliedKobo;
            insertedCount += 1;
          }
        }
        processedDays += 1;
        lastDay = day;
      }

      summary.days += processedDays;
      summary.inserted += insertedCount;
      summary.feeTotal = roundMoney(summary.feeTotal + fromKobo(insertedKobo));
      await trx('loans')
        .where({ id: loanId })
        .update({
          fee_accrued: fromKobo(toKobo(loan.fee_accrued) + insertedKobo),
          fee_accrued_through: lastDay,
        });
      return { done: lastDay >= throughDate };
    },
    { isolationLevel: 'read committed' },
  );
}

async function accrueLoan(
  loanId: number,
  throughDate: string,
  maxDays: number,
  origin: 'job' | 'settlement',
  summary: LoanAccrualSummary,
): Promise<void> {
  let processedDays = 0;
  while (processedDays < maxDays) {
    const chunk = await accrueLoanChunk(loanId, throughDate, Math.min(CHUNK_DAYS, maxDays - processedDays), origin, summary);
    processedDays = summary.days;
    if (chunk.done) {
      return;
    }
  }
}

export async function accrueLateFees(options: AccrueLateFeesOptions = {}): Promise<AccrueLateFeesResult> {
  const result: AccrueLateFeesResult = {
    processedLoans: 0,
    processedDays: 0,
    feesInserted: 0,
    feeTotal: 0,
    duplicates: 0,
    conflicts: 0,
    errors: 0,
    locked: false,
  };

  if (!config.fees.enabled) {
    return result;
  }

  const throughDate = options.throughDate ?? toBusinessDateString(clock.now());
  const maxDays = options.maxDaysPerLoan ?? 366;
  const origin = options.origin ?? 'job';

  const work = async () => {
    let lastId = 0;
    for (;;) {
      const query = db<LoanRow>('loans')
        .whereIn('status', ['active', 'overdue'])
        .where((builder) => builder.whereNull('fee_accrued_through').orWhere('fee_accrued_through', '<', throughDate))
        .orderBy('id')
        .limit(BATCH_SIZE)
        .select('id');

      if (options.loanIds) {
        query.whereIn('id', options.loanIds);
      } else {
        query.whereNotNull('next_due_date').where('next_due_date', '<', throughDate).where('id', '>', lastId);
      }

      const loans = await query;
      if (loans.length === 0) {
        break;
      }

      for (const loan of loans) {
        lastId = Number(loan.id);
        const summary: LoanAccrualSummary = { days: 0, inserted: 0, feeTotal: 0, duplicates: 0, conflicts: 0 };
        try {
          await accrueLoan(Number(loan.id), throughDate, maxDays, origin, summary);
          result.processedLoans += 1;
          result.processedDays += summary.days;
          result.feesInserted += summary.inserted;
          result.feeTotal = roundMoney(result.feeTotal + summary.feeTotal);
          result.duplicates += summary.duplicates;
          result.conflicts += summary.conflicts;
        } catch (error) {
          result.errors += 1;
          logger.error({ err: error, loanId: loan.id }, 'late fee accrual failed for loan');
        }
      }

      if (options.loanIds) {
        break;
      }
    }
  };

  if (options.skipLock) {
    await work();
    return result;
  }

  const locked = await withNamedLock(JOB_LOCK_NAME, async () => {
    await work();
    return true;
  });
  if (!locked) {
    result.locked = true;
  }
  return result;
}

export async function ensureFeesCurrent(loanId: number): Promise<void> {
  if (!config.fees.enabled) {
    return;
  }

  const today = toBusinessDateString(clock.now());
  const loan = await db<LoanRow>('loans').where({ id: loanId }).first('fee_accrued_through', 'status');
  if (!loan || loan.status === 'closed') {
    return;
  }

  const cursor = toDateOnly(loan.fee_accrued_through);
  if (cursor && cursor >= today) {
    return;
  }

  await accrueLateFees({ loanIds: [loanId], throughDate: today, maxDaysPerLoan: 7, origin: 'settlement', skipLock: true });

  const updated = await db<LoanRow>('loans').where({ id: loanId }).first('fee_accrued_through');
  if ((toDateOnly(updated?.fee_accrued_through) ?? '') < today) {
    throw new ConflictError('FEES_PENDING', 'Late fees are still being calculated; please retry shortly');
  }
}
