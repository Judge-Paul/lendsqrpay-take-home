import { db, type Executor } from '../../db/knex';
import { AppError, BusinessRuleError, ConflictError, NotFoundError } from '../../lib/errors';
import { generateReference } from '../../lib/ids';
import { roundMoney } from '../../lib/money';
import type { AuthenticatedUser } from '../auth/auth.types';
import { insertLedgerEntries } from '../wallets/ledger.repository';
import {
  creditWallet,
  findWalletByAccountNumber,
  lockWalletById,
  setWalletBalance,
} from '../wallets/wallet.repository';
import { calculateTransferFee } from './fees';
import type { CreateTransferInput } from './transfer.schemas';
import { clock } from '../../lib/clock';
import { claimResponse, completeResponse } from '../idempotency/idempotency.repository';

export interface TransferReceipt {
  reference: string;
  amount: number;
  fee: number;
  totalDebited: number;
  recipient: { accountNumber: string };
  narration: string | null;
  balanceAfter: number;
  createdAt: string;
}

export interface IdempotencyContext {
  key: string;
  requestHash: string;
  requestId: unknown;
}

export type TransferOutcome =
  | { type: 'success'; receipt: TransferReceipt }
  | { type: 'response'; status: number; body: unknown; replayed: boolean };

export async function createTransfer(
  user: AuthenticatedUser,
  input: CreateTransferInput,
  idempotency?: IdempotencyContext,
): Promise<TransferOutcome> {
  return db.transaction(async (trx) => {
    if (idempotency) {
      const claim = await claimResponse(trx, user.id, idempotency.key, idempotency.requestHash);

      if (claim.type === 'stored') {
        return {
          type: 'response',
          status: claim.response.status,
          body: claim.response.body,
          replayed: true,
        };
      }
      if (claim.type === 'mismatch') {
        throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
      }
      if (claim.type === 'in-progress') {
        throw new ConflictError(
          'IDEMPOTENCY_REQUEST_IN_PROGRESS',
          'A request with this Idempotency-Key is already in progress',
        );
      }

      await trx.raw('SAVEPOINT transfer_work');
    }

    try {
      const receipt = await performTransfer(trx, user, input);

      if (idempotency) {
        await completeResponse(trx, user.id, idempotency.key, 201, { data: receipt });
        await trx.raw('RELEASE SAVEPOINT transfer_work');
      }

      return { type: 'success', receipt };
    } catch (error) {
      if (idempotency && error instanceof AppError && error.status < 500) {
        await trx.raw('ROLLBACK TO SAVEPOINT transfer_work');
        const body = {
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
            requestId: idempotency.requestId,
          },
        };
        await completeResponse(trx, user.id, idempotency.key, error.status, body);
        return { type: 'response', status: error.status, body, replayed: false };
      }
      throw error;
    }
  });
}

async function performTransfer(
  conn: Executor,
  user: AuthenticatedUser,
  input: CreateTransferInput,
): Promise<TransferReceipt> {
  const fee = calculateTransferFee(input.amount);
  const narration = input.narration || null;

  const sender = await lockWalletById(user.walletId, conn);
  if (!sender) {
    throw new NotFoundError('Wallet');
  }
  if (sender.status !== 'active') {
    throw new BusinessRuleError('WALLET_FROZEN', 'Your wallet is not active');
  }

  const receiver = await findWalletByAccountNumber(input.accountNumber, conn);
  if (!receiver || receiver.status !== 'active') {
    throw new NotFoundError('Recipient account');
  }
  if (receiver.id === sender.id) {
    throw new BusinessRuleError('SELF_TRANSFER', 'You cannot transfer to your own wallet');
  }

  const totalDebit = input.amount + fee;
  if (sender.balance < totalDebit) {
    throw new BusinessRuleError('INSUFFICIENT_FUNDS', 'Your balance is too low for this transfer');
  }

  const reference = generateReference('TRF');
  const balanceAfter = sender.balance - totalDebit;

  await creditWallet(receiver.id, input.amount, conn);
  await setWalletBalance(sender.id, balanceAfter, conn);

  await insertLedgerEntries(
    [
      {
        wallet_id: sender.id,
        direction: 'debit',
        amount: roundMoney(input.amount),
        category: 'transfer_out',
        reference,
        counterparty_wallet_id: receiver.id,
        narration,
      },
      {
        wallet_id: sender.id,
        direction: 'debit',
        amount: roundMoney(fee),
        category: 'transfer_fee',
        reference,
        counterparty_wallet_id: null,
        narration: 'Transfer fee',
      },
      {
        wallet_id: receiver.id,
        direction: 'credit',
        amount: roundMoney(input.amount),
        category: 'transfer_in',
        reference,
        counterparty_wallet_id: sender.id,
        narration,
      },
    ],
    conn,
  );

  await conn('transfers').insert({
    reference,
    sender_wallet_id: sender.id,
    receiver_wallet_id: receiver.id,
    amount: input.amount,
    fee: roundMoney(fee),
    narration,
    status: 'completed',
  });

  return {
    reference,
    amount: input.amount,
    fee: roundMoney(fee),
    totalDebited: roundMoney(totalDebit),
    recipient: { accountNumber: receiver.account_number },
    narration,
    balanceAfter: roundMoney(balanceAfter),
    createdAt: clock.now().toISOString(),
  };
}
