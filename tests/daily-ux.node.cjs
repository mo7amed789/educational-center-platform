// Run separately from Vitest: node --test tests/daily-ux.node.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const html = readFileSync(join(__dirname, '../center-admin-v2.html'), 'utf8');
const browserScript = new vm.Script(html.match(/<script>([\s\S]+?)<\/script>/)[1]);
const serverScript = readFileSync(join(__dirname, '../src/studentSearch.ts'), 'utf8');
const commonJS = ts.transpileModule(serverScript, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const searchExports = {};
vm.runInNewContext(commonJS, { exports: searchExports });
const plain = (value) => JSON.parse(JSON.stringify(value));
const date = '2026-11-29';

function createBrowser(role = 'RECEPTIONIST') {
  const listeners = new Map(), elements = new Map();
  let pendingTimer;
  const document = {
    activeElement: null,
    getElementById: (id) => elements.get(id) || null,
    querySelector: (query) => query === 'dialog[open]' && elements.get('commandPalette').open ? elements.get('commandPalette') : null,
    querySelectorAll: () => [],
    createElement: () => element(),
    addEventListener: (key, fn) => listeners.set(key, fn),
  };
  function element() {
    return {
      children: [], dataset: {}, hidden: false, value: '', open: false, innerHTML: '', className: '',
      focus() { document.activeElement = this; },
      close() { this.open = false; },
      showModal() { this.open = true; },
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      contains(child) { return this.children.includes(child); },
      setAttribute() {},
      addEventListener(type, fn) { this[type] = fn; },
      querySelectorAll() { return elements.get('commandPaletteResults').children; },
    };
  }
  for (const id of ['commandPalette', 'commandPaletteInput', 'commandPaletteResults', 'commandPaletteStatus', 'quickSearchBtn', 'roleGate', 'appMain', 'attDateInput', 'studentDirectoryResults', 'studentDirectoryQuery']) elements.set(id, element());
  elements.get('roleGate').hidden = true;
  const ctx = vm.createContext({ document, window: { location: { protocol: 'https:' }, addEventListener() {} }, URLSearchParams, setTimeout(fn) { pendingTimer = fn; return 1; }, clearTimeout() { pendingTimer = null; } });
  browserScript.runInContext(ctx);
  ctx.STATE.currentRole = role;
  ctx.STATE.currentUser = { id: 'existing-account' };
  return { ctx, elements, document, listeners, runDebounce() { pendingTimer?.(); } };
}

const deferred = () => {
  let resolve;
  const promise = new Promise((accept) => { resolve = accept; });
  return { promise, resolve };
};

function session(groupId, startsAt, status, day = date) {
  return { groupId, startsAt, endsAt: '19:30', status, date: day, group: { grade: 'الثانوية' } };
}

test('today places active sessions first and hides attendance for cancelled sessions', () => {
  const { ctx } = createBrowser();
  const sessions = [session(1, '12:00', 'cancelled'), session(2, '09:00', 'completed'), session(3, '13:00', 'scheduled'), session(4, '14:00', 'active'), session(5, '15:00', 'active', '2026-11-28'), session(6, '12:30', 'scheduled')];
  assert.deepEqual(plain(ctx.prioritizeTodaySessions(sessions, date)).map((row) => row.groupId), [4, 6, 3, 2, 1]);
  assert.match(ctx.renderDailySession(sessions[3]), /openAttendanceForGroup\(4, '2026-11-29'\)/);
  assert.doesNotMatch(ctx.renderDailySession(sessions[0]), /openAttendanceForGroup/);
});

test('dashboard loads the date-scoped sessions request rather than historical pages', async () => {
  const { ctx } = createBrowser();
  const requests = [];
  ctx.localReportDate = () => date;
  ctx.api = (url) => { requests.push(url); return Promise.resolve({ items: [] }); };
  ctx.loadAllCenterData();
  assert.ok(requests.includes('/api/center/sessions?date=2026-11-29'));
  assert.ok(!requests.some((url) => url.includes('/subscriptions')));
});

test('attendance carries the chosen group and date and resets only unsaved inputs', () => {
  const { ctx, document, elements } = createBrowser();
  ctx.STATE.groups = [{ id: 8 }];
  Object.assign(ctx.ATTENDANCE_PAGE, { groupId: '4', date: '2026-11-28', sequence: 12, code: 'stale', loading: true, rows: [{ id: 1001 }] });
  let switched;
  ctx.switchView = (view) => { switched = view; };
  ctx.openAttendanceForGroup(8, date);
  assert.equal(switched, 'attendance');
  assert.equal(ctx.ATTENDANCE_PAGE.groupId, '8');
  assert.equal(ctx.ATTENDANCE_PAGE.date, date);
  assert.equal(ctx.ATTENDANCE_PAGE.sequence, 13);
  assert.equal(ctx.ATTENDANCE_PAGE.code, '');
  assert.equal(ctx.ATTENDANCE_PAGE.rows.length, 0);
  assert.equal(document.activeElement, elements.get('attDateInput'));
  ctx.ATTENDANCE_PAGE.busy = true;
  ctx.openAttendanceForGroup(8, '2026-10-01');
  assert.equal(ctx.ATTENDANCE_PAGE.date, date);
});

test('directory requests page and search from the server and ignores stale responses', async () => {
  const { ctx, elements, document } = createBrowser();
  ctx.STATE.activeView = 'students';
  const older = deferred(), newer = deferred();
  const requests = [];
  ctx.api = (url) => { requests.push(url); return requests.length === 1 ? older.promise : newer.promise; };
  ctx.studentsDirectory().query = 'علي';
  const first = ctx.loadStudentsDirectory(1);
  ctx.studentsDirectory().query = 'STUDENT:1234';
  const second = ctx.loadStudentsDirectory(2);
  const parsed = new URL(requests[1], 'https://test.invalid');
  assert.equal(parsed.searchParams.get('search'), 'STUDENT:1234');
  assert.equal(parsed.searchParams.get('page'), '2');
  const input = elements.get('studentDirectoryQuery'); input.focus();
  newer.resolve({ total: 40, items: [{ id: 1234, name: '<test student>' }] }); await second;
  older.resolve({ total: 1, items: [{ id: 1, name: 'stale result' }] }); await first;
  assert.equal(ctx.studentsDirectory().items[0].id, 1234);
  assert.equal(document.activeElement, input);
  const display = elements.get('studentDirectoryResults').innerHTML;
  assert.match(display, /&lt;test student&gt;/);
  assert.doesNotMatch(display, /deleteStudent\(1234\)/);
});

test('directory steps back if deleting the last row removed its current page', async () => {
  const { ctx } = createBrowser();
  const pages = [];
  ctx.api = (url) => {
    const page = Number(new URL(url, 'https://test.invalid').searchParams.get('page'));
    pages.push(page);
    return Promise.resolve({ total: 25, items: page === 1 ? [{ id: 1234, name: 'Student' }] : [] });
  };
  await ctx.loadStudentsDirectory(2);
  assert.deepEqual(pages, [2, 1]);
  assert.equal(ctx.studentsDirectory().page, 1);
  assert.equal(ctx.studentsDirectory().loading, false);
});

test('quick search is role-aware and arrow keys move focus to results', () => {
  const { ctx, document, elements, listeners } = createBrowser('GUARDIAN');
  assert.equal(ctx.openCommandPalette(), true);
  const resultKeys = elements.get('commandPaletteResults').children.map((button) => button.dataset.key);
  assert.deepEqual(resultKeys, ['portal_parent', 'settings']);
  const input = elements.get('commandPaletteInput');
  listeners.get('keydown')({ key: 'ArrowDown', target: input, preventDefault() {} });
  assert.equal(document.activeElement.dataset.key, 'portal_parent');
  listeners.get('keydown')({ key: 'Escape', target: document.activeElement, preventDefault() {} });
  assert.equal(document.activeElement, elements.get('quickSearchBtn'));
  assert.equal(elements.get('commandPaletteResults').children.length, 0);
  ctx.STATE.currentUser = null;
  assert.equal(ctx.openCommandPalette(), false);
});

test('quick search cannot render a delayed result after it closes', async () => {
  const { ctx, elements, runDebounce } = createBrowser();
  const result = deferred();
  ctx.api = () => result.promise;
  ctx.openCommandPalette();
  ctx.handleCommandSearch('STUDENT:1234');
  runDebounce();
  ctx.closeCommandPalette();
  result.resolve({ total: 1, items: [{ id: 1234, name: 'Not visible' }] });
  await result.promise;
  assert.equal(elements.get('commandPaletteResults').children.length, 0);
});

test('scoped search matches exact cards, names, and phone variants', () => {
  const { studentSearchWhere } = searchExports;
  assert.deepEqual(plain(studentSearchWhere('STUDENT:١٠٠١')), { id: 1001 });
  assert.deepEqual(plain(studentSearchWhere('#۱۰۰۱')), { id: 1001 });
  assert.deepEqual(plain(studentSearchWhere('STUDENT:9999999999999')), { id: { in: [] } });
  assert.deepEqual(plain(studentSearchWhere('  نور   ')), { OR: [{ name: { contains: 'نور' } }] });
  const match = plain(studentSearchWhere('٠١٠ ١٢٣٤'));
  assert.ok(match.OR.some((row) => row.phone?.contains === '0101234'));
  assert.ok(match.OR.some((row) => row.parent?.contains === '۰۱۰۱۲۳۴'));
  assert.deepEqual(plain(studentSearchWhere('')), {});
});
