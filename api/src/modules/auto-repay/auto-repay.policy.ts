import { addCalendarDays, toBusinessDateString } from '../../lib/dates';

export const RETRY_SLOT_HOURS = [8, 14, 20] as const;
export const DAILY_SLOT_HOUR = 8;

export function lagosSlot(date: string, hour: number): Date {
  return new Date(`${date}T${hour.toString().padStart(2, '0')}:00:00.000+01:00`);
}

export function latestEligibleSlot(dueDate: string, now: Date): Date | null {
  const today = toBusinessDateString(now);

  if (today < dueDate) {
    return null;
  }

  if (today === dueDate) {
    const elapsed = RETRY_SLOT_HOURS.map((hour) => lagosSlot(dueDate, hour)).filter((slot) => slot <= now);
    return elapsed.length > 0 ? elapsed[elapsed.length - 1]! : null;
  }

  const todayEight = lagosSlot(today, DAILY_SLOT_HOUR);
  if (now >= todayEight) {
    return todayEight;
  }

  const yesterdayEight = lagosSlot(addCalendarDays(today, -1), DAILY_SLOT_HOUR);
  const dueDateLastSlot = lagosSlot(dueDate, RETRY_SLOT_HOURS[RETRY_SLOT_HOURS.length - 1]!);
  return yesterdayEight > dueDateLastSlot ? yesterdayEight : dueDateLastSlot;
}

export function nextEligibleSlot(dueDate: string, now: Date): Date {
  const today = toBusinessDateString(now);

  if (today <= dueDate) {
    for (const hour of RETRY_SLOT_HOURS) {
      const slot = lagosSlot(dueDate, hour);
      if (slot > now) {
        return slot;
      }
    }
    return lagosSlot(addCalendarDays(dueDate, 1), DAILY_SLOT_HOUR);
  }

  const todayEight = lagosSlot(today, DAILY_SLOT_HOUR);
  return now < todayEight ? todayEight : lagosSlot(addCalendarDays(today, 1), DAILY_SLOT_HOUR);
}
