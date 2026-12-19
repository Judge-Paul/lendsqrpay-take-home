import { createHash } from 'node:crypto';
import request from 'supertest';
import { vi } from 'vitest';

vi.mock('web-push', () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: vi.fn(),
  },
}));

import webpush from 'web-push';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { dispatchNotificationOutbox } from '../../src/modules/notifications/notification.dispatcher';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();
const sendNotification = vi.mocked(webpush.sendNotification);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const ENDPOINT = 'https://push.example.test/subscription/abc';

describe('push notifications', () => {
  beforeEach(async () => {
    await resetDatabase();
    sendNotification.mockReset();
  });
  afterAll(closeConnections);

  it('stores and revokes a browser subscription', async () => {
    const borrower = await createUserWithWallet(0);

    const subscribed = await request(app)
      .post('/notifications/push/subscribe')
      .set(auth(borrower.token))
      .send({ endpoint: ENDPOINT, keys: { p256dh: 'p256dh-key', auth: 'auth-secret' } });
    expect(subscribed.status).toBe(201);

    const row = await db('push_subscriptions').where({ endpoint_hash: createHash('sha256').update(ENDPOINT).digest('hex') }).first();
    expect(row.user_id).toBe(borrower.user.id);
    expect(row.revoked_at).toBeNull();

    const unsubscribed = await request(app)
      .post('/notifications/push/unsubscribe')
      .set(auth(borrower.token))
      .send({ endpoint: ENDPOINT });
    expect(unsubscribed.status).toBe(200);

    const revoked = await db('push_subscriptions').where({ id: row.id }).first();
    expect(revoked.revoked_at).not.toBeNull();
  });

  it('dispatches an outbox event to the borrower subscription', async () => {
    const borrower = await createUserWithWallet(0);
    await db('push_subscriptions').insert({
      user_id: borrower.user.id,
      endpoint: ENDPOINT,
      endpoint_hash: createHash('sha256').update(ENDPOINT).digest('hex'),
      p256dh: 'p256dh-key',
      auth: 'auth-secret',
    });
    await db('notification_outbox').insert({
      event_key: 'auto-repay-attempt:1',
      user_id: borrower.user.id,
      type: 'auto_repay_attempt',
      payload: JSON.stringify({ title: 'Auto-repay', body: 'Collected', data: { url: '/loans/1#auto-repay' } }),
    });

    sendNotification.mockResolvedValue({} as never);
    const result = await dispatchNotificationOutbox();

    expect(result.delivered).toBe(1);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    const [subscription, payload] = sendNotification.mock.calls[0]!;
    expect((subscription as { endpoint: string }).endpoint).toBe(ENDPOINT);
    expect(JSON.parse(payload as string)).toMatchObject({ title: 'Auto-repay', body: 'Collected' });

    const outbox = await db('notification_outbox').where({ event_key: 'auto-repay-attempt:1' }).first();
    expect(outbox.processed_at).not.toBeNull();
  });

  it('revokes a subscription the push service reports as gone', async () => {
    const borrower = await createUserWithWallet(0);
    await db('push_subscriptions').insert({
      user_id: borrower.user.id,
      endpoint: ENDPOINT,
      endpoint_hash: createHash('sha256').update(ENDPOINT).digest('hex'),
      p256dh: 'p256dh-key',
      auth: 'auth-secret',
    });
    await db('notification_outbox').insert({
      event_key: 'auto-repay-attempt:2',
      user_id: borrower.user.id,
      type: 'auto_repay_attempt',
      payload: JSON.stringify({ title: 'Auto-repay', body: 'Collected', data: {} }),
    });

    sendNotification.mockRejectedValue(Object.assign(new Error('gone'), { statusCode: 410 }));
    const result = await dispatchNotificationOutbox();

    expect(result.expired).toBe(1);
    const subscription = await db('push_subscriptions').where({ endpoint_hash: createHash('sha256').update(ENDPOINT).digest('hex') }).first();
    expect(subscription.revoked_at).not.toBeNull();
  });
});
