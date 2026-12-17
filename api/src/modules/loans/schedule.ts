import { addMonths, toDateString } from '../../lib/dates';
import { fromKobo, roundMoney, toKobo } from '../../lib/money';
import type { Instalment } from './loan.types';

export interface LoanTermsInput {
  principal: number;
  tenureMonths: number;
  monthlyInterestRate: number;
  startDate: Date;
}

export interface LoanTerms {
  principal: number;
  interestRate: number;
  interest: number;
  totalRepayable: number;
  schedule: Instalment[];
}

export function buildLoanTerms({ principal, tenureMonths, monthlyInterestRate, startDate }: LoanTermsInput): LoanTerms {
  const interest = roundMoney(principal * monthlyInterestRate * tenureMonths);
  const totalRepayable = roundMoney(principal + interest);

  return {
    principal,
    interestRate: monthlyInterestRate,
    interest,
    totalRepayable,
    schedule: buildRepaymentSchedule({ principal, interest, tenureMonths, startDate }),
  };
}

export function buildRepaymentSchedule({
  principal,
  interest,
  tenureMonths,
  startDate,
}: {
  principal: number;
  interest: number;
  tenureMonths: number;
  startDate: Date;
}): Instalment[] {
  const principalKobo = toKobo(principal);
  const interestKobo = toKobo(interest);
  const principalBase = Math.floor(principalKobo / tenureMonths);
  const principalRemainder = principalKobo % tenureMonths;
  const interestBase = Math.floor(interestKobo / tenureMonths);
  const interestRemainder = interestKobo % tenureMonths;

  return Array.from({ length: tenureMonths }, (_, index) => {
    const principalPart = principalBase + (index < principalRemainder ? 1 : 0);
    const interestPart = interestBase + (index < interestRemainder ? 1 : 0);

    return {
      number: index + 1,
      dueDate: toDateString(addMonths(startDate, index + 1)),
      principal: fromKobo(principalPart),
      interest: fromKobo(interestPart),
      amount: fromKobo(principalPart + interestPart),
      amountPaid: 0,
      status: 'pending' as const,
      paidAt: null,
    };
  });
}

export function outstandingOnSchedule(schedule: Instalment[]): number {
  return roundMoney(schedule.reduce((total, instalment) => total + (instalment.amount - instalment.amountPaid), 0));
}

export function allocateRepayment(
  schedule: Instalment[],
  amount: number,
  paidAt: Date,
): { schedule: Instalment[]; allocated: number } {
  let remaining = amount;
  const updated = schedule.map((instalment) => {
    if (remaining <= 0 || instalment.status === 'paid') {
      return instalment;
    }
    const due = roundMoney(instalment.amount - instalment.amountPaid);
    const applied = Math.min(due, remaining);
    remaining = roundMoney(remaining - applied);
    const amountPaid = roundMoney(instalment.amountPaid + applied);
    const fullyPaid = amountPaid >= instalment.amount;
    return {
      ...instalment,
      amountPaid,
      status: fullyPaid ? ('paid' as const) : ('partially_paid' as const),
      paidAt: fullyPaid ? paidAt.toISOString() : instalment.paidAt,
    };
  });

  return { schedule: updated, allocated: roundMoney(amount - remaining) };
}

export function nextDueDate(schedule: Instalment[]): string | null {
  return schedule.find((instalment) => instalment.status !== 'paid')?.dueDate ?? null;
}
