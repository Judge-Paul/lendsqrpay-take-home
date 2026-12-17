import request from 'supertest';
import { vi } from 'vitest';

const gate = vi.hoisted(() => {
  let armed = false;
  let creditPaused = false;
  let markCredit!: () => void;
  let releaseCredit!: () => void;
  let markLockAttempt!: () => void;

  const creditReached = new Promise<void>((resolve) => {
    markCredit = resolve;
  });
  const creditReleased = new Promise<void>((resolve) => {
    releaseCredit = resolve;
  });
  const lockAttempted = new Promise<void>((resolve) => {
    markLockAttempt = resolve;
  });

  return {
    arm: () => {
      armed = true;
    },
    isArmed: () => armed,
    isCreditPaused: () => creditPaused,
    waitForCredit: () => creditReached,
    waitForRelease: () => creditReleased,
    waitForLockAttempt: () => lockAttempted,
    markCredit: () => {
      creditPaused = true;
      markCredit();
    },
    markLockAttempt: () => markLockAttempt(),
    release: () => {
      creditPaused = false;
      releaseCredit();
    },
  };
});

vi.mock('../../src/modules/wallets/wallet.repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/wallets/wallet.repository')>();
  return {
    ...actual,
    creditWallet: vi.fn(async (...args: Parameters<typeof actual.creditWallet>) => {
      await actual.creditWallet(...args);
      if (gate.isArmed()) {
        gate.markCredit();
        await gate.waitForRelease();
      }
    }),
    lockWalletById: vi.fn(async (...args: Parameters<typeof actual.lockWalletById>) => {
      if (gate.isArmed() && gate.isCreditPaused()) {
        gate.markLockAttempt();
      }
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
import { processFundingEvent } from '../../src/modules/webhooks/funding.service';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();

describe('LP-110 repayment/funding lock order', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('does not deadlock a manual repayment while salary funding auto-collects', async () => {
    const borrower = await createUserWithWallet(0);
    const loan = await request(app)
      .post('/loans')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ principal: 60_000, tenureMonths: 3 });
    const loanId = loan.body.data.id as number;
    await db('loans')
      .where({ id: loanId })
      .update({ status: 'overdue', next_due_date: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) });

    gate.arm();

    const funding = processFundingEvent({
      event: 'collection.successful',
      data: {
        reference: 'SALARY-LP110-001',
        accountNumber: borrower.accountNumber,
        amount: 20_000,
        currency: 'NGN',
        sender: { name: 'Employer', bank: 'GTBank' },
        paidAt: new Date().toISOString(),
      },
    });

    await gate.waitForCredit();

    const repayment = request(app)
      .post(`/loans/${loanId}/repayments`)
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ amount: 5_000 })
      .then((response) => response);

    await gate.waitForLockAttempt();
    gate.release();

    const [fundingResult, repaymentResult] = await Promise.allSettled([funding, repayment]);

    expect(repaymentResult.status).toBe('fulfilled');
    if (repaymentResult.status === 'fulfilled') {
      expect(repaymentResult.value.status).toBe(201);
    }
    expect(fundingResult.status).toBe('fulfilled');
  });
});
