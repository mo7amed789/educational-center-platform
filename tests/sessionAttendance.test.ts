import { describe, expect, it } from 'vitest';
import { attendanceState, dayStateFromSessions, dayStatusFromSessions, mergeDailyAttendance } from '../src/sessionAttendance.js';
import { buildFollowUp } from '../src/attendanceFollowUp.js';

const day = (studentId: number, groupId: number, date: string, status: string) => ({ studentId, groupId, date, status });
const session = (sessionId: string, studentId: number, groupId: number, date: string, status: string) => ({ sessionId, studentId, groupId, date, status });

describe('attendanceState', () => {
  it('reads the states the center already writes, and never guesses', () => {
    expect(attendanceState('present')).toBe('present');
    expect(attendanceState('A')).toBe('absent');
    expect(attendanceState('LATE')).toBe('late');
    expect(attendanceState('e')).toBe('excused');
    expect(attendanceState('')).toBe('unknown');
  });
});

describe('dayStateFromSessions', () => {
  it('counts a day as attended when any lesson was attended', () => {
    expect(dayStateFromSessions(['absent', 'present'])).toBe('present');
    expect(dayStateFromSessions(['late'])).toBe('present');
  });

  it('counts a day as absent only when every lesson was missed', () => {
    expect(dayStateFromSessions(['absent', 'absent'])).toBe('absent');
    expect(dayStateFromSessions(['absent', 'excused'])).toBe('absent');
    expect(dayStateFromSessions(['excused'])).toBe('excused');
    expect(dayStateFromSessions([])).toBe('unknown');
  });
});

describe('mergeDailyAttendance', () => {
  it('keeps whole-day rows exactly as recorded when there are no sessions', () => {
    const merged = mergeDailyAttendance([
      day(997101, 997201, '2026-03-10', 'ABSENT'),
      day(997102, 997201, '2026-03-10', 'PRESENT'),
    ]);
    expect(merged.map((entry) => [entry.studentId, entry.state, entry.source])).toEqual([
      [997101, 'absent', 'day'],
      [997102, 'present', 'day'],
    ]);
  });

  it('does not count a student twice when a date has session marks', () => {
    const merged = mergeDailyAttendance(
      [day(997101, 997201, '2026-03-10', 'ABSENT')],
      [session('s1', 997101, 997201, '2026-03-10', 'PRESENT'), session('s2', 997101, 997201, '2026-03-10', 'ABSENT')],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ studentId: 997101, state: 'present', source: 'session' });
    expect(merged[0].sessions).toHaveLength(2);
  });

  it('leaves the other dates of the same student on their whole-day row', () => {
    const merged = mergeDailyAttendance(
      [day(997101, 997201, '2026-03-10', 'ABSENT'), day(997101, 997201, '2026-03-09', 'PRESENT')],
      [session('s1', 997101, 997201, '2026-03-10', 'PRESENT')],
    );
    expect(merged.map((entry) => [entry.date, entry.state, entry.source])).toEqual([
      ['2026-03-09', 'present', 'day'],
      ['2026-03-10', 'present', 'session'],
    ]);
  });

  it('keeps groups apart for the same student and date', () => {
    const merged = mergeDailyAttendance(
      [day(997101, 997201, '2026-03-10', 'ABSENT'), day(997101, 997202, '2026-03-10', 'PRESENT')],
      [session('s1', 997101, 997201, '2026-03-10', 'PRESENT')],
    );
    expect(merged.map((entry) => [entry.groupId, entry.state, entry.source])).toEqual([
      [997201, 'present', 'session'],
      [997202, 'present', 'day'],
    ]);
  });

  it('orders the day deterministically', () => {
    const merged = mergeDailyAttendance([
      day(997102, 997201, '2026-03-10', 'PRESENT'),
      day(997101, 997201, '2026-03-11', 'ABSENT'),
    ]);
    expect(merged.map((entry) => entry.date)).toEqual(['2026-03-10', '2026-03-11']);
  });
});

describe('dayStatusFromSessions', () => {
  it('gives the day-level status the existing screens already render', () => {
    expect(dayStatusFromSessions(['present', 'absent'])).toBe('PRESENT');
    expect(dayStatusFromSessions(['late'])).toBe('LATE');
    expect(dayStatusFromSessions(['absent', 'absent'])).toBe('ABSENT');
    expect(dayStatusFromSessions(['excused'])).toBe('EXCUSED');
    expect(dayStatusFromSessions([])).toBeNull();
  });
});

describe('session marks and the follow-up panel', () => {
  it('shows a session absence once and never as a whole-day absence too', () => {
    const dayRows = [{ studentId: 997301, groupId: 997401, date: '2026-03-10', status: 'ABSENT' }];
    const sessionRows = [
      { sessionId: 's1', studentId: 997301, groupId: 997401, date: '2026-03-10', status: 'ABSENT' },
      { sessionId: 's2', studentId: 997301, groupId: 997401, date: '2026-03-10', status: 'PRESENT' },
    ];
    const merged = mergeDailyAttendance(dayRows, sessionRows).map((entry) => ({ studentId: entry.studentId, groupId: entry.groupId, date: entry.date, status: entry.state }));
    const result = buildFollowUp({
      date: '2026-03-10', days: 14, threshold: 3, rows: merged,
      students: [{ id: 997301, name: 'سارة', phone: '0100', parent: 'والد سارة' }],
      groups: [{ id: 997401, grade: 'الصف الثاني' }],
    });
    expect(result.today.absent).toHaveLength(0);
    expect(result.today.late).toHaveLength(0);
    expect(result.repeated).toHaveLength(0);
  });

  it('counts a day where every lesson was missed as one absent day', () => {
    const sessionRows = [
      { sessionId: 's1', studentId: 997302, groupId: 997401, date: '2026-03-10', status: 'ABSENT' },
      { sessionId: 's2', studentId: 997302, groupId: 997401, date: '2026-03-10', status: 'ABSENT' },
    ];
    const merged = mergeDailyAttendance([], sessionRows).map((entry) => ({ studentId: entry.studentId, groupId: entry.groupId, date: entry.date, status: entry.state }));
    const result = buildFollowUp({
      date: '2026-03-10', days: 14, threshold: 3, rows: merged,
      students: [{ id: 997302, name: 'هاني', phone: null, parent: null }],
      groups: [{ id: 997401, grade: 'الصف الثاني' }],
    });
    expect(result.today.absent.map((entry) => entry.name)).toEqual(['هاني']);
    expect(result.today.absent[0].absences).toBe(1);
  });
});
