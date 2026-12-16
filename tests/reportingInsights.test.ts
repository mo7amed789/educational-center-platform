import { describe, expect, it } from 'vitest';
import { attendanceTrend, billingInsights } from '../src/reportingInsights.js';
import { centerDayBounds } from '../src/businessRules.js';

describe('dashboard attendance insights', () => {
  it('includes empty days across month boundaries without inventing absence', () => {
    const days = attendanceTrend('2026-12-03', []);
    expect(days.map(day => day.date)).toEqual(['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']);
    expect(days.every(day => day.recorded === 0 && day.rate === null)).toBe(true);
  });
  it('normalizes legacy statuses and excludes excused and unknown records from the rate', () => {
    const rows = [['p', 2], [' LATE ', 1], ['A', 1], ['EXCUSED', 3], ['invalid', 2]].map(([status, count]) => ({ date: '2026-12-03', status: String(status), _count: { _all: Number(count) } }));
    rows.push({ date: '2026-10-01', status: 'ABSENT', _count: { _all: 100 } });
    expect(attendanceTrend('2026-12-03', rows).at(-1)).toMatchObject({ present: 2, late: 1, absent: 1, excused: 3, unknown: 2, recorded: 9, rate: 75 });
  });
  it('keeps a day of excused absences unscored', () => {
    expect(attendanceTrend('2026-12-03', [{ date: '2026-12-03', status: 'e', _count: { _all: 5 } }]).at(-1)?.rate).toBeNull();
  });
});

describe('dashboard financial balances', () => {
  it('joins payments by both student and group, applies discounts, and derives overdue balances', () => {
    const result = billingInsights([
      { studentId: 1, groupId: 1, amount: 300, discount: 50, status: 'partial', dueOn: '2026-12-01' },
      { studentId: 1, groupId: 2, amount: 200, discount: 0, status: 'pending', dueOn: '2026-12-20' },
      { studentId: 2, groupId: 1, amount: 100, discount: 20, status: 'paid', dueOn: '2026-12-01' },
    ], [{ studentId: 1, groupId: 1, amount: 100 }], '2026-12-03');
    expect(result).toEqual({ netFees: 530, outstanding: 350, overdueAmount: 150, unrecordedPaidAmount: 80, effectiveSubscriptions: { paid: 1, partial: 0, pending: 1, overdue: 1 } });
  });
  it('does not make balances negative or count a recorded paid fee as imported cash', () => {
    const result = billingInsights([
      { studentId: 1, groupId: 1, amount: 100, discount: 0, status: 'paid', dueOn: '2026-12-01' },
      { studentId: 2, groupId: 1, amount: 100, discount: 150, status: 'pending', dueOn: '2026-12-01' },
    ], [{ studentId: 1, groupId: 1, amount: 120 }], '2026-12-03');
    expect(result).toMatchObject({ netFees: 100, outstanding: 0, overdueAmount: 0, unrecordedPaidAmount: 0 });
  });
});

describe('strict calendar day bounds', () => {
  it.each(['2026-02-29', '2026-02-31', '2026-04-31', '2026-13-01', '2026-00-10', '2026-12-00'])('rejects impossible date %s', date => {
    expect(centerDayBounds(date, 'Africa/Cairo')).toBeNull();
  });
  it('accepts leap day and includes the whole local day', () => {
    const result = centerDayBounds('2024-02-29', 'Africa/Cairo');
    expect(result?.start.toISOString()).toBe('2024-02-28T22:00:00.000Z');
    expect(result?.end.toISOString()).toBe('2024-02-29T21:59:59.999Z');
  });
});
