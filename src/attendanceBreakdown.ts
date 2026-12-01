/* Month-to-date attendance per group for the reports screen.
   Counts come only from attendance rows that exist. Nothing is inferred: a group
   with no records shows no rate instead of a zero, and a rate uses the same
   denominator the learning report uses (present + late + absent), with excused
   absences reported next to it rather than folded in. */

export type AttendanceCounts = { present: number; late: number; absent: number; excused: number };

const STATUS_KEY: Record<string, keyof AttendanceCounts> = {
  PRESENT: 'present', P: 'present',
  ABSENT: 'absent', A: 'absent',
  LATE: 'late', L: 'late',
  EXCUSED: 'excused', E: 'excused',
};

export type AttendanceCountRow = { groupId: number; status: string; count: number };

export function countAttendanceByGroup(rows: AttendanceCountRow[]): Map<number, AttendanceCounts> {
  const byGroup = new Map<number, AttendanceCounts>();
  for (const row of rows) {
    const key = STATUS_KEY[String(row.status || '').toUpperCase()];
    if (!key) continue;
    const counts = byGroup.get(row.groupId) || { present: 0, late: 0, absent: 0, excused: 0 };
    counts[key] += row.count;
    byGroup.set(row.groupId, counts);
  }
  return byGroup;
}

/** Attended share of the recorded states, as a whole percentage, or null when nothing was recorded. */
export function attendanceRate(counts: AttendanceCounts): number | null {
  const denominator = counts.present + counts.late + counts.absent;
  return denominator > 0 ? Math.round((100 * (counts.present + counts.late)) / denominator) : null;
}

export type BreakdownGroup = {
  id: number;
  grade: string;
  time: string;
  course?: { name: string } | null;
  teacher?: { name: string } | null;
};

export type GroupAttendanceRow = AttendanceCounts & {
  groupId: number;
  grade: string;
  time: string;
  course: string | null;
  teacher: string | null;
  enrolled: number;
  recorded: number;
  rate: number | null;
};

/** Groups with recorded attendance first, worst rate at the top; groups with no records last. */
export function summarizeGroupAttendance(
  groups: BreakdownGroup[],
  rows: AttendanceCountRow[],
  enrolled: Array<{ groupId: number; count: number }> = [],
): GroupAttendanceRow[] {
  const byGroup = countAttendanceByGroup(rows);
  const enrolledByGroup = new Map(enrolled.map((row) => [row.groupId, row.count]));
  const result = groups.map((group): GroupAttendanceRow => {
    const counts = byGroup.get(group.id) || { present: 0, late: 0, absent: 0, excused: 0 };
    return {
      groupId: group.id,
      grade: group.grade,
      time: group.time,
      course: group.course?.name || null,
      teacher: group.teacher?.name || null,
      enrolled: enrolledByGroup.get(group.id) || 0,
      recorded: counts.present + counts.late + counts.absent + counts.excused,
      ...counts,
      rate: attendanceRate(counts),
    };
  });
  return result.sort((a, b) => {
    if (a.rate === null && b.rate === null) return a.groupId - b.groupId;
    if (a.rate === null) return 1;
    if (b.rate === null) return -1;
    return a.rate - b.rate || a.groupId - b.groupId;
  });
}
