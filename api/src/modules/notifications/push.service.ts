import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { config } from '../../config';
import { db } from '../../db/knex';
import { clock } from '../../lib/clock';
import { BusinessRuleError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import type { AuthenticatedUser } from '../auth/auth.types';

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent?: string | null;
}

interface StoredSubscription {
  id: number;
  user_id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushDeliveryResult {
  delivered: number;
  expired: number;
  failed: number;
}

export function getPushPublicKey(): string | null {
  return config.webPush.enabled ? config.webPush.publicKey : null;
}

function endpointHash(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex');
}

function isDuplicateEntry(error: unknown): boolean {
  const candidate = error as { code?: string; errno?: number };
  return candidate.code === 'ER_DUP_ENTRY' || candidate.errno === 1062;
}

export async function savePushSubscription(
  user: AuthenticatedUser,
  input: PushSubscriptionInput,
): Promise<void> {
  if (!config.webPush.enabled) {
    throw new BusinessRuleError('WEB_PUSH_DISABLED', 'Browser notifications are not configured');
  }

  const now = clock.now();
  const values = {
    user_id: user.id,
    endpoint: input.endpoint,
    endpoint_hash: endpointHash(input.endpoint),
    p256dh: input.keys.p256dh,
    auth: input.keys.auth,
    user_agent: input.userAgent ?? null,
    last_seen_at: now,
    revoked_at: null,
  };

  try {
    await db('push_subscriptions').insert({ ...values, created_at: now });
  } catch (error) {
    if (!isDuplicateEntry(error)) {
      throw error;
    }
    await db('push_subscriptions').where({ endpoint_hash: values.endpoint_hash }).update(values);
  }
}

export async function removePushSubscription(user: AuthenticatedUser, endpoint: string): Promise<void> {
  await db('push_subscriptions')
    .where({ endpoint_hash: endpointHash(endpoint), user_id: user.id })
    .update({ revoked_at: clock.now() });
}

export async function sendPushToUser(
  userId: number,
  payload: { title: string; body: string; data: Record<string, unknown> },
): Promise<PushDeliveryResult> {
  const result: PushDeliveryResult = { delivered: 0, expired: 0, failed: 0 };
  if (!config.webPush.enabled) {
    return result;
  }

  webpush.setVapidDetails(config.webPush.subject, config.webPush.publicKey, config.webPush.privateKey);
  const subscriptions = await db<StoredSubscription>('push_subscriptions')
    .where({ user_id: userId })
    .whereNull('revoked_at')
    .select('id', 'endpoint', 'p256dh', 'auth');

  for (const subscription of subscriptions) {
    try {
      await webpush.sendNotification(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        JSON.stringify(payload),
        { TTL: 3_600 },
      );
      result.delivered += 1;
    } catch (error) {
      const statusCode = (error as { statusCode?: number }).statusCode;
      if (statusCode === 404 || statusCode === 410) {
        await db('push_subscriptions').where({ id: subscription.id }).update({ revoked_at: clock.now() });
        result.expired += 1;
      } else {
        result.failed += 1;
        logger.warn({ err: error, subscriptionId: subscription.id }, 'web push delivery failed');
      }
    }
  }

  return result;
}
