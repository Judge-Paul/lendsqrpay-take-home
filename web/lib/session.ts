import 'server-only';
import { cookies } from 'next/headers';
import type { SessionUser } from './types';

export const SESSION_COOKIE = 'lp_session';
export const USER_COOKIE = 'lp_user';
const MAX_AGE_SECONDS = 12 * 60 * 60;

const DEFAULT_PRODUCTION_API_URL = 'https://lendsqrpay-api-tvdo.onrender.com';

export const API_URL =
  process.env.API_URL ?? (process.env.NODE_ENV === 'production' ? DEFAULT_PRODUCTION_API_URL : 'http://localhost:4000');

export async function readSession(): Promise<{ token: string; user: SessionUser } | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  const rawUser = store.get(USER_COOKIE)?.value;
  if (!token || !rawUser) {
    return null;
  }
  try {
    return { token, user: JSON.parse(rawUser) as SessionUser };
  } catch {
    return null;
  }
}

export async function writeSession(token: string, user: SessionUser): Promise<void> {
  const store = await cookies();
  const options = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: MAX_AGE_SECONDS,
  };
  store.set(SESSION_COOKIE, token, options);
  store.set(USER_COOKIE, JSON.stringify(user), options);
}

export async function clearSession(): Promise<void> {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
  store.delete(USER_COOKIE);
}
