import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { prisma } from '../src/prisma.js';

describe('legacy attendance repair script', () => {
  afterAll(async () => { await prisma.$disconnect(); });
  it('dry run changes nothing, apply fixes only old-style rows', async () => {
    const center = await prisma.center.create({ data: { slug: 'repair-script', name: 'Repair script fixture' } });
    await prisma.teacher.create({ data: { id: 991001, centerId: center.id, name: 'T', subject: 'S' } });
    await prisma.group.create({ data: { id: 991001, centerId: center.id, teacherId: 991001, grade: 'G', days: 'x', time: '1', price: 10 } });
    for (const id of [991001, 991002, 991003]) { await prisma.student.create({ data: { id, centerId: center.id, name: 'S' + id } }); await prisma.enrollment.create({ data: { studentId: id, groupId: 991001 } }); }
    await prisma.attendance.createMany({ data: [{ studentId: 991001, groupId: 991001, date: '2026-11-01', status: 'p' }, { studentId: 991002, groupId: 991001, date: '2026-11-01', status: 'a' }, { studentId: 991003, groupId: 991001, date: '2026-11-01', status: 'PRESENT' }] });
    const run = (...args: string[]) => execFileSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/fix-legacy-attendance-status.ts', ...args], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
    expect(run()).toContain('Dry run');
    expect((await prisma.attendance.findMany({ where: { groupId: 991001 }, orderBy: { studentId: 'asc' } })).map((row) => row.status)).toEqual(['p', 'a', 'PRESENT']);
    expect(run('--apply')).toContain('Fixed');
    expect((await prisma.attendance.findMany({ where: { groupId: 991001 }, orderBy: { studentId: 'asc' } })).map((row) => row.status)).toEqual(['PRESENT', 'ABSENT', 'PRESENT']);
  });
});
