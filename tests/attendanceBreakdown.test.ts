import { describe, expect, it } from 'vitest';
import { attendanceRate, countAttendanceByGroup, summarizeGroupAttendance } from '../src/attendanceBreakdown.js';

const group = (id: number, grade = `Grade ${id}`, time = '10:00', teacher = `Teacher ${id}`) => ({ id, grade, time, teacher: { name: teacher }, course: { name: 'Math' } });

describe('attendance breakdown for the reports screen', () => {
  it('counts canonical and legacy status letters the same way', () => {
    const counts = countAttendanceByGroup([
      { groupId: 1, status: 'PRESENT', count: 2 },
      { groupId: 1, status: 'p', count: 1 },
      { groupId: 1, status: 'LATE', count: 1 },
      { groupId: 1, status: 'a', count: 3 },
      { groupId: 1, status: 'EXCUSED', count: 1 },
    ]).get(1);
    expect(counts).toEqual({ present: 3, late: 1, absent: 3, excused: 1 });
  });

  it('ignores a status it does not recognize instead of counting it', () => {
    const counts = countAttendanceByGroup([
      { groupId: 1, status: 'PRESENT', count: 1 },
      { groupId: 1, status: 'SOMETHING', count: 9 },
    ]).get(1);
    expect(counts).toEqual({ present: 1, late: 0, absent: 0, excused: 0 });
  });

  it('measures attendance over present, late and absent, and leaves excused out of the rate', () => {
    expect(attendanceRate({ present: 3, late: 1, absent: 0, excused: 0 })).toBe(100);
    expect(attendanceRate({ present: 1, late: 0, absent: 1, excused: 0 })).toBe(50);
    expect(attendanceRate({ present: 0, late: 0, absent: 2, excused: 5 })).toBe(0);
  });

  it('reports no rate rather than zero when nothing was recorded', () => {
    expect(attendanceRate({ present: 0, late: 0, absent: 0, excused: 0 })).toBeNull();
  });

  it('puts the worst group first and leaves unrecorded groups at the end', () => {
    const rows = summarizeGroupAttendance(
      [group(1), group(2), group(3), group(4)],
      [
        { groupId: 1, status: 'PRESENT', count: 9 },
        { groupId: 1, status: 'ABSENT', count: 1 },
        { groupId: 2, status: 'PRESENT', count: 4 },
        { groupId: 2, status: 'ABSENT', count: 6 },
        { groupId: 3, status: 'EXCUSED', count: 2 },
      ],
      [{ groupId: 1, count: 12 }, { groupId: 2, count: 10 }, { groupId: 3, count: 2 }, { groupId: 4, count: 5 }],
    );
    expect(rows.map((row) => row.groupId)).toEqual([2, 1, 3, 4]);
    expect(rows[0]).toMatchObject({ rate: 40, recorded: 10 });
    expect(rows[1]).toMatchObject({ rate: 90, recorded: 10 });
    // Excused absences alone leave no rate: nothing was attended and nothing was missed unexcused.
    expect(rows[2]).toMatchObject({ rate: null, recorded: 2, excused: 2, enrolled: 2 });
    expect(rows[3]).toMatchObject({ rate: null, recorded: 0, enrolled: 5 });
  });

  it('keeps every group the caller passed, even one with no enrolment or attendance', () => {
    const rows = summarizeGroupAttendance([group(7, 'Grade 7', '18:00', 'Mr Ali')], []);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ groupId: 7, grade: 'Grade 7', time: '18:00', teacher: 'Mr Ali', course: 'Math', enrolled: 0, present: 0, late: 0, absent: 0, excused: 0, rate: null });
  });

  it('orders equally rated groups by group id so the table does not shuffle between loads', () => {
    const rows = summarizeGroupAttendance(
      [group(12), group(9)],
      [{ groupId: 12, status: 'PRESENT', count: 1 }, { groupId: 9, status: 'PRESENT', count: 1 }],
    );
    expect(rows.map((row) => row.groupId)).toEqual([9, 12]);
  });

  it('returns an empty table for an account with no groups', () => {
    expect(summarizeGroupAttendance([], [{ groupId: 1, status: 'PRESENT', count: 1 }])).toEqual([]);
  });
});
