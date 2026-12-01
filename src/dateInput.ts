import { z } from 'zod';

/** A real calendar day, not just the yyyy-mm-dd shape: 2026-02-31 and 2026-13-01 are not days. */
export function isCalendarDay(value: string): boolean {
  if (!/^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export const calendarDate = z.string().regex(/^(19|20|21)\d{2}-\d{2}-\d{2}$/).refine(isCalendarDay, { message: 'INVALID_DATE' });
