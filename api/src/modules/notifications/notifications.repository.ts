import type { Knex } from 'knex';
import { db, type Executor } from '../../db/knex';

export interface NotificationRow {
  id: number;
  user_id: number;
  type: string;
  title: string;
  body: string;
  data: unknown;
  dedupe_key: string;
  read_at: Date | null;
  created_at: Date;
}

function isDuplicateEntry(error: unknown): boolean {
  const candidate = error as { code?: string; errno?: number };
  return candidate.code === 'ER_DUP_ENTRY' || candidate.errno === 1062;
}

export async function insertNotification(
  conn: Executor,
  values: {
    user_id: number;
    type: string;
    title: string;
    body: string;
    data: unknown;
    dedupe_key: string;
  },
): Promise<boolean> {
  try {
    await conn('notifications').insert({ ...values, data: values.data === null ? null : JSON.stringify(values.data) });
    return true;
  } catch (error) {
    if (!isDuplicateEntry(error)) {
      throw error;
    }
    return false;
  }
}

export function listNotifications(userId: number, page: number, limit: number): Promise<NotificationRow[]> {
  return db<NotificationRow>('notifications')
    .where({ user_id: userId })
    .orderBy('id', 'desc')
    .limit(limit)
    .offset((page - 1) * limit);
}

export async function countUnread(userId: number): Promise<number> {
  const row = await db('notifications').where({ user_id: userId }).whereNull('read_at').count<{ total: number }[]>({ total: '*' });
  return Number(row[0]?.total ?? 0);
}

export function markRead(conn: Knex | Knex.Transaction, userId: number, id: number, at: Date): Promise<number> {
  return conn('notifications').where({ id, user_id: userId }).whereNull('read_at').update({ read_at: at });
}

export function markAllRead(conn: Knex | Knex.Transaction, userId: number, at: Date): Promise<number> {
  return conn('notifications').where({ user_id: userId }).whereNull('read_at').update({ read_at: at });
}
