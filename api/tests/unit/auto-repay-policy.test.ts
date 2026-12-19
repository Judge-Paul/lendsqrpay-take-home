import { latestEligibleSlot, nextEligibleSlot } from '../../src/modules/auto-repay/auto-repay.policy';

const lagos = (value: string) => new Date(`${value}+01:00`);
const iso = (value: Date | null) => value?.toISOString() ?? null;

describe('auto-repay slots', () => {
  const dueDate = '2026-03-10';

  it('does not attempt before the due date 08:00 slot', () => {
    expect(iso(latestEligibleSlot(dueDate, lagos('2026-03-09T10:00:00')))).toBeNull();
    expect(iso(latestEligibleSlot(dueDate, lagos('2026-03-10T07:59:59')))).toBeNull();
    expect(iso(nextEligibleSlot(dueDate, lagos('2026-03-09T10:00:00')))).toBe('2026-03-10T07:00:00.000Z');
  });

  it('uses 08:00, 14:00 and 20:00 on the due date', () => {
    expect(iso(latestEligibleSlot(dueDate, lagos('2026-03-10T08:00:00')))).toBe('2026-03-10T07:00:00.000Z');
    expect(iso(latestEligibleSlot(dueDate, lagos('2026-03-10T13:59:59')))).toBe('2026-03-10T07:00:00.000Z');
    expect(iso(latestEligibleSlot(dueDate, lagos('2026-03-10T14:00:00')))).toBe('2026-03-10T13:00:00.000Z');
    expect(iso(latestEligibleSlot(dueDate, lagos('2026-03-10T20:30:00')))).toBe('2026-03-10T19:00:00.000Z');
    expect(iso(nextEligibleSlot(dueDate, lagos('2026-03-10T09:00:00')))).toBe('2026-03-10T13:00:00.000Z');
  });

  it('falls back to a daily 08:00 attempt after the due date', () => {
    expect(iso(latestEligibleSlot(dueDate, lagos('2026-03-11T07:00:00')))).toBe('2026-03-10T19:00:00.000Z');
    expect(iso(latestEligibleSlot(dueDate, lagos('2026-03-11T08:00:00')))).toBe('2026-03-11T07:00:00.000Z');
    expect(iso(latestEligibleSlot(dueDate, lagos('2026-03-12T09:00:00')))).toBe('2026-03-12T07:00:00.000Z');
    expect(iso(nextEligibleSlot(dueDate, lagos('2026-03-11T09:00:00')))).toBe('2026-03-12T07:00:00.000Z');
  });

  it('crosses the Lagos midnight boundary exactly once', () => {
    const beforeMidnight = new Date('2026-03-10T22:59:59.000Z');
    const afterMidnight = new Date('2026-03-10T23:00:00.000Z');
    expect(iso(latestEligibleSlot(dueDate, beforeMidnight))).toBe('2026-03-10T19:00:00.000Z');
    expect(iso(latestEligibleSlot(dueDate, afterMidnight))).toBe('2026-03-10T19:00:00.000Z');
    expect(iso(nextEligibleSlot(dueDate, afterMidnight))).toBe('2026-03-11T07:00:00.000Z');
  });
});
