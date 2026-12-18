import request from 'supertest';
import { vi } from 'vitest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { markOverdueLoans } from '../../src/jobs/mark-overdue-loans';
import { clock } from '../../src/lib/clock';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

vi.mock('../../src/integrations/adjutor/karma.client', () => ({
  checkKarma: vi.fn(async (identity: string) => ({
    identity,
    blacklisted: false,
    reason: null,
    checkedAt: new Date().toISOString(),
  })),
}));

const app = createApp();

describe('loans', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('disburses an approved loan into the wallet', async () => {
    const borrower = await createUserWithWallet(0);

    const res = await request(app)
      .post('/loans')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ principal: 60_000, tenureMonths: 3 });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ principal: 60_000, totalRepayable: 69_000, status: 'active' });
    expect(res.body.data.schedule).toHaveLength(3);
    expect(await walletBalance(borrower.user.walletId)).toBe(60_000);
  });

  it('does not allow a second loan while one is open', async () => {
    const borrower = await createUserWithWallet(0);
    const apply = () =>
      request(app)
        .post('/loans')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ principal: 30_000, tenureMonths: 2 });

    expect((await apply()).status).toBe(201);
    const second = await apply();

    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ACTIVE_LOAN_EXISTS');
  });

  it('applies a repayment to the schedule', async () => {
    const borrower = await createUserWithWallet(0);
    const loan = await request(app)
      .post('/loans')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ principal: 60_000, tenureMonths: 3 });

    const res = await request(app)
      .post(`/loans/${loan.body.data.id}/repayments`)
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ amount: 23_000 });

    expect(res.status).toBe(201);
    expect(res.body.data.loan.amountPaid).toBe(23_000);
    expect(res.body.data.loan.outstanding).toBe(46_000);
    expect(res.body.data.loan.schedule[0].status).toBe('paid');
    expect(await walletBalance(borrower.user.walletId)).toBe(37_000);
  });

  it('hides loans that belong to someone else', async () => {
    const owner = await createUserWithWallet(0);
    const stranger = await createUserWithWallet(0);
    const loan = await request(app)
      .post('/loans')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ principal: 20_000, tenureMonths: 1 });

    const res = await request(app).get(`/loans/${loan.body.data.id}`).set('Authorization', `Bearer ${stranger.token}`);
    expect(res.status).toBe(404);
  });

  it('marks loans overdue after their due date', async () => {
    const borrower = await createUserWithWallet(0);
    const loan = await request(app)
      .post('/loans')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ principal: 20_000, tenureMonths: 1 });
    const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    await db('loans').where({ id: loan.body.data.id }).update({ next_due_date: threeDaysAgo });

    await markOverdueLoans();

    const row = await db('loans').where({ id: loan.body.data.id }).first();
    expect(row.status).toBe('overdue');
  });

  it('does not mark a loan overdue until the Lagos due day ends', async () => {
    const borrower = await createUserWithWallet(0);
    const loan = await request(app)
      .post('/loans')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ principal: 20_000, tenureMonths: 1 });
    const loanId = loan.body.data.id as number;
    await db('loans').where({ id: loanId }).update({ next_due_date: '2025-06-10' });

    try {
      clock.freeze(new Date('2025-06-10T22:59:59.000Z'));
      expect(await markOverdueLoans()).toBe(0);
      expect((await db('loans').where({ id: loanId }).first()).status).toBe('active');

      clock.freeze(new Date('2025-06-10T23:00:00.000Z'));
      expect(await markOverdueLoans()).toBe(1);
      expect((await db('loans').where({ id: loanId }).first()).status).toBe('overdue');
    } finally {
      clock.unfreeze();
    }
  });

  it('leaves loans that are not yet due alone', async () => {
    const borrower = await createUserWithWallet(0);
    await request(app)
      .post('/loans')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ principal: 20_000, tenureMonths: 1 });

    expect(await markOverdueLoans()).toBe(0);
  });
});
