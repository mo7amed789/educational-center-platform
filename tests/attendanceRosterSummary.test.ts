import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const html = readFileSync('center-admin-v2.html', 'utf8');
const start = html.indexOf('function attendanceStatusLabel(');
const end = html.indexOf('function attendanceError(', start);
const context: any = { safeText: (value: unknown) => String(value) };
runInNewContext(html.slice(start, end), context);
const summary: (rows: unknown[]) => string = context.attendanceRosterSummary;

describe('attendance roster summary', () => {
  it('counts the recorded states and the pupils with no record', () => {
    const rows = [
      { status: 'PRESENT' }, { status: 'P' }, { status: 'ABSENT' },
      { status: 'LATE' }, { status: 'EXCUSED' }, { status: null },
    ];
    expect(summary(rows)).toBe('العدد 6 · حاضر 2 · غائب 1 · متأخر 1 · بعذر 1 · لم يسجل 1');
  });

  it('leaves out states that did not happen', () => {
    expect(summary([{ status: 'PRESENT' }, { status: 'PRESENT' }])).toBe('العدد 2 · حاضر 2');
    expect(summary([{ status: null }, { status: undefined }])).toBe('العدد 2 · لم يسجل 2');
  });

  it('says nothing when the group has no pupils', () => {
    expect(summary([])).toBe('');
    expect(summary(null as unknown as unknown[])).toBe('');
  });

  it('treats an unknown state as not recorded instead of guessing', () => {
    expect(summary([{ status: 'WHATEVER' }])).toBe('العدد 1 · لم يسجل 1');
  });
});
