import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { buildApp } from '../src/server.js';
import { prisma } from '../src/prisma.js';
import { paidFeesWithoutPayment } from '../src/businessRules.js';

describe('paidFeesWithoutPayment', () => {
  it('uses the net amount, skips recorded and zero-due months', () => {
    const fees = [
      { studentId: 1, groupId: 1, month: '2026-11', amount: 200, discount: 50 },
      { studentId: 2, groupId: 1, month: '2026-11', amount: 200, discount: 0 },
      { studentId: 3, groupId: 1, month: '2026-11', amount: 100, discount: 100 },
    ];
    expect(paidFeesWithoutPayment(fees, new Set(['2|1|2026-11']))).toEqual([{ studentId: 1, groupId: 1, month: '2026-11', amount: 150 }]);
  });
});

describe('POST /api/center/finance/backfill-payments', () => {
  const app = buildApp();
  const cookies: Record<string, string> = {};
  let centerId: string;
  beforeAll(async () => {
    centerId = (await prisma.center.create({ data: { slug: 'backfill-pay', name: 'Backfill fixture' } })).id;
    for (const [key, role] of [['owner', 'CENTER_OWNER'], ['acct', 'ACCOUNTANT']] as const) {
      const user = await prisma.user.create({ data: { centerId, role, name: key, email: `${key}@backfill.test`, passwordHash: 'unusable-test-fixture', centerMemberships: { create: { centerId, role } } } });
      const token = `backfill-session-${key}`;
      await prisma.session.create({ data: { id: createHash('sha256').update(token).digest('hex'), userId: user.id, centerId, expiresAt: new Date(Date.now() + 3600000) } });
      cookies[key] = `center_session=${token}`;
    }
    await prisma.teacher.create({ data: { id: 992001, centerId, name: 'T', subject: 'S' } });
    await prisma.group.create({ data: { id: 992001, centerId, teacherId: 992001, grade: 'G', days: 'x', time: '1', price: 200 } });
    for (const id of [992001, 992002, 992003]) {
      await prisma.student.create({ data: { id, centerId, name: 'S' + id } });
      await prisma.enrollment.create({ data: { studentId: id, groupId: 992001 } });
    }
    await prisma.subscription.createMany({ data: [
      { studentId: 992001, groupId: 992001, month: '2026-11', amount: 200, discount: 50, dueOn: '2026-11-10', status: 'paid' },
      { studentId: 992002, groupId: 992001, month: '2026-11', amount: 200, discount: 0, dueOn: '2026-11-10', status: 'paid' },
      { studentId: 992003, groupId: 992001, month: '2026-11', amount: 200, discount: 0, dueOn: '2026-11-10', status: 'pending' },
    ] });
    await prisma.payment.create({ data: { studentId: 992002, groupId: 992001, month: '2026-11', amount: 200, status: 'paid' } });
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });
  const call = (who: string | null, payload: object) => app.inject({ method: 'POST', url: '/api/center/finance/backfill-payments', headers: who ? { cookie: cookies[who] } : {}, payload });

  it('rejects anonymous and non-admin users', async () => {
    expect((await call(null, { month: '2026-11' })).statusCode).toBe(401);
    expect((await call('acct', { month: '2026-11' })).statusCode).toBe(403);
  });
  it('previews without writing, refuses a stale count, then applies once with an audit entry', async () => {
    const preview = await call('owner', { month: '2026-11' });
    expect(preview.json()).toEqual({ applied: false, month: '2026-11', count: 1, totalAmount: 150, source: 'import' });
    expect(await prisma.payment.count({ where: { groupId: 992001 } })).toBe(1);
    expect((await call('owner', { month: '2026-11', confirm: true })).statusCode).toBe(409);
    expect((await call('owner', { month: '2026-11', confirm: true, expectedCount: 5 })).statusCode).toBe(409);
    expect(await prisma.payment.count({ where: { groupId: 992001 } })).toBe(1);
    const applied = await call('owner', { month: '2026-11', confirm: true, expectedCount: 1 });
    expect(applied.json()).toEqual({ applied: true, month: '2026-11', count: 1, totalAmount: 150, source: 'import' });
    expect((await prisma.payment.findUnique({ where: { studentId_groupId_month: { studentId: 992001, groupId: 992001, month: '2026-11' } } }))?.amount).toBe(150);
    expect(await prisma.payment.count({ where: { studentId: 992003 } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { centerId, action: 'finance.backfill_payments' } })).toBe(1);
    expect((await call('owner', { month: '2026-11' })).json().count).toBe(0);
  });
});
