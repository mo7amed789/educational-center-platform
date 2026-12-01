import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { buildApp } from '../src/server.js';
import { prisma } from '../src/prisma.js';

describe('activity log paging, filters and scope', () => {
  const app = buildApp();
  let center: string, foreignCenter: string, owner: string, cookie: string, foreignCookie: string;

  const signIn = async (userId: string, token: string, centerId: string) => {
    await prisma.session.create({ data: { id: createHash('sha256').update(token).digest('hex'), userId, centerId, expiresAt: new Date(Date.now() + 3600000) } });
    return `center_session=${token}`;
  };

  beforeAll(async () => {
    center = (await prisma.center.create({ data: { slug: 'activity-log-a', name: 'Activity A' } })).id;
    foreignCenter = (await prisma.center.create({ data: { slug: 'activity-log-b', name: 'Activity B' } })).id;
    owner = (await prisma.user.create({ data: { centerId: center, role: 'CENTER_OWNER', name: 'مالك النشاط', email: 'activity-owner@activity.test', passwordHash: 'unusable-test-fixture', centerMemberships: { create: { centerId: center, role: 'CENTER_OWNER' } } } })).id;
    const outsider = await prisma.user.create({ data: { centerId: foreignCenter, role: 'CENTER_OWNER', name: 'مالك آخر', email: 'activity-owner-b@activity.test', passwordHash: 'unusable-test-fixture', centerMemberships: { create: { centerId: foreignCenter, role: 'CENTER_OWNER' } } } });
    cookie = await signIn(owner, 'activity-log-session-a', center);
    foreignCookie = await signIn(outsider.id, 'activity-log-session-b', foreignCenter);

    const rows = [
      { action: 'students.create', entity: 'Student', entityId: '910001', metadata: JSON.stringify({ branchId: 'b1', groupIds: 2 }), createdAt: new Date('2026-11-20T09:00:00.000Z') },
      { action: 'students.update', entity: 'Student', entityId: '910001', metadata: null, createdAt: new Date('2026-11-21T09:00:00.000Z') },
      { action: 'finance.payment', entity: 'Payment', entityId: '910002', metadata: JSON.stringify({ amount: 300 }), createdAt: new Date('2026-11-22T09:00:00.000Z') },
      { action: 'auth.login', entity: 'User', entityId: owner, metadata: null, createdAt: new Date('2026-11-30T23:00:00.000Z') },
    ];
    for (const row of rows) await prisma.auditLog.create({ data: { centerId: center, userId: owner, ...row } });
    await prisma.auditLog.create({ data: { centerId: foreignCenter, userId: outsider.id, action: 'students.delete', entity: 'Student', entityId: '999', createdAt: new Date('2026-11-22T09:00:00.000Z') } });
  });

  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  let counter = 0;
  const request = (url: string, who = 'owner') => app.inject({ method: 'GET', url, remoteAddress: `192.0.2.${++counter % 250 + 1}`, headers: { cookie: who === 'owner' ? cookie : foreignCookie } });

  it('pages newest first and reports the real total', async () => {
    const first = (await request('/api/center/audit-logs?pageSize=2')).json();
    expect(first.total).toBe(4); expect(first.page).toBe(1); expect(first.lastPage).toBe(2);
    expect(first.items).toHaveLength(2);
    expect(first.items.map((row: { action: string }) => row.action)).toEqual(['auth.login', 'finance.payment']);
    const second = (await request('/api/center/audit-logs?pageSize=2&page=2')).json();
    expect(second.items.map((row: { action: string }) => row.action)).toEqual(['students.update', 'students.create']);
  });

  it('returns the last page when the requested page is past the end', async () => {
    const body = (await request('/api/center/audit-logs?pageSize=2&page=99')).json();
    expect(body.page).toBe(2); expect(body.items).toHaveLength(2);
  });

  it('keeps the old limit parameter working', async () => {
    const body = (await request('/api/center/audit-logs?limit=1')).json();
    expect(body.items).toHaveLength(1); expect(body.pageSize).toBe(1); expect(body.total).toBe(4);
  });

  it('filters by action prefix and names the actor', async () => {
    const body = (await request('/api/center/audit-logs?action=students.')).json();
    expect(body.total).toBe(2);
    expect(body.items.every((row: { action: string }) => row.action.startsWith('students.'))).toBe(true);
    expect(body.items[0].user).toEqual({ name: 'مالك النشاط', role: 'CENTER_OWNER' });
  });

  it('narrows to one record so a pupil history can be shown', async () => {
    const body = (await request('/api/center/audit-logs?entity=Student&entityId=910001')).json();
    expect(body.total).toBe(2);
    expect(body.items.every((row: { entity: string; entityId: string }) => row.entity === 'Student' && row.entityId === '910001')).toBe(true);
    const none = (await request('/api/center/audit-logs?entity=Student&entityId=does-not-exist')).json();
    expect(none.total).toBe(0); expect(none.items).toEqual([]);
  });

  it('filters by center-local dates, not UTC dates', async () => {
    const december = (await request('/api/center/audit-logs?from=2026-12-01&to=2026-12-01')).json();
    expect(december.items.map((row: { action: string }) => row.action)).toEqual(['auth.login']);
    const november = (await request('/api/center/audit-logs?to=2026-11-30')).json();
    expect(november.total).toBe(3);
    expect(november.items.some((row: { action: string }) => row.action === 'auth.login')).toBe(false);
  });

  it('never returns another center activity', async () => {
    const body = (await request('/api/center/audit-logs?pageSize=200')).json();
    expect(body.items.some((row: { entityId: string }) => row.entityId === '999')).toBe(false);
    const foreign = (await request('/api/center/audit-logs?pageSize=200', 'foreign')).json();
    expect(foreign.total).toBe(1); expect(foreign.items[0].entityId).toBe('999');
  });

  it('rejects an impossible date range instead of guessing', async () => {
    expect((await request('/api/center/audit-logs?from=2026-12-05&to=2026-12-01')).statusCode).toBe(400);
    expect((await request('/api/center/audit-logs?from=2026-13-01')).statusCode).toBe(400);
  });

  it('still refuses the log without a session', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/center/audit-logs' });
    expect(response.statusCode).toBe(401);
  });
});
