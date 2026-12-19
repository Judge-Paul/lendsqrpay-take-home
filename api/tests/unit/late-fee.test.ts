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

const policy = resolveLateFeePolicy('2026-01-01');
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
