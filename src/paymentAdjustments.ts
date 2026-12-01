import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from './prisma.js';
import { requireUser } from './auth.js';
import { authorize } from './authorization.js';
import { assignedGroupScope } from './resourceScopes.js';
import { paymentAdjustmentReady, SCHEMA_REPAIR_MESSAGE } from './schemaReadiness.js';

/* A payment record is history: it is never edited and never deleted.
   Money that leaves the center - a refund, or a correction for a wrong entry -
   is posted as its own row next to the original, with a reason and who posted it.
   The payment stays exactly as it was, so the log always shows both sides. */

export const ADJUSTMENT_KINDS = ['REFUND', 'CORRECTION'] as const;
export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];

/** Owner-only: the center owner, and the platform owner above him. Nobody else posts money back out. */
export const ADJUSTMENT_ROLES = ['SUPER_ADMIN', 'CENTER_OWNER'] as const;
export function mayAdjustPayments(role: string): boolean {
  return (ADJUSTMENT_ROLES as readonly string[]).includes(role);
}

/** Money the center still holds for one payment: collected minus everything posted back out. */
export function netPaidAmount(paymentAmount: number, adjustments: number[]): number {
  const collected = Math.max(0, Math.round(paymentAmount));
  const returned = adjustments.reduce((sum, amount) => sum + Math.max(0, Math.round(amount)), 0);
  return Math.max(0, collected - returned);
}

export type AdjustmentCheck = { ok: true; netPaid: number } | { ok: false; error: 'INVALID_AMOUNT' | 'AMOUNT_EXCEEDS_PAYMENT' };

/** A refund or correction can never take a payment below zero, and never above what it still holds. */
export function checkAdjustment(paymentAmount: number, existingAmounts: number[], amount: number): AdjustmentCheck {
  if (!Number.isInteger(amount) || amount <= 0) return { ok: false, error: 'INVALID_AMOUNT' };
  const current = netPaidAmount(paymentAmount, existingAmounts);
  if (amount > current) return { ok: false, error: 'AMOUNT_EXCEEDS_PAYMENT' };
  return { ok: true, netPaid: current - amount };
}

/** Fee status from the money actually held, so refunding a paid fee moves it back to partial or pending. */
export function feeStatusForNet(due: number, netPaid: number): 'paid' | 'partial' | 'pending' {
  const owed = Math.max(0, Math.round(due));
  if (owed === 0) return 'paid';
  if (netPaid >= owed) return 'paid';
  return netPaid > 0 ? 'partial' : 'pending';
}

export function adjustmentSummary(rows: Array<{ kind: string; amount: number }>) {
  const sum = (kind: string) => rows.filter((row) => row.kind === kind).reduce((total, row) => total + row.amount, 0);
  const refunded = sum('REFUND');
  const corrected = sum('CORRECTION');
  return { refunded, corrected, total: refunded + corrected };
}

export function registerPaymentAdjustmentRoutes(app: FastifyInstance) {
  app.get('/api/center/payments/:id/adjustments', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!user.centerId || !(await authorize(user.id, 'finance.view', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    const path = z.object({ id: z.string().min(1).max(100) }).safeParse(request.params);
    if (!path.success) return reply.code(422).send({ error: 'INVALID_INPUT' });
    const payment = await prisma.payment.findFirst({
      where: { id: path.data.id, student: { centerId: user.centerId }, group: assignedGroupScope(user) },
      select: { id: true, studentId: true, groupId: true, month: true, amount: true, status: true, reference: true, createdAt: true, student: { select: { name: true } }, group: { select: { grade: true } } },
    });
    if (!payment) return reply.code(404).send({ error: 'PAYMENT_NOT_FOUND' });
    if (!(await paymentAdjustmentReady(prisma))) return { ready: false, payment, adjustments: [], netPaid: payment.amount, summary: { refunded: 0, corrected: 0, total: 0 }, canAdjust: false };
    const adjustments = await prisma.paymentAdjustment.findMany({
      where: { paymentId: payment.id, centerId: user.centerId },
      select: { id: true, kind: true, amount: true, reason: true, createdAt: true, createdBy: { select: { name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const netPaid = netPaidAmount(payment.amount, adjustments.map((row) => row.amount));
    return {
      ready: true,
      payment,
      adjustments: adjustments.map((row) => ({ id: row.id, kind: row.kind, amount: row.amount, reason: row.reason, createdAt: row.createdAt, postedBy: row.createdBy?.name || null })),
      netPaid,
      summary: adjustmentSummary(adjustments),
      canAdjust: mayAdjustPayments(user.role) && netPaid > 0,
    };
  });

  app.post('/api/center/payments/:id/adjustments', async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    // Only the center owner refunds. Reception, teaching and accounting staff have no path here.
    if (!user.centerId || !mayAdjustPayments(user.role) || !(await authorize(user.id, 'finance.refund', { centerId: user.centerId }))) return reply.code(403).send({ error: 'FORBIDDEN' });
    if (!(await paymentAdjustmentReady(prisma))) return reply.code(409).send({ error: 'ADJUSTMENTS_NOT_READY', message: SCHEMA_REPAIR_MESSAGE });
    const path = z.object({ id: z.string().min(1).max(100) }).safeParse(request.params);
    const input = z.object({
      kind: z.enum(ADJUSTMENT_KINDS),
      amount: z.coerce.number().int().positive().max(100000000),
      reason: z.string().trim().min(3).max(300),
    }).safeParse(request.body);
    if (!path.success || !input.success) return reply.code(422).send({ error: 'INVALID_INPUT' });

    const result = await prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findFirst({
        where: { id: path.data.id, student: { centerId: user.centerId! }, group: assignedGroupScope(user) },
        select: { id: true, studentId: true, groupId: true, month: true, amount: true, status: true },
      });
      if (!payment) return { error: 'PAYMENT_NOT_FOUND' } as const;
      const existing = await tx.paymentAdjustment.findMany({ where: { paymentId: payment.id, centerId: user.centerId! }, select: { amount: true } });
      const check = checkAdjustment(payment.amount, existing.map((row) => row.amount), input.data.amount);
      if (!check.ok) return { error: check.error } as const;
      const adjustment = await tx.paymentAdjustment.create({
        data: { centerId: user.centerId!, paymentId: payment.id, studentId: payment.studentId, groupId: payment.groupId, month: payment.month, kind: input.data.kind, amount: input.data.amount, reason: input.data.reason, createdById: user.id },
        select: { id: true, kind: true, amount: true, reason: true, createdAt: true },
      });
      const fee = await tx.subscription.findUnique({ where: { studentId_groupId_month: { studentId: payment.studentId, groupId: payment.groupId, month: payment.month } }, select: { amount: true, discount: true, status: true } });
      let subscriptionStatus: string | null = null;
      if (fee) {
        subscriptionStatus = feeStatusForNet(fee.amount - fee.discount, check.netPaid);
        if (subscriptionStatus !== fee.status) await tx.subscription.update({ where: { studentId_groupId_month: { studentId: payment.studentId, groupId: payment.groupId, month: payment.month } }, data: { status: subscriptionStatus } });
      }
      await tx.auditLog.create({
        data: {
          centerId: user.centerId!, userId: user.id,
          action: input.data.kind === 'REFUND' ? 'finance.refund' : 'finance.correction',
          entity: 'Payment', entityId: payment.id,
          metadata: JSON.stringify({ adjustmentId: adjustment.id, kind: input.data.kind, amount: input.data.amount, reason: input.data.reason, month: payment.month, studentId: payment.studentId, groupId: payment.groupId, paymentAmount: payment.amount, netPaid: check.netPaid, subscriptionStatus, previousStatus: fee?.status ?? null }),
        },
      });
      return { adjustment, netPaid: check.netPaid, subscriptionStatus, previousStatus: fee?.status ?? null, payment };
    });
    if ('error' in result) {
      if (result.error === 'PAYMENT_NOT_FOUND') return reply.code(404).send({ error: 'PAYMENT_NOT_FOUND' });
      return reply.code(422).send({ error: result.error });
    }
    return result;
  });
}
