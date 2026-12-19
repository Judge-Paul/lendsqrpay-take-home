import { toBusinessDateString } from '../../src/lib/dates';
import {
  dailyLateFeeKobo,
  daysOverdue,
  interestPaidKobo,
  lateFeeCapKobo,
  principalPaidKobo,
  resolveLateFeePolicy,
  unpaidPrincipalKobo,
} from '../../src/modules/fees/late-fee.policy';
import { allocateRepayment, allocateRepaymentWithFees, buildLoanTerms } from '../../src/modules/loans/schedule';

const policy = resolveLateFeePolicy('2026-01-01');
const paidAt = new Date('2025-04-01T00:00:00.000Z');

function schedule() {
  return buildLoanTerms({
    principal: 30_000,
    tenureMonths: 3,
    monthlyInterestRate: 0.05,
    startDate: new Date('2025-01-01T00:00:00.000Z'),
  }).schedule;
}

describe('late fee policy', () => {
  it('charges 0.5% of unpaid principal per day, rounded half up to the kobo', () => {
    expect(dailyLateFeeKobo(1_000_000, policy)).toBe(5_000);
    expect(dailyLateFeeKobo(10_000, policy)).toBe(50);
    expect(dailyLateFeeKobo(10_100, policy)).toBe(51);
    expect(dailyLateFeeKobo(0, policy)).toBe(0);
  });

  it('caps fees at 20% of the instalment amount', () => {
    expect(lateFeeCapKobo(1_150_000, policy)).toBe(230_000);
    expect(lateFeeCapKobo(3, policy)).toBe(1);
    expect(lateFeeCapKobo(2, policy)).toBe(0);
  });

  it('derives interest paid, principal paid and unpaid principal', () => {
    const instalment = { principal: 10_000, interest: 1_500, amountPaid: 1_700 };
    expect(interestPaidKobo(instalment)).toBe(150_000);
    expect(principalPaidKobo(instalment)).toBe(20_000);
    expect(unpaidPrincipalKobo(instalment)).toBe(980_000);
  });

  it('does not count the due day as overdue', () => {
    expect(daysOverdue('2025-06-10', '2025-06-10')).toBe(0);
    expect(daysOverdue('2025-06-10', '2025-06-11')).toBe(1);
    expect(daysOverdue('2025-06-10', '2025-07-10')).toBe(30);
  });

  it('uses the Lagos day boundary', () => {
    expect(toBusinessDateString(new Date('2025-06-10T22:59:59.000Z'))).toBe('2025-06-10');
    expect(toBusinessDateString(new Date('2025-06-10T23:00:00.000Z'))).toBe('2025-06-11');
  });
});

describe('allocateRepaymentWithFees', () => {
  it('settles late fees, then interest, then principal, oldest instalment first', () => {
    const fees = new Map([
      [1, 1_000],
      [2, 750],
      [3, 500],
    ]);

    const result = allocateRepaymentWithFees(schedule(), 11_000, paidAt, fees);

    expect(result.feeAllocated).toBe(1_000);
    expect(result.interestAllocated).toBe(1_500);
    expect(result.principalAllocated).toBe(8_500);
    expect(result.schedule[0]?.amountPaid).toBe(10_000);
    expect(result.schedule[0]?.status).toBe('partially_paid');
    expect(result.schedule[1]?.amountPaid).toBe(0);
  });

  it('matches the legacy allocator when no fees are outstanding', () => {
    const instalments = schedule();
    const legacy = allocateRepayment(instalments, 12_000, paidAt);
    const withFees = allocateRepaymentWithFees(instalments, 12_000, paidAt, new Map());

    expect(withFees.schedule).toEqual(legacy.schedule);
    expect(withFees.allocated).toBe(legacy.allocated);
  });

  it('collects fees from an instalment whose principal and interest are already paid', () => {
    const instalments = schedule();
    const first = instalments[0]!;
    instalments[0] = { ...first, amountPaid: first.amount, status: 'paid', paidAt: paidAt.toISOString() };

    const result = allocateRepaymentWithFees(instalments, 500, paidAt, new Map([[1, 500]]));

    expect(result.feeAllocated).toBe(500);
    expect(result.schedule[0]?.amountPaid).toBe(first.amount);
    expect(result.schedule[0]?.status).toBe('paid');
  });
});
