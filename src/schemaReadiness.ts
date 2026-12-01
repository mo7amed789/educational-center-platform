import type { PrismaClient } from '@prisma/client';

export const SCHEMA_REPAIR_MESSAGE = 'SCHEMA_UPDATE_REQUIRED: Stop the server and back up the database at DATABASE_URL. Run npm run db:generate, then npm run db:push, then restart. Never reset the database or accept data loss. أوقف السيرفر وخد نسخة احتياطية من قاعدة البيانات، ثم نفذ أوامر توليد العميل وتحديث المخطط وأعد التشغيل. لا تستخدم reset أو قبول فقدان البيانات.';
type ReportClient = Pick<PrismaClient, 'exam' | 'gradeRecord' | 'gradeCorrection' | 'learnerNotification'>;

// Read-only probes use an impossible generated CUID, select every scalar column,
// and work even when the tables are empty. They never repair or seed a database.
export async function assertLearningSchemaReady(client: ReportClient): Promise<void> {
  for (const name of ['exam', 'gradeRecord', 'gradeCorrection', 'learnerNotification'] as const) {
    if (typeof client[name]?.findFirst !== 'function') throw new Error(SCHEMA_REPAIR_MESSAGE);
  }
  const where = { id: '__schema_readiness_probe__' };
  try {
    await client.exam.findFirst({ where });
    await client.gradeRecord.findFirst({ where });
    await client.gradeCorrection.findFirst({ where });
    await client.learnerNotification.findFirst({ where });
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === 'P2021' || code === 'P2022' || (error as { name?: unknown })?.name === 'PrismaClientValidationError') {
      throw new Error(SCHEMA_REPAIR_MESSAGE);
    }
    // A connection or access error is not an instruction to change the schema.
    throw new Error('STARTUP_DATABASE_UNAVAILABLE: Check DATABASE_URL, database access and the database service, then restart. تعذر الاتصال بقاعدة البيانات. راجع الإعدادات والصلاحيات ثم أعد التشغيل.');
  }
}

type AdjustmentClient = Pick<PrismaClient, 'paymentAdjustment'>;

/**
 * Refunds and corrections live in their own table. A database that has not been
 * updated yet must not offer the feature at all: this returns false instead of
 * throwing, so the screens can hide it and the routes can refuse politely.
 * Once it is true it stays true until the process restarts.
 */
let adjustmentSchemaReady = false;
export async function paymentAdjustmentReady(client: AdjustmentClient): Promise<boolean> {
  if (adjustmentSchemaReady) return true;
  if (typeof client.paymentAdjustment?.findFirst !== 'function') return false;
  try {
    await client.paymentAdjustment.findFirst({ where: { id: '__schema_readiness_probe__' } });
    adjustmentSchemaReady = true;
    return true;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === 'P2021' || code === 'P2022' || (error as { name?: unknown })?.name === 'PrismaClientValidationError') return false;
    throw error;
  }
}

type PaymentClient = { payment: { findFirst: (args: never) => Promise<unknown> } };

/**
 * The payment source column arrives with a database update. Reading it on a
 * database that does not have it yet must not break the payments list, so this
 * probes the column first and the screens fall back to no source label.
 */
export async function paymentSourceReady(client: PaymentClient): Promise<boolean> {
  try {
    await client.payment.findFirst({ where: { id: '__schema_readiness_probe__' }, select: { source: true } } as never);
    return true;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === 'P2021' || code === 'P2022' || (error as { name?: unknown })?.name === 'PrismaClientValidationError') return false;
    throw error;
  }
}

type SessionAttendanceClient = { sessionAttendance: { findFirst: (args: never) => Promise<unknown> } };

/**
 * Per-session attendance arrives in its own table. A database that has not been
 * updated yet keeps the whole-day screens exactly as they are: this returns
 * false and per-session marking is simply not offered, instead of failing.
 */
export async function sessionAttendanceReady(client: SessionAttendanceClient): Promise<boolean> {
  try {
    await client.sessionAttendance.findFirst({ where: { id: '__schema_readiness_probe__' }, select: { id: true } } as never);
    return true;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === 'P2021' || code === 'P2022' || (error as { name?: unknown })?.name === 'PrismaClientValidationError') return false;
    throw error;
  }
}
