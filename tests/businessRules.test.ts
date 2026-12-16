import { describe, expect, it } from 'vitest';
import { centerDate, effectiveSubscriptionStatus, paymentOutcome, scanAttendanceStatus } from '../src/businessRules.js';

describe('business rules', () => {
  it('uses the Cairo calendar day, not UTC', () => {
    // 23:30 UTC on Nov 30 is already 01:30 on Dec 1 in Cairo (UTC+2).
    expect(centerDate(new Date('2026-11-30T23:30:00Z'), 'Africa/Cairo')).toBe('2026-12-01');
    expect(centerDate(new Date('2026-11-30T10:00:00Z'), 'Africa/Cairo')).toBe('2026-11-30');
  });
  it('adds partial payments up instead of replacing them', () => {
    const first = paymentOutcome(300, 0, 100);
    expect(first).toEqual({ totalPaid: 100, remaining: 200, status: 'partial' });
    const second = paymentOutcome(300, first.totalPaid, 200);
    expect(second).toEqual({ totalPaid: 300, remaining: 0, status: 'paid' });
  });
  it('treats unpaid fees past their due date as overdue', () => {
    expect(effectiveSubscriptionStatus('pending', '2026-11-10', '2026-11-20')).toBe('overdue');
    expect(effectiveSubscriptionStatus('partial', '2026-11-10', '2026-11-20')).toBe('overdue');
    expect(effectiveSubscriptionStatus('paid', '2026-11-10', '2026-11-20')).toBe('paid');
    expect(effectiveSubscriptionStatus('pending', '2026-11-25', '2026-11-20')).toBe('pending');
  });
  it('a card scan keeps a recorded status and otherwise marks PRESENT', () => {
    expect(scanAttendanceStatus('LATE')).toBe('LATE');
    expect(scanAttendanceStatus('ABSENT')).toBe('ABSENT');
    expect(scanAttendanceStatus('EXCUSED')).toBe('EXCUSED');
    expect(scanAttendanceStatus('A')).toBe('ABSENT');
    expect(scanAttendanceStatus(undefined)).toBe('PRESENT');
  });
});

import { legacyStatusWord } from '../src/businessRules.js';
describe('legacy status words', () => {
  it('maps old p/a/l/e values and leaves full words alone', () => {
    expect(['p', 'A', ' l ', 'e'].map(legacyStatusWord)).toEqual(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']);
    expect(legacyStatusWord('PRESENT')).toBeNull();
    expect(legacyStatusWord('')).toBeNull();
  });
});
