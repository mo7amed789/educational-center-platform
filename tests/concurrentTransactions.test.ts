import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { withSqlitePool } from '../src/prisma.js';

describe('SQLite connection pool', () => {
  afterAll(async () => { await prisma.$disconnect(); });
  it('adds a single-connection limit to SQLite urls only when missing', () => {
    expect(withSqlitePool('file:./dev.db')).toBe('file:./dev.db?connection_limit=1');
    expect(withSqlitePool('file:./dev.db?socket_timeout=5')).toBe('file:./dev.db?socket_timeout=5&connection_limit=1');
    expect(withSqlitePool('file:./dev.db?connection_limit=3')).toBe('file:./dev.db?connection_limit=3');
    expect(withSqlitePool('postgresql://u@h/db')).toBe('postgresql://u@h/db');
    expect(withSqlitePool(undefined)).toBeUndefined();
  });
  it('two overlapping transactions both finish quickly instead of timing out', async () => {
    const started = Date.now();
    const work = () => prisma.$transaction(async (tx) => { await tx.center.findFirst(); await new Promise((resolve) => setTimeout(resolve, 200)); return tx.center.findFirst(); });
    await expect(Promise.all([work(), work(), work()])).resolves.toHaveLength(3);
    expect(Date.now() - started).toBeLessThan(4000);
  });
});
