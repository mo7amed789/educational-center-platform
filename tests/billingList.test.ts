import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { buildApp } from '../src/server.js';
import { prisma } from '../src/prisma.js';

describe('GET /api/center/subscriptions search, filters and paging', () => {
  const app = buildApp();
  let cookie = '';
  beforeAll(async () => {
    const center = (await prisma.center.create({ data: { slug: 'billing-list', name: 'Billing list fixture' } })).id;
    const user = await prisma.user.create({ data: { centerId: center, role: 'CENTER_OWNER', name: 'o', email: 'owner@billing-list.test', passwordHash: 'unusable-test-fixture', centerMemberships: { create: { centerId: center, role: 'CENTER_OWNER' } } } });
    await prisma.session.create({ data: { id: createHash('sha256').update('billing-list-session').digest('hex'), userId: user.id, centerId: center, expiresAt: new Date(Date.now() + 3600000) } });
    cookie = 'center_session=billing-list-session';
    await prisma.teacher.create({ data: { id: 993001, centerId: center, name: 'T', subject: 'S' } });
    for (const id of [993001, 993002]) await prisma.group.create({ data: { id, centerId: center, teacherId: 993001, grade: 'G' + id, days: 'x', time: '1', price: 100 } });
    for (let i = 0; i < 120; i++) {
      const id = 993100 + i, groupId = i < 60 ? 993001 : 993002;
      await prisma.student.create({ data: { id, centerId: center, name: (i === 7 ? 'Zeinab Unique' : 'Student ') + String(i).padStart(3, '0') } });
      await prisma.enrollment.create({ data: { studentId: id, groupId } });
      await prisma.subscription.create({ data: { studentId: id, groupId, month: '2026-11', amount: 100, discount: 0, dueOn: '2026-11-10', status: i % 3 === 0 ? 'paid' : i % 3 === 1 ? 'pending' : 'partial' } });
    }
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });
  const get = async (query: string) => { const res = await app.inject({ url: '/api/center/subscriptions' + query, headers: { cookie } }); expect(res.statusCode).toBe(200); return res.json(); };

  it('without paging it keeps the old shape (all rows)', async () => {
    const body = await get('?month=2026-11');
    expect(body.items).toHaveLength(120);
    expect(body).not.toHaveProperty('total');
  });
  it('pages with a total and no overlap between pages', async () => {
    const first = await get('?month=2026-11&page=1&pageSize=50'), third = await get('?month=2026-11&page=3&pageSize=50');
    expect(first.total).toBe(120); expect(first.items).toHaveLength(50); expect(third.items).toHaveLength(20);
    const ids = new Set([...first.items, ...(await get('?month=2026-11&page=2&pageSize=50')).items, ...third.items].map((item: { id: string }) => item.id));
    expect(ids.size).toBe(120);
  });
  it('searches by student name and filters by group and status', async () => {
    const found = await get('?page=1&q=Unique');
    expect(found.total).toBe(1); expect(found.items[0].student.name).toBe('Zeinab Unique007');
    expect((await get('?page=1&groupId=993002')).total).toBe(60);
    expect((await get('?page=1&status=paid')).total).toBe(40);
    expect((await get('?page=1&status=overdue')).total).toBe(80);
    expect((await get('?page=1&status=paid&groupId=993001&q=Student')).total).toBe(20);
  });
  it('includes explicitly stored overdue fees as well as date-derived ones', async () => {
    await prisma.subscription.updateMany({ where: { studentId: 993100, groupId: 993001 }, data: { status: 'overdue' } });
    try { expect((await get('?page=1&status=overdue')).total).toBe(81); }
    finally { await prisma.subscription.updateMany({ where: { studentId: 993100, groupId: 993001 }, data: { status: 'paid' } }); }
  });
  it('pages recorded payment history with exact student and group filters', async () => {
    await prisma.payment.createMany({data:Array.from({length:30},(_,i)=>({studentId:993100,groupId:993001,month:`${2022+Math.floor(i/12)}-${String(i%12+1).padStart(2,'0')}`,amount:100,status:'paid'}))});
    try {
      const first=(await app.inject({url:'/api/center/payments?studentId=993100&groupId=993001&page=1&pageSize=25',headers:{cookie}})).json();
      const second=(await app.inject({url:'/api/center/payments?studentId=993100&groupId=993001&page=2&pageSize=25',headers:{cookie}})).json();
      expect(first.total).toBe(30);expect(first.payments).toHaveLength(25);expect(second.payments).toHaveLength(5);
      expect(new Set([...first.payments,...second.payments].map((row:{id:string})=>row.id)).size).toBe(30);
      const wrong=(await app.inject({url:'/api/center/payments?studentId=993101&page=1',headers:{cookie}})).json();expect(wrong.total).toBe(0);
    } finally { await prisma.payment.deleteMany({where:{studentId:993100,groupId:993001}}); }
  });
  it('rejects impossible finance months and due dates before writing', async () => {
    const headers={cookie};
    for(const month of ['2026-00','2026-13']) {
      expect((await app.inject({url:'/api/center/subscriptions?page=1&month='+month,headers})).statusCode).toBe(422);
      expect((await app.inject({method:'POST',url:'/api/center/payments',headers,payload:{studentId:993100,groupId:993001,month,amount:10}})).statusCode).toBe(422);
    }
    const valid={studentId:993100,groupId:993001,month:'2026-11',amount:100,discount:0,dueOn:'2026-02-30',status:'pending'};
    expect((await app.inject({method:'POST',url:'/api/center/subscriptions',headers,payload:valid})).statusCode).toBe(422);
    expect((await app.inject({method:'POST',url:'/api/center/subscriptions',headers,payload:{...valid,dueOn:'2026-11-10',discount:101}})).statusCode).toBe(422);
    expect(await prisma.payment.count({where:{studentId:993100,groupId:993001}})).toBe(0);
  });
  it('rejects a page size above 200', async () => {
    expect((await app.inject({ url: '/api/center/subscriptions?page=1&pageSize=500', headers: { cookie } })).statusCode).toBe(422);
  });
});
