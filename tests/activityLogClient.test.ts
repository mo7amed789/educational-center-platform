import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const html = readFileSync('center-admin-v2.html', 'utf8');
const roleLabels = html.slice(html.indexOf('var ROLE_LABELS'), html.indexOf('/* ROLE LABELS END */'));
const source = roleLabels + html.slice(html.indexOf('var ACTIVITY = {'), html.indexOf('/* ACTIVITY LOG VIEW END */'));

function fixture(permitted = true) {
  const requests: any[] = [];
  const switches: string[] = [];
  const ctx: any = {
    STATE: { currentUser: { id: 'one' }, sessionEpoch: 1, activeView: 'dashboard' },
    switches,
    canNavigate: () => permitted,
    switchView: (view: string) => { switches.push(view); ctx.STATE.activeView = view; },
    safeText: (value: any) => String(value === null || value === undefined ? '' : value),
    document: { getElementById: () => null },
    api: (url: string) => new Promise((resolve, reject) => requests.push({ url, resolve, reject })),
  };
  vm.createContext(ctx);
  vm.runInContext(source, ctx);
  return { ctx, requests, switches };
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

  it('shows recent activity only to the roles that can read the log', () => {
    const allowed = fixture();
    allowed.ctx.STATE.currentRole = 'CENTER_OWNER';
    expect(allowed.ctx.activityRecentHtml()).toContain('آخر النشاط');
    const denied = fixture();
    denied.ctx.STATE.currentRole = 'RECEPTIONIST';
    expect(denied.ctx.activityRecentHtml()).toBe('');
    return denied.ctx.loadRecentActivity().then(() => expect(denied.requests).toHaveLength(0));
  });

  it('renders the newest five with their actor and hides a stale response', async () => {
    const { ctx, requests } = fixture();
    ctx.STATE.currentRole = 'CENTER_OWNER';
    const pending = ctx.loadRecentActivity();
    ctx.STATE.sessionEpoch++;
    requests[0].resolve({ items: [{ action: 'students.create', user: { name: 'أ. محمود' }, createdAt: '2026-12-01T03:41:00.000Z' }], total: 1 });
    await pending;
    expect(ctx.ACTIVITY.recent.items).toEqual([]);
    expect(ctx.ACTIVITY.recent.loading).toBe(false);

    const second = fixture();
    second.ctx.STATE.currentRole = 'CENTER_OWNER';
    const again = second.ctx.loadRecentActivity();
    second.requests[0].resolve({ items: [{ action: 'finance.payment', user: { name: 'أ. سارة' }, createdAt: '2026-12-01T03:12:00.000Z' }], total: 9 });
    await again;
    const html = second.ctx.activityRecentHtml();
    expect(html).toContain('تسجيل دفعة');
    expect(html).toContain('أ. سارة');
    expect(second.requests[0].url).toBe('/api/center/audit-logs?pageSize=5');
  });

  it('shows the empty and failure states instead of an empty box', async () => {
    const { ctx, requests } = fixture();
    ctx.STATE.currentRole = 'CENTER_ADMIN';
    const pending = ctx.loadRecentActivity();
    requests[0].resolve({ items: [], total: 0 });
    await pending;
    expect(ctx.activityRecentHtml()).toContain('لا يوجد نشاط مسجل بعد');

    const failing = fixture();
    failing.ctx.STATE.currentRole = 'CENTER_ADMIN';
    const failingRequest = failing.ctx.loadRecentActivity();
    failing.requests[0].reject(new Error('تعذر تحميل آخر النشاط.'));
    await failingRequest;
    expect(failing.ctx.activityRecentHtml()).toContain('تعذر تحميل آخر النشاط.');
    expect(failing.ctx.activityRecentHtml()).toContain('إعادة المحاولة');
  });

  it('opens one record history from a student and can return to the whole log', async () => {
    const { ctx, requests, switches } = fixture();
    const pending = ctx.activityFor('Student', 1042, 'أحمد');
    expect(switches).toEqual(['activity']);
    expect(ctx.ACTIVITY.entity).toBe('Student');
    expect(ctx.ACTIVITY.entityId).toBe('1042');
    expect(ctx.ACTIVITY.entityLabel).toBe('أحمد');
    expect(requests[0].url).toContain('entity=Student');
    expect(requests[0].url).toContain('entityId=1042');
    requests[0].resolve({ items: [], total: 0, page: 1 });
    await pending;
    ctx.activityPreset('clear');
    expect(ctx.ACTIVITY.entity).toBe('');
    expect(ctx.ACTIVITY.entityId).toBe('');
    expect(ctx.ACTIVITY.entityLabel).toBe('');
    expect(requests[1].url).not.toContain('entity=');
  });

  it('keeps a record filter out of the way of the date filters', async () => {
    const { ctx } = fixture();
    ctx.ACTIVITY.entity = 'Student'; ctx.ACTIVITY.entityId = '77';
    ctx.activityFilter('from', '2026-12-01');
    expect(ctx.activityQuery()).toContain('from=2026-12-01');
    expect(ctx.activityQuery()).toContain('entityId=77');
    expect(ctx.activityQuery().indexOf('page=1')).toBeGreaterThan(-1);
  });

  it('turns the quick ranges into calendar days without drifting', () => {
    const { ctx } = fixture();
    expect(ctx.activityPresetRange('today', '2026-03-03')).toEqual({ from: '2026-03-03', to: '2026-03-03' });
    expect(ctx.activityPresetRange('week', '2026-03-03')).toEqual({ from: '2026-02-25', to: '2026-03-03' });
    expect(ctx.activityPresetRange('month', '2026-03-03')).toEqual({ from: '2026-02-02', to: '2026-03-03' });
    expect(ctx.activityPresetRange('week', '2026-01-02')).toEqual({ from: '2025-12-27', to: '2026-01-02' });
    expect(ctx.activityPresetRange('clear')).toEqual({ from: '', to: '' });
  });

  it('applies a quick range with one request and back to the first page', () => {
    const { ctx, requests } = fixture();
    ctx.ACTIVITY.page = 4; ctx.ACTIVITY.action = 'students.';
    ctx.activityPreset('week');
    expect(ctx.ACTIVITY.page).toBe(1);
    expect(ctx.ACTIVITY.from).not.toBe('');
    expect(ctx.ACTIVITY.to).not.toBe('');
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toContain('from=' + ctx.ACTIVITY.from);
    expect(requests[0].url).toContain('action=students.');
    ctx.activityPreset('clear');
    expect(ctx.ACTIVITY.action).toBe('');
    expect(ctx.ACTIVITY.from).toBe('');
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
    expect(ctx.activityDetails('{"month":"2026-11","count":3}')).toBe('الشهر: 2026-11 · العدد: 3');
    expect(ctx.activityDetails('{"nested":{"a":1},"empty":"","amount":50}')).toBe('المبلغ: 50');
    expect(ctx.activityDetails('{"status":"PRESENT","method":"CASH"}')).toBe('الحالة: حاضر · طريقة الدفع: نقدي');
    expect(ctx.activityDetails('{"unmappedKey":"X","status":"WHATEVER"}')).toBe('unmappedKey: X · الحالة: WHATEVER');
    expect(ctx.activityDetails('not json')).toBe('');
    expect(ctx.activityDetails('')).toBe('');
    expect(ctx.activityTime('not a date')).toBe('');
    expect(ctx.activityTime('2026-11-30T21:00:00.000Z')).not.toBe('');
  });

  it('quotes a record label so the onclick attribute stays intact', () => {
    const { ctx } = fixture();
    expect(ctx.jsArg('Ahmed')).toBe("'Ahmed'");
    expect(ctx.jsArg(null)).toBe("''");
    expect(ctx.jsArg("O'Brien")).toBe("'O\\'Brien'");
    const tricky = ctx.jsArg('أحمد "علي" & <b>');
    expect(tricky.indexOf('"')).toBe(-1);
    expect(tricky.indexOf('<')).toBe(-1);
    expect(tricky.startsWith("'") && tricky.endsWith("'")).toBe(true);
  });

  it('keeps the drawer history button a single working attribute', () => {
    const { ctx } = fixture();
    const button = `<button type="button" onclick="activityFor('Student', 7, ${ctx.jsArg('أحمد "علي"')})">سجل</button>`;
    const onclick = (button.match(/onclick="([^"]*)"/) || [])[1] || '';
    expect(onclick).toBe("activityFor('Student', 7, 'أحمد &quot;علي&quot;')");
    expect(html.includes('JSON.stringify(safeText(s.name))')).toBe(false);
    expect(html.includes('jsArg(safeText(s.name))')).toBe(true);
  });

  it('links each log row to that record history in Arabic', () => {
    const { ctx } = fixture();
    const cell = ctx.activityRecordCell({ entity: 'Student', entityId: 1042 });
    expect(cell).toContain('<button');
    expect(cell).toContain("activityFor('Student', '1042', 'طالب #1042')");
    expect(cell).toContain('طالب');
  });

  it('leaves a row without a record as plain text', () => {
    const { ctx } = fixture();
    expect(ctx.activityRecordCell({ entity: 'User', entityId: null })).toBe('User');
    expect(ctx.activityRecordCell({ entity: 'Group' })).toBe('Group');
    expect(ctx.activityRecordCell({})).toBe('');
  });

  it('keeps an unknown record type readable and the attribute intact', () => {
    const { ctx } = fixture();
    const cell = ctx.activityRecordCell({ entity: 'Mystery', entityId: 'a"b' });
    expect(cell).toContain('Mystery');
    const onclick = (cell.match(/onclick="([^"]*)"/) || [])[1] || '';
    expect(onclick).toContain('activityFor(');
    expect(onclick.endsWith(')')).toBe(true);
  });
});
