/* In-platform absence and lateness follow-up.
   This reads the attendance rows that already exist and turns them into a short
   list a staff member can act on by phone or in person. It stores nothing, sends
   nothing, and never infers a state: a student with no record is not absent. */

export type FollowUpState = 'present' | 'absent' | 'late' | 'excused' | 'unknown';

const STATE_KEY: Record<string, FollowUpState> = {
  PRESENT: 'present', P: 'present',
  ABSENT: 'absent', A: 'absent',
  LATE: 'late', L: 'late',
  EXCUSED: 'excused', E: 'excused',
};

export function followUpState(status: string | null | undefined): FollowUpState {
  return STATE_KEY[String(status ?? '').trim().toUpperCase()] || 'unknown';
}

/** Calendar days back from a YYYY-MM-DD date, kept on the same day number in every timezone. */
export function shiftCalendarDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day) return date;
  const stamp = new Date(Date.UTC(year, month - 1, day));
  stamp.setUTCDate(stamp.getUTCDate() + days);
  return stamp.toISOString().slice(0, 10);
}

export type FollowUpRow = { studentId: number; groupId: number; date: string; status: string };
export type FollowUpStudent = { id: number; name: string; phone?: string | null; parent?: string | null };
export type FollowUpGroup = { id: number; grade: string };

export type FollowUpEntry = {
  studentId: number;
  name: string;
  phone: string | null;
  guardian: string | null;
  groupId: number;
  group: string;
  absences: number;
  lates: number;
  lastAbsentDate: string | null;
  lastLateDate: string | null;
};

export type FollowUpResult = {
  date: string;
  windowDays: number;
  windowFrom: string;
  threshold: number;
  today: { absent: FollowUpEntry[]; late: FollowUpEntry[] };
  repeated: FollowUpEntry[];
  totals: { absentToday: number; lateToday: number; repeated: number };
  notes: string[];
};

export type FollowUpInput = {
  date: string;
  days: number;
  threshold: number;
  rows: FollowUpRow[];
  students: FollowUpStudent[];
  groups: FollowUpGroup[];
};

const byName = (left: FollowUpEntry, right: FollowUpEntry) =>
  left.name.localeCompare(right.name, 'ar') || left.groupId - right.groupId || left.studentId - right.studentId;

/**
 * Absent and late students for one day, plus the students whose absences in the
 * window repeat. `rows` is expected to be scoped to the caller's groups already.
 */
export function buildFollowUp(input: FollowUpInput): FollowUpResult {
  const days = Math.min(Math.max(Math.trunc(input.days) || 14, 1), 90);
  const threshold = Math.min(Math.max(Math.trunc(input.threshold) || 3, 2), 20);
  const windowFrom = shiftCalendarDate(input.date, -(days - 1));
  const students = new Map(input.students.map((student) => [student.id, student]));
  const groups = new Map(input.groups.map((group) => [group.id, group]));
  const entries = new Map<string, FollowUpEntry>();
  const notes: string[] = [];

  const entryFor = (row: FollowUpRow): FollowUpEntry | null => {
    const student = students.get(row.studentId);
    const group = groups.get(row.groupId);
    if (!student || !group) return null;
    const key = `${row.groupId}:${row.studentId}`;
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        studentId: row.studentId,
        name: student.name,
        phone: student.phone ?? null,
        guardian: student.parent ?? null,
        groupId: row.groupId,
        group: group.grade,
        absences: 0,
        lates: 0,
        lastAbsentDate: null,
        lastLateDate: null,
      };
      entries.set(key, entry);
    }
    return entry;
  };

  let todayRecorded = 0;
  for (const row of input.rows) {
    if (!row.date || row.date < windowFrom || row.date > input.date) continue;
    if (row.date === input.date) todayRecorded += 1;
    const state = followUpState(row.status);
    if (state !== 'absent' && state !== 'late') continue;
    const entry = entryFor(row);
    if (!entry) continue;
    if (state === 'absent') {
      entry.absences += 1;
      if (!entry.lastAbsentDate || row.date > entry.lastAbsentDate) entry.lastAbsentDate = row.date;
    } else {
      entry.lates += 1;
      if (!entry.lastLateDate || row.date > entry.lastLateDate) entry.lastLateDate = row.date;
    }
  }

  const all = [...entries.values()];
  const absentToday = all.filter((entry) => entry.lastAbsentDate === input.date).sort(byName);
  const lateToday = all.filter((entry) => entry.lastLateDate === input.date).sort(byName);
  const repeated = all
    .filter((entry) => entry.absences >= threshold)
    .sort((left, right) => right.absences - left.absences || byName(left, right));

  if (todayRecorded === 0) notes.push('NO_ATTENDANCE_RECORDED_TODAY');

  return {
    date: input.date,
    windowDays: days,
    windowFrom,
    threshold,
    today: { absent: absentToday, late: lateToday },
    repeated,
    totals: { absentToday: absentToday.length, lateToday: lateToday.length, repeated: repeated.length },
    notes,
  };
}
