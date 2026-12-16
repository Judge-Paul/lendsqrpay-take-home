import { createHash, randomUUID } from 'node:crypto';
import { db, type Executor } from '../../db/knex';
import { redis } from '../../db/redis';
import { logger } from '../../lib/logger';

export interface StoredResponse {
  requestHash: string;
  status: number;
  body: unknown;
}

export type ClaimResult =
  | { type: 'owner' }
  | { type: 'stored'; response: StoredResponse }
  | { type: 'mismatch' }
  | { type: 'in-progress' };

export type IdempotencyLock =
  | { status: 'acquired'; token: string }
  | { status: 'busy' }
  | { status: 'unavailable' };

const LOCK_TTL_MS = 30_000;

export function hashRequest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function findStoredResponse(userId: number, key: string, conn: Executor = db) {
  const row = await conn('idempotency_keys')
    .where({ user_id: userId, idempotency_key: key })
    .whereNotNull('completed_at')
    .whereRaw('completed_at > (NOW(3) - INTERVAL 24 HOUR)')
    .orderBy('id', 'desc')
    .first<{ request_hash: string; response_status: number; response_body: unknown } | undefined>(
      'request_hash',
      'response_status',
      'response_body',
    );
  if (!row) {
    return undefined;
  }
  return {
    requestHash: row.request_hash,
    status: row.response_status,
    body: typeof row.response_body === 'string' ? JSON.parse(row.response_body) : row.response_body,
  } satisfies StoredResponse;
}

export async function claimResponse(
  conn: Executor,
  userId: number,
  key: string,
  requestHash: string,
): Promise<ClaimResult> {
  try {
    await conn('idempotency_keys').insert({
      user_id: userId,
      idempotency_key: key,
      request_hash: requestHash,
      response_status: 0,
      response_body: JSON.stringify({}),
      completed_at: null,
    });
    return { type: 'owner' };
  } catch (error) {
    if (!isDuplicateKey(error)) {
      throw error;
    }
  }

  const row = await conn('idempotency_keys')
    .where({ user_id: userId, idempotency_key: key })
    .forUpdate()
    .first<{
      id: number;
      request_hash: string;
      response_status: number;
      response_body: unknown;
      is_fresh: number | null;
    }>(
      'id',
      'request_hash',
      'response_status',
      'response_body',
      conn.raw('(completed_at > (NOW(3) - INTERVAL 24 HOUR)) AS is_fresh'),
    );

  if (!row) {
    throw new Error('Idempotency key disappeared while claiming it');
  }

  if (row.is_fresh) {
    if (row.request_hash !== requestHash) {
      return { type: 'mismatch' };
    }
    return {
      type: 'stored',
      response: {
        requestHash: row.request_hash,
        status: row.response_status,
        body: typeof row.response_body === 'string' ? JSON.parse(row.response_body) : row.response_body,
      },
    };
  }

  if (row.is_fresh === null) {
    return { type: 'in-progress' };
  }

  const recycled = await conn('idempotency_keys')
    .where({ id: row.id })
    .whereRaw('completed_at <= (NOW(3) - INTERVAL 24 HOUR)')
    .update({
      request_hash: requestHash,
      response_status: 0,
      response_body: JSON.stringify({}),
      completed_at: null,
    });

  return recycled === 1 ? { type: 'owner' } : { type: 'in-progress' };
}

export async function completeResponse(
  conn: Executor,
  userId: number,
  key: string,
  status: number,
  body: unknown,
): Promise<void> {
  const updated = await conn('idempotency_keys')
    .where({ user_id: userId, idempotency_key: key, response_status: 0 })
    .update({
      response_status: status,
      response_body: JSON.stringify(body),
      completed_at: conn.raw('CURRENT_TIMESTAMP(3)'),
    });

  if (updated !== 1) {
    throw new Error('Idempotency claim was lost before completion');
  }
}

export async function acquireIdempotencyLock(userId: number, key: string): Promise<IdempotencyLock> {
  const token = randomUUID();
  try {
    const result = await redis.set(lockKey(userId, key), token, 'PX', LOCK_TTL_MS, 'NX');
    return result === 'OK' ? { status: 'acquired', token } : { status: 'busy' };
  } catch (error) {
    logger.warn({ err: error }, 'idempotency lock unavailable, falling back to database');
    return { status: 'unavailable' };
  }
}

export async function releaseIdempotencyLock(userId: number, key: string, token: string): Promise<void> {
  try {
    await redis.eval(
      `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`,
      1,
      lockKey(userId, key),
      token,
    );
  } catch (error) {
    logger.warn({ err: error }, 'failed to release idempotency lock');
  }
}

function lockKey(userId: number, key: string): string {
  return `idem:transfer:${userId}:${key}`;
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ER_DUP_ENTRY';
}
