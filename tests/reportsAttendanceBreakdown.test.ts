import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildApp } from '../src/server.js';
import { prisma } from '../src/prisma.js';

/* The reports screen now shows month-to-date attendance per group. These checks
   keep that read inside the account's own center and branches, keep an unrecorded
   group from looking like a zero, and keep two months from mixing. */
describe('per-group attendance report', () => {
  const app = buildApp();
  const ownGroup = 986101, quietGroup = 986102, otherGroup = 986103, foreignGroup = 986104;
  const pupil = 986201, quietPupil = 986202, foreignPupil = 986203;
  let center: string, otherCenter: string;
  const users: Record<string, string> = {}, cookies: Record<string, string> = {};
  let counter = 0;
  beforeAll(async () => {
    center = (await prisma.center.create({ data: { slug: 'attendance-report-a', name: 'Attendance report A' } })).id;
    otherCenter = (await prisma.center.create({ data: { slug: 'attendance-report-b', name: 'Attendance report B' } })).id;
    for (const [key, role] of [['owner', 'CENTER_OWNER'], ['accountant', 'ACCOUNTANT'], ['teacher', 'TEACHER'], ['reception', 'RECEPTIONIST']] as const) {
      const user = await prisma.user.create({ data: { centerId: center, name: key, email: `${key}@attendance-report.test`, role, passwordHash: 'unusable-fixture', centerMemberships: { create: { centerId: center, role } } } });
      users[key] = user.id;
      const token = `attendance-report-${key}`;
      await prisma.session.create({ data: { id: createHash('sha256').update(token).digest('hex'), userId: user.id, centerId: center, expiresAt: new Date(Date.now() + 3600000) } });
      cookies[key] = `center_session=${token}`;
    }
    await prisma.teacher.create({ data: { id: 986301, centerId: center, userId: users.teacher, name: 'Report teacher', subject: 'Math' } });
    await prisma.teacher.create({ data: { id: 986302, centerId: otherCenter, name: 'Foreign teacher', subject: 'Math' } });
    for (const [id, centerId, teacherId, grade, time] of [
      [ownGroup, center, 986301, 'Grade 3', '16:00'],
      [quietGroup, center, 986301, 'Grade 4', '18:00'],
      [otherGroup, center, 986301, 'Grade 3', '20:00'],
      [foreignGroup, otherCenter, 986302, 'Foreign class', '10:00'],
    ] as const) {
      await prisma.group.create({ data: { id, centerId, teacherId, grade, days: 'Sunday', time, price: 100 } });
    }
    for (const [id, centerId] of [[pupil, center], [quietPupil, center], [foreignPupil, otherCenter]] as const) {
      await prisma.student.create({ data: { id, centerId, name: `Pupil ${id}` } });
    }
    await prisma.enrollment.createMany({ data: [
      { studentId: pupil, groupId: ownGroup }, { studentId: pupil, groupId: otherGroup }, { studentId: quietPupil, groupId: quietGroup },
      { studentId: foreignPupil, groupId: foreignGroup },
    ] });
    await prisma.attendance.createMany({ data: [
      { studentId: pupil, groupId: ownGroup, date: '2026-11-02', status: 'PRESENT' },
      { studentId: pupil, groupId: ownGroup, date: '2026-11-03', status: 'LATE' },
      { studentId: pupil, groupId: ownGroup, date: '2026-11-04', status: 'ABSENT' },
      { studentId: pupil, groupId: otherGroup, date: '2026-11-05', status: 'p' },
      { studentId: quietPupil, groupId: quietGroup, date: '2026-11-06', status: 'EXCUSED' },
      { studentId: pupil, groupId: ownGroup, date: '2026-10-02', status: 'ABSENT' },
      { studentId: foreignPupil, groupId: foreignGroup, date: '2026-11-02', status: 'PRESENT' },
    ] });
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });
  const request = (who: string, url: string) => app.inject({ method: 'GET', url, remoteAddress: `203.0.113.${(++counter % 250) + 1}`, headers: { cookie: cookies[who] || '' } });
  const rowsFor = (body: { rows: Array<Record<string, unknown>> }, groupId: number) => body.rows.find((row) => row.groupId === groupId);

  it('reports the selected month per group, worst rate first', async () => {
    const result = await request('owner', '/api/center/reports/attendance-by-group?month=2026-11');
    expect(result.statusCode).toBe(200);
    const body = result.json();
    expect(body.month).toBe('2026-11');
    expect(rowsFor(body, ownGroup)).toMatchObject({ present: 1, late: 1, absent: 1, excused: 0, recorded: 3, rate: 67, enrolled: 1, teacher: 'Report teacher' });
    expect(rowsFor(body, otherGroup)).toMatchObject({ present: 1, rate: 100 });
    expect(rowsFor(body, quietGroup)).toMatchObject({ present: 0, absent: 0, excused: 1, recorded: 1, rate: null });
    expect(body.rows[0].groupId).toBe(ownGroup);
  });

  it('keeps months apart and never folds last month into this one', async () => {
    const november = (await request('owner', '/api/center/reports/attendance-by-group?month=2026-11')).json();
    const october = (await request('owner', '/api/center/reports/attendance-by-group?month=2026-10')).json();
    expect(rowsFor(november, ownGroup)).toMatchObject({ absent: 1 });
    expect(rowsFor(october, ownGroup)).toMatchObject({ absent: 1, present: 0, recorded: 1, rate: 0 });
    expect(rowsFor(october, otherGroup)).toMatchObject({ recorded: 0, rate: null });
  });

  it('shows a group with no records as unrecorded rather than zero attendance', async () => {
    const body = (await request('owner', '/api/center/reports/attendance-by-group?month=2026-12')).json();
    expect(body.rows).toHaveLength(3);
    for (const row of body.rows) expect(row).toMatchObject({ recorded: 0, rate: null });
  });

  it('keeps another center out of the table', async () => {
    const result = await request('owner', '/api/center/reports/attendance-by-group?month=2026-11');
    expect(JSON.stringify(result.json())).not.toContain(String(foreignGroup));
    expect(result.json().rows.map((row: { groupId: number }) => row.groupId)).toEqual(expect.arrayContaining([ownGroup, quietGroup, otherGroup]));
    expect(result.json().rows).toHaveLength(3);
  });

  it('defaults to the current center month when none is given', async () => {
    const result = await request('owner', '/api/center/reports/attendance-by-group');
    expect(result.statusCode).toBe(200);
    expect(result.json().month).toMatch(/^\d{4}-\d{2}$/);
  });

  it.each(['teacher', 'reception'])('refuses %s, who cannot open the financial reports screen', async (who) => {
    const result = await request(who, '/api/center/reports/attendance-by-group?month=2026-11');
    expect(result.statusCode).toBe(403);
  });

  it('lets the accountant read it, as the reports screen does', async () => {
    const result = await request('accountant', '/api/center/reports/attendance-by-group?month=2026-11');
    expect(result.statusCode).toBe(200);
    expect(result.json().rows).toHaveLength(3);
  });

  it('requires a session and a real month', async () => {
    expect((await request('nobody', '/api/center/reports/attendance-by-group?month=2026-11')).statusCode).toBe(401);
    for (const month of ['2026-13', '2026-1', 'nope']) {
      expect((await request('owner', `/api/center/reports/attendance-by-group?month=${month}`)).statusCode).toBe(422);
    }
  });

  it('sends the chosen month to the server from the reports screen', () => {
    const html = readFileSync('center-admin-v2.html', 'utf8');
    const view = html.slice(html.indexOf('function reportsMonthQuery('), html.indexOf('/* 10. STAFF & RBAC'));
    expect(view).toContain("'/api/center/reports/attendance-by-group' + reportsMonthQuery()");
    expect(view).toContain("'/api/center/reports/summary' + reportsMonthQuery()");
    expect(view).toContain('type="month"');
    expect(view).toContain('لا توجد سجلات');
  });
});
