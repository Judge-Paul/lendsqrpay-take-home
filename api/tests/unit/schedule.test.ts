import { allocateRepayment, buildLoanTerms, nextDueDate } from '../../src/modules/loans/schedule';

describe('buildLoanTerms', () => {
  const startDate = new Date('2025-03-10T09:00:00.000Z');

  it('computes flat monthly interest', () => {
    const terms = buildLoanTerms({ principal: 100_000, tenureMonths: 4, monthlyInterestRate: 0.05, startDate });
    expect(terms.interest).toBe(20_000);
    expect(terms.totalRepayable).toBe(120_000);
  });

  it('creates one instalment per month that adds up to the total', () => {
    const terms = buildLoanTerms({ principal: 100_000, tenureMonths: 4, monthlyInterestRate: 0.05, startDate });
    expect(terms.schedule).toHaveLength(4);
    expect(terms.schedule.map((instalment) => instalment.dueDate)).toEqual([
      '2025-04-10',
      '2025-05-10',
      '2025-06-10',
      '2025-07-10',
    ]);
    const sum = terms.schedule.reduce((total, instalment) => total + instalment.amount, 0);
    expect(sum).toBe(terms.totalRepayable);
  });

  it('clamps due dates to the end of shorter months', () => {
    const terms = buildLoanTerms({
      principal: 60_000,
      tenureMonths: 2,
      monthlyInterestRate: 0.05,
      startDate: new Date('2025-01-31T10:00:00.000Z'),
    });
    expect(terms.schedule[0]?.dueDate).toBe('2025-02-28');
    expect(terms.schedule[1]?.dueDate).toBe('2025-03-31');
  });

  it('distributes rounding remainders so the schedule adds up exactly', () => {
    const terms = buildLoanTerms({ principal: 100_000, tenureMonths: 3, monthlyInterestRate: 0.05, startDate });
    const sumKobo = (values: number[]) => values.reduce((total, value) => total + Math.round(value * 100), 0);

    expect(sumKobo(terms.schedule.map((instalment) => instalment.amount))).toBe(Math.round(terms.totalRepayable * 100));
    expect(sumKobo(terms.schedule.map((instalment) => instalment.principal))).toBe(Math.round(terms.principal * 100));
    expect(sumKobo(terms.schedule.map((instalment) => instalment.interest))).toBe(Math.round(terms.interest * 100));
  });
});

describe('allocateRepayment', () => {
  it('pays the oldest instalment first', () => {
    const { schedule } = buildLoanTerms({
      principal: 100_000,
      tenureMonths: 4,
      monthlyInterestRate: 0.05,
      startDate: new Date('2025-03-10T09:00:00.000Z'),
    });
    const result = allocateRepayment(schedule, 40_000, new Date('2025-04-09T10:00:00.000Z'));
    expect(result.allocated).toBe(40_000);
    expect(result.schedule[0]?.status).toBe('paid');
    expect(result.schedule[1]?.status).toBe('partially_paid');
    expect(result.schedule[1]?.amountPaid).toBe(10_000);
    expect(nextDueDate(result.schedule)).toBe('2025-05-10');
  });
});
