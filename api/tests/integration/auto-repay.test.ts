import request from 'supertest';
import { vi } from 'vitest';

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
  expect(created.status).toBe(201);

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

  return { borrower, loanId };
}

async function enable(borrower: { token: string }, loanId: number, enabled = true) {
  return request(app).put(`/loans/${loanId}/auto-repay`).set(auth(borrower.token)).send({ enabled });
}

async function attemptsFor(loanId: number) {
  return db('auto_repay_attempts').where({ loan_id: loanId }).orderBy('id');
}

describe('auto-repay', () => {
  beforeEach(async () => {
    clock.freeze(NOW);
    await resetDatabase();
  });
  afterEach(() => clock.unfreeze());
  afterAll(closeConnections);

  it('turns auto-repay on and off and reports the next attempt', async () => {
    const { borrower, loanId } = await createLoan(0, [5, 4, 3]);
    await accrueLateFees({ throughDate: '2026-03-10', skipLock: true });

    const on = await enable(borrower, loanId);
    expect(on.status).toBe(200);
    expect(on.body.data.enabled).toBe(true);
    expect(on.body.data.nextAttempt.amount).toBe(11_750);
    expect(on.body.data.nextAttempt.at).toBe(NOW.toISOString());

    const read = await request(app).get(`/loans/${loanId}/auto-repay`).set(auth(borrower.token));
    expect(read.body.data.enabled).toBe(true);

    const off = await enable(borrower, loanId, false);
    expect(off.body.data.enabled).toBe(false);
  });

  it('hides another borrower\'s auto-repay settings', async () => {
    const { loanId } = await createLoan(0, [5, 4, 3]);
    const stranger = await createUserWithWallet(0);

    const res = await request(app).get(`/loans/${loanId}/auto-repay`).set(auth(stranger.token));
    expect(res.status).toBe(404);
  });

  it('collects the due instalment including late fees', async () => {
    const { borrower, loanId } = await createLoan(20_000, [5, 4, 3]);
    await accrueLateFees({ throughDate: '2026-03-10', skipLock: true });
    await enable(borrower, loanId);

    const run = await runAutoRepay({ now: NOW });
    expect(run.enqueued).toBe(1);
    expect(run.collected).toBe(1);

    const [attempt] = await attemptsFor(loanId);
    expect(attempt.result).toBe('collected');
    expect(Number(attempt.amount_attempted)).toBe(11_750);
    expect(Number(attempt.amount_collected)).toBe(11_750);
    expect(Number(attempt.fee_collected)).toBe(250);
    expect(await walletBalance(borrower.user.walletId)).toBe(8_250);

    const repayment = await db('repayments').where({ reference: attempt.repayment_reference }).first();
    expect(Number(repayment.fee_amount)).toBe(250);
  });

  it('retries at 14:00 and 20:00 on the due date after a partial payment', async () => {
    const { borrower, loanId } = await createLoan(5_000, [0, 1, 2]);
    await enable(borrower, loanId);

    await runAutoRepay({ now: NOW });
    let attempts = await attemptsFor(loanId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].result).toBe('partial');
    expect(Number(attempts[0].amount_collected)).toBe(5_000);

    await runAutoRepay({ now: new Date('2026-03-10T13:05:00.000Z') });
    attempts = await attemptsFor(loanId);
    expect(attempts).toHaveLength(2);
    expect(attempts[1].result).toBe('nothing_collected');

    await db('wallets').where({ id: borrower.user.walletId }).update({ balance: 10_000 });
    await runAutoRepay({ now: new Date('2026-03-10T19:05:00.000Z') });
    attempts = await attemptsFor(loanId);
    expect(attempts).toHaveLength(3);
    expect(attempts[2].result).toBe('collected');
    expect(Number(attempts[2].amount_collected)).toBe(6_500);
  });

  it('targets a later instalment when an earlier one is already paid', async () => {
    const { borrower, loanId } = await createLoan(20_000, [10, 5, 1]);
    const loan = await db('loans').where({ id: loanId }).first();
    const schedule = parseSchedule(loan.schedule);
    schedule[0] = {
      ...schedule[0],
      amountPaid: schedule[0].amount,
      status: 'paid',
      paidAt: new Date().toISOString(),
    };
    await db('loans')
      .where({ id: loanId })
      .update({ schedule: JSON.stringify(schedule), amount_paid: schedule[0].amount });

    await accrueLateFees({ throughDate: '2026-03-10', skipLock: true });
    await enable(borrower, loanId);
    await runAutoRepay({ now: NOW });

    const [attempt] = await attemptsFor(loanId);
    expect(attempt.instalment_number).toBe(2);
    expect(attempt.result).toBe('collected');
  });

  it('keeps retrying daily at 08:00 after the due date', async () => {
    const { borrower, loanId } = await createLoan(5_000, [5, 4, 3]);
    await accrueLateFees({ throughDate: '2026-03-10', skipLock: true });
    await enable(borrower, loanId);

    await runAutoRepay({ now: NOW });
    await runAutoRepay({ now: new Date('2026-03-11T07:05:00.000Z') });

    const attempts = await attemptsFor(loanId);
    expect(attempts).toHaveLength(2);
    expect(toDateOnly(attempts[1].collection_day)).toBe('2026-03-11');
  });

  it('lists attempts newest first and creates one notification per attempt', async () => {
    const { borrower, loanId } = await createLoan(20_000, [5, 4, 3]);
    await accrueLateFees({ throughDate: '2026-03-10', skipLock: true });
    await enable(borrower, loanId);
    await runAutoRepay({ now: NOW });

    const timeline = await request(app).get(`/loans/${loanId}/auto-repay/attempts`).set(auth(borrower.token));
    expect(timeline.status).toBe(200);
    expect(timeline.body.data).toHaveLength(1);
    expect(timeline.body.data[0]).toMatchObject({ result: 'collected', reason: 'FULL_PAYMENT' });

    const notifications = await request(app).get('/notifications').set(auth(borrower.token));
    expect(notifications.status).toBe(200);
    expect(notifications.body.data).toHaveLength(1);
    expect(notifications.body.data[0].type).toBe('auto_repay_attempt');
    expect(notifications.body.data[0].data.url).toBe(`/loans/${loanId}#auto-repay`);

    const stranger = await createUserWithWallet(0);
    const other = await request(app).get('/notifications').set(auth(stranger.token));
    expect(other.body.data).toHaveLength(0);

    const read = await request(app)
      .post(`/notifications/${notifications.body.data[0].id}/read`)
      .set(auth(borrower.token));
    expect(read.status).toBe(200);
    const after = await request(app).get('/notifications').set(auth(borrower.token));
    expect(after.body.data[0].readAt).not.toBeNull();
  });

  it('does not start a pending attempt after auto-repay is turned off', async () => {
    const { borrower, loanId } = await createLoan(20_000, [5, 4, 3]);
    await accrueLateFees({ throughDate: '2026-03-10', skipLock: true });
    await enable(borrower, loanId);

    await db('auto_repay_attempts').insert({
      reference: 'AR-PENDING-1',
      loan_id: loanId,
      wallet_id: borrower.user.walletId,
      user_id: borrower.user.id,
      instalment_number: 1,
      collection_day: '2026-03-10',
      scheduled_for: new Date('2026-03-10T07:00:00.000Z'),
    });

    await enable(borrower, loanId, false);
    await runAutoRepay({ now: NOW });

    const [attempt] = await attemptsFor(loanId);
    expect(attempt.result).toBe('failed');
    expect(attempt.reason).toBe('AUTO_REPAY_DISABLED');
    expect(await walletBalance(borrower.user.walletId)).toBe(20_000);
  });
});
