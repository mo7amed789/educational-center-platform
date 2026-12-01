import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from './auth.js';
import { authorize } from './authorization.js';
import { prisma } from './prisma.js';
import { sessionAttendanceReady } from './schemaReadiness.js';
import { attendanceState } from './sessionAttendance.js';
import { assignedGroupScope } from './resourceScopes.js';

/* Per-session attendance sits beside the whole-day record. Nothing here touches
   the Attendance table: a database without the new table simply has no
   per-session marking, and the day-level screens keep working as they are. */

const STATUS = z.enum(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']);
const unavailable = { error: 'SESSION_ATTENDANCE_UNAVAILABLE' } as const;

const canMarkSession = (role: string) => !['TEACHER', 'STUDENT', 'GUARDIAN'].includes(role);

export function registerSessionAttendanceRoutes(app: FastifyInstance) {
  // The roster for one lesson, with the marks already taken for it.
  app.get('/api/center/attendance/session', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'attendance.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    if (!(await sessionAttendanceReady(prisma))) return reply.code(409).send(unavailable);
    const query = z.object({ sessionId: z.string().trim().min(1).max(64) }).strict().safeParse(request.query);
    if (!query.success) return reply.code(422).send({ error: 'INVALID_SELECTION' });
    const session = await prisma.lessonSession.findFirst({
      where: { id: query.data.sessionId, group: assignedGroupScope(user) },
      select: { id: true, groupId: true, date: true, startsAt: true, endsAt: true, status: true, topic: true, group: { select: { grade: true } } },
    });
    if (!session) return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
    const [enrollments, marks] = await Promise.all([
      prisma.enrollment.findMany({ where: { groupId: session.groupId, student: { centerId: user.centerId } }, select: { student: { select: { id: true, name: true } } }, orderBy: [{ student: { name: 'asc' } }, { studentId: 'asc' }] }),
      prisma.sessionAttendance.findMany({ where: { sessionId: session.id }, select: { studentId: true, status: true, note: true } }),
    ]);
    const byStudent = new Map(marks.map((mark) => [mark.studentId, mark]));
    const students = enrollments.map((row) => {
      const mark = byStudent.get(row.student.id);
      return {
        studentId: row.student.id,
        name: row.student.name,
        status: mark?.status ?? null,
        state: mark ? attendanceState(mark.status) : 'unknown',
        note: mark?.note ?? null,
      };
    });
    return { session, students, marked: marks.length, total: students.length, capabilities: { canMark: canMarkSession(user.role) } };
  });

  // One student, one lesson. Repeating the same mark updates it; it never adds
  // a second row, and it never writes a whole-day row.
  app.post('/api/center/attendance/session', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !canMarkSession(user.role) || !(await authorize(user.id, 'attendance.create', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    if (!(await sessionAttendanceReady(prisma))) return reply.code(409).send(unavailable);
    const input = z.object({
      sessionId: z.string().trim().min(1).max(64),
      studentId: z.number().int().positive().max(2147483647),
      status: STATUS,
      note: z.string().trim().max(200).optional(),
    }).strict().safeParse(request.body);
    if (!input.success) return reply.code(422).send({ error: 'INVALID_SELECTION' });
    const session = await prisma.lessonSession.findFirst({
      where: { id: input.data.sessionId, group: assignedGroupScope(user) },
      select: { id: true, groupId: true, date: true },
    });
    if (!session) return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
    const enrolled = await prisma.enrollment.findFirst({ where: { groupId: session.groupId, studentId: input.data.studentId, student: { centerId: user.centerId } }, select: { studentId: true } });
    if (!enrolled) return reply.code(404).send({ error: 'STUDENT_NOT_IN_GROUP' });
    const mark = await prisma.$transaction(async (tx) => {
      const saved = await tx.sessionAttendance.upsert({
        where: { sessionId_studentId: { sessionId: session.id, studentId: input.data.studentId } },
        update: { status: input.data.status, note: input.data.note ?? null, markedBy: user.id, date: session.date, groupId: session.groupId },
        create: { sessionId: session.id, studentId: input.data.studentId, groupId: session.groupId, date: session.date, status: input.data.status, note: input.data.note ?? null, markedBy: user.id },
      });
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'attendance.session.record', entity: 'SessionAttendance', entityId: `${session.id}:${input.data.studentId}`, metadata: JSON.stringify({ status: input.data.status, date: session.date }) } });
      return saved;
    });
    return { attendance: mark, state: attendanceState(mark.status) };
  });
}
