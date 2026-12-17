import request from 'supertest';
import { vi } from 'vitest';

const gate = vi.hoisted(() => {
  let arrivals = 0;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });

  return {
    async wait(): Promise<void> {
      arrivals += 1;
      if (arrivals === 2) {
        release();
      }
      await released;
    },
  };
});

vi.mock('../../src/modules/wallets/wallet.repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/wallets/wallet.repository')>();
  return {
    ...actual,
    lockWalletById: vi.fn(async (...args: Parameters<typeof actual.lockWalletById>) => {
      await gate.wait();
      return actual.lockWalletById(...args);
    }),
  };
});

vi.mock('../../src/integrations/adjutor/karma.client', () => ({
  checkKarma: vi.fn(async (identity: string) => ({
    identity,
    blacklisted: false,
    reason: null,
    checkedAt: new Date().toISOString(),
  })),
}));

import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();

describe('LP-108 concurrent loan applications', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('allows only one open loan when the same user applies twice concurrently', async () => {
    const borrower = await createUserWithWallet(0);
    const apply = () =>
      request(app)
        .post('/loans')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ principal: 60_000, tenureMonths: 3 });

    const [first, second] = await Promise.all([apply(), apply()]);

    const openLoans = await db('loans')
      .where({ user_id: borrower.user.id })
      .whereIn('status', ['active', 'overdue']);

    expect(openLoans).toHaveLength(1);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
  });
});
