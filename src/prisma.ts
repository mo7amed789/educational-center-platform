import { PrismaClient } from '@prisma/client';

/**
 * With SQLite, Prisma opens several connections by default. Two interactive transactions that run at the
 * same time (for example the parent portal asking for notifications and the learning report together)
 * then hang until the 5 second timeout and both fail with 500. SQLite allows one writer anyway, so use a
 * single connection: transactions queue up instead of deadlocking. PostgreSQL URLs are left alone.
 */
export function withSqlitePool(url: string | undefined) {
  if (!url || !url.startsWith('file:') || /[?&]connection_limit=/.test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}connection_limit=1`;
}

// Queued transactions may wait behind a slow one, so allow a longer wait than Prisma's 2 second default.
const transactionOptions = { maxWait: 15000, timeout: 15000 };
const url = withSqlitePool(process.env.DATABASE_URL);
export const prisma = url ? new PrismaClient({ datasourceUrl: url, transactionOptions }) : new PrismaClient({ transactionOptions });
