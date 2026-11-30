import { afterAll, describe, expect, it } from 'vitest';
import { migrateLegacyData } from '../src/legacyMigration.js';
import { prisma } from '../src/prisma.js';

describe('legacy attendance import', () => {
  afterAll(async () => { await prisma.$disconnect(); });
  it('stores full status words so reports and summaries count imported attendance', async () => {
    const center = await prisma.center.create({ data: { slug: 'legacy-status', name: 'Legacy status fixture' } });
    await migrateLegacyData({
      teachers: [{ id: 984001, name: 'T', subject: 'S' }],
      groups: [{ id: 984001, t: 984001, grade: 'G', days: ['السبت'], time: '4:00', price: 100 }],
      students: [{ id: 984001, name: 'A', g: [984001] }, { id: 984002, name: 'B', g: [984001] }, { id: 984003, name: 'C', g: [984001] }, { id: 984004, name: 'D', g: [984001] }],
      att: { '984001|2026-11-13': { '984001': 'p', '984002': 'a', '984003': 'l', '984004': 'e' } },
    }, center.id);
    const rows = await prisma.attendance.findMany({ where: { groupId: 984001 }, orderBy: { studentId: 'asc' } });
    expect(rows.map((row) => row.status)).toEqual(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']);
  });
});
