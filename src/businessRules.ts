// Small pure helpers for business rules that must not depend on the server's time zone.
export const CENTER_TIME_ZONE = process.env.CENTER_TIME_ZONE || 'Africa/Cairo';

/** Calendar date (YYYY-MM-DD) in the center's time zone, not UTC. */
export function centerDate(now: Date = new Date(), timeZone: string = CENTER_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export const centerMonth = (now: Date = new Date(), timeZone: string = CENTER_TIME_ZONE) => centerDate(now, timeZone).slice(0, 7);

/** UTC instants for the first and last moment of a calendar day in the center's time zone. */
export function centerDayBounds(date: string, timeZone: string = CENTER_TIME_ZONE): { start: Date; end: Date } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const calendarDay = new Date(date + 'T12:00:00Z');
  if (!Number.isFinite(calendarDay.getTime()) || calendarDay.toISOString().slice(0, 10) !== date) return null;
  const offsetAt = (utcNoon: number) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(utcNoon));
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
    const asIfUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    return asIfUtc - Math.floor(utcNoon / 1000) * 1000;
  };
  const dayStart = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) - offsetAt(Date.UTC(y, m - 1, d, 12));
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const start = dayStart(year, month, day);
  const end = dayStart(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()) - 1;
  return { start: new Date(start), end: new Date(end) };
}

/**
 * Payments add up. A second partial payment completes the month instead of replacing the first one.
 * `due` is what the student owes after any real discount.
 */
export function paymentOutcome(due: number, alreadyPaid: number, newPayment: number) {
  const totalPaid = Math.max(0, alreadyPaid) + newPayment;
  const remaining = Math.max(0, due - totalPaid);
  return { totalPaid, remaining, status: (remaining === 0 ? 'paid' : 'partial') as 'paid' | 'partial' };
}

/** A pending or partial fee past its due date is overdue; paid stays paid. */
export function effectiveSubscriptionStatus(status: string, dueOn: string, today: string = centerDate()): string {
  return (status === 'pending' || status === 'partial') && dueOn < today ? 'overdue' : status;
}

/** Scanning a card must never change a record the staff already made. LATE stays LATE; a recorded status word stays; otherwise PRESENT. */
export function scanAttendanceStatus(existing?: string | null): 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED' {
  const word = legacyStatusWord(String(existing || '')) || String(existing || '').toUpperCase();
  return word === 'LATE' || word === 'ABSENT' || word === 'EXCUSED' ? word : 'PRESENT';
}

/** Old workbooks stored p/a/l/e (any case). Returns the full status word, or null when it is not a legacy value. */
export function legacyStatusWord(value: string): 'PRESENT' | 'ABSENT' | 'LATE' | 'EXCUSED' | null {
  return ({ p: 'PRESENT', a: 'ABSENT', l: 'LATE', e: 'EXCUSED' } as const)[value.trim().toLowerCase() as 'p'] ?? null;
}

/**
 * Paid fees that have no payment record yet (for example from an Excel import).
 * The payment amount is what the student owed after discount. Fees owing nothing are skipped.
 * Months that already have a payment record are never touched.
 */
export function paidFeesWithoutPayment(
  fees: Array<{ studentId: number; groupId: number; month: string; amount: number; discount: number }>,
  recorded: Set<string>,
) {
  return fees
    .filter((fee) => !recorded.has(`${fee.studentId}|${fee.groupId}|${fee.month}`))
    .map((fee) => ({ studentId: fee.studentId, groupId: fee.groupId, month: fee.month, amount: Math.max(0, fee.amount - fee.discount) }))
    .filter((row) => row.amount > 0);
}
