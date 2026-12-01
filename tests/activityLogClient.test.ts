import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const html = readFileSync('center-admin-v2.html', 'utf8');
const source = html.slice(html.indexOf('var ACTIVITY = {'), html.indexOf('/* ACTIVITY LOG VIEW END */'));

function fixture(permitted = true) {
  const requests: any[] = [];
  const ctx: any = {
    STATE: { currentUser: { id: 'one' }, sessionEpoch: 1, activeView: 'activity' },
    canNavigate: () => permitted,
    safeText: (value: any) => String(value === null || value === undefined ? '' : value),
    document: { getElementById: () => null },
    api: (url: string) => new Promise((resolve, reject) => requests.push({ url, resolve, reject })),
  };
  vm.createContext(ctx);
  vm.runInContext(source, ctx);
  return { ctx, requests };
}

describe('activity log client', () => {
  it('builds the query from the selected filters and page', () => {
    const { ctx } = fixture();
    ctx.ACTIVITY.page = 3; ctx.ACTIVITY.action = 'students.'; ctx.ACTIVITY.from = '2026-11-01'; ctx.ACTIVITY.to = '2026-11-30';
    expect(ctx.activityQuery()).toBe('/api/center/audit-logs?page=3&pageSize=50&action=students.&from=2026-11-01&to=2026-11-30');
  });

  it('does not request anything without permission or a session', async () => {
    const denied = fixture(false);
    await denied.ctx.loadActivity();
    expect(denied.requests).toHaveLength(0);
    const anonymous = fixture();
    anonymous.ctx.STATE.currentUser = null;
    await anonymous.ctx.loadActivity();
    expect(anonymous.requests).toHaveLength(0);
  });

  it('ignores a response from a previous session', async () => {
    const { ctx, requests } = fixture();
    const pending = ctx.loadActivity();
    ctx.STATE.sessionEpoch++;
    requests[0].resolve({ items: [{ id: 'old' }], total: 1, page: 1 });
    await pending;
    expect(ctx.ACTIVITY.items).toEqual([]);
  });

  it('keeps only the newest filter response', async () => {
    const { ctx, requests } = fixture();
    const first = ctx.loadActivity();
    ctx.activityFilter('action', 'finance.');
    const second = ctx.loadActivity();
    requests[2].resolve({ items: [{ id: 'new' }], total: 1, page: 1 });
    await second;
    requests[0].resolve({ items: [{ id: 'old' }], total: 99, page: 1 });
    await first;
    expect(ctx.ACTIVITY.items[0].id).toBe('new');
    expect(ctx.ACTIVITY.total).toBe(1);
  });

  it('takes the page the server actually returned', async () => {
    const { ctx, requests } = fixture();
    ctx.ACTIVITY.page = 9;
    const pending = ctx.loadActivity();
    requests[0].resolve({ items: [{ id: 'one' }], total: 3, page: 1, lastPage: 1 });
    await pending;
    expect(ctx.ACTIVITY.page).toBe(1);
    expect(ctx.ACTIVITY.loading).toBe(false);
  });

  it('resets to the first page when a filter changes and reports failures in Arabic', async () => {
    const { ctx, requests } = fixture();
    ctx.ACTIVITY.page = 4;
    ctx.activityFilter('from', '2026-12-01');
    expect(ctx.ACTIVITY.page).toBe(1);
    requests[0].reject(new Error('تعذر تحميل سجل النشاط.'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.ACTIVITY.error).toBe('تعذر تحميل سجل النشاط.');
    expect(ctx.ACTIVITY.loading).toBe(false);
  });

  it('labels known actions in Arabic and falls back to readable text', () => {
    const { ctx } = fixture();
    expect(ctx.activityLabel('students.create')).toBe('إضافة طالب');
    expect(ctx.activityLabel('finance.backfill_payments')).toBe('إنشاء سجلات دفع للشهور المدفوعة');
    expect(ctx.activityLabel('settings.update')).toBe('settings update');
    expect(ctx.activityLabel('')).toBe('إجراء غير معروف');
  });

  it('summarizes metadata without inventing values and rejects bad input', () => {
    const { ctx } = fixture();
    expect(ctx.activityDetails('{"month":"2026-11","count":3}')).toBe('month: 2026-11 · count: 3');
    expect(ctx.activityDetails('{"nested":{"a":1},"empty":"","amount":50}')).toBe('amount: 50');
    expect(ctx.activityDetails('not json')).toBe('');
    expect(ctx.activityDetails('')).toBe('');
    expect(ctx.activityTime('not a date')).toBe('');
    expect(ctx.activityTime('2026-11-30T21:00:00.000Z')).not.toBe('');
  });
});
