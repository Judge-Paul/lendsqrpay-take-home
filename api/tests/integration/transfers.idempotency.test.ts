import request from 'supertest';
import { vi } from 'vitest';

const barrier = vi.hoisted(() => {
  let arrivals = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  return {
    async wait(): Promise<void> {
      arrivals += 1;
      if (arrivals === 2) {
        release();
      }
      await gate;
    },
  };
});

vi.mock('../../src/modules/idempotency/idempotency.repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/idempotency/idempotency.repository')>();
  return {
    ...actual,
    findStoredResponse: vi.fn(async (...args: Parameters<typeof actual.findStoredResponse>) => {
      const result = await actual.findStoredResponse(...args);
      if (!result) {
        await barrier.wait();
      }
      return result;
    }),
  };
});

import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

const app = createApp();

describe('LP-102 idempotency race', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('debits the sender once when the same Idempotency-Key is submitted concurrently', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);

    const send = () =>
      request(app)
        .post('/wallet/transfers')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('Idempotency-Key', 'lp-102-race-0001')
        .send({ accountNumber: receiver.accountNumber, amount: 5_000 });

    const [first, second] = await Promise.all([send(), send()]);

    expect(await walletBalance(sender.user.walletId)).toBe(14_975);
    expect(await walletBalance(receiver.user.walletId)).toBe(5_000);
    expect(await db('transfers').where({ sender_wallet_id: sender.user.walletId })).toHaveLength(1);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
  });
});
