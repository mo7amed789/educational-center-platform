import { describe, expect, it } from 'vitest';
import { buildFollowUp, followUpState, shiftCalendarDate } from '../src/attendanceFollowUp.js';

const groups = [{ id: 996101, grade: 'الصف الأول' }, { id: 996102, grade: 'الصف الثاني' }];
const students = [
  { id: 996201, name: 'أحمد', phone: '01000000001', parent: 'والد أحمد' },
  { id: 996202, name: 'باسم', phone: null, parent: 'والد باسم' },
  { id: 996203, name: 'كريم', phone: '01000000003', parent: null },
];

describe('followUpState', () => {
  it('reads the states the center already writes', () => {
    expect(followUpState('PRESENT')).toBe('present');
    expect(followUpState('p')).toBe('present');
    expect(followUpState('ABSENT')).toBe('absent');
    expect(followUpState('a')).toBe('absent');
    expect(followUpState('LATE')).toBe('late');
    expect(followUpState('EXCUSED')).toBe('excused');
  });

  it('treats a missing or unfamiliar status as unknown, never absent', () => {
    expect(followUpState('')).toBe('unknown');
    expect(followUpState(null)).toBe('unknown');
    expect(followUpState('SOMETHING')).toBe('unknown');
  });
});

describe('shiftCalendarDate', () => {
  it('walks back across a month and a year without a timezone shift', () => {
    expect(shiftCalendarDate('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftCalendarDate('2026-01-01', -1)).toBe('2025-12-31');
    expect(shiftCalendarDate('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('buildFollowUp', () => {
  const rows = [
    { studentId: 996201, groupId: 996101, date: '2026-03-10', status: 'ABSENT' },
    { studentId: 996201, groupId: 996101, date: '2026-03-09', status: 'absent' },
    { studentId: 996201, groupId: 996101, date: '2026-03-08', status: 'A' },
    { studentId: 996201, groupId: 996101, date: '2026-03-07', status: 'PRESENT' },
    { studentId: 996202, groupId: 996101, date: '2026-03-10', status: 'LATE' },
    { studentId: 996203, groupId: 996102, date: '2026-03-10', status: 'EXCUSED' },
    { studentId: 996203, groupId: 996102, date: '2026-03-06', status: 'PRESENT' },
  ];

  it('lists who was absent and who was late on the selected day', () => {
    const result = buildFollowUp({ date: '2026-03-10', days: 14, threshold: 3, rows, students, groups });
    expect(result.today.absent.map((entry) => entry.name)).toEqual(['أحمد']);
    expect(result.today.late.map((entry) => entry.name)).toEqual(['باسم']);
    expect(result.totals).toEqual({ absentToday: 1, lateToday: 1, repeated: 1 });
  });

  it('carries the phone and guardian so a staff member can call, without sending anything', () => {
    const result = buildFollowUp({ date: '2026-03-10', days: 14, threshold: 3, rows, students, groups });
    expect(result.today.absent[0]).toMatchObject({ phone: '01000000001', guardian: 'والد أحمد', group: 'الصف الأول' });
    expect(result.today.late[0]).toMatchObject({ phone: null, guardian: 'والد باسم' });
  });

  it('reports repeated absence over the window and ignores excused days', () => {
    const result = buildFollowUp({ date: '2026-03-10', days: 14, threshold: 3, rows, students, groups });
    expect(result.repeated).toHaveLength(1);
    expect(result.repeated[0]).toMatchObject({ name: 'أحمد', absences: 3, lastAbsentDate: '2026-03-10' });
    expect(result.windowFrom).toBe('2026-02-25');
  });

  it('drops rows outside the window', () => {
    const result = buildFollowUp({ date: '2026-03-10', days: 3, threshold: 3, rows, students, groups });
    expect(result.windowFrom).toBe('2026-03-08');
    expect(result.repeated).toHaveLength(1);
    const narrow = buildFollowUp({ date: '2026-03-10', days: 2, threshold: 3, rows, students, groups });
    expect(narrow.repeated).toHaveLength(0);
  });

  it('says so when the day has no attendance at all instead of showing a clean sheet', () => {
    const result = buildFollowUp({ date: '2026-03-11', days: 14, threshold: 3, rows, students, groups });
    expect(result.today.absent).toHaveLength(0);
    expect(result.notes).toContain('NO_ATTENDANCE_RECORDED_TODAY');
  });

  it('skips rows for a student or group outside the caller scope', () => {
    const result = buildFollowUp({
      date: '2026-03-10', days: 14, threshold: 3,
      rows: [...rows, { studentId: 999999, groupId: 996101, date: '2026-03-10', status: 'ABSENT' }],
      students, groups,
    });
    expect(result.totals.absentToday).toBe(1);
  });
});
