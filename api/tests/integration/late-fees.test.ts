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
import { addCalendarDays, toBusinessDateString } from '../../src/lib/dates';
import { parseSchedule } from '../../src/modules/loans/loan.presenter';
import { allocateRepayment } from '../../src/modules/loans/schedule';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();

interface ScheduleInstalment {
  number: number;
  dueDate: string;
  amount: number;
  amountPaid: number;
  status: string;
}

async function createLoanWithDueDates(balance = 0, offsets = [20, 15, 10]) {
  const borrower = await createUserWithWallet(balance);
  const created = await request(app)
    .post('/loans')
    .set('Authorization', `Bearer ${borrower.token}`)
    .send({ principal: 30_000, tenureMonths: 3 });
  expect(created.status).toBe(201);

  const loanId = created.body.data.id as number;
  const row = await db('loans').where({ id: loanId }).first();
  const schedule = parseSchedule(row.schedule) as ScheduleInstalment[];
  const today = toBusinessDateString(clock.now());
  schedule.forEach((instalment, index) => {
    instalment.dueDate = addCalendarDays(today, -(offsets[index] ?? 10));
  });

  await db('loans')
    .where({ id: loanId })
    .update({ schedule: JSON.stringify(schedule), next_due_date: schedule[0]?.dueDate, status: 'overdue' });

  return { borrower, loanId };
}

async function feeSnapshot(loanId: number) {
  const [totals] = await db('loan_fee_accruals')
    .where({ loan_id: loanId })
    .count({ count: '*' })
    .sum({ sum: 'fee_amount' });
  const loan = await db('loans').where({ id: loanId }).first('fee_accrued', 'fee_paid');
  return {
    rows: Number(totals.count),
    feeSum: Number(totals.sum ?? 0),
    loanAccrued: Number(loan.fee_accrued),
    loanFeePaid: Number(loan.fee_paid),
  };
}

describe('late fees', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('accrues from the original due dates and does not charge twice for the same day', async () => {
    const { loanId } = await createLoanWithDueDates();
    const today = toBusinessDateString(clock.now());

    const first = await accrueLateFees({ throughDate: today, skipLock: true });
    expect(first.feesInserted).toBe(45);

    const snapshot = await feeSnapshot(loanId);
    expect(snapshot).toEqual({ rows: 45, feeSum: 2_250, loanAccrued: 2_250, loanFeePaid: 0 });

    const second = await accrueLateFees({ throughDate: today, skipLock: true });
    expect(second.feesInserted).toBe(0);
    expect(await feeSnapshot(loanId)).toEqual(snapshot);

    await db('loans').where({ id: loanId }).update({ fee_accrued_through: null });
    const third = await accrueLateFees({ throughDate: today, skipLock: true });
    expect(third.feesInserted).toBe(0);
    expect(third.duplicates).toBe(45);
    expect(await feeSnapshot(loanId)).toEqual(snapshot);
  });

  it('charges each day once when two workers run concurrently', async () => {
    const { loanId } = await createLoanWithDueDates();
    const today = toBusinessDateString(clock.now());

    const [left, right] = await Promise.all([
      accrueLateFees({ throughDate: today, skipLock: true }),
      accrueLateFees({ throughDate: today, skipLock: true }),
    ]);

    expect(left.feesInserted + right.feesInserted).toBe(45);
    expect((await feeSnapshot(loanId)).rows).toBe(45);
  });

  it('settles late fees before interest and principal', async () => {
    const { borrower, loanId } = await createLoanWithDueDates(100_000);
    await accrueLateFees({ throughDate: toBusinessDateString(clock.now()), skipLock: true });

    const res = await request(app)
      .post(`/loans/${loanId}/repayments`)
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ amount: 11_000 });

    expect(res.status).toBe(201);
    expect(res.body.data.loan.schedule[0]).toMatchObject({
      lateFee: 1_000,
      lateFeePaid: 1_000,
      interestPaid: 1_500,
      principalPaid: 8_500,
    });
    expect(res.body.data.loan.schedule[1].lateFeePaid).toBe(0);
    expect(res.body.data.loan.outstanding).toBe(25_750);
  });

  it('includes unpaid fees in outstanding and closes only when both are paid', async () => {
    const { borrower, loanId } = await createLoanWithDueDates(100_000);
    await accrueLateFees({ throughDate: toBusinessDateString(clock.now()), skipLock: true });
    const auth = { Authorization: `Bearer ${borrower.token}` };

    const detail = await request(app).get(`/loans/${loanId}`).set(auth);
    expect(detail.body.data.outstanding).toBe(36_750);
    expect(detail.body.data.fees).toEqual({ accrued: 2_250, paid: 0, outstanding: 2_250 });

    const partial = await request(app).post(`/loans/${loanId}/repayments`).set(auth).send({ amount: 34_500 });
    expect(partial.status).toBe(201);
    expect(partial.body.data.loan.status).not.toBe('closed');

    const over = await request(app).post(`/loans/${loanId}/repayments`).set(auth).send({ amount: 2_251 });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('OVERPAYMENT');

    const final = await request(app).post(`/loans/${loanId}/repayments`).set(auth).send({ amount: 2_250 });
    expect(final.status).toBe(201);
    expect(final.body.data.loan.status).toBe('closed');
    expect(final.body.data.loan.outstanding).toBe(0);
  });

  it('keeps fee state intact when the shipped API settles a repayment', async () => {
    const { loanId } = await createLoanWithDueDates(100_000);
    await accrueLateFees({ throughDate: toBusinessDateString(clock.now()), skipLock: true });
    const before = await feeSnapshot(loanId);

    const loan = await db('loans').where({ id: loanId }).first();
    const allocation = allocateRepayment(parseSchedule(loan.schedule), 5_000, new Date());
    await db('loans')
      .where({ id: loanId })
      .update({
        schedule: JSON.stringify(allocation.schedule),
        amount_paid: Number(loan.amount_paid) + 5_000,
      });

    expect(await feeSnapshot(loanId)).toEqual(before);

    const row = await db('loans').where({ id: loanId }).first();
    expect(Number(row.amount_paid)).toBe(5_000);
    expect(Number(row.fee_accrued)).toBe(2_250);
  });

  it('auto-collects late fees from an incoming funding event', async () => {
    const { borrower, loanId } = await createLoanWithDueDates(0);
    await accrueLateFees({ throughDate: toBusinessDateString(clock.now()), skipLock: true });

    const res = await request(app)
      .post('/webhooks/funding')
      .send({
        event: 'collection.successful',
        data: {
          reference: 'COL-FEE-0001',
          accountNumber: borrower.accountNumber,
          amount: 20_000,
          currency: 'NGN',
          sender: { name: 'Employer', bank: 'GTBank' },
          paidAt: new Date().toISOString(),
        },
      });

    expect(res.body.outcome).toBe('credited_and_collected');
    const loan = await db('loans').where({ id: loanId }).first();
    expect(Number(loan.fee_paid)).toBe(2_250);
  });
});
