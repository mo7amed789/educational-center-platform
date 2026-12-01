import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const html = readFileSync('center-admin-v2.html', 'utf8');

type Element = { value: string; textContent: string; innerHTML: string; disabled: boolean; max: string; open: boolean; showModal: () => void; close: () => void };

function fixture(capabilities: Record<string, unknown>) {
  const elements: Record<string, Element> = {};
  const make = (): Element => ({ value: '', textContent: '', innerHTML: '', disabled: false, max: '', open: false, showModal() { this.open = true; }, close() { this.open = false; } });
  const requests: Array<{ url: string; options: any; resolve: (value: unknown) => void; reject: (error: unknown) => void }> = [];
  const snacks: Array<[string, string]> = [];
  const ctx: any = {
    STATE: { sessionEpoch: 1 },
    document: { getElementById: (id: string) => (elements[id] = elements[id] || make()) },
    safeText: (value: any) => String(value == null ? '' : value).replace(/[&<>"']/g, (character: string) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[character]),
    api: (url: string, options: any) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })),
    snack: (message: string, kind: string) => snacks.push([message, kind]),
    loadPaymentHistory: () => Promise.resolve(),
    loadBilling: () => Promise.resolve(),
  };
  vm.createContext(ctx);
  const slice = html.slice(html.indexOf('var PAYMENT_HISTORY'), html.indexOf('var PAYMENT_BUSY'));
  vm.runInContext(slice, ctx);
  ctx.PAYMENT_HISTORY.capabilities = capabilities;
  return { ctx, elements, requests, snacks };
}

const payment = { id: 'pay_1', amount: 500, netPaid: 500, month: '2026-11', reference: 'REC-1 [CASH]', student: { name: 'محمد' }, group: { grade: 'الصف الثالث' }, adjustments: [] };

describe('refund and correction on the payments screen', () => {
  it('offers no refund button when the database has not been updated for it', () => {
    const f = fixture({ adjustPayments: false, adjustmentsReady: false });
    const htmlOut = f.ctx.adjustmentRowHtml(payment);
    expect(htmlOut).toContain('إجمالي مسجل');
    expect(htmlOut).not.toContain('استرداد مبلغ');
    expect(htmlOut).not.toContain('تصحيح دفعة');
  });

  it('offers both actions to the owner while money is still held', () => {
    const f = fixture({ adjustPayments: true, adjustmentsReady: true });
    const htmlOut = f.ctx.adjustmentRowHtml(payment);
    expect(htmlOut).toContain('استرداد مبلغ');
    expect(htmlOut).toContain('تصحيح دفعة');
    expect(htmlOut).toContain("openAdjustmentForm('pay_1', 'REFUND', 500)");
  });

  it('stops offering them once the payment holds nothing', () => {
    const f = fixture({ adjustPayments: true, adjustmentsReady: true });
    const htmlOut = f.ctx.adjustmentRowHtml({ ...payment, netPaid: 0, adjustments: [{ kind: 'REFUND', amount: 500, reason: 'انسحاب', postedBy: 'owner', createdAt: '2026-11-20T10:00:00.000Z' }] });
    expect(htmlOut).not.toContain('استرداد مبلغ');
    expect(htmlOut).toContain('الباقي مع السنتر بعد التسويات');
  });

  it('shows each adjustment under the original payment with its reason and who posted it', () => {
    const f = fixture({ adjustPayments: true, adjustmentsReady: true });
    const htmlOut = f.ctx.adjustmentRowHtml({
      ...payment,
      netPaid: 300,
      adjustments: [
        { kind: 'REFUND', amount: 200, reason: 'انسحب الطالب بعد أول أسبوع', postedBy: 'owner', createdAt: '2026-11-20T10:00:00.000Z' },
        { kind: 'CORRECTION', amount: 0, reason: 'تصحيح مرجع', postedBy: null, createdAt: '2026-11-21T10:00:00.000Z' },
      ],
    });
    expect(htmlOut).toContain('إجمالي مسجل: <strong>500 ج.م</strong>');
    expect(htmlOut).toContain('الباقي مع السنتر بعد التسويات: <strong>300 ج.م</strong>');
    expect(htmlOut).toContain('السبب: انسحب الطالب بعد أول أسبوع');
    expect(htmlOut).toContain('سجّلها owner');
    expect(htmlOut).toContain('تصحيح دفعة');
    expect(htmlOut).toContain('REC-1 [CASH]');
  });

  it('escapes a reason so a stored note cannot inject markup', () => {
    const f = fixture({ adjustPayments: true, adjustmentsReady: true });
    const htmlOut = f.ctx.adjustmentRowHtml({ ...payment, netPaid: 400, adjustments: [{ kind: 'REFUND', amount: 100, reason: '<img src=x onerror=alert(1)>', postedBy: null, createdAt: '2026-11-20T10:00:00.000Z' }] });
    expect(htmlOut).not.toContain('<img src=x');
    expect(htmlOut).toContain('&lt;img src=x');
  });

  it('refuses to post without a reason', () => {
    const f = fixture({ adjustPayments: true, adjustmentsReady: true });
    f.ctx.openAdjustmentForm('pay_1', 'REFUND', 500);
    f.elements.paAmount.value = '200';
    f.elements.paReason.value = '   ';
    expect(f.ctx.submitAdjustmentForm({ preventDefault() {} })).toBe(false);
    expect(f.requests).toHaveLength(0);
    expect(f.snacks[0][1]).toBe('error');
  });

  it('posts the amount and reason, then reloads the payment list', async () => {
    const f = fixture({ adjustPayments: true, adjustmentsReady: true });
    f.ctx.openAdjustmentForm('pay_1', 'CORRECTION', 500);
    expect(f.elements.paKind.value).toBe('CORRECTION');
    expect(f.elements.paymentAdjustmentModal.open).toBe(true);
    f.elements.paAmount.value = '150';
    f.elements.paReason.value = 'الدفعة سجلت مرتين';
    f.ctx.submitAdjustmentForm({ preventDefault() {} });
    expect(f.requests[0].url).toBe('/api/center/payments/pay_1/adjustments');
    expect(f.requests[0].options.method).toBe('POST');
    expect(JSON.parse(f.requests[0].options.body)).toEqual({ kind: 'CORRECTION', amount: 150, reason: 'الدفعة سجلت مرتين' });
    f.requests[0].resolve({ netPaid: 350 });
    await Promise.resolve();
    await Promise.resolve();
    expect(f.elements.paymentAdjustmentModal.open).toBe(false);
    expect(f.snacks[0][1]).toBe('success');
  });

  it('strips anything in an identifier that could break out of the button markup', () => {
    const f = fixture({ adjustPayments: true, adjustmentsReady: true });
    const htmlOut = f.ctx.adjustmentRowHtml({ ...payment, id: 'x"><script>alert(1)</script>' });
    expect(htmlOut).not.toContain('<script>');
    expect(htmlOut).toContain("openAdjustmentForm('xscriptalert1script', 'REFUND', 500)");
  });
});
