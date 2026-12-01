import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildApp } from '../src/server.js';
import { prisma } from '../src/prisma.js';
import { paymentSourceReady } from '../src/schemaReadiness.js';

const html = readFileSync(new URL('../center-admin-v2.html', import.meta.url), 'utf8');

describe('payment source readiness', () => {
  it('is false when the database does not have the column yet, without throwing', async () => {
    const missing = { payment: { findFirst: async () => { throw Object.assign(new Error('no column'), { code: 'P2022' }); } } };
    expect(await paymentSourceReady(missing as never)).toBe(false);
    const oldClient = { payment: { findFirst: async () => { throw Object.assign(new Error('no table'), { code: 'P2021' }); } } };
    expect(await paymentSourceReady(oldClient as never)).toBe(false);
    const validation = { payment: { findFirst: async () => { throw Object.assign(new Error('bad select'), { name: 'PrismaClientValidationError' }); } } };
    expect(await paymentSourceReady(validation as never)).toBe(false);
  });

  it('is true when the column can be read', async () => {
    expect(await paymentSourceReady({ payment: { findFirst: async () => null } } as never)).toBe(true);
  });

  it('lets a connection error through instead of pretending the schema is missing', async () => {
    const offline = { payment: { findFirst: async () => { throw Object.assign(new Error('down'), { code: 'P1001' }); } } };
    await expect(paymentSourceReady(offline as never)).rejects.toThrow('down');
  });
});

describe('payment source on records', () => {
  const app = buildApp();
  const cookies: Record<string, string> = {};
  let centerId: string;
  const ids = { teacher: 995001, group: 995001, student: 995001, paid: 995002 };
  const month = '2026-10';

  beforeAll(async () => {
    centerId = (await prisma.center.create({ data: { slug: 'payment-source', name: 'Source fixture' } })).id;
    for (const [key, role] of [['owner', 'CENTER_OWNER'], ['admin', 'CENTER_ADMIN'], ['acct', 'ACCOUNTANT']] as const) {
      const user = await prisma.user.create({ data: { centerId, role, name: key, email: `${key}@source.test`, passwordHash: 'unusable-test-fixture', centerMemberships: { create: { centerId, role } } } });
      const token = `source-session-${key}`;
      await prisma.session.create({ data: { id: createHash('sha256').update(token).digest('hex'), userId: user.id, centerId, expiresAt: new Date(Date.now() + 3600000) } });
      cookies[key] = `center_session=${token}`;
    }
    await prisma.teacher.create({ data: { id: ids.teacher, centerId, name: 'T', subject: 'S' } });
    await prisma.group.create({ data: { id: ids.group, centerId, teacherId: ids.teacher, grade: 'G', days: 'x', time: '1', price: 300 } });
    for (const id of [ids.student, ids.paid]) {
      await prisma.student.create({ data: { id, centerId, name: 'S' + id } });
      await prisma.enrollment.create({ data: { studentId: id, groupId: ids.group } });
    }
    // A month marked paid with no payment record: exactly what the owner-triggered backfill is for.
    await prisma.subscription.create({ data: { studentId: ids.paid, groupId: ids.group, month, amount: 300, discount: 0, dueOn: `${month}-10`, status: 'paid' } });
    await prisma.subscription.create({ data: { studentId: ids.student, groupId: ids.group, month, amount: 300, discount: 0, dueOn: `${month}-10`, status: 'pending' } });
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  const get = (who: string, url: string) => app.inject({ method: 'GET', url, headers: { cookie: cookies[who] } });
  const post = (who: string, url: string, payload: object) => app.inject({ method: 'POST', url, headers: { cookie: cookies[who] }, payload });

  it('marks a payment recorded at the desk as manual and says so in the list', async () => {
    const res = await post('owner', '/api/center/payments', { studentId: ids.student, groupId: ids.group, month, amount: 100, method: 'CASH' });
    expect(res.statusCode).toBe(200);
    const stored = await prisma.payment.findUniqueOrThrow({ where: { studentId_groupId_month: { studentId: ids.student, groupId: ids.group, month } } });
    expect(stored.source).toBe('manual');
    const list = (await get('owner', `/api/center/payments?studentId=${ids.student}&groupId=${ids.group}`)).json();
    expect(list.capabilities).toEqual({ adjustPayments: true, adjustmentsReady: true, paymentSource: true });
    expect(list.payments[0]).toMatchObject({ amount: 100, source: 'manual' });
  });

  it('refuses the backfill to anyone but the owner', async () => {
    for (const who of ['admin', 'acct']) {
      expect((await post(who, '/api/center/finance/backfill-payments', { month })).statusCode).toBe(403);
    }
    expect(await prisma.payment.count({ where: { studentId: ids.paid } })).toBe(0);
  });

  it('previews, then creates the missing record marked as imported, never as a desk payment', async () => {
    const preview = (await post('owner', '/api/center/finance/backfill-payments', { month })).json();
    expect(preview).toEqual({ applied: false, month, count: 1, totalAmount: 300, source: 'import' });
    expect(await prisma.payment.count({ where: { studentId: ids.paid } })).toBe(0);
    const applied = (await post('owner', '/api/center/finance/backfill-payments', { month, confirm: true, expectedCount: 1 })).json();
    expect(applied).toEqual({ applied: true, month, count: 1, totalAmount: 300, source: 'import' });
    const created = await prisma.payment.findUniqueOrThrow({ where: { studentId_groupId_month: { studentId: ids.paid, groupId: ids.group, month } } });
    expect(created).toMatchObject({ amount: 300, status: 'paid', source: 'import' });
    expect(created.reference).toContain('BACKFILL-');
    const list = (await get('owner', `/api/center/payments?studentId=${ids.paid}&groupId=${ids.group}`)).json();
    expect(list.payments[0].source).toBe('import');
  });

  it('shows the source in the payment history, and nothing when the record has none', () => {
    expect(html).toContain("row.source === 'import' ? 'استيراد من شهر مسجل مدفوعاً' : 'تسجيل يدوي في السنتر'");
    expect(html).toMatch(/\(row\.source \? '<p class="monthly-note">مصدر السجل: /);
  });
});
