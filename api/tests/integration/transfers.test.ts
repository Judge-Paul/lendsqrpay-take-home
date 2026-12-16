import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

const app = createApp();

describe('POST /wallet/transfers', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('moves money between wallets and charges a fee', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('Idempotency-Key', 'transfer-test-0001')
      .send({ accountNumber: receiver.accountNumber, amount: 5_000, narration: 'Rent' });

    expect(res.status).toBe(201);
    expect(res.body.data.fee).toBe(25);
    expect(await walletBalance(sender.user.walletId)).toBe(14_975);
    expect(await walletBalance(receiver.user.walletId)).toBe(5_000);

    const entries = await db('ledger_entries').where({ reference: res.body.data.reference });
    expect(entries).toHaveLength(3);
  });

  it('replays the stored response when the same Idempotency-Key is retried', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);
    const send = () =>
      request(app)
        .post('/wallet/transfers')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('Idempotency-Key', 'transfer-test-0002')
        .send({ accountNumber: receiver.accountNumber, amount: 1_000 });

    const first = await send();
    const second = await send();

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.data.reference).toBe(first.body.data.reference);
    expect(await walletBalance(sender.user.walletId)).toBe(18_990);
  });

  it('rejects transfers above the available balance', async () => {
    const sender = await createUserWithWallet(1_000);
    const receiver = await createUserWithWallet(0);

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('Idempotency-Key', 'transfer-test-0003')
      .send({ accountNumber: receiver.accountNumber, amount: 1_000 });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await walletBalance(sender.user.walletId)).toBe(1_000);
  });

  it('replays a stored business error for the same Idempotency-Key', async () => {
    const sender = await createUserWithWallet(1_000);
    const receiver = await createUserWithWallet(0);
    const send = () =>
      request(app)
        .post('/wallet/transfers')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('Idempotency-Key', 'transfer-test-0004')
        .send({ accountNumber: receiver.accountNumber, amount: 1_000 });

    const first = await send();
    const second = await send();

    expect(first.status).toBe(422);
    expect(first.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(second.status).toBe(422);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await walletBalance(sender.user.walletId)).toBe(1_000);
    expect(await db('transfers').where({ sender_wallet_id: sender.user.walletId })).toHaveLength(0);
  });

  it('does not create wallet drift when narration exceeds the ledger column', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('Idempotency-Key', 'transfer-test-rollback')
      .send({
        accountNumber: receiver.accountNumber,
        amount: 5_000,
        narration: 'x'.repeat(200),
      });

    expect(res.status).toBe(500);
    expect(await walletBalance(sender.user.walletId)).toBe(20_000);
    expect(await walletBalance(receiver.user.walletId)).toBe(0);
    expect(await db('transfers').where({ sender_wallet_id: sender.user.walletId })).toHaveLength(0);
    expect(
      await db('ledger_entries').whereIn('wallet_id', [sender.user.walletId, receiver.user.walletId]),
    ).toHaveLength(0);
    expect(
      await db('idempotency_keys').where({ user_id: sender.user.id, idempotency_key: 'transfer-test-rollback' }),
    ).toHaveLength(0);
  });

  it('requires an Idempotency-Key header', async () => {
    const sender = await createUserWithWallet(5_000);
    const receiver = await createUserWithWallet(0);

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ accountNumber: receiver.accountNumber, amount: 1_000 });

    expect(res.status).toBe(422);
  });
});
