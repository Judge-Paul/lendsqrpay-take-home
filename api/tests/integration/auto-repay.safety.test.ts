import request from 'supertest';
import { vi } from 'vitest';

const gate = vi.hoisted(() => {
  let armed = false;
  let releaseFn: (() => void) | null = null;
  let releasePromise: Promise<void> = Promise.resolve();
  let claimedResolve: (() => void) | null = null;
  let claimedPromise: Promise<void> = Promise.resolve();

  return {
    arm() {
      armed = true;
      releasePromise = new Promise<void>((resolve) => {
        releaseFn = resolve;
      });
      claimedPromise = new Promise<void>((resolve) => {
        claimedResolve = resolve;
      });
    },
    isArmed: () => armed,
    markClaimed: () => claimedResolve?.(),
    waitForClaim: () => claimedPromise,
    waitForRelease: () => releasePromise,
    release() {
      armed = false;
      releaseFn?.();
    },
  };
});

const crash = vi.hoisted(() => ({ armed: false }));

vi.mock('../../src/integrations/adjutor/karma.client', () => ({
  checkKarma: vi.fn(async (identity: string) => ({
    identity,
    blacklisted: false,
    reason: null,
    checkedAt: new Date().toISOString(),
  })),
}));

vi.mock('../../src/modules/auto-repay/auto-repay.repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/auto-repay/auto-repay.repository')>();
  return {
    ...actual,
    claimNextAttempt: async (...args: Parameters<typeof actual.claimNextAttempt>) => {
      const attempt = await actual.claimNextAttempt(...args);
      if (attempt && gate.isArmed()) {
        gate.markClaimed();
        await gate.waitForRelease();
      }
      return attempt;
    },
  };
});

vi.mock('../../src/modules/wallets/ledger.repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/wallets/ledger.repository')>();
  return {
    ...actual,
    insertLedgerEntries: async (...args: Parameters<typeof actual.insertLedgerEntries>) => {
      if (crash.armed) {
        crash.armed = false;
        throw new Error('simulated crash after wallet debit');
      }
      return actual.insertLedgerEntries(...args);
    },
  };
});

import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { accrueLateFees } from '../../src/jobs/accrue-late-fees';
import { clock } from '../../src/lib/clock';
import { addCalendarDays, toBusinessDateString, toDateOnly } from '../../src/lib/dates';
import { runAutoRepay } from '../../src/modules/auto-repay/auto-repay.service';
import { parseSchedule } from '../../src/modules/loans/loan.presenter';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

const app = createApp();
const NOW = new Date('2026-03-10T07:05:00.000Z');
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function createLoan(balance: number, offsets: number[]) {
  const borrower = await createUserWithWallet(0);
  const created = await request(app)
    .post('/loans')
    .set(auth(borrower.token))
    .send({ principal: 30_000, tenureMonths: 3 });
  const loanId = created.body.data.id as number;

  const loan = await db('loans').where({ id: loanId }).first();
  const schedule = parseSchedule(loan.schedule);
  const today = toBusinessDateString(clock.now());
  schedule.forEach((instalment, index) => {
    instalment.dueDate = addCalendarDays(today, -(offsets[index] ?? 0));
  });
  await db('loans')
    .where({ id: loanId })
    .update({ schedule: JSON.stringify(schedule), next_due_date: schedule[0]?.dueDate, status: 'overdue' });
  await db('wallets').where({ id: borrower.user.walletId }).update({ balance });

  await accrueLateFees({ throughDate: today, skipLock: true });
  await request(app).put(`/loans/${loanId}/auto-repay`).set(auth(borrower.token)).send({ enabled: true });

  return { borrower, loanId };
}

describe('auto-repay safety', () => {
  beforeEach(async () => {
    clock.freeze(NOW);
    await resetDatabase();
    crash.armed = false;
  });
  afterEach(() => {
    gate.release();
    clock.unfreeze();
  });
  afterAll(closeConnections);

  it('lets only one worker settle an instalment when two workers race', async () => {
    const { borrower, loanId } = await createLoan(20_000, [5, 4, 3]);

    gate.arm();
    const first = runAutoRepay({ now: NOW, concurrency: 1 });
    await gate.waitForClaim();
    const second = await runAutoRepay({ now: NOW, concurrency: 1 });
    gate.release();
    const firstResult = await first;

    expect(firstResult.collected).toBe(1);
    expect(second.collected).toBe(0);

    const attempts = await db('auto_repay_attempts').where({ loan_id: loanId });
    expect(attempts).toHaveLength(1);
    expect(await db('repayments').where({ loan_id: loanId })).toHaveLength(1);
    expect(await walletBalance(borrower.user.walletId)).toBe(20_000 - 11_750);
  });

  it('does not charge twice when a manual repayment happens during an attempt', async () => {
    const { borrower, loanId } = await createLoan(20_000, [5, 4, 3]);

    gate.arm();
    const auto = runAutoRepay({ now: NOW, concurrency: 1 });
    await gate.waitForClaim();

    const manual = await request(app)
      .post(`/loans/${loanId}/repayments`)
      .set(auth(borrower.token))
      .send({ amount: 12_000 });
    expect(manual.status).toBe(201);

    gate.release();
    await auto;

    const attempts = await db('auto_repay_attempts').where({ loan_id: loanId });
    expect(attempts).toHaveLength(1);
    expect(attempts[0].result).toBe('nothing_collected');
    expect(attempts[0].reason).toBe('NO_LONGER_DUE');
    expect(attempts[0].repayment_reference).toBeNull();

    const repayments = await db('repayments').where({ loan_id: loanId });
    expect(repayments).toHaveLength(1);
    expect(Number(repayments[0].amount)).toBe(12_000);
  });

  it('rolls back a crash between the wallet debit and the loan allocation, then retries once', async () => {
    const { borrower, loanId } = await createLoan(20_000, [5, 4, 3]);
    const balanceBefore = await walletBalance(borrower.user.walletId);

    crash.armed = true;
    await expect(runAutoRepay({ now: NOW, concurrency: 1 })).rejects.toThrow('simulated crash after wallet debit');

    const crashed = await db('auto_repay_attempts').where({ loan_id: loanId }).first();
    expect(crashed.result).toBeNull();
    expect(await walletBalance(borrower.user.walletId)).toBe(balanceBefore);
    expect(await db('repayments').where({ loan_id: loanId })).toHaveLength(0);

    const retry = await runAutoRepay({ now: NOW, concurrency: 1 });
    expect(retry.collected).toBe(1);

    const attempts = await db('auto_repay_attempts').where({ loan_id: loanId });
    expect(attempts).toHaveLength(1);
    expect(attempts[0].result).toBe('collected');
    expect(await db('repayments').where({ loan_id: loanId })).toHaveLength(1);
    expect(await walletBalance(borrower.user.walletId)).toBe(balanceBefore - 11_750);
  });

  it('keeps one attempt identity for a run that straddles Lagos midnight', async () => {
    const { loanId } = await createLoan(5_000, [0, 1, 2]);
    const beforeMidnight = new Date('2026-03-10T22:59:50.000Z');

    clock.freeze(new Date('2026-03-10T23:00:10.000Z'));
    await runAutoRepay({ now: beforeMidnight, concurrency: 1 });
    await runAutoRepay({ now: new Date('2026-03-10T23:00:10.000Z'), concurrency: 1 });

    const attempts = await db('auto_repay_attempts').where({ loan_id: loanId });
    expect(attempts).toHaveLength(1);
    expect(toDateOnly(attempts[0].collection_day)).toBe('2026-03-10');
    expect(attempts[0].scheduled_for.toISOString()).toBe('2026-03-10T19:00:00.000Z');
  });
});
