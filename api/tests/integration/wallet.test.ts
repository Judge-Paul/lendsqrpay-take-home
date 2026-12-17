import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();

describe('wallet endpoints', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('returns the wallet summary for the signed-in user', async () => {
    const owner = await createUserWithWallet(7_500);
    const res = await request(app).get('/wallet').set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ accountNumber: owner.accountNumber, balance: 7_500, currency: 'NGN' });
  });

  it('lists transactions newest first with pagination', async () => {
    const owner = await createUserWithWallet(0);
    const other = await createUserWithWallet(0);
    await db('ledger_entries').insert(
      Array.from({ length: 25 }, (_, index) => ({
        wallet_id: owner.user.walletId,
        direction: 'credit',
        amount: 100 + index,
        category: index % 2 === 0 ? 'funding' : 'transfer_in',
        reference: `REF-${index}`,
        counterparty_wallet_id: index % 2 === 0 ? null : other.user.walletId,
        created_at: new Date(Date.UTC(2025, 0, 1 + index)),
      })),
    );

    const res = await request(app)
      .get('/wallet/transactions?page=1&limit=10')
      .set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(10);
    expect(res.body.data[0].reference).toBe('REF-24');
    expect(res.body.data[0].counterparty).toBeNull();
    expect(res.body.data[1].counterparty.accountNumber).toBe(other.accountNumber);
    expect(res.body.meta).toEqual({ page: 1, limit: 10, total: 25, pages: 3 });
  });

  it('does not expose another user’s transactions through walletId', async () => {
    const attacker = await createUserWithWallet(0);
    const victim = await createUserWithWallet(0);
    const victimCounterparty = await createUserWithWallet(0);
    await db('ledger_entries').insert([
      {
        wallet_id: victim.user.walletId,
        direction: 'credit',
        amount: 50_000,
        category: 'transfer_in',
        reference: 'VICTIM-SECRET-1',
        counterparty_wallet_id: victimCounterparty.user.walletId,
      },
      {
        wallet_id: victim.user.walletId,
        direction: 'credit',
        amount: 20_000,
        category: 'funding',
        reference: 'VICTIM-SECRET-2',
      },
      {
        wallet_id: victim.user.walletId,
        direction: 'debit',
        amount: 10_000,
        category: 'transfer_out',
        reference: 'VICTIM-SECRET-3',
        counterparty_wallet_id: victimCounterparty.user.walletId,
      },
      {
        wallet_id: attacker.user.walletId,
        direction: 'credit',
        amount: 1_000,
        category: 'funding',
        reference: 'ATTACKER-OWN-1',
      },
      {
        wallet_id: attacker.user.walletId,
        direction: 'credit',
        amount: 2_000,
        category: 'funding',
        reference: 'ATTACKER-OWN-2',
      },
    ]);

    const res = await request(app)
      .get(`/wallet/transactions?walletId=${victim.user.walletId}&limit=100`)
      .set('Authorization', `Bearer ${attacker.token}`);

    expect([200, 403, 404]).toContain(res.status);
    const responseText = JSON.stringify(res.body);
    expect(responseText).not.toContain('VICTIM-SECRET');
    expect(responseText).not.toContain(victimCounterparty.accountNumber);

    if (res.status === 200) {
      expect(res.body.data.map((item: { reference: string }) => item.reference).sort()).toEqual([
        'ATTACKER-OWN-1',
        'ATTACKER-OWN-2',
      ]);
      expect(res.body.meta.total).toBe(2);
    }
  });

  it('rejects a sort value that is not asc or desc', async () => {
    const owner = await createUserWithWallet(0);

    const res = await request(app)
      .get(`/wallet/transactions?sort=${encodeURIComponent('desc,(select 1)')}`)
      .set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(422);
  });

  it('rejects requests without a token', async () => {
    const res = await request(app).get('/wallet/transactions');
    expect(res.status).toBe(401);
  });
});
