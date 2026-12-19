import { calendarDaysBetween } from '../../lib/dates';

export interface LateFeePolicy {
  code: 'late_fee';
  version: number;
  effectiveFrom: string;
  dailyRateBps: number;
  capRatioBps: number;
}

const policies: LateFeePolicy[] = [
  {
    code: 'late_fee',
    version: 1,
    effectiveFrom: '1970-01-01',
    dailyRateBps: 50,
    capRatioBps: 2_000,
  },
];

export function resolveLateFeePolicy(businessDate: string): LateFeePolicy {
  const policy = [...policies].reverse().find((candidate) => candidate.effectiveFrom <= businessDate);
  if (!policy) {
    throw new Error(`No late fee policy is effective on ${businessDate}`);
  }
  return policy;
}

function applyBps(amountKobo: number, bps: number): number {
  return Math.floor((amountKobo * bps + 5_000) / 10_000);
}

export function dailyLateFeeKobo(unpaidPrincipalKobo: number, policy: LateFeePolicy): number {
  if (unpaidPrincipalKobo <= 0) {
    return 0;
  }
  return applyBps(unpaidPrincipalKobo, policy.dailyRateBps);
}

export function lateFeeCapKobo(instalmentAmountKobo: number, policy: LateFeePolicy): number {
  if (instalmentAmountKobo <= 0) {
    return 0;
  }
  return applyBps(instalmentAmountKobo, policy.capRatioBps);
}

export interface InstalmentMoney {
  principal: number;
  interest: number;
  amountPaid: number;
}

export function interestPaidKobo(instalment: InstalmentMoney): number {
  return Math.min(Math.round(instalment.amountPaid * 100), Math.round(instalment.interest * 100));
}

export function principalPaidKobo(instalment: InstalmentMoney): number {
  const principalKobo = Math.round(instalment.principal * 100);
  const paidKobo = Math.round(instalment.amountPaid * 100);
  const interestKobo = Math.round(instalment.interest * 100);
  return Math.min(principalKobo, Math.max(0, paidKobo - interestKobo));
}

export function unpaidPrincipalKobo(instalment: InstalmentMoney): number {
  return Math.max(0, Math.round(instalment.principal * 100) - principalPaidKobo(instalment));
}

export function daysOverdue(dueDate: string, asOfDate: string): number {
  return Math.max(0, calendarDaysBetween(dueDate, asOfDate));
}
