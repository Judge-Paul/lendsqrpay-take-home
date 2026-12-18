import { db } from '../db/knex';
import { clock } from '../lib/clock';
import { toBusinessDateString } from '../lib/dates';
import { logger } from '../lib/logger';

export async function markOverdueLoans(): Promise<number> {
  const today = toBusinessDateString(clock.now());
  const updated = await db('loans')
    .where('status', 'active')
    .whereNotNull('next_due_date')
    .whereRaw('next_due_date < ?', [today])
    .update({ status: 'overdue' });

  if (updated > 0) {
    logger.info({ updated }, 'loans marked overdue');
  }
  return updated;
}
