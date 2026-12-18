import bcrypt from 'bcryptjs';
import { db } from '../../db/knex';
import { checkKarma } from '../../integrations/adjutor/karma.client';
import { ConflictError, ForbiddenError, UnauthorizedError } from '../../lib/errors';
import { generateAccountNumber } from '../../lib/ids';
import { logger } from '../../lib/logger';
import type { LoginInput, SignupInput } from './auth.schemas';
import type { UserRow } from './auth.types';
import { signAccessToken } from './tokens';

const PASSWORD_COST = 10;

export interface SessionPayload {
  token: string;
  user: { id: number; firstName: string; lastName: string; email: string; walletId: number; accountNumber: string };
}

export async function signup(input: SignupInput): Promise<SessionPayload> {
  const existing = await db<UserRow>('users')
    .where('email', input.email)
    .orWhere('phone', input.phone)
    .first('id');
  if (existing) {
    throw new ConflictError('USER_EXISTS', 'An account with this email or phone already exists');
  }

  const karmaController = new AbortController();
  const [byEmail, byPhone] = await Promise.all([
    checkKarma(input.email, karmaController.signal),
    checkKarma(input.phone, karmaController.signal),
  ]).catch((error) => {
    karmaController.abort();
    throw error;
  });
  if (byEmail.blacklisted || byPhone.blacklisted) {
    logger.warn({ email: input.email }, 'signup rejected by karma check');
    throw new ForbiddenError('We are unable to onboard you at this time');
  }

  const passwordHash = await bcrypt.hash(input.password, PASSWORD_COST);

  const created = await db.transaction(async (trx) => {
    const [userId] = await trx('users').insert({
      first_name: input.firstName,
      last_name: input.lastName,
      email: input.email,
      phone: input.phone,
      password_hash: passwordHash,
    });
    const accountNumber = generateAccountNumber();
    const [walletId] = await trx('wallets').insert({ user_id: userId, account_number: accountNumber });
    return { userId: Number(userId), walletId: Number(walletId), accountNumber };
  });

  return {
    token: signAccessToken({ id: created.userId, walletId: created.walletId, email: input.email }),
    user: {
      id: created.userId,
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      walletId: created.walletId,
      accountNumber: created.accountNumber,
    },
  };
}

export async function login(input: LoginInput): Promise<SessionPayload> {
  const row = await db('users as u')
    .join('wallets as w', 'w.user_id', 'u.id')
    .where('u.email', input.email)
    .first<UserRow & { wallet_id: number; account_number: string }>(
      'u.*',
      'w.id as wallet_id',
      'w.account_number',
    );

  const valid = row ? await bcrypt.compare(input.password, row.password_hash) : false;
  if (!row || !valid) {
    throw new UnauthorizedError('Email or password is incorrect');
  }
  if (row.status !== 'active') {
    throw new ForbiddenError('This account is suspended');
  }

  return {
    token: signAccessToken({ id: row.id, walletId: row.wallet_id, email: row.email }),
    user: {
      id: row.id,
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      walletId: row.wallet_id,
      accountNumber: row.account_number,
    },
  };
}
