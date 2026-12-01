import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { buildApp } from '../src/server.js';
import { prisma } from '../src/prisma.js';
import { findRoomConflicts, scheduleTimeToMinutes, slotBounds } from '../src/scheduleConflicts.js';

describe('room booking conflict rules', () => {
  it('parses Arabic meridiems, 24h labels and Arabic-Indic digits', () => {
    expect(scheduleTimeToMinutes('3:00 م')).toBe(15 * 60);
    expect(scheduleTimeToMinutes('12:00 م')).toBe(12 * 60);
    expect(scheduleTimeToMinutes('1:00 ص')).toBe(60);
    expect(scheduleTimeToMinutes('12:30 ص')).toBe(30);
    expect(scheduleTimeToMinutes('7:30 م')).toBe(19 * 60 + 30);
    expect(scheduleTimeToMinutes('16:00')).toBe(16 * 60);
    expect(scheduleTimeToMinutes('٣:٠٠ م')).toBe(15 * 60);
    expect(scheduleTimeToMinutes('')).toBeNull();
    expect(scheduleTimeToMinutes('غير محدد')).toBeNull();
  });

  it('treats a missing or backwards end time as a minimum lesson length', () => {
    expect(slotBounds({ startsAt: '3:00 م', endsAt: null })).toEqual({ start: 900, end: 945 });
    expect(slotBounds({ startsAt: '7:30 م', endsAt: '3:00 م' })).toEqual({ start: 1170, end: 1215 });
    expect(slotBounds({ startsAt: '3:00 م', endsAt: '4:30 م' })).toEqual({ start: 900, end: 990 });
  });

  it('flags two labs sharing a room at the same time and ignores back-to-back slots', () => {
    const base = { groupId: 1, dayOfWeek: 'السبت', classroomId: 'room-1' };
    const sameStart = findRoomConflicts([
      { ...base, id: 'a', groupId: 1, startsAt: '3:00 م', endsAt: '4:30 م' },
      { ...base, id: 'b', groupId: 2, startsAt: '3:00 م', endsAt: '4:30 م' },
    ]);
    expect(sameStart).toHaveLength(1);
    expect(sameStart[0].reason).toBe('SAME_START');
    expect([sameStart[0].first.groupId, sameStart[0].second.groupId]).toEqual([1, 2]);

    expect(findRoomConflicts([
      { ...base, id: 'a', groupId: 1, startsAt: '3:00 م', endsAt: '4:30 م' },
      { ...base, id: 'b', groupId: 2, startsAt: '4:30 م', endsAt: '6:00 م' },
    ])).toEqual([]);

    expect(findRoomConflicts([
      { ...base, id: 'a', groupId: 1, startsAt: '3:00 م', endsAt: '6:00 م' },
      { ...base, id: 'b', groupId: 2, startsAt: '4:30 م', endsAt: '5:00 م' },
    ])[0].reason).toBe('OVERLAP');

    expect(findRoomConflicts([
      { ...base, id: 'a', groupId: 1, startsAt: '3:00 م', endsAt: '4:30 م' },
      { groupId: 2, id: 'b', dayOfWeek: 'السبت', classroomId: 'room-2', startsAt: '3:00 م', endsAt: '4:30 م' },
      { groupId: 3, id: 'c', dayOfWeek: 'الأحد', classroomId: 'room-1', startsAt: '3:00 م', endsAt: '4:30 م' },
      { ...base, id: 'd', groupId: 4, startsAt: '3:00 م', endsAt: '4:30 م', classroomId: null },
    ])).toEqual([]);
  });
});

describe('GET /api/center/schedule/conflicts', () => {
  const app = buildApp();
  const cookies: Record<string, string> = {};
  let center: string, branch: string, foreignCenter: string, room: string;
  // Unique per run so the suite is re-runnable and never collides with a
  // parallel suite sharing the same test database.
  const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  // Other suites share this database and a few of them use fixed ids in this
  // band, so beforeAll picks a range that is actually free.
  let groupIds: number[] = [];

  beforeAll(async () => {
    let base = 0;
    for (let attempt = 0; attempt < 25 && !base; attempt += 1) {
      const candidate = 960000 + Math.floor(Math.random() * 20000);
      const taken = await prisma.group.count({ where: { id: { in: [candidate, candidate + 1, candidate + 2] } } })
        + await prisma.teacher.count({ where: { id: { in: [candidate + 100, candidate + 101] } } });
      if (taken === 0) base = candidate;
    }
    if (!base) throw new Error('could not find a free fixture id range');
    groupIds = [base, base + 1, base + 2];
    center = (await prisma.center.create({ data: { slug: `room-conflict-a-${run}`, name: 'Room Center' } })).id;
    foreignCenter = (await prisma.center.create({ data: { slug: `room-conflict-b-${run}`, name: 'Other Center' } })).id;
    branch = (await prisma.branch.create({ data: { centerId: center, name: 'Main' } })).id;
    room = (await prisma.classroom.create({ data: { centerId: center, branchId: branch, name: `معمل 1 ${run}`, capacity: 20 } })).id;
    const foreignRoom = (await prisma.classroom.create({ data: { centerId: foreignCenter, name: `معمل 1 ${run}`, capacity: 20 } })).id;
    for (const [key, role, centerId] of [['owner', 'CENTER_OWNER', center], ['teacher', 'TEACHER', center]] as const) {
      const user = await prisma.user.create({ data: { centerId, branchId: branch, role, name: key, email: `${key}+${run}@room-conflict.test`, passwordHash: 'unusable-test-fixture', centerMemberships: { create: { centerId, role } } } });
      const token = `room-conflict-session-${key}-${run}`;
      await prisma.session.create({ data: { id: createHash('sha256').update(token).digest('hex'), userId: user.id, centerId, expiresAt: new Date(Date.now() + 3600000) } });
      cookies[key] = `center_session=${token}`;
      if (role === 'TEACHER') {
        await prisma.teacher.create({ data: { id: base + 100, centerId, branchId: branch, userId: user.id, name: 'Teacher', subject: 'Math' } });
      } else {
        await prisma.teacher.create({ data: { id: base + 101, centerId, branchId: branch, name: 'Other teacher', subject: 'Math' } });
      }
    }
    for (let index = 0; index < 3; index += 1) {
      const teacherId = index === 2 ? base + 100 : base + 101;
      await prisma.group.create({ data: { id: groupIds[index], centerId: center, branchId: branch, teacherId, grade: `Group ${index}`, days: 'السبت', time: '3:00 م', price: 100 } });
    }
    await prisma.schedule.createMany({ data: [
      { id: `room-slot-a-${run}`, groupId: groupIds[0], classroomId: room, dayOfWeek: 'السبت', startsAt: '3:00 م', endsAt: '4:30 م' },
      { id: `room-slot-b-${run}`, groupId: groupIds[1], classroomId: room, dayOfWeek: 'السبت', startsAt: '3:00 م', endsAt: '4:30 م' },
      { id: `room-slot-c-${run}`, groupId: groupIds[2], classroomId: room, dayOfWeek: 'السبت', startsAt: '4:30 م', endsAt: '6:00 م' },
    ] });
    // Foreign-center booking in a room with the same name must never leak in.
    await prisma.schedule.createMany({ data: [
      { id: `room-slot-foreign-${run}`, groupId: groupIds[0], classroomId: foreignRoom, dayOfWeek: 'السبت', startsAt: '3:00 م', endsAt: '4:30 م' },
    ] }).catch(() => undefined);
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  const request = (who: string) => app.inject({ method: 'GET', url: '/api/center/schedule/conflicts', remoteAddress: '192.0.2.77', headers: { cookie: cookies[who] } });

  it('reports the double-booked lab once and keeps back-to-back lessons out', async () => {
    const result = await request('owner');
    expect(result.statusCode).toBe(200);
    const body = result.json();
    expect(body.checkedSlots).toBe(3);
    expect(body.conflictCount).toBe(1);
    expect(body.conflicts[0].classroomId).toBe(room);
    expect(body.conflicts[0].dayOfWeek).toBe('السبت');
    expect([body.conflicts[0].first.groupId, body.conflicts[0].second.groupId].sort()).toEqual([groupIds[0], groupIds[1]]);
    expect(body.classrooms).toEqual([{ id: room, name: `معمل 1 ${run}` }]);
  });

  it('scopes the check to the caller so a teacher sees only their own group', async () => {
    const result = await request('teacher');
    expect(result.statusCode).toBe(200);
    const body = result.json();
    expect(body.checkedSlots).toBe(1);
    expect(body.conflictCount).toBe(0);
    expect(body.conflicts).toEqual([]);
  });
});
