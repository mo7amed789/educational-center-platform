import { effectiveSubscriptionStatus, legacyStatusWord } from './businessRules.js';

type AttendanceCount = { date: string; status: string; _count: { _all: number } };

/** Seven calendar days, including empty days. Missing records never become absences. */
export function attendanceTrend(today: string, rows: AttendanceCount[]) {
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() - 6 + index);
    return { date: date.toISOString().slice(0, 10), present: 0, late: 0, absent: 0, excused: 0, unknown: 0, recorded: 0, rate: null as number | null };
  });
  for (const row of rows) {
    const day = days.find(day => day.date === row.date);
    if (!day) continue;
    const status = (legacyStatusWord(row.status) || row.status.trim().toUpperCase()).toLowerCase();
    const key = ['present', 'late', 'absent', 'excused'].includes(status) ? status as 'present' | 'late' | 'absent' | 'excused' : 'unknown';
    day[key] += row._count._all;
    day.recorded += row._count._all;
  }
  for (const day of days) {
    const denominator = day.present + day.late + day.absent;
    day.rate = denominator ? Math.round(100 * (day.present + day.late) / denominator) : null;
  }
  return days;
}

type Fee = { studentId: number; groupId: number; amount: number; discount: number; status: string; dueOn: string };
type Payment = { studentId: number; groupId: number; amount: number };

/** Distinguishes recorded cash, net fees and unpaid balances; joins by pupil AND group. */
export function billingInsights(fees: Fee[], payments: Payment[], today: string) {
  const amounts = new Map(payments.map(row => [`${row.studentId}|${row.groupId}`, row.amount]));
  const statuses: Record<string, number> = { paid: 0, partial: 0, pending: 0, overdue: 0 };
  let netFees = 0, outstanding = 0, overdueAmount = 0, unrecordedPaidAmount = 0;
  for (const fee of fees) {
    const due = Math.max(0, fee.amount - fee.discount);
    const recorded = amounts.get(`${fee.studentId}|${fee.groupId}`) || 0;
    const status = effectiveSubscriptionStatus(fee.status, fee.dueOn, today);
    statuses[status] = (statuses[status] || 0) + 1;
    netFees += due;
    // A legacy/imported fee marked paid is settled even without a receipt.
    const remaining = fee.status === 'paid' ? 0 : Math.max(0, due - recorded);
    outstanding += remaining;
    if (status === 'overdue') overdueAmount += remaining;
    if (fee.status === 'paid' && !amounts.has(`${fee.studentId}|${fee.groupId}`)) unrecordedPaidAmount += due;
  }
  return { netFees, outstanding, overdueAmount, unrecordedPaidAmount, effectiveSubscriptions: statuses };
}
