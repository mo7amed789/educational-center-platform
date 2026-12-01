import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const html = readFileSync('center-admin-v2.html', 'utf8');
const start = html.indexOf('/* A group badge has to tell two groups');
const end = html.indexOf('function whatsappNumber(', start);
const context: any = {
  safeText: (value: unknown) => String(value == null ? '' : value).replace(/[&<>"']/g, (c: string) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string)),
  STATE: { groups: [], currentRole: 'CENTER_OWNER' },
  whatsappNumber: (value: unknown) => String(value || '').replace(/[^0-9]/g, ''),
};
runInNewContext(html.slice(start, end), context);
const badge: (group: unknown, fallbackId?: unknown) => { label: string; title: string } = context.groupBadgeText;

describe('student directory group badge', () => {
  it('shows the lesson time so two groups of one grade differ', () => {
    expect(badge({ id: 31, grade: 'الصف الثالث الثانوي', time: '16:00' }).label).toBe('الصف الثالث الثانوي · 16:00');
  });

  it('carries the days in the title when the group has them', () => {
    expect(badge({ id: 31, grade: 'G', time: '10:00', days: ['السبت', 'الثلاثاء'] }).title).toBe('السبت ، الثلاثاء');
    expect(badge({ id: 31, grade: 'G', time: '10:00', days: 'السبت' }).title).toBe('السبت');
    expect(badge({ id: 31, grade: 'G', time: '10:00' }).title).toBe('');
  });

  it('falls back to the enrollment id when the group is not loaded', () => {
    expect(badge(undefined, 77).label).toBe('#77');
    expect(badge(null, 77).title).toBe('');
  });

  it('keeps a grade without a time readable', () => {
    expect(badge({ id: 4, grade: 'KG' }).label).toBe('KG');
  });
});
