import { addMonths, isPastDue, toDateString } from '../../src/lib/dates';

describe('date helpers', () => {
  it('adds calendar months', () => {
    expect(toDateString(addMonths(new Date('2025-05-15T00:00:00Z'), 1))).toBe('2025-06-15');
    expect(toDateString(addMonths(new Date('2025-11-30T00:00:00Z'), 3))).toBe('2026-02-28');
  });

  it('detects instalments that are past due', () => {
    expect(isPastDue('2025-06-10', new Date('2025-06-12T12:00:00Z'))).toBe(true);
    expect(isPastDue('2025-06-10', new Date('2025-06-08T12:00:00Z'))).toBe(false);
  });

  it('treats a due date as current for the whole Lagos business day', () => {
    expect(isPastDue('2025-06-10', new Date('2025-06-10T22:59:59.000Z'))).toBe(false);
    expect(isPastDue('2025-06-10', new Date('2025-06-10T23:00:00.000Z'))).toBe(true);
  });
});
