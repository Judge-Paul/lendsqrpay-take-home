import { render, screen } from '@testing-library/react';
import { RepaymentSchedule } from '@/components/organisms/repayment-schedule';
import type { Instalment } from '@/lib/types';

function instalment(overrides: Partial<Instalment> = {}): Instalment {
  return {
    number: 1,
    dueDate: '2026-01-01',
    principal: 10_000,
    interest: 1_500,
    amount: 11_500,
    amountPaid: 0,
    status: 'pending',
    paidAt: null,
    overdue: false,
    ...overrides,
  };
}

describe('RepaymentSchedule', () => {
  it('shows accrued and paid late fees per instalment', () => {
    render(
      <RepaymentSchedule
        schedule={[instalment({ lateFee: 500, lateFeePaid: 200 }), instalment({ number: 2 })]}
      />,
    );

    const money = screen.getAllByTestId('money').map((node) => node.textContent ?? '');
    expect(money.some((value) => value.includes('500.00'))).toBe(true);
    expect(money.some((value) => value.includes('200.00'))).toBe(true);
  });
});
