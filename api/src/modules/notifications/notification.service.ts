import type { Knex } from 'knex';
import { config } from '../../config';
import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { NotFoundError } from '../../lib/errors';
import type { AuthenticatedUser } from '../auth/auth.types';
import type { AutoRepayAttemptRow, AutoRepayResult } from '../auto-repay/auto-repay.types';
import {
  countUnread,
  insertNotification,
  listNotifications,
  markAllRead,
  markRead,
} from './notifications.repository';

interface NotifyInput {
  userId: number;
  type: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  dedupeKey: string;
}

export async function notify(conn: Knex | Knex.Transaction, input: NotifyInput): Promise<void> {
  const inserted = await insertNotification(conn, {
    user_id: input.userId,
    type: input.type,
    title: input.title,
    body: input.body,
    data: input.data,
    dedupe_key: input.dedupeKey,
  });

  if (!inserted || !config.webPush.enabled) {
    return;
  }

  try {
    await conn('notification_outbox').insert({
      event_key: input.dedupeKey,
      user_id: input.userId,
      type: input.type,
      payload: JSON.stringify({ title: input.title, body: input.body, data: input.data }),
    });
  } catch (error) {
    const candidate = error as { code?: string; errno?: number };
    if (candidate.code !== 'ER_DUP_ENTRY' && candidate.errno !== 1062) {
      throw error;
    }
  }
}

function attemptMessage(result: AutoRepayResult, amountCollected: number): { title: string; body: string } {
  switch (result) {
    case 'collected':
      return {
        title: 'Auto-repay collected your instalment',
        body: `We collected NGN ${amountCollected.toFixed(2)} from your wallet.`,
      };
    case 'partial':
      return {
        title: 'Auto-repay made a partial collection',
        body: `We collected NGN ${amountCollected.toFixed(2)}. We will try again for the rest.`,
      };
    case 'nothing_collected':
      return {
        title: 'Auto-repay could not collect',
        body: 'Your wallet did not have enough for this attempt. We will try again.',
      };
    default:
      return {
        title: 'Auto-repay attempt failed',
        body: 'We could not complete this auto-repay attempt. We will retry if your loan is still open.',
      };
  }
}

export async function notifyAttempt(
  conn: Knex.Transaction,
  attempt: AutoRepayAttemptRow,
  result: AutoRepayResult,
  amountCollected: number,
  reason: string | null,
): Promise<void> {
  const message = attemptMessage(result, amountCollected);
  await notify(conn, {
    userId: attempt.user_id,
    type: 'auto_repay_attempt',
    title: message.title,
    body: message.body,
    data: {
      loanId: attempt.loan_id,
      attemptId: attempt.id,
      result,
      reason,
      amountCollected,
      url: `/loans/${attempt.loan_id}#auto-repay`,
    },
    dedupeKey: `auto-repay-attempt:${attempt.id}`,
  });
}

export async function getNotifications(user: AuthenticatedUser, page: number, limit: number) {
  const rows = await listNotifications(user.id, page, limit);
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    data: typeof row.data === 'string' ? JSON.parse(row.data) : row.data,
    readAt: row.read_at,
    createdAt: row.created_at,
  }));
}

export async function getUnreadCount(user: AuthenticatedUser) {
  return { unread: await countUnread(user.id) };
}

export async function readNotification(user: AuthenticatedUser, id: number) {
  const updated = await markRead(db, user.id, id, clock.now());
  if (updated === 0) {
    throw new NotFoundError('Notification');
  }
  return { id, read: true };
}

export async function readAllNotifications(user: AuthenticatedUser) {
  return { updated: await markAllRead(db, user.id, clock.now()) };
}

