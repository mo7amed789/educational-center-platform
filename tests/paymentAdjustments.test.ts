import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { buildApp } from '../src/server.js';
import { prisma } from '../src/prisma.js';
import { adjustmentSummary, checkAdjustment, feeStatusForNet, mayAdjustPayments, netPaidAmount } from '../src/paymentAdjustments.js';

describe('payment adjustment rules', () => {
  it('never takes a payment below zero and never above what it still holds', () => {
    expect(netPaidAmount(500, [200, 100])).toBe(200);
    expect(netPaidAmount(500, [900])).toBe(0);
    expect(checkAdjustment(500, [], 200)).toEqual({ ok: true, netPaid: 300 });
    expect(checkAdjustment(500, [200], 300)).toEqual({ ok: true, netPaid: 0 });
    expect(checkAdjustment(500, [200], 301)).toEqual({ ok: false, error: 'AMOUNT_EXCEEDS_PAYMENT' });
    expect(checkAdjustment(500, [], 0)).toEqual({ ok: false, error: 'INVALID_AMOUNT' });
    expect(checkAdjustment(500, [], -50)).toEqual({ ok: false, error: 'INVALID_AMOUNT' });
    expect(checkAdjustment(500, [], 12.5)).toEqual({ ok: false, error: 'INVALID_AMOUNT' });
  });
  it('moves the fee status by the money actually held', () => {
    expect(feeStatusForNet(500, 500)).toBe('paid');
    expect(feeStatusForNet(500, 300)).toBe('partial');
    expect(feeStatusForNet(500, 0)).toBe('pending');
    expect(feeStatusForNet(0, 0)).toBe('paid');
  });
  it('sums refunds and corrections separately', () => {
    expect(adjustmentSummary([{ kind: 'REFUND', amount: 100 }, { kind: 'CORRECTION', amount: 50 }, { kind: 'REFUND', amount: 25 }])).toEqual({ refunded: 125, corrected: 50, total: 175 });
    expect(adjustmentSummary([])).toEqual({ refunded: 0, corrected: 0, total: 0 });
  });
  it('lets only the owner post money back out', () => {
    expect(mayAdjustPayments('CENTER_OWNER')).toBe(true);
    expect(mayAdjustPayments('SUPER_ADMIN')).toBe(true);
    for (const role of ['CENTER_ADMIN', 'BRANCH_ADMIN', 'ACCOUNTANT', 'RECEPTIONIST', 'TEACHER', 'STUDENT', 'GUARDIAN']) expect(mayAdjustPayments(role)).toBe(false);
  });
});

describe('POST /api/center/payments/:id/adjustments', () => {
  const app = buildApp();
  const cookies: Record<string, string> = {};
  let centerId: string;
  let paymentId: string;
  let otherCenterPaymentId: string;
  const ids = { teacher: 994001, group: 994001, student: 994001, otherTeacher: 994002, otherGroup: 994002, otherStudent: 994002 };

  beforeAll(async () => {
    centerId = (await prisma.center.create({ data: { slug: 'adjust-pay', name: 'Adjustment fixture' } })).id;
    for (const [key, role] of [['owner', 'CENTER_OWNER'], ['acct', 'ACCOUNTANT'], ['admin', 'CENTER_ADMIN'], ['rec', 'RECEPTIONIST'], ['teacher', 'TEACHER']] as const) {
      const user = await prisma.user.create({ data: { centerId, role, name: key, email: `${key}@adjust.test`, passwordHash: 'unusable-test-fixture', centerMemberships: { create: { centerId, role } } } });
      const token = `adjust-session-${key}`;
      await prisma.session.create({ data: { id: createHash('sha256').update(token).digest('hex'), userId: user.id, centerId, expiresAt: new Date(Date.now() + 3600000) } });
      cookies[key] = `center_session=${token}`;
    }
    await prisma.teacher.create({ data: { id: ids.teacher, centerId, name: 'T', subject: 'S', userId: (await prisma.user.findUniqueOrThrow({ where: { email: 'teacher@adjust.test' } })).id } });
    await prisma.group.create({ data: { id: ids.group, centerId, teacherId: ids.teacher, grade: 'G', days: 'x', time: '1', price: 500 } });
    await prisma.student.create({ data: { id: ids.student, centerId, name: 'Pupil' } });
    await prisma.enrollment.create({ data: { studentId: ids.student, groupId: ids.group } });
    await prisma.subscription.create({ data: { studentId: ids.student, groupId: ids.group, month: '2026-11', amount: 500, discount: 0, dueOn: '2026-11-10', status: 'paid' } });
    paymentId = (await prisma.payment.create({ data: { studentId: ids.student, groupId: ids.group, month: '2026-11', amount: 500, status: 'paid', reference: 'REC-1 [CASH]' } })).id;

    const other = await prisma.center.create({ data: { slug: 'adjust-pay-other', name: 'Other center' } });
    await prisma.teacher.create({ data: { id: ids.otherTeacher, centerId: other.id, name: 'T2', subject: 'S' } });
    await prisma.group.create({ data: { id: ids.otherGroup, centerId: other.id, teacherId: ids.otherTeacher, grade: 'G', days: 'x', time: '1', price: 500 } });
    await prisma.student.create({ data: { id: ids.otherStudent, centerId: other.id, name: 'Other pupil' } });
    otherCenterPaymentId = (await prisma.payment.create({ data: { studentId: ids.otherStudent, groupId: ids.otherGroup, month: '2026-11', amount: 500, status: 'paid' } })).id;
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  const post = (who: string | null, id: string, payload: object) => app.inject({ method: 'POST', url: `/api/center/payments/${id}/adjustments`, headers: who ? { cookie: cookies[who] } : {}, payload });
  const get = (who: string | null, id: string) => app.inject({ method: 'GET', url: `/api/center/payments/${id}/adjustments`, headers: who ? { cookie: cookies[who] } : {} });

  it('refuses anonymous callers and every staff role except the owner', async () => {
    expect((await post(null, paymentId, { kind: 'REFUND', amount: 10, reason: 'خطأ' })).statusCode).toBe(401);
    for (const who of ['acct', 'admin', 'rec', 'teacher']) {
      expect((await post(who, paymentId, { kind: 'REFUND', amount: 10, reason: 'استرداد جزئي' })).statusCode).toBe(403);
    }
    expect(await prisma.paymentAdjustment.count({ where: { paymentId } })).toBe(0);
  });

  it('requires a reason and an amount inside the payment', async () => {
    expect((await post('owner', paymentId, { kind: 'REFUND', amount: 100, reason: '' })).statusCode).toBe(422);
    expect((await post('owner', paymentId, { kind: 'REFUND', amount: 100 })).statusCode).toBe(422);
    expect((await post('owner', paymentId, { kind: 'REFUND', amount: 600, reason: 'استرداد كامل' })).statusCode).toBe(422);
    expect((await post('owner', paymentId, { kind: 'DISCOUNT', amount: 100, reason: 'استرداد كامل' })).statusCode).toBe(422);
    expect(await prisma.paymentAdjustment.count({ where: { paymentId } })).toBe(0);
  });

  it('posts a partial refund next to the untouched payment, logs it and moves the fee to partial', async () => {
    const res = await post('owner', paymentId, { kind: 'REFUND', amount: 200, reason: 'انسحب الطالب بعد أول أسبوع' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ netPaid: 300, subscriptionStatus: 'partial', previousStatus: 'paid' });
    // The payment record itself is history and is never rewritten.
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment.amount).toBe(500);
    expect(payment.reference).toBe('REC-1 [CASH]');
    const adjustment = await prisma.paymentAdjustment.findFirstOrThrow({ where: { paymentId } });
    expect(adjustment).toMatchObject({ kind: 'REFUND', amount: 200, reason: 'انسحب الطالب بعد أول أسبوع', studentId: ids.student, groupId: ids.group, month: '2026-11', centerId });
    expect(await prisma.subscription.findUniqueOrThrow({ where: { studentId_groupId_month: { studentId: ids.student, groupId: ids.group, month: '2026-11' } } })).toMatchObject({ status: 'partial' });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: paymentId, action: 'finance.refund' } });
    expect(JSON.parse(log.metadata || '{}')).toMatchObject({ amount: 200, reason: 'انسحب الطالب بعد أول أسبوع', netPaid: 300, paymentAmount: 500, subscriptionStatus: 'partial', adjustmentId: adjustment.id });
    expect(log.userId).toBe((await prisma.user.findUniqueOrThrow({ where: { email: 'owner@adjust.test' } })).id);
  });

  it('shows the adjustment beside the payment for staff who can view finance', async () => {
    const res = await get('acct', paymentId);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ ready: true, netPaid: 300, canAdjust: false });
    expect(body.adjustments).toHaveLength(1);
    expect(body.adjustments[0]).toMatchObject({ kind: 'REFUND', amount: 200, reason: 'انسحب الطالب بعد أول أسبوع', postedBy: 'owner' });
    expect(body.summary).toEqual({ refunded: 200, corrected: 0, total: 200 });
    expect(body.payment.amount).toBe(500);
    expect((await get('owner', paymentId)).json().canAdjust).toBe(true);
  });

  it('never refunds more than the payment still holds', async () => {
    expect((await post('owner', paymentId, { kind: 'REFUND', amount: 301, reason: 'محاولة زيادة' })).statusCode).toBe(422);
    expect(await prisma.paymentAdjustment.count({ where: { paymentId } })).toBe(1);
  });

  it('posts a correction that clears the rest and returns the fee to pending', async () => {
    const res = await post('owner', paymentId, { kind: 'CORRECTION', amount: 300, reason: 'الدفعة سُجلت على الطالب الخطأ' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ netPaid: 0, subscriptionStatus: 'pending' });
    expect(await prisma.subscription.findUniqueOrThrow({ where: { studentId_groupId_month: { studentId: ids.student, groupId: ids.group, month: '2026-11' } } })).toMatchObject({ status: 'pending' });
    expect(await prisma.auditLog.count({ where: { entityId: paymentId, action: 'finance.correction' } })).toBe(1);
    expect(await prisma.payment.count({ where: { id: paymentId } })).toBe(1);
    const body = (await get('owner', paymentId)).json();
    expect(body).toMatchObject({ netPaid: 0, canAdjust: false });
    expect(body.summary).toEqual({ refunded: 200, corrected: 300, total: 500 });
    expect(body.adjustments).toHaveLength(2);
    expect((await post('owner', paymentId, { kind: 'REFUND', amount: 1, reason: 'لا يوجد رصيد' })).statusCode).toBe(422);
  });

  it('cannot touch another center payment', async () => {
    expect((await post('owner', otherCenterPaymentId, { kind: 'REFUND', amount: 10, reason: 'مركز آخر' })).statusCode).toBe(404);
    expect((await get('owner', otherCenterPaymentId)).statusCode).toBe(404);
    expect(await prisma.paymentAdjustment.count({ where: { paymentId: otherCenterPaymentId } })).toBe(0);
  });

  it('lists the adjustments with the payment list and flags who may refund', async () => {
    const url = `/api/center/payments?studentId=${ids.student}&groupId=${ids.group}`;
    const owner = await app.inject({ method: 'GET', url, headers: { cookie: cookies.owner } });
    const body = owner.json();
    expect(body.capabilities).toEqual({ adjustPayments: true, adjustmentsReady: true, paymentSource: true });
    expect(body.payments[0]).toMatchObject({ amount: 500, netPaid: 0 });
    expect(body.payments[0].adjustments.map((row: { kind: string; amount: number }) => [row.kind, row.amount])).toEqual([['CORRECTION', 300], ['REFUND', 200]]);
    const accountant = (await app.inject({ method: 'GET', url, headers: { cookie: cookies.acct } })).json();
    expect(accountant.capabilities).toEqual({ adjustPayments: false, adjustmentsReady: true, paymentSource: true });
    expect(accountant.payments[0].netPaid).toBe(0);
  });
});
