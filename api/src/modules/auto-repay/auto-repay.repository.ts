import type { Knex } from 'knex';
import { db, type Executor } from '../../db/knex';
import type { AutoRepayAttemptRow, AutoRepaySettingsRow } from './auto-repay.types';

export function findSettings(loanId: number, conn: Executor = db): Promise<AutoRepaySettingsRow | undefined> {
  return conn<AutoRepaySettingsRow>('auto_repay_settings').where({ loan_id: loanId }).first();
}

function isDuplicateEntry(error: unknown): boolean {
  const candidate = error as { code?: string; errno?: number };
  return candidate.code === 'ER_DUP_ENTRY' || candidate.errno === 1062;
}

export async function insertPendingAttempt(
  conn: Executor,
  values: {
    reference: string;
    loan_id: number;
    wallet_id: number;
    user_id: number;
    instalment_number: number;
    collection_day: string;
    scheduled_for: Date;
  },
): Promise<boolean> {
  try {
    await conn('auto_repay_attempts').insert(values);
    return true;
  } catch (error) {
    if (isDuplicateEntry(error)) {
      return false;
    }
    throw error;
  }
}

export function claimNextAttempt(trx: Knex.Transaction, now: Date): Promise<AutoRepayAttemptRow | undefined> {
  return trx<AutoRepayAttemptRow>('auto_repay_attempts')
    .whereNull('result')
    .where('scheduled_for', '<=', now)
    .orderBy([{ column: 'scheduled_for' }, { column: 'id' }])
    .forUpdate()
    .skipLocked()
    .first();
}

export async function finalizeAttempt(
  trx: Knex.Transaction,
  attemptId: number,
  patch: Partial<AutoRepayAttemptRow>,
): Promise<void> {
  const updated = await trx('auto_repay_attempts')
    .where({ id: attemptId })
    .whereNull('result')
    .update(patch);
  if (updated !== 1) {
    throw new Error(`Auto-repay attempt ${attemptId} was already finalized`);
  }
}

export function attemptExistsForSlot(
  loanId: number,
  instalmentNumber: number,
  scheduledFor: Date,
  conn: Executor = db,
): Promise<{ id: number } | undefined> {
  return conn('auto_repay_attempts')
    .where({ loan_id: loanId, instalment_number: instalmentNumber, scheduled_for: scheduledFor })
    .first('id');
}

export function listTerminalAttempts(loanId: number, page: number, limit: number) {
  return db<AutoRepayAttemptRow>('auto_repay_attempts')
    .where({ loan_id: loanId })
    .whereNotNull('result')
    .orderBy([{ column: 'scheduled_for', order: 'desc' }, { column: 'id', order: 'desc' }])
    .limit(limit)
    .offset((page - 1) * limit);
}
