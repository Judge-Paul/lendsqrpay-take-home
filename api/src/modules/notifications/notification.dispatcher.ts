import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { logger } from '../../lib/logger';
import { sendPushToUser } from './push.service';

interface OutboxRow {
  id: number;
  event_key: string;
  user_id: number;
  type: string;
  payload: string | { title: string; body: string; data: Record<string, unknown> };
  attempts: number;
}

export interface DispatchResult {
  delivered: number;
  expired: number;
  retrying: number;
}

const VISIBILITY_TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 5;

async function claimNext(now: Date): Promise<OutboxRow | null> {
  return db.transaction(
    async (trx) => {
      const row = await trx<OutboxRow>('notification_outbox')
        .whereNull('processed_at')
        .where('available_at', '<=', now)
        .orderBy('id')
        .forUpdate()
        .skipLocked()
        .first();
      if (!row) {
        return null;
      }
      await trx('notification_outbox')
        .where({ id: row.id })
        .update({ attempts: row.attempts + 1, available_at: new Date(now.getTime() + VISIBILITY_TIMEOUT_MS) });
      return row;
    },
    { isolationLevel: 'read committed' },
  );
}

export async function dispatchNotificationOutbox(
  options: { now?: Date; limit?: number } = {},
): Promise<DispatchResult> {
  const now = options.now ?? clock.now();
  const limit = options.limit ?? 50;
  const result: DispatchResult = { delivered: 0, expired: 0, retrying: 0 };

  for (let index = 0; index < limit; index += 1) {
    const row = await claimNext(now);
    if (!row) {
      break;
    }

    let delivery;
    try {
      delivery = await sendPushToUser(
        row.user_id,
        typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
      );
    } catch (error) {
      logger.error({ err: error, outboxId: row.id }, 'notification dispatch failed');
      await db('notification_outbox')
        .where({ id: row.id })
        .update({ last_error: error instanceof Error ? error.message.slice(0, 255) : 'Unknown error' });
      result.retrying += 1;
      continue;
    }

    result.delivered += delivery.delivered;
    result.expired += delivery.expired;

    const exhausted = row.attempts + 1 >= MAX_ATTEMPTS;
    if (delivery.delivered > 0 || delivery.expired > 0 || delivery.failed === 0 || exhausted) {
      await db('notification_outbox')
        .where({ id: row.id })
        .update({ processed_at: clock.now(), last_error: delivery.failed > 0 ? 'Some subscriptions failed' : null });
    } else {
      result.retrying += 1;
    }
  }

  return result;
}
