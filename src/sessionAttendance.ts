/* Per-session attendance lives beside the whole-day record, not on top of it.
   The daily screens still read one line per student per day: when a student has
   session marks for a date, those decide that day and the whole-day row for the
   same date is not used, so nobody is counted twice and nobody who attended a
   lesson shows up as a whole-day absence. */

export type AttendanceState = 'present' | 'absent' | 'late' | 'excused' | 'unknown';

const STATE_KEY: Record<string, AttendanceState> = {
  PRESENT: 'present', P: 'present',
  ABSENT: 'absent', A: 'absent',
  LATE: 'late', L: 'late',
  EXCUSED: 'excused', E: 'excused',
};

export function attendanceState(status: string | null | undefined): AttendanceState {
  return STATE_KEY[String(status ?? '').trim().toUpperCase()] || 'unknown';
}

export type DayRecord = { studentId: number; groupId: number; date: string; status: string };
export type SessionRecord = DayRecord & { sessionId: string };

export type DayEntry = {
  studentId: number;
  groupId: number;
  date: string;
  state: AttendanceState;
  source: 'session' | 'day';
  sessions: Array<{ sessionId: string; state: AttendanceState; status: string }>;
};

/**
 * One state for a day made of several lessons: attending any lesson counts as
 * attended, so a student is never a day-level absence because of a lesson they
 * missed while attending another.
 */
export function dayStateFromSessions(states: AttendanceState[]): AttendanceState {
  if (states.some((state) => state === 'present' || state === 'late')) return 'present';
  if (states.some((state) => state === 'absent')) return 'absent';
  if (states.some((state) => state === 'excused')) return 'excused';
  return 'unknown';
}

/**
 * The day-level status the existing screens already understand, derived from a
 * day's lessons. `null` means nothing was recorded, so the screen shows an empty
 * state instead of a status nobody gave.
 */
export function dayStatusFromSessions(states: AttendanceState[]): 'PRESENT' | 'ABSENT' | 'LATE' | 'EXCUSED' | null {
  if (states.includes('present')) return 'PRESENT';
  if (states.includes('late')) return 'LATE';
  if (states.includes('absent')) return 'ABSENT';
  if (states.includes('excused')) return 'EXCUSED';
  return null;
}

const key = (row: DayRecord) => `${row.groupId}:${row.studentId}:${row.date}`;

/**
 * The daily view over both tables. Session marks win for their date; every other
 * date keeps the whole-day row exactly as it was recorded.
 */
export function mergeDailyAttendance(dayRecords: DayRecord[], sessionRecords: SessionRecord[] = []): DayEntry[] {
  const bySession = new Map<string, SessionRecord[]>();
  for (const row of sessionRecords) {
    const group = bySession.get(key(row));
    if (group) group.push(row); else bySession.set(key(row), [row]);
  }

  const entries: DayEntry[] = [];
  for (const row of dayRecords) {
    if (bySession.has(key(row))) continue;
    entries.push({ studentId: row.studentId, groupId: row.groupId, date: row.date, state: attendanceState(row.status), source: 'day', sessions: [] });
  }
  for (const [mapKey, rows] of bySession) {
    const [groupId, studentId, date] = mapKey.split(':');
    const sessions = rows
      .map((row) => ({ sessionId: row.sessionId, state: attendanceState(row.status), status: row.status }))
      .sort((left, right) => left.sessionId.localeCompare(right.sessionId));
    entries.push({
      studentId: Number(studentId),
      groupId: Number(groupId),
      date,
      state: dayStateFromSessions(sessions.map((session) => session.state)),
      source: 'session',
      sessions,
    });
  }

  return entries.sort((left, right) =>
    left.date.localeCompare(right.date) || left.groupId - right.groupId || left.studentId - right.studentId);
}
