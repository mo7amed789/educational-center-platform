// One-time repair for attendance imported from old workbooks, which stored the
// status as p/a/l/e. The platform reads PRESENT/ABSENT/LATE/EXCUSED.
//
// Safe by default: without --apply it only prints what it would change.
//   1. Stop the server and back up prisma/dev.db.
//   2. npm run db:fix-attendance-status            (dry run, changes nothing)
//   3. npm run db:fix-attendance-status -- --apply (applies, prints counts)
// Safe to re-run: rows already using full words are never touched.

import { prisma } from '../src/prisma.js';
import { legacyStatusWord } from '../src/businessRules.js';

async function main() {
  const apply = process.argv.includes('--apply');
  const rows = await prisma.attendance.groupBy({ by: ['status'], _count: { _all: true } });
  const counts: Record<string, number> = {};
  for (const row of rows) { const word = legacyStatusWord(row.status); if (word && word !== row.status) counts[row.status] = row._count._all; }
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  console.log(apply ? 'Applying changes.' : 'Dry run. Nothing is changed. Add --apply to change.');
  console.log('Rows to fix by old value:', JSON.stringify(counts), 'total', total);
  if (!apply || !total) return;
  await prisma.$transaction(async (tx) => {
    for (const old of Object.keys(counts)) await tx.attendance.updateMany({ where: { status: old }, data: { status: legacyStatusWord(old)! } });
  });
  const left = await prisma.attendance.count({ where: { status: { in: Object.keys(counts) } } });
  console.log('Fixed. Old-style rows left:', left);
  if (left) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
