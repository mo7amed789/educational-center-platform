import { calendarDate } from './dateInput.js';
import { centerDate, centerDayBounds, centerMonth, effectiveSubscriptionStatus, paidFeesWithoutPayment, paymentOutcome, scanAttendanceStatus } from './businessRules.js';
import { assertLearningSchemaReady, paymentAdjustmentReady, paymentSourceReady } from './schemaReadiness.js';
import { registerPaymentAdjustmentRoutes, mayAdjustPayments, netPaidAmount } from './paymentAdjustments.js';
import { registerNotificationRoutes } from './notifications.js';
import Fastify from 'fastify';
import { registerAutoUpdateRoutes } from './autoUpdate.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { studentSearchWhere } from './studentSearch.js';
import { summarizeGroupAttendance } from './attendanceBreakdown.js';
import { buildFollowUp, shiftCalendarDate } from './attendanceFollowUp.js';
import { mergeDailyAttendance } from './sessionAttendance.js';
import { prisma } from './prisma.js';
import { branchScope, assignedGroupScope, studentScope, teacherScope, branchForWrite, registerBranchScopeGuard, isBranchBound } from './resourceScopes.js';
import { findRoomConflicts } from './scheduleConflicts.js';
import { registerMonthlyReportRoutes } from './monthlyReports.js';
import { registerKioskStudentRoutes } from './kioskStudents.js';
import { registerSelectedAttendanceRoutes } from './selectedAttendance.js';
import { registerSessionAttendanceRoutes } from './sessionAttendanceRoutes.js';
import { registerExamRoutes } from './exams.js';
import { createSession, destroySession, publicUser, requirePermission, requireUser, currentUser, generateMfaSecret, verifyMfaCode, SESSION_COOKIE } from './auth.js';
import { authorize } from './authorization.js';
import { migrateLegacyData } from './legacyMigration.js';
import ExcelJS from 'exceljs';
import QRCode from 'qrcode';

const startedAt = Date.now();
const requestMetrics = { total: 0, errors: 0, byStatus: new Map<number, number>() };

function assertProductionConfig(): void {
  if (process.env.NODE_ENV !== 'production') return;
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === 'replace-with-a-long-random-secret' || process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be a strong production secret');
  if (!process.env.DATABASE_URL || process.env.DATABASE_URL.startsWith('file:')) throw new Error('DATABASE_URL must point to PostgreSQL in production');
}

const financeMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const financeDate = calendarDate;

/** Session marks in a date range, or nothing when that table is not there yet. */
async function sessionAttendanceRows(client: typeof prisma, groupIds: number[], from: string, to: string) {
  try {
    return await client.sessionAttendance.findMany({ where: { groupId: { in: groupIds }, date: { gte: from, lte: to } }, select: { sessionId: true, studentId: true, groupId: true, date: true, status: true } });
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === 'P2021' || code === 'P2022' || (error as { name?: unknown })?.name === 'PrismaClientValidationError') return [];
    throw error;
  }
}

export function buildApp() {
  const app = Fastify({ logger: process.env.NODE_ENV === 'test' ? false : { serializers: { req(request) { return { method: request.method, url: request.url?.split('?')[0], remoteAddress: request.ip }; } } }, bodyLimit: 1024 * 1024 });
  app.register(cookie);
  app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  app.register(helmet, { contentSecurityPolicy: false });
  app.register(rateLimit, { max: 100, timeWindow: '1 minute' });
  registerBranchScopeGuard(app);
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) return reply.code(422).send({ error: 'INVALID_INPUT' });
    const code = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined;
    const status = typeof code === 'number' && code >= 400 && code < 500 ? code : 500;
    if (status === 500) request.log.error({ requestId: request.id }, 'Request failed');
    return reply.code(status).send({ error: status === 500 ? 'INTERNAL_SERVER_ERROR' : 'INVALID_REQUEST' });
  });
  app.addHook('onResponse', async (request, reply) => {
    requestMetrics.total += 1;
    requestMetrics.byStatus.set(reply.statusCode, (requestMetrics.byStatus.get(reply.statusCode) || 0) + 1);
    if (reply.statusCode >= 500) requestMetrics.errors += 1;
  });

  app.get('/', async (_request, reply) => {
    const html = await readFile(path.join(process.cwd(), 'center-admin-v2.html'), 'utf8');
    return reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(html);
  });
  app.get('/assets/kiosk-student-profile.js', async (_request, reply) => {
    const script = await readFile(path.join(process.cwd(), 'assets/kiosk-student-profile.js'), 'utf8');
    return reply.header('Cache-Control', 'no-cache').type('application/javascript; charset=utf-8').send(script);
  });

  app.get('/assets/platform-theme.css', async (_request, reply) => {
    const css = await readFile(path.join(process.cwd(), 'assets/platform-theme.css'), 'utf8');
    return reply.header('Cache-Control', 'no-cache').type('text/css; charset=utf-8').send(css);
  });

  // IBM Plex Sans Arabic is embedded in this stylesheet as data URIs
  // (see assets/fonts/OFL.txt), so no font files or external requests
  // are needed and Arabic renders identically offline.
  app.get('/assets/fonts.css', async (_request, reply) => {
    const css = await readFile(path.join(process.cwd(), 'assets/fonts.css'), 'utf8');
    return reply.header('Cache-Control', 'no-cache').type('text/css; charset=utf-8').send(css);
  });

  app.get('/assets/teacher-attendance.js', async (_request, reply) => {
    const script = await readFile(path.join(process.cwd(), 'assets/teacher-attendance.js'), 'utf8');
    return reply.header('Cache-Control', 'no-cache').type('application/javascript; charset=utf-8').send(script);
  });

  app.get('/assets/exam-grade-entry.js', async (_request, reply) => {
    const script = await readFile(path.join(process.cwd(), 'assets/exam-grade-entry.js'), 'utf8');
    return reply.header('Cache-Control', 'no-cache').type('application/javascript; charset=utf-8').send(script);
  });

  app.get('/center-admin-v2.html', async (_request, reply) => {
    const html = await readFile(path.join(process.cwd(), 'center-admin-v2.html'), 'utf8');
    return reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(html);
  });

  app.get('/healthz', async () => ({ ok: true, service: 'educational-center-platform' }));
  app.get('/readyz', async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { ok: true, database: 'ready', ...(process.env.EDU_INSTANCE_ID ? { instanceId: process.env.EDU_INSTANCE_ID } : {}) };
    } catch {
      return reply.code(503).send({ ok: false, database: 'unavailable' });
    }
  });
  app.get('/metrics', async (_request, reply) => {
    reply.type('text/plain; version=0.0.4; charset=utf-8');
    const lines = [
      '# HELP app_uptime_seconds Application uptime in seconds',
      '# TYPE app_uptime_seconds gauge',
      `app_uptime_seconds ${Math.floor((Date.now() - startedAt) / 1000)}`,
      '# HELP http_requests_total Total HTTP responses',
      '# TYPE http_requests_total counter',
      `http_requests_total ${requestMetrics.total}`,
      '# HELP http_errors_total Total HTTP 5xx responses',
      '# TYPE http_errors_total counter',
      `http_errors_total ${requestMetrics.errors}`,
    ];
    for (const [status, count] of requestMetrics.byStatus) lines.push(`http_responses_total{status="${status}"} ${count}`);
    return lines.join('\n') + '\n';
  });

  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const parsed = z.object({ email: z.string().email().transform((v) => v.toLowerCase()), password: z.string().min(8).max(200), mfaCode: z.string().regex(/^\d{6}$/).optional() }).safeParse(request.body);
    if (!parsed.success) return reply.code(422).send({ error: 'INVALID_INPUT' });
    const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
    if (!user || !user.active || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) return reply.code(401).send({ error: 'INVALID_CREDENTIALS' });
    if (user.mfaEnabled && (!user.mfaSecret || !parsed.data.mfaCode || !verifyMfaCode(user.mfaSecret, parsed.data.mfaCode))) return reply.code(401).send({ error: 'MFA_REQUIRED' });
    await createSession(user, reply);
    await prisma.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'auth.login', entity: 'User', entityId: user.id } });
    return { user: publicUser(user) };
  });

  app.post('/api/auth/logout', async (request, reply) => { await destroySession(request, reply); return { ok: true }; });
  app.get('/api/auth/me', async (request, reply) => { const user = await currentUser(request); if (!user) return reply.code(401).send({ error: 'UNAUTHENTICATED' }); return { user: publicUser(user) }; });

  app.post('/api/auth/mfa/setup', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    // An authenticated session alone must never replace an enabled authenticator.
    // Conditional update also protects a setup request racing with activation.
    const secret = generateMfaSecret();
    const changed = await prisma.user.updateMany({ where: { id: user.id, mfaEnabled: false }, data: { mfaSecret: secret } });
    if (!changed.count) return reply.code(409).send({ error: 'MFA_ALREADY_ENABLED' });
    const label = encodeURIComponent(`${user.centerId || 'platform'}:${user.email}`);
    const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=Educational%20Center`;
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { errorCorrectionLevel: 'M', margin: 2, width: 240 });
    return { secret, otpauthUrl, qrDataUrl };
  });

  app.post('/api/auth/mfa/enable', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const input = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(request.body);
    const record = await prisma.user.findUnique({ where: { id: user.id }, select: { mfaSecret: true } });
    if (!record?.mfaSecret || !verifyMfaCode(record.mfaSecret, input.code)) return reply.code(422).send({ error: 'INVALID_MFA_CODE' });
    await prisma.user.update({ where: { id: user.id }, data: { mfaEnabled: true } });
    await prisma.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'auth.mfa.enable', entity: 'User', entityId: user.id } });
    return { enabled: true };
  });

  app.post('/api/auth/mfa/disable', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const input = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(request.body);
    const record = await prisma.user.findUnique({ where: { id: user.id }, select: { mfaSecret: true } });
    if (!record?.mfaSecret || !verifyMfaCode(record.mfaSecret, input.code)) return reply.code(422).send({ error: 'INVALID_MFA_CODE' });
    await prisma.user.update({ where: { id: user.id }, data: { mfaEnabled: false, mfaSecret: null } });
    await prisma.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'auth.mfa.disable', entity: 'User', entityId: user.id } });
    return { enabled: false };
  });

  app.post('/api/auth/password/change', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const input = z.object({ currentPassword: z.string().min(8).max(200), newPassword: z.string().min(12).max(200) }).parse(request.body);
    if (!(await bcrypt.compare(input.currentPassword, user.passwordHash))) return reply.code(422).send({ error: 'INVALID_CURRENT_PASSWORD' });
    if (input.currentPassword === input.newPassword) return reply.code(422).send({ error: 'PASSWORD_MUST_CHANGE' });
    const passwordHash = await bcrypt.hash(input.newPassword, 12);
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
    await prisma.session.deleteMany({ where: { userId: user.id } });
    await prisma.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'auth.password.change', entity: 'User', entityId: user.id } });
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { changed: true, requiresLogin: true };
  });

  app.post('/api/legacy/import', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || ['TEACHER', 'STUDENT', 'GUARDIAN'].includes(user.role) || !(await authorize(user.id, 'settings.manage', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    try {
      const summary = await prisma.$transaction(async (tx) => {
        const summary = await migrateLegacyData(request.body, user.centerId!, tx);
        await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'legacy.import', entity: 'LegacyData', metadata: JSON.stringify(summary) } });
        return summary;
      });
      return { summary };
    } catch { return reply.code(422).send({ error: 'INVALID_LEGACY_DATA' }); }
  });

  app.post('/api/import/excel', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || ['TEACHER', 'STUDENT', 'GUARDIAN'].includes(user.role) || !(await authorize(user.id, 'settings.manage', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const upload = await request.file();
    if (!upload) return reply.code(422).send({ error: 'FILE_REQUIRED' });
    const extension = upload.filename.toLowerCase().split('.').pop();
    if (extension !== 'xlsx') return reply.code(422).send({ error: 'XLSX_FILE_REQUIRED' });
    const buffer = await upload.toBuffer();
    const isZipWorkbook = buffer.length >= 4 && buffer.subarray(0, 2).toString() === 'PK';
    if (!isZipWorkbook) return reply.code(422).send({ error: 'INVALID_XLSX_SIGNATURE' });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as never);
    const sheetRows = (names: string[]) => {
      const wanted = names.map((name) => name.toLowerCase());
      const sheet = workbook.worksheets.find((item) => wanted.includes(item.name.toLowerCase()) || wanted.some((wantedName) => item.name.toLowerCase().includes(wantedName)));
      if (!sheet) return [];
      const rows: Record<string, unknown>[] = [];
      const headers: string[] = [];
      sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, columnNumber) => { headers[columnNumber - 1] = String(cell.value ?? '').trim(); });
      sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber === 1) return;
        const record: Record<string, unknown> = {};
        row.eachCell({ includeEmpty: true }, (cell, columnNumber) => { if (headers[columnNumber - 1]) record[headers[columnNumber - 1]] = typeof cell.value === 'object' && cell.value && 'text' in cell.value ? cell.value.text : cell.value ?? ''; });
        if (Object.values(record).some((item) => String(item).trim() !== '')) rows.push(record);
      });
      return rows;
    };
    const value = (row: Record<string, unknown>, keys: string[]) => {
      const entry = Object.entries(row).find(([key]) => keys.some((candidate) => key.trim().toLowerCase() === candidate.toLowerCase()));
      return entry ? entry[1] : '';
    };
    const textValue = (row: Record<string, unknown>, keys: string[]) => String(value(row, keys) ?? '').trim();
    const numberValue = (row: Record<string, unknown>, keys: string[]) => Number(value(row, keys) || 0);
    const splitIds = (raw: string) => raw.split(/[,،|]/).map((item) => Number(item.trim())).filter((item) => Number.isInteger(item) && item > 0);
    const statusValue = (raw: string) => ({ present: 'p', حاضر: 'p', absent: 'a', غائب: 'a', late: 'l', متأخر: 'l', excused: 'e', معذور: 'e' } as Record<string, string>)[raw.toLowerCase()] || raw.toLowerCase();
    const data = {
      teachers: sheetRows(['teachers', 'المدرسين', 'المدرسون']).map((row) => ({ id: numberValue(row, ['id', 'رقم المدرس', 'معرف المدرس']), name: textValue(row, ['name', 'الاسم', 'اسم المدرس']), subject: textValue(row, ['subject', 'المادة']), phone: textValue(row, ['phone', 'الهاتف', 'رقم الهاتف']) })).filter((row) => row.id && row.name && row.subject),
      groups: sheetRows(['groups', 'المجموعات']).map((row) => ({ id: numberValue(row, ['id', 'رقم المجموعة', 'معرف المجموعة']), t: numberValue(row, ['teacherId', 'teacher', 'معرف المدرس', 'رقم المدرس']), grade: textValue(row, ['grade', 'الصف']), days: textValue(row, ['days', 'الأيام']), time: textValue(row, ['time', 'الميعاد', 'الوقت']), price: numberValue(row, ['price', 'السعر', 'الاشتراك']) })).filter((row) => row.id && row.t && row.grade),
      students: sheetRows(['students', 'الطلاب']).map((row) => ({ id: numberValue(row, ['id', 'رقم الطالب', 'معرف الطالب']), name: textValue(row, ['name', 'الاسم', 'اسم الطالب']), phone: textValue(row, ['phone', 'الهاتف', 'رقم الهاتف']), parent: textValue(row, ['parent', 'ولي الأمر', 'هاتف ولي الأمر']), g: splitIds(textValue(row, ['groups', 'groupIds', 'المجموعات', 'أرقام المجموعات'])) })).filter((row) => row.id && row.name),
      att: Object.fromEntries(sheetRows(['attendance', 'الحضور']).map((row) => [`${numberValue(row, ['groupId', 'رقم المجموعة'])}|${textValue(row, ['date', 'التاريخ'])}`, { [numberValue(row, ['studentId', 'رقم الطالب'])]: statusValue(textValue(row, ['status', 'الحالة'])) }])),
      pay: {},
    };
    try {
      const result = await prisma.$transaction(async (tx) => {
        const summary = await migrateLegacyData(data, user.centerId!, tx);
        const subscriptions = sheetRows(['subscriptions', 'الاشتراكات']).map((row) => ({ studentId: numberValue(row, ['studentId', 'رقم الطالب']), groupId: numberValue(row, ['groupId', 'رقم المجموعة']), month: textValue(row, ['month', 'الشهر']), amount: numberValue(row, ['amount', 'المبلغ']), discount: numberValue(row, ['discount', 'الخصم']), dueOn: textValue(row, ['dueOn', 'dueDate', 'تاريخ الاستحقاق']), status: textValue(row, ['status', 'الحالة']) || 'pending' }));
        const validated = z.array(z.object({ studentId: z.number().int().positive(), groupId: z.number().int().positive(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), amount: z.number().int().nonnegative(), discount: z.number().int().nonnegative(), dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), status: z.enum(['paid', 'partial', 'pending', 'overdue']) }).refine((row) => row.discount <= row.amount)).parse(subscriptions);
        let keptPaid = 0;
        for (const item of validated) {
          const enrolled = await tx.enrollment.findFirst({ where: { studentId: item.studentId, groupId: item.groupId, student: { centerId: user.centerId! }, group: { centerId: user.centerId! } } });
          if (!enrolled) throw new Error('INVALID_ENROLLMENT');
          // A re-imported old sheet must not turn a fee that is already paid back into pending/overdue.
          const current = await tx.subscription.findUnique({ where: { studentId_groupId_month: { studentId: item.studentId, groupId: item.groupId, month: item.month } }, select: { status: true } });
          if (current?.status === 'paid' && item.status !== 'paid') { keptPaid++; continue; }
          await tx.subscription.upsert({ where: { studentId_groupId_month: { studentId: item.studentId, groupId: item.groupId, month: item.month } }, update: item, create: item });
        }
        await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'excel.import', entity: 'Workbook', metadata: JSON.stringify({ filename: upload.filename, subscriptions: validated.length, summary }) } });
        return { summary: { ...summary, subscriptions: validated.length - keptPaid, keptPaidFees: keptPaid }, sheets: workbook.worksheets.map((sheet) => sheet.name) };
      });
      return result;
    } catch (error) {
      // Say what is wrong without echoing file content: a known reason or the first invalid field path.
      const reason = error instanceof Error && error.message === 'INVALID_ENROLLMENT' ? 'ENROLLMENT_NOT_FOUND'
        : error instanceof z.ZodError ? `INVALID_FIELD:${error.issues[0]?.path.join('.') || 'row'}` : 'UNKNOWN';
      const detail = reason === 'ENROLLMENT_NOT_FOUND' ? 'ورقة الاشتراكات تحتوي طالباً غير مسجل في المجموعة المذكورة. سجّل الطالب في المجموعة أولاً.'
        : reason.startsWith('INVALID_FIELD:') ? 'بيانات غير صحيحة في الحقل: ' + reason.slice(14) + '. راجع الأعمدة والتواريخ والأرقام.' : 'راجع أسماء الأوراق والأعمدة المطلوبة';
      return reply.code(422).send({ error: 'INVALID_EXCEL_DATA', reason, message: detail });
    }
  });

  app.get('/api/export/excel', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'finance.export', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const [teachers, groups, students, attendance, subscriptions] = await prisma.$transaction([
      prisma.teacher.findMany({ where: { centerId: user.centerId }, orderBy: { id: 'asc' } }),
      prisma.group.findMany({ where: { centerId: user.centerId }, orderBy: { id: 'asc' } }),
      prisma.student.findMany({ where: { centerId: user.centerId }, include: { enrollments: { select: { groupId: true } } }, orderBy: { id: 'asc' } }),
      prisma.attendance.findMany({ where: { group: { centerId: user.centerId } }, orderBy: [{ date: 'asc' }, { groupId: 'asc' }, { studentId: 'asc' }] }),
      prisma.subscription.findMany({ where: { group: { centerId: user.centerId } }, orderBy: [{ month: 'desc' }, { studentId: 'asc' }] }),
    ]);
    const workbook = new ExcelJS.Workbook();
    const addSheet = (name: string, rows: Array<Record<string, unknown>>) => {
      const sheet = workbook.addWorksheet(name);
      const columns = rows.length ? Object.keys(rows[0]) : [];
      sheet.columns = columns.map((key) => ({ header: key, key, width: Math.max(14, Math.min(36, key.length + 8)) }));
      rows.forEach((row) => sheet.addRow(row));
      sheet.getRow(1).font = { bold: true };
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
    };
    addSheet('Teachers', teachers.map((item) => ({ id: item.id, name: item.name, subject: item.subject, phone: item.phone || '' })));
    addSheet('Groups', groups.map((item) => ({ id: item.id, teacherId: item.teacherId, grade: item.grade, days: item.days, time: item.time, price: item.price })));
    addSheet('Students', students.map((item) => ({ id: item.id, name: item.name, phone: item.phone || '', parent: item.parent || '', groups: item.enrollments.map((enrollment) => enrollment.groupId).join(',') })));
    addSheet('Attendance', attendance.map((item) => ({ studentId: item.studentId, groupId: item.groupId, date: item.date, status: item.status, note: item.note || '' })));
    addSheet('Subscriptions', subscriptions.map((item) => ({ studentId: item.studentId, groupId: item.groupId, month: item.month, amount: item.amount, discount: item.discount, dueOn: item.dueOn, status: item.status })));
    const output = Buffer.from(await workbook.xlsx.writeBuffer());
    await prisma.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'excel.export', entity: 'Workbook', metadata: JSON.stringify({ teachers: teachers.length, groups: groups.length, students: students.length, attendance: attendance.length, subscriptions: subscriptions.length }) } });
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="center-export-${centerDate()}.xlsx"`).send(output);
  });

  app.get('/api/students', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || (!(await authorize(user.id, 'students.view', { centerId: user.centerId })) && !(await authorize(user.id, 'students.view_assigned', { centerId: user.centerId })))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const query = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25), search: z.string().trim().max(100).optional() }).parse(request.query);
    const canViewCenterStudents = ['SUPER_ADMIN', 'CENTER_OWNER', 'CENTER_ADMIN', 'BRANCH_ADMIN', 'RECEPTIONIST'].includes(user.role);
    const scope = canViewCenterStudents
      ? branchScope(user)
      : user.role === 'TEACHER'
        ? { ...branchScope(user), enrollments: { some: { group: assignedGroupScope(user) } } }
      : user.role === 'STUDENT'
        ? { ...branchScope(user), userId: user.id }
        : null;
    if (!scope) return reply.code(403).send({ error: 'RESOURCE_SCOPE_REQUIRED' });
    const where = { AND: [scope, studentSearchWhere(query.search)] };
    const [items, total] = await prisma.$transaction([prisma.student.findMany({ where, include: { enrollments: { where: { group: assignedGroupScope(user) }, select: { groupId: true } } }, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }), prisma.student.count({ where })]);
    return { items, page: query.page, pageSize: query.pageSize, total };
  });

  app.get('/api/center/overview', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'groups.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    if (!['SUPER_ADMIN', 'CENTER_OWNER', 'CENTER_ADMIN', 'BRANCH_ADMIN', 'RECEPTIONIST', 'TEACHER'].includes(user.role)) return reply.code(403).send({ error: 'RESOURCE_SCOPE_REQUIRED' });
    let groupWhere: Record<string, unknown> = branchScope(user);
    if (user.role === 'TEACHER') {
      const teacher = await prisma.teacher.findFirst({ where: { userId: user.id, centerId: user.centerId }, select: { id: true } });
      if (!teacher) return reply.code(403).send({ error: 'TEACHER_PROFILE_REQUIRED' });
      groupWhere = { centerId: user.centerId, teacherId: teacher.id };
    }
    const [teachers, groups, courses, classrooms] = await prisma.$transaction([
      prisma.teacher.findMany({ where: { ...branchScope(user), ...(user.role === 'TEACHER' ? { userId: user.id } : {}) }, orderBy: { name: 'asc' } }),
      prisma.group.findMany({ where: groupWhere, include: { schedules: true, lessons: { orderBy: { date: 'asc' }, take: 10 }, course: true }, orderBy: { id: 'asc' } }),
      prisma.course.findMany({ where: { centerId: user.centerId, active: true }, orderBy: { name: 'asc' } }),
      prisma.classroom.findMany({ where: { ...branchScope(user), ...(user.role === 'TEACHER' ? { OR: [{ schedules: { some: { group: assignedGroupScope(user) } } }, { lessons: { some: { group: assignedGroupScope(user) } } }] } : {}) }, orderBy: { name: 'asc' } }),
    ]);
    return { teachers, groups, courses, classrooms };
  });

  app.get('/api/center/reports/summary', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'reports.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const query = z.object({ month: financeMonth.optional() }).parse(request.query);
    const month = query.month || centerMonth();
    const financialVisible = await authorize(user.id, 'finance.view', { centerId: user.centerId }) && await authorize(user.id, 'finance.view_reports', { centerId: user.centerId });
    const countRows = (rows: Array<{ status: string; _count?: { _all?: number } }>) => Object.fromEntries(rows.map(item => [item.status, item._count?._all || 0]));
    return prisma.$transaction(async (tx) => {
      const [students, teachers, groups, attendance] = await Promise.all([
        tx.student.count({ where: studentScope(user) }), tx.teacher.count({ where: teacherScope(user) }), tx.group.count({ where: assignedGroupScope(user) }),
        tx.attendance.groupBy({ by: ['status'], where: { student: { centerId: user.centerId! }, group: assignedGroupScope(user), date: { startsWith: month + '-' } }, orderBy: { status: 'asc' }, _count: { _all: true } }),
      ]);
      const operational = { month, financialVisible, counts: { students, teachers, groups }, attendance: countRows(attendance) };
      if (!financialVisible) return operational;
      const subscriptions = await tx.subscription.groupBy({ by: ['status'], where: { student: { centerId: user.centerId! }, group: assignedGroupScope(user), month }, orderBy: { status: 'asc' }, _count: { _all: true } });
      const revenue = await tx.subscription.aggregate({ where: { student: { centerId: user.centerId! }, group: assignedGroupScope(user), month, status: { in: ['paid', 'partial'] } }, _sum: { amount: true, discount: true } });
      // Paid fees with no payment record (for example from an Excel import) are reported, never invented as payments.
      const paidFees = await tx.subscription.findMany({ where: { student: { centerId: user.centerId! }, group: assignedGroupScope(user), month, status: 'paid' }, select: { studentId: true, groupId: true } });
      const recorded = new Set((await tx.payment.findMany({ where: { student: { centerId: user.centerId! }, group: assignedGroupScope(user), month }, select: { studentId: true, groupId: true } })).map((row) => `${row.studentId}|${row.groupId}`));
      const unrecordedPaid = paidFees.filter((row) => !recorded.has(`${row.studentId}|${row.groupId}`)).length;
      const collected = await tx.payment.aggregate({ where: { student: { centerId: user.centerId! }, group: assignedGroupScope(user), month }, _sum: { amount: true } });
      const overdue = await tx.subscription.count({ where: { student: { centerId: user.centerId! }, group: assignedGroupScope(user), month, OR: [{ status: 'overdue' }, { status: { in: ['pending', 'partial'] }, dueOn: { lt: centerDate() } }] } });
      return { ...operational, overdue, collected: collected._sum.amount || 0, unrecordedPaid, subscriptions: countRows(subscriptions), financialBasis: 'subscription_status_totals', revenue: { amount: revenue._sum.amount || 0, discount: revenue._sum.discount || 0 } };
    });
  });

  // Month-to-date attendance per group, so the reports screen can point at the group that needs attention.
  app.get('/api/center/reports/attendance-by-group', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'reports.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const query = z.object({ month: financeMonth.optional() }).parse(request.query);
    const month = query.month || centerMonth();
    return prisma.$transaction(async (tx) => {
      const scope = assignedGroupScope(user);
      const [groups, attendance, enrolled] = await Promise.all([
        tx.group.findMany({ where: scope, select: { id: true, grade: true, time: true, course: { select: { name: true } }, teacher: { select: { name: true } } }, orderBy: { id: 'asc' } }),
        tx.attendance.groupBy({ by: ['groupId', 'status'], where: { group: scope, date: { startsWith: month + '-' } }, orderBy: { groupId: 'asc' }, _count: { _all: true } }),
        tx.enrollment.groupBy({ by: ['groupId'], where: { group: scope }, _count: { _all: true } }),
      ]);
      return {
        month,
        rows: summarizeGroupAttendance(
          groups,
          attendance.map((row) => ({ groupId: row.groupId, status: row.status, count: row._count._all })),
          enrolled.map((row) => ({ groupId: row.groupId, count: row._count._all })),
        ),
      };
    });
  });

  // Owner/admin only. Creates payment records for fees marked paid that have none. Preview first, never automatic.
  app.post('/api/center/finance/backfill-payments', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    // Owner only: he is the one who decides to turn already-marked months into payment records.
    if (!user.centerId || !['SUPER_ADMIN', 'CENTER_OWNER'].includes(user.role) || !(await authorize(user.id, 'finance.record_payment', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({ month: financeMonth, confirm: z.boolean().default(false), expectedCount: z.coerce.number().int().nonnegative().optional() }).parse(request.body);
    const sourceReady = await paymentSourceReady(prisma);
    return prisma.$transaction(async (tx) => {
      const where = { student: { centerId: user.centerId! }, group: assignedGroupScope(user), month: input.month };
      const fees = await tx.subscription.findMany({ where: { ...where, status: 'paid' }, select: { studentId: true, groupId: true, month: true, amount: true, discount: true } });
      const recorded = new Set((await tx.payment.findMany({ where, select: { studentId: true, groupId: true, month: true } })).map((row) => `${row.studentId}|${row.groupId}|${row.month}`));
      const rows = paidFeesWithoutPayment(fees, recorded);
      const totalAmount = rows.reduce((sum, row) => sum + row.amount, 0);
      if (!input.confirm) return { applied: false, month: input.month, count: rows.length, totalAmount, source: 'import' };
      if (input.expectedCount !== rows.length) return reply.code(409).send({ error: 'PREVIEW_OUT_OF_DATE', count: rows.length, totalAmount });
      for (const row of rows) await tx.payment.create({ data: { ...row, status: 'paid', reference: `BACKFILL-${input.month} [from paid fee]`, ...(sourceReady ? { source: 'import' } : {}) } });
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'finance.backfill_payments', entity: 'Payment', metadata: JSON.stringify({ month: input.month, count: rows.length, totalAmount }) } });
      return { applied: true, month: input.month, count: rows.length, totalAmount, source: 'import' };
    });
  });

  app.get('/api/center/audit-logs', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'audit.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const query = z.object({
      limit: z.coerce.number().int().min(1).max(200).optional(),
      page: z.coerce.number().int().min(1).max(100000).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(50),
      action: z.string().trim().max(60).optional(),
      entity: z.string().trim().max(40).optional(),
      entityId: z.string().trim().max(60).optional(),
      // The log answers 400 INVALID_DATE_RANGE for a bad day, so keep the shape check here and let centerDayBounds reject the rest.
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).parse(request.query);
    const pageSize = query.limit ?? query.pageSize;
    const from = query.from ? centerDayBounds(query.from) : null;
    const to = query.to ? centerDayBounds(query.to) : null;
    if ((query.from && !from) || (query.to && !to)) return reply.code(400).send({ error: 'INVALID_DATE_RANGE' });
    if (from && to && from.start.getTime() > to.start.getTime()) return reply.code(400).send({ error: 'INVALID_DATE_RANGE' });
    const where: { centerId: string; action?: { startsWith: string }; entity?: string; entityId?: string; createdAt?: { gte?: Date; lte?: Date } } = { centerId: user.centerId };
    if (query.action) where.action = { startsWith: query.action };
    if (query.entity) where.entity = query.entity;
    if (query.entityId) where.entityId = query.entityId;
    if (from || to) { where.createdAt = {}; if (from) where.createdAt.gte = from.start; if (to) where.createdAt.lte = to.end; }
    const total = await prisma.auditLog.count({ where });
    const lastPage = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(query.page, lastPage);
    const items = await prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, action: true, entity: true, entityId: true, metadata: true, createdAt: true, userId: true, user: { select: { name: true, role: true } } },
    });
    return { items, total, page, pageSize, lastPage };
  });

  app.get('/api/center/sessions', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'groups.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const query = z.object({ status: z.enum(['scheduled', 'active', 'completed', 'cancelled']).optional(), date: calendarDate.optional() }).parse(request.query);
    let groupScope: Record<string, unknown> = branchScope(user);
    if (user.role === 'TEACHER') {
      const teacher = await prisma.teacher.findFirst({ where: { userId: user.id, centerId: user.centerId }, select: { id: true } });
      if (!teacher) return reply.code(403).send({ error: 'TEACHER_PROFILE_REQUIRED' });
      groupScope = { centerId: user.centerId, teacherId: teacher.id };
    } else if (user.role === 'STUDENT') {
      groupScope = { centerId: user.centerId, enrollments: { some: { student: { userId: user.id } } } };
    } else if (user.role === 'GUARDIAN') {
      groupScope = { centerId: user.centerId, enrollments: { some: { student: { guardianLinks: { some: { guardian: { userId: user.id } } } } } } };
    }
    const items = await prisma.lessonSession.findMany({ where: { group: groupScope, ...(query.status ? { status: query.status } : {}), ...(query.date ? { date: query.date } : {}) }, include: { group: { include: { teacher: true, course: true } }, classroom: true }, orderBy: [{ date: 'asc' }, { startsAt: 'asc' }], take: 1000 });
    return { items };
  });

  // A room may host only one lesson per time slot: both labs sharing a room are
  // reported here so the timetable never double-books a classroom.
  app.get('/api/center/schedule/conflicts', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'groups.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const slots = await prisma.schedule.findMany({
      where: { group: assignedGroupScope(user) },
      select: { id: true, groupId: true, dayOfWeek: true, startsAt: true, endsAt: true, classroomId: true },
      take: 5000,
    });
    const conflicts = findRoomConflicts(slots);
    const classroomIds = [...new Set(conflicts.map((row) => row.classroomId))];
    const groupIds = [...new Set(conflicts.flatMap((row) => [row.first.groupId, row.second.groupId]))];
    const [classrooms, groups] = await Promise.all([
      classroomIds.length ? prisma.classroom.findMany({ where: { id: { in: classroomIds }, centerId: user.centerId }, select: { id: true, name: true } }) : [],
      groupIds.length ? prisma.group.findMany({ where: { id: { in: groupIds }, ...assignedGroupScope(user) }, select: { id: true, grade: true } }) : [],
    ]);
    return { checkedSlots: slots.length, conflictCount: conflicts.length, conflicts, classrooms, groups };
  });

  app.get('/api/center/attendance', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'attendance.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const query = z.object({ date: calendarDate.optional(), groupId: z.coerce.number().int().positive().optional() }).parse(request.query);
    let studentScope: Record<string, unknown> | undefined;
    let groupScope: Record<string, unknown> = branchScope(user);
    if (user.role === 'TEACHER') {
      const teacher = await prisma.teacher.findFirst({ where: { userId: user.id, centerId: user.centerId }, select: { id: true } });
      if (!teacher) return reply.code(403).send({ error: 'TEACHER_PROFILE_REQUIRED' });
      groupScope = { centerId: user.centerId, teacherId: teacher.id };
    } else if (user.role === 'STUDENT') {
      studentScope = { userId: user.id };
    } else if (user.role === 'GUARDIAN') {
      studentScope = { guardianLinks: { some: { guardian: { userId: user.id } } } };
    }
    const items = await prisma.attendance.findMany({ where: { student: { centerId: user.centerId, ...(studentScope || {}) }, group: groupScope, ...(query.date ? { date: query.date } : {}), ...(query.groupId ? { groupId: query.groupId } : {}) }, include: { student: true, group: { include: { teacher: true } } }, orderBy: [{ date: 'desc' }, { student: { name: 'asc' } }], take: 500 });
    return { items };
  });

  // Absence and lateness follow-up, in the platform only. It reads attendance
  // rows that already exist and builds a call list from them: it stores nothing,
  // sends nothing, and never marks a student who has no record.
  app.get('/api/center/attendance/follow-up', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'attendance.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    if (['STUDENT', 'GUARDIAN'].includes(user.role)) return reply.code(403).send({ error: 'FORBIDDEN' });
    const query = z.object({ date: calendarDate.optional(), days: z.coerce.number().int().min(1).max(90).optional(), threshold: z.coerce.number().int().min(2).max(20).optional() }).strict().safeParse(request.query);
    if (!query.success) return reply.code(422).send({ error: 'INVALID_SELECTION' });
    const date = query.data.date || centerDate();
    const days = query.data.days ?? 14;
    const threshold = query.data.threshold ?? 3;
    const windowFrom = shiftCalendarDate(date, -(days - 1));
    const groups = await prisma.group.findMany({ where: assignedGroupScope(user), select: { id: true, grade: true }, orderBy: [{ grade: 'asc' }, { id: 'asc' }] });
    const groupIds = groups.map((group) => group.id);
    if (!groupIds.length) return { ...buildFollowUp({ date, days, threshold, rows: [], students: [], groups: [] }), groups: [], basis: 'CURRENT_ENROLLMENTS' };
    const [enrollments, dayRows, sessionRows] = await Promise.all([
      prisma.enrollment.findMany({ where: { groupId: { in: groupIds }, student: { centerId: user.centerId } }, select: { student: { select: { id: true, name: true, phone: true, parent: true } } } }),
      prisma.attendance.findMany({ where: { groupId: { in: groupIds }, date: { gte: windowFrom, lte: date }, student: { centerId: user.centerId } }, select: { studentId: true, groupId: true, date: true, status: true } }),
      sessionAttendanceRows(prisma, groupIds, windowFrom, date),
    ]);
    const students = [...new Map(enrollments.map((row) => [row.student.id, row.student])).values()];
    // Session marks decide their own date; the whole-day row is not used for that
    // date, so a student appears once and never as a whole-day absence.
    const rows = mergeDailyAttendance(dayRows, sessionRows).map((entry) => ({ studentId: entry.studentId, groupId: entry.groupId, date: entry.date, status: entry.state }));
    return { ...buildFollowUp({ date, days, threshold, rows, students, groups }), groups, basis: 'CURRENT_ENROLLMENTS' };
  });

  app.post('/api/center/attendance', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || ['TEACHER', 'STUDENT', 'GUARDIAN'].includes(user.role) || !(await authorize(user.id, 'attendance.create', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({ studentId: z.coerce.number().int().positive(), groupId: z.coerce.number().int().positive(), date: calendarDate, status: z.enum(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']), note: z.string().trim().max(500).optional() }).parse(request.body);
    const result = await prisma.$transaction(async (tx) => {
      const enrollment = await tx.enrollment.findFirst({ where: { studentId: input.studentId, groupId: input.groupId, student: { centerId: user.centerId! }, group: branchScope(user) }, include: { group: { include: { teacher: { select: { userId: true, centerId: true } } } } } });
      if (!enrollment) return { error: 'INVALID_ENROLLMENT' } as const;
      if (user.role === 'TEACHER' && (enrollment.group.teacher.userId !== user.id || enrollment.group.teacher.centerId !== user.centerId)) return { error: 'GROUP_NOT_ASSIGNED' } as const;
      const attendance = await tx.attendance.upsert({ where: { studentId_groupId_date: { studentId: input.studentId, groupId: input.groupId, date: input.date } }, update: { status: input.status, note: input.note }, create: input });
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'attendance.record', entity: 'Attendance', entityId: `${input.studentId}:${input.groupId}:${input.date}`, metadata: JSON.stringify({ status: input.status }) } });
      return { attendance };
    });
    if ('error' in result) return reply.code(result.error === 'GROUP_NOT_ASSIGNED' ? 403 : 422).send({ error: result.error });
    const { attendance } = result;
    return { attendance };
  });

  app.get('/api/center/subscriptions', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'finance.view', { centerId: user.centerId })) || user.role === 'TEACHER') return reply.code(403).send({ error: 'FORBIDDEN' });
    const query = z.object({
      month: financeMonth.optional(), status: z.enum(['paid', 'partial', 'pending', 'overdue']).optional(),
      q: z.string().trim().max(100).optional(), groupId: z.coerce.number().int().positive().optional(),
      page: z.coerce.number().int().min(1).max(100000).optional(), pageSize: z.coerce.number().int().min(1).max(200).default(50),
    }).parse(request.query);
    let studentScope: Record<string, unknown> | undefined;
    if (user.role === 'STUDENT') studentScope = { userId: user.id };
    if (user.role === 'GUARDIAN') studentScope = { guardianLinks: { some: { guardian: { userId: user.id } } } };
    const today = centerDate();
    const overdueWhere = { OR: [{ status: 'overdue' }, { status: { in: ['pending', 'partial'] }, dueOn: { lt: today } }] };
    const where = { group: { ...branchScope(user), ...(query.groupId ? { id: query.groupId } : {}) }, student: { centerId: user.centerId, ...(studentScope || {}), ...(query.q ? { name: { contains: query.q } } : {}) }, ...(query.month ? { month: query.month } : {}), ...(query.status === 'overdue' ? overdueWhere : query.status ? { status: query.status } : {}) };
    const paged = query.page !== undefined;
    const orderBy = [{ month: 'desc' as const }, { student: { name: 'asc' as const } }, { id: 'asc' as const }];
    if (!paged) {
      const items = await prisma.subscription.findMany({ where, include: { student: true, group: true }, orderBy, take: 1000 });
      return { items: items.map((item) => ({ ...item, effectiveStatus: effectiveSubscriptionStatus(item.status, item.dueOn, today) })) };
    }
    const [total, rows] = await Promise.all([prisma.subscription.count({ where }), prisma.subscription.findMany({ where, include: { student: true, group: true }, orderBy, skip: ((query.page || 1) - 1) * query.pageSize, take: query.pageSize })]);
    return { items: rows.map((item) => ({ ...item, effectiveStatus: effectiveSubscriptionStatus(item.status, item.dueOn, today) })), total, page: query.page || 1, pageSize: query.pageSize };
  });

  app.post('/api/center/subscriptions', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'finance.manage_fees', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({ studentId: z.coerce.number().int().positive(), groupId: z.coerce.number().int().positive(), month: financeMonth, amount: z.coerce.number().int().nonnegative(), discount: z.coerce.number().int().nonnegative().default(0), dueOn: financeDate, status: z.enum(['paid', 'partial', 'pending', 'overdue']) }).refine(value => value.discount <= value.amount).parse(request.body);
    const subscription = await prisma.$transaction(async (tx) => {
      const enrollment = await tx.enrollment.findFirst({ where: { studentId: input.studentId, groupId: input.groupId, student: { centerId: user.centerId! }, group: assignedGroupScope(user) } });
      if (!enrollment) return null;
      const subscription = await tx.subscription.upsert({ where: { studentId_groupId_month: { studentId: input.studentId, groupId: input.groupId, month: input.month } }, update: { amount: input.amount, discount: input.discount, dueOn: input.dueOn, status: input.status }, create: input });
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'subscription.record', entity: 'Subscription', entityId: subscription.id, metadata: JSON.stringify({ studentId: input.studentId, groupId: input.groupId, month: input.month, status: input.status }) } });
      return subscription;
    });
    if (!subscription) return reply.code(422).send({ error: 'INVALID_ENROLLMENT' });
    return { subscription };
  });

  // STUDENT CRUD, with branch ownership and related-group validation.
  app.post('/api/students', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'students.create', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({ id: z.coerce.number().int().positive().optional(), name: z.string().trim().min(2).max(160), phone: z.string().trim().max(40).optional(), parent: z.string().trim().max(40).optional(), branchId: z.string().optional(), groupIds: z.array(z.coerce.number().int().positive()).default([]) }).parse(request.body);
    const fallback = await prisma.branch.findFirst({ where: { centerId: user.centerId }, select: { id: true } });
    const assignment = await branchForWrite(user, input.branchId, fallback?.id || null);
    if (!assignment.ok) return reply.code(422).send({ error: 'INVALID_BRANCH' });
    const groupIds = [...new Set(input.groupIds)];
    const studentId = input.id ?? ((await prisma.student.findFirst({ orderBy: { id: 'desc' }, select: { id: true } }))?.id || 1000) + 1;
    const student = await prisma.$transaction(async (tx) => {
      if (!(await branchForWrite(user, assignment.id, null, tx)).ok) return null;
      const groups = await tx.group.findMany({ where: { id: { in: groupIds }, ...assignedGroupScope(user) }, select: { id: true, price: true } });
      if (groups.length !== groupIds.length) return null;
      const created = await tx.student.create({ data: { id: studentId, centerId: user.centerId!, branchId: assignment.id, name: input.name, phone: input.phone || null, parent: input.parent || null } });
      const month = centerMonth();
      for (const group of groups) {
        await tx.enrollment.create({ data: { studentId, groupId: group.id } });
        await tx.subscription.create({ data: { studentId, groupId: group.id, month, amount: group.price, discount: 0, dueOn: `${month}-10`, status: 'pending' } });
      }
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'students.create', entity: 'Student', entityId: String(studentId), metadata: JSON.stringify({ branchId: assignment.id, groupIds }) } });
      return created;
    });
    if (!student) return reply.code(422).send({ error: 'INVALID_RESOURCE_ASSIGNMENT' });
    return { student };
  });

  app.put('/api/students/:id', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'students.update', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const input = z.object({ name: z.string().trim().min(2).max(160).optional(), phone: z.string().trim().max(40).optional(), parent: z.string().trim().max(40).optional(), branchId: z.string().optional(), groupIds: z.array(z.coerce.number().int().positive()).optional() }).parse(request.body);
    const existing = await prisma.student.findFirst({ where: { id: params.id, AND: studentScope(user) } });
    if (!existing) return reply.code(404).send({ error: 'STUDENT_NOT_FOUND' });
    const assignment = await branchForWrite(user, input.branchId, existing.branchId);
    if (!assignment.ok) return reply.code(422).send({ error: 'INVALID_BRANCH' });
    const groupIds = input.groupIds ? [...new Set(input.groupIds)] : undefined;
    const student = await prisma.$transaction(async (tx) => {
      if (!(await branchForWrite(user, assignment.id, null, tx)).ok) return null;
      if (groupIds && await tx.group.count({ where: { id: { in: groupIds }, ...assignedGroupScope(user) } }) !== groupIds.length) return null;
      const updated = await tx.student.update({ where: { id: params.id, AND: studentScope(user) }, data: { name: input.name ?? existing.name, phone: input.phone !== undefined ? input.phone || null : existing.phone, parent: input.parent !== undefined ? input.parent || null : existing.parent, branchId: assignment.id } });
      if (groupIds) {
        // Replace only acting-branch or assigned-teacher links; preserve other enrollments.
        await tx.enrollment.deleteMany({ where: { studentId: params.id, group: assignedGroupScope(user) } });
        const month = centerMonth();
        for (const groupId of groupIds) {
          const already = await tx.enrollment.findUnique({ where: { studentId_groupId: { studentId: params.id, groupId } } });
          await tx.enrollment.upsert({ where: { studentId_groupId: { studentId: params.id, groupId } }, create: { studentId: params.id, groupId }, update: {} });
          // A newly enrolled student owes the current month, same as at creation.
          if (!already) {
            const group = await tx.group.findUnique({ where: { id: groupId }, select: { price: true } });
            if (group) await tx.subscription.upsert({ where: { studentId_groupId_month: { studentId: params.id, groupId, month } }, create: { studentId: params.id, groupId, month, amount: group.price, discount: 0, dueOn: `${month}-10`, status: 'pending' }, update: {} });
          }
        }
      }
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'students.update', entity: 'Student', entityId: String(params.id), metadata: JSON.stringify({ branchId: assignment.id }) } });
      return updated;
    });
    if (!student) return reply.code(422).send({ error: 'INVALID_RESOURCE_ASSIGNMENT' });
    return { student };
  });

  app.delete('/api/students/:id', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'students.delete', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const existing = await prisma.student.findFirst({ where: { id: params.id, AND: studentScope(user) } });
    if (!existing) return reply.code(404).send({ error: 'STUDENT_NOT_FOUND' });
    if (user.role === 'TEACHER') return reply.code(403).send({ error: 'CENTER_ADMIN_REQUIRED' });

    const deleted = await prisma.$transaction(async (tx) => {
      if (!(await tx.student.findFirst({ where: { id: params.id, AND: studentScope(user) }, select: { id: true } }))) throw new Error('STUDENT_SCOPE_CHANGED');
      if (await tx.gradeCorrection.count({ where: { gradeRecord: { studentId: params.id } } })) return 'GRADES' as const;
      // Owner rule (Nov 30): never delete a student's payment history along with the student.
      if (await tx.payment.count({ where: { studentId: params.id } })) return 'PAYMENTS' as const;
      await tx.enrollment.deleteMany({ where: { studentId: params.id } });
      await tx.attendance.deleteMany({ where: { studentId: params.id } });
      await tx.subscription.deleteMany({ where: { studentId: params.id } });
      await tx.studentGuardian.deleteMany({ where: { studentId: params.id } });
      await tx.student.delete({ where: { id: params.id, ...branchScope(user) } });
      return true;
    });
    if (deleted === 'PAYMENTS') return reply.code(409).send({ error: 'STUDENT_HAS_PAYMENTS' });
    if (deleted !== true) return reply.code(409).send({ error: 'STUDENT_HAS_GRADE_HISTORY' });

    await prisma.auditLog.create({
      data: { centerId: user.centerId, userId: user.id, action: 'students.delete', entity: 'Student', entityId: String(params.id) },
    });
    return { ok: true };
  });

  app.get('/api/students/:id', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || (!(await authorize(user.id, 'students.view', { centerId: user.centerId })) && !(user.role === 'TEACHER' && await authorize(user.id, 'students.view_assigned', { centerId: user.centerId })))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    // Keep the generic detail route from bypassing the own-child portal boundary.
    const financialVisible = await authorize(user.id, 'finance.view', { centerId: user.centerId });
    const student = await prisma.student.findFirst({
      where: { id: params.id, ...branchScope(user),
        ...(user.role === 'TEACHER' ? { enrollments: { some: { group: assignedGroupScope(user) } } } : {}),
        ...(user.role === 'STUDENT' ? { userId: user.id } : {}),
        ...(user.role === 'GUARDIAN' ? { guardianLinks: { some: { guardian: { userId: user.id, centerId: user.centerId } } } } : {}),
      },
      include: {
        enrollments: { where: { group: assignedGroupScope(user) }, include: { group: { include: { teacher: true, course: true } } } },
        attendance: { where: { group: assignedGroupScope(user) }, orderBy: { date: 'desc' }, take: 30 },
        subscriptions: financialVisible ? { where: { group: assignedGroupScope(user) }, orderBy: { month: 'desc' }, take: 12 } : false,
        guardianLinks: { where: { guardian: { centerId: user.centerId } }, include: { guardian: true } },
      },
    });
    if (!student) return reply.code(404).send({ error: 'STUDENT_NOT_FOUND' });
    return { student, financialVisible };
  });

  // TEACHER CRUD
  app.post('/api/teachers', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'teachers.create', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({ id: z.coerce.number().int().positive().optional(), name: z.string().trim().min(2).max(160), subject: z.string().trim().min(2).max(120), phone: z.string().trim().max(40).optional(), branchId: z.string().optional(), email: z.string().email().optional(), password: z.string().min(8).optional() }).parse(request.body);
    const fallback = await prisma.branch.findFirst({ where: { centerId: user.centerId }, select: { id: true } });
    const assignment = await branchForWrite(user, input.branchId, fallback?.id || null);
    if (!assignment.ok) return reply.code(422).send({ error: 'INVALID_BRANCH' });
    const teacherId = input.id ?? ((await prisma.teacher.findFirst({ orderBy: { id: 'desc' }, select: { id: true } }))?.id || 100) + 1;
    if (await prisma.teacher.findUnique({ where: { id: teacherId }, select: { id: true } })) return reply.code(409).send({ error: 'ID_NOT_AVAILABLE' });
    const email = input.email?.toLowerCase();
    if (email && await prisma.user.findUnique({ where: { email }, select: { id: true } })) return reply.code(422).send({ error: 'EMAIL_ALREADY_EXISTS' });
    if (!!input.email !== !!input.password) return reply.code(422).send({ error: 'LOGIN_FIELDS_REQUIRED_TOGETHER' });
    const passwordHash = input.password ? await bcrypt.hash(input.password, 12) : null;
    const teacher = await prisma.$transaction(async (tx) => {
      if (!(await branchForWrite(user, assignment.id, null, tx)).ok) return null;
      let userId: string | null = null;
      if (email && passwordHash) {
        const account = await tx.user.create({ data: { email, passwordHash, name: input.name, role: 'TEACHER', centerId: user.centerId, branchId: assignment.id, centerMemberships: { create: { centerId: user.centerId!, role: 'TEACHER' } } } });
        userId = account.id;
      }
      const teacher = await tx.teacher.create({ data: { id: teacherId, centerId: user.centerId!, branchId: assignment.id, userId, name: input.name, subject: input.subject, phone: input.phone || null } });
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'teachers.create', entity: 'Teacher', entityId: String(teacher.id), metadata: JSON.stringify({ branchId: assignment.id }) } });
      return teacher;
    });
    if (!teacher) return reply.code(422).send({ error: 'INVALID_BRANCH' });
    return { teacher };
  });

  app.put('/api/teachers/:id', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'teachers.update', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const input = z.object({ name: z.string().trim().min(2).max(160).optional(), subject: z.string().trim().min(2).max(120).optional(), phone: z.string().trim().max(40).optional(), branchId: z.string().optional() }).parse(request.body);
    const existing = await prisma.teacher.findFirst({ where: { id: params.id, AND: teacherScope(user) } });
    if (!existing) return reply.code(404).send({ error: 'TEACHER_NOT_FOUND' });
    const assignment = await branchForWrite(user, input.branchId, existing.branchId);
    if (!assignment.ok) return reply.code(422).send({ error: 'INVALID_BRANCH' });
    const teacher = await prisma.$transaction(async (tx) => {
      if (!(await branchForWrite(user, assignment.id, null, tx)).ok) return null;
      const teacher = await tx.teacher.update({ where: { id: params.id, AND: teacherScope(user) }, data: { name: input.name ?? existing.name, subject: input.subject ?? existing.subject, phone: input.phone !== undefined ? input.phone || null : existing.phone, branchId: assignment.id } });
      if (existing.userId && input.branchId !== undefined) await tx.user.updateMany({ where: { id: existing.userId, centerId: user.centerId, role: 'TEACHER' }, data: { branchId: assignment.id } });
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'teachers.update', entity: 'Teacher', entityId: String(params.id), metadata: JSON.stringify({ branchId: assignment.id }) } });
      return teacher;
    });
    if (!teacher) return reply.code(422).send({ error: 'INVALID_BRANCH' });
    return { teacher };
  });

  app.delete('/api/teachers/:id', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'teachers.delete', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const outcome = await prisma.$transaction(async (tx) => {
      const teacher = await tx.teacher.findFirst({ where: { id: params.id, AND: teacherScope(user) }, select: { id: true } });
      if (!teacher) return 'missing';
      const groupCount = await tx.group.count({ where: { teacherId: teacher.id } });
      if (groupCount > 0) return 'linked';
      const deleted = await tx.teacher.deleteMany({ where: { id: teacher.id, ...teacherScope(user) } });
      if (!deleted.count) return 'missing';
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'teachers.delete', entity: 'Teacher', entityId: String(teacher.id) } });
      return 'deleted';
    });
    if (outcome === 'missing') return reply.code(404).send({ error: 'TEACHER_NOT_FOUND' });
    if (outcome === 'linked') return reply.code(422).send({ error: 'TEACHER_HAS_ACTIVE_GROUPS', message: 'لا يمكن حذف مدرس مرتبط بمجموعات دراسية نشطة' });
    return { ok: true };
  });

  // GROUP CRUD
  app.post('/api/groups', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'groups.create', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({ id: z.coerce.number().int().positive().optional(), teacherId: z.coerce.number().int().positive(), grade: z.string().trim().min(2).max(120), days: z.union([z.array(z.string()), z.string()]).transform((v) => Array.isArray(v) ? v.join(', ') : v), time: z.string().trim().min(2).max(50), price: z.coerce.number().int().nonnegative(), courseId: z.string().optional().nullable(), branchId: z.string().optional().nullable() }).parse(request.body);
    const teacher = await prisma.teacher.findFirst({ where: { id: input.teacherId, ...teacherScope(user) } });
    if (!teacher) return reply.code(422).send({ error: 'INVALID_TEACHER' });
    const assignment = await branchForWrite(user, input.branchId, teacher.branchId);
    if (!assignment.ok) return reply.code(422).send({ error: 'INVALID_BRANCH' });
    if (input.courseId && !(await prisma.course.findFirst({ where: { id: input.courseId, centerId: user.centerId }, select: { id: true } }))) return reply.code(422).send({ error: 'INVALID_COURSE' });
    const groupId = input.id ?? ((await prisma.group.findFirst({ orderBy: { id: 'desc' }, select: { id: true } }))?.id || 100) + 1;
    const group = await prisma.$transaction(async (tx) => {
      if (!(await branchForWrite(user, assignment.id, null, tx)).ok || !(await tx.teacher.findFirst({ where: { id: teacher.id, ...teacherScope(user) } })) || (input.courseId && !(await tx.course.findFirst({ where: { id: input.courseId, centerId: user.centerId! } })))) return null;
      const group = await tx.group.create({ data: { id: groupId, centerId: user.centerId!, branchId: assignment.id, teacherId: teacher.id, grade: input.grade, days: input.days, time: input.time, price: input.price, courseId: input.courseId || null } });
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'groups.create', entity: 'Group', entityId: String(group.id), metadata: JSON.stringify({ branchId: assignment.id }) } });
      return group;
    });
    if (!group) return reply.code(422).send({ error: 'INVALID_RESOURCE_ASSIGNMENT' });
    return { group };
  });

  app.put('/api/groups/:id', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'groups.update', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const input = z.object({ teacherId: z.coerce.number().int().positive().optional(), grade: z.string().trim().min(2).max(120).optional(), days: z.union([z.array(z.string()), z.string()]).transform((v) => Array.isArray(v) ? v.join(', ') : v).optional(), time: z.string().trim().min(2).max(50).optional(), price: z.coerce.number().int().nonnegative().optional(), courseId: z.string().optional().nullable(), branchId: z.string().optional().nullable() }).parse(request.body);
    const existing = await prisma.group.findFirst({ where: { id: params.id, AND: assignedGroupScope(user) } });
    if (!existing) return reply.code(404).send({ error: 'GROUP_NOT_FOUND' });
    const assignment = await branchForWrite(user, input.branchId, existing.branchId);
    if (!assignment.ok) return reply.code(422).send({ error: 'INVALID_BRANCH' });
    if (input.teacherId !== undefined && !(await prisma.teacher.findFirst({ where: { id: input.teacherId, ...teacherScope(user) }, select: { id: true } }))) return reply.code(422).send({ error: 'INVALID_TEACHER' });
    if (input.courseId && !(await prisma.course.findFirst({ where: { id: input.courseId, centerId: user.centerId }, select: { id: true } }))) return reply.code(422).send({ error: 'INVALID_COURSE' });
    const group = await prisma.$transaction(async (tx) => {
      const courseId = input.courseId !== undefined ? input.courseId : existing.courseId;
      if (!(await branchForWrite(user, assignment.id, null, tx)).ok || !(await tx.teacher.findFirst({ where: { id: input.teacherId ?? existing.teacherId, ...teacherScope(user) } })) || (courseId && !(await tx.course.findFirst({ where: { id: courseId, centerId: user.centerId! } })))) return null;
      const group = await tx.group.update({ where: { id: params.id, AND: assignedGroupScope(user) }, data: { teacherId: input.teacherId ?? existing.teacherId, grade: input.grade ?? existing.grade, days: input.days ?? existing.days, time: input.time ?? existing.time, price: input.price ?? existing.price, courseId: input.courseId !== undefined ? input.courseId || null : existing.courseId, branchId: assignment.id } });
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'groups.update', entity: 'Group', entityId: String(group.id), metadata: JSON.stringify({ branchId: assignment.id }) } });
      return group;
    });
    if (!group) return reply.code(422).send({ error: 'INVALID_RESOURCE_ASSIGNMENT' });
    return { group };
  });

  app.delete('/api/groups/:id', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'groups.delete', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const existing = await prisma.group.findFirst({ where: { id: params.id, AND: assignedGroupScope(user) } });
    if (!existing) return reply.code(404).send({ error: 'GROUP_NOT_FOUND' });

    // Exams and grades are protected history; refuse cleanly instead of failing with a database error.
    if (await prisma.exam.count({ where: { groupId: params.id } }) || await prisma.gradeRecord.count({ where: { groupId: params.id } })) return reply.code(409).send({ error: 'GROUP_HAS_GRADE_HISTORY' });
    await prisma.$transaction(async (tx) => {
      await tx.enrollment.deleteMany({ where: { groupId: params.id } });
      await tx.attendance.deleteMany({ where: { groupId: params.id } });
      await tx.subscription.deleteMany({ where: { groupId: params.id } });
      await tx.payment.deleteMany({ where: { groupId: params.id } });
      await tx.lessonSession.deleteMany({ where: { groupId: params.id } });
      await tx.schedule.deleteMany({ where: { groupId: params.id } });
      await tx.group.delete({ where: { id: params.id, AND: assignedGroupScope(user) } });
    });

    await prisma.auditLog.create({
      data: { centerId: user.centerId, userId: user.id, action: 'groups.delete', entity: 'Group', entityId: String(params.id) },
    });
    return { ok: true };
  });

  // BRANCHES, CLASSROOMS, COURSES
  app.get('/api/center/branches', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || (!(await authorize(user.id, 'groups.view', { centerId: user.centerId })) && !(await authorize(user.id, 'settings.view', { centerId: user.centerId })))) return reply.code(403).send({ error: 'FORBIDDEN' });
    let linkedBranch: Record<string, unknown> = isBranchBound(user.role) ? { id: user.branchId! } : {};
    if (user.role === 'STUDENT' || user.role === 'GUARDIAN') {
      // Students and guardians only see branches linked to the pupil or the pupil's groups.
      const pupils = await prisma.student.findMany({ where: studentScope(user), select: { branchId: true, enrollments: { select: { group: { select: { branchId: true } } } } } });
      const ids = new Set<string>();
      for (const pupil of pupils) { if (pupil.branchId) ids.add(pupil.branchId); for (const row of pupil.enrollments) if (row.group.branchId) ids.add(row.group.branchId); }
      linkedBranch = { id: { in: [...ids] } };
    }
    const branches = await prisma.branch.findMany({ where: { centerId: user.centerId, ...linkedBranch }, orderBy: { name: 'asc' } });
    return { branches };
  });

  app.post('/api/center/classrooms', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'settings.manage', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({ name: z.string().trim().min(2).max(100), capacity: z.coerce.number().int().positive(), branchId: z.string().optional() }).parse(request.body);
    const classroom = await prisma.$transaction(async (tx) => {
      const assignment = await branchForWrite(user, input.branchId, null, tx);
      if (!assignment.ok) return null;
      const classroom = await tx.classroom.create({ data: { centerId: user.centerId!, name: input.name, capacity: input.capacity, branchId: assignment.id } });
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'classrooms.create', entity: 'Classroom', entityId: classroom.id, metadata: JSON.stringify({ branchId: assignment.id }) } });
      return classroom;
    });
    if (!classroom) return reply.code(422).send({ error: 'INVALID_BRANCH' });
    return { classroom };
  });

  app.post('/api/center/courses', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'academic.manage_courses', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({ name: z.string().trim().min(2).max(120), subject: z.string().trim().min(2).max(100), grade: z.string().trim().min(2).max(100) }).parse(request.body);
    const course = await prisma.$transaction(async (tx) => {
      const course = await tx.course.create({
        data: { centerId: user.centerId!, name: input.name, subject: input.subject, grade: input.grade, active: true },
      });
      await tx.auditLog.create({ data: { centerId: user.centerId!, userId: user.id, action: 'courses.create', entity: 'Course', entityId: course.id, metadata: JSON.stringify({ name: course.name, subject: course.subject, grade: course.grade }) } });
      return course;
    });
    return { course };
  });

  // FINTECH PAYMENTS & BILLING
  app.post('/api/center/payments', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'finance.record_payment', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({
      studentId: z.coerce.number().int().positive(),
      groupId: z.coerce.number().int().positive(),
      month: financeMonth,
      amount: z.coerce.number().int().positive(),
      method: z.enum(['CASH', 'CARD', 'INSTAPAY', 'VODAFONE_CASH']).default('CASH'),
      reference: z.string().trim().max(100).optional(),
      note: z.string().trim().max(300).optional(),
    }).parse(request.body);
    const sourceReady = await paymentSourceReady(prisma);

    const result = await prisma.$transaction(async (tx) => {
      const enrollment = await tx.enrollment.findFirst({ where: { studentId: input.studentId, groupId: input.groupId, student: { centerId: user.centerId! }, group: assignedGroupScope(user) }, include: { group: { select: { id: true, price: true } } } });
      if (!enrollment) return null;
      const group = enrollment.group;
      const ref = input.reference || `REC-${Date.now().toString().slice(-6)}-${input.studentId}`;
      const existingSubscription = await tx.subscription.findUnique({ where: { studentId_groupId_month: { studentId: input.studentId, groupId: input.groupId, month: input.month } } });
      const existingPayment = await tx.payment.findUnique({ where: { studentId_groupId_month: { studentId: input.studentId, groupId: input.groupId, month: input.month } } });
      // What is owed this month after any real discount; a new month falls back to the group price.
      const due = existingSubscription ? Math.max(0, existingSubscription.amount - existingSubscription.discount) : group.price;
      const outcome = paymentOutcome(due, existingPayment?.amount ?? 0, input.amount);
      const reference = `${ref} [${input.method}]`;
      const payment = await tx.payment.upsert({
        where: { studentId_groupId_month: { studentId: input.studentId, groupId: input.groupId, month: input.month } },
        update: { amount: outcome.totalPaid, status: 'paid', reference: existingPayment?.reference ? `${existingPayment.reference}; ${reference}`.slice(-300) : reference },
        create: { studentId: input.studentId, groupId: input.groupId, month: input.month, amount: outcome.totalPaid, status: 'paid', reference, ...(sourceReady ? { source: 'manual' } : {}) },
      });
      const subscription = await tx.subscription.upsert({
        where: { studentId_groupId_month: { studentId: input.studentId, groupId: input.groupId, month: input.month } },
        update: { status: outcome.status },
        create: { studentId: input.studentId, groupId: input.groupId, month: input.month, amount: group.price, discount: 0, dueOn: `${input.month}-10`, status: outcome.status },
      });

      await tx.auditLog.create({
        data: { centerId: user.centerId, userId: user.id, action: 'finance.payment', entity: 'Payment', entityId: payment.id, metadata: JSON.stringify({ amount: input.amount, method: input.method, month: input.month, note: input.note || null, receiptNumber: ref, studentId: input.studentId, groupId: input.groupId }) },
      });

      const identity = await tx.student.findUniqueOrThrow({ where: { id: input.studentId }, select: { name: true } });
      const receiptGroup = await tx.group.findUniqueOrThrow({ where: { id: input.groupId }, select: { grade: true } });
      return { payment, subscription, receiptNumber: ref, totalPaid: outcome.totalPaid, remaining: outcome.remaining, receipt: { centerName: user.center?.name || 'السنتر التعليمي', studentName: identity.name, groupName: receiptGroup.grade, amount: input.amount, month: input.month, method: input.method, issuedAt: new Date().toISOString() } };
    });
    if (!result) return reply.code(422).send({ error: 'INVALID_ENROLLMENT' });
    return result;
  });

  app.get('/api/center/payments', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'finance.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const query = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(), limit: z.coerce.number().int().min(1).max(500).default(100), studentId: z.coerce.number().int().positive().optional(), groupId: z.coerce.number().int().positive().optional(), page: z.coerce.number().int().min(1).max(100000).optional(), pageSize: z.coerce.number().int().min(1).max(100).default(25) }).parse(request.query);
    const studentScope = { centerId: user.centerId,
      ...(user.role === 'STUDENT' ? { userId: user.id } : {}),
      ...(user.role === 'GUARDIAN' ? { guardianLinks: { some: { guardian: { userId: user.id, centerId: user.centerId } } } } : {}),
    };
    const where = { student: studentScope, group: assignedGroupScope(user), ...(query.month ? { month: query.month } : {}), ...(query.studentId ? { studentId: query.studentId } : {}), ...(query.groupId ? { groupId: query.groupId } : {}) };
    // Never select a column the database may not have yet: the source label is optional.
    const sourceReady = await paymentSourceReady(prisma);
    const payments = await prisma.payment.findMany({
      where,
      select: {
        id: true, studentId: true, groupId: true, month: true, amount: true, status: true, reference: true, createdAt: true,
        ...(sourceReady ? { source: true } : {}),
        student: { select: { id: true, name: true } }, group: { select: { id: true, grade: true, price: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      ...(query.page ? { skip: (query.page - 1) * query.pageSize, take: query.pageSize } : { take: query.limit }),
    });
    // Refunds and corrections are listed next to the payment they belong to, never folded into its amount.
    const adjustmentReady = await paymentAdjustmentReady(prisma);
    const adjustmentRows = adjustmentReady && payments.length
      ? await prisma.paymentAdjustment.findMany({
        where: { centerId: user.centerId, paymentId: { in: payments.map((row) => row.id) } },
        select: { paymentId: true, kind: true, amount: true, reason: true, createdAt: true, createdBy: { select: { name: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      })
      : [];
    const byPayment = new Map<string, typeof adjustmentRows>();
    for (const row of adjustmentRows) byPayment.set(row.paymentId, [...(byPayment.get(row.paymentId) || []), row]);
    const paymentsWithAdjustments = payments.map((payment) => {
      const rows = byPayment.get(payment.id) || [];
      return {
        ...payment,
        netPaid: netPaidAmount(payment.amount, rows.map((row) => row.amount)),
        adjustments: rows.map((row) => ({ kind: row.kind, amount: row.amount, reason: row.reason, createdAt: row.createdAt, postedBy: row.createdBy?.name || null })),
      };
    });
    const capabilities = { adjustPayments: adjustmentReady && mayAdjustPayments(user.role), adjustmentsReady: adjustmentReady, paymentSource: sourceReady };
    if (query.page) return { payments: paymentsWithAdjustments, total: await prisma.payment.count({ where }), page: query.page, pageSize: query.pageSize, capabilities };
    return { payments: paymentsWithAdjustments, capabilities };
  });

  // QUICK SCAN RECEPTION KIOSK
  app.post('/api/center/attendance/scan', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || ['TEACHER', 'STUDENT', 'GUARDIAN'].includes(user.role) || !(await authorize(user.id, 'attendance.create', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const input = z.object({
      code: z.string().trim().min(1).max(50),
    }).parse(request.body);

    const studentId = Number(input.code.replace(/^[A-Z0-9_-]+:/i, ''));
    if (!studentId || isNaN(studentId)) return reply.code(422).send({ error: 'INVALID_BARCODE', message: 'رمز أو رقم غير صالح' });

    const financialVisible = await authorize(user.id, 'finance.view', { centerId: user.centerId });
    const result = await prisma.$transaction(async (tx) => {
      const groupScope = assignedGroupScope(user);
      const student = await tx.student.findFirst({
        where: { id: studentId, centerId: user.centerId!,
          ...(user.role === 'TEACHER' ? { enrollments: { some: { group: groupScope } } }
            : isBranchBound(user.role) ? { OR: [{ branchId: user.branchId }, { enrollments: { some: { group: groupScope } } }] } : {}),
        },
        include: { enrollments: { where: { group: groupScope }, include: { group: { include: { teacher: true, course: true } } }, orderBy: { groupId: 'asc' } } },
      });
      if (!student) return { error: 'STUDENT_NOT_FOUND' } as const;
      const enrolledGroupIds = student.enrollments.map(row => row.groupId);
      if (!enrolledGroupIds.length) return { error: 'NO_ENROLLED_GROUPS' } as const;
      const today = centerDate();
      const todaySession = await tx.lessonSession.findFirst({
        where: { groupId: { in: enrolledGroupIds }, group: groupScope, date: today },
        include: { group: { include: { teacher: true } }, classroom: true }, orderBy: [{ startsAt: 'asc' }, { groupId: 'asc' }],
      });
      const targetGroupId = todaySession?.groupId ?? enrolledGroupIds[0];
      const targetGroup = student.enrollments.find(row => row.groupId === targetGroupId)!.group;
      const previous = await tx.attendance.findUnique({ where: { studentId_groupId_date: { studentId: student.id, groupId: targetGroupId, date: today } } });
      const scanStatus = scanAttendanceStatus(previous?.status);
      const attendance = await tx.attendance.upsert({
        where: { studentId_groupId_date: { studentId: student.id, groupId: targetGroupId, date: today } },
        update: { status: scanStatus, ...(previous?.status === 'LATE' ? {} : { note: 'تسجيل مسح الباركود السريع' }) },
        create: { studentId: student.id, groupId: targetGroupId, date: today, status: scanStatus, note: 'تسجيل مسح الباركود السريع' },
      });
      const subscription = await tx.subscription.findUnique({ where: { studentId_groupId_month: { studentId: student.id, groupId: targetGroupId, month: today.slice(0, 7) } } });
      const isPaid = subscription?.status === 'paid';
      await tx.auditLog.create({ data: { centerId: user.centerId, userId: user.id, action: 'attendance.scan', entity: 'Attendance', entityId: `${student.id}:${targetGroupId}:${today}`, metadata: JSON.stringify({ isPaid, status: scanStatus }) } });
      return { student: { id: student.id, name: student.name, phone: student.phone, parent: student.parent }, group: targetGroup, session: todaySession, attendance, financialVisible, ...(financialVisible ? { subscription: subscription || { status: 'pending', amount: targetGroup.price }, isPaid } : {}) };
    });
    if ('error' in result) return reply.code(result.error === 'STUDENT_NOT_FOUND' ? 404 : 422).send({ error: result.error });
    return { success: true, ...result, message: `تم تسجيل حضور الطالب ${result.student.name} بنجاح` };
  });

  // STUDENT & PARENT PORTALS
  app.get('/api/portal/student', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if ((user.role !== 'STUDENT' && user.role !== 'SUPER_ADMIN') || !user.centerId ||
        !(await authorize(user.id, 'attendance.view', { centerId: user.centerId })) ||
        !(await authorize(user.id, 'academic.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const financialVisible = await authorize(user.id, 'finance.view', { centerId: user.centerId });
    const student = await prisma.student.findFirst({
      where: { userId: user.id, centerId: user.centerId },
      include: {
        enrollments: { where: { group: { centerId: user.centerId } }, include: { group: { include: { teacher: true, course: true, schedules: true } } } },
        attendance: { where: { group: { centerId: user.centerId } }, orderBy: { date: 'desc' }, take: 25 },
        subscriptions: financialVisible ? { where: { group: { centerId: user.centerId } }, orderBy: { month: 'desc' }, take: 6 } : false,
      },
    });
    if (!student) return reply.code(404).send({ error: 'STUDENT_PROFILE_NOT_LINKED' });

    const totalAtt = student.attendance.length;
    const presentCount = student.attendance.filter((a) => a.status === 'PRESENT' || a.status === 'p').length;
    const attendanceRate = totalAtt > 0 ? Math.round((presentCount / totalAtt) * 100) : 100;

    return { student, attendanceRate, financialVisible };
  });

  registerAutoUpdateRoutes(app);
  registerMonthlyReportRoutes(app);
  registerSelectedAttendanceRoutes(app);
  registerSessionAttendanceRoutes(app);
  registerKioskStudentRoutes(app);
  registerExamRoutes(app);
  registerNotificationRoutes(app);
  registerPaymentAdjustmentRoutes(app);

  // SESSIONS STATUS PATCH
  app.patch('/api/center/sessions/:id', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'groups.manage_schedule', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const params = z.object({ id: z.string().min(1) }).safeParse(request.params);
    const input = z.object({
      status: z.enum(['scheduled', 'active', 'completed', 'cancelled']),
      topic: z.string().trim().max(200).optional(),
    }).safeParse(request.body);
    if (!params.success || !input.success) return reply.code(422).send({ error: 'INVALID_INPUT' });

    // Keep the tenant predicate on the write, not only on a preceding lookup.
    // The mutation and audit either both commit or both roll back.
    const session = await prisma.$transaction(async (tx) => {
      const updated = await tx.lessonSession.updateMany({
        where: { id: params.data.id, group: assignedGroupScope(user) },
        data: {
          status: input.data.status,
          ...(input.data.topic ? { topic: input.data.topic } : {}),
        },
      });
      if (updated.count === 0) return null;
      const result = await tx.lessonSession.findUniqueOrThrow({
        where: { id: params.data.id }, include: { group: true },
      });
      await tx.auditLog.create({
        data: { centerId: user.centerId, userId: user.id, action: 'sessions.update', entity: 'LessonSession', entityId: result.id, metadata: JSON.stringify({ status: result.status }) },
      });
      return result;
    });
    if (!session) return reply.code(404).send({ error: 'SESSION_NOT_FOUND' });
    return { session };
  });

  return app;
}

if (process.env.NODE_ENV !== 'test') {
  const start = async () => {
    assertProductionConfig();
    await assertLearningSchemaReady(prisma);
    const port = Number(process.env.PORT ?? 3000);
    await buildApp().listen({ port, host: process.env.HOST ?? '127.0.0.1' });
  };
  void start().catch(async (error: unknown) => {
    console.error(error instanceof Error ? error.message : 'STARTUP_FAILED');
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
               }
