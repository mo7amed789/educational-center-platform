import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const css=readFileSync('assets/platform-theme.css','utf8');
describe('receipt-only printing',()=>{it('isolates the open receipt and removes action buttons and dashboard',()=>{const print=css.slice(css.indexOf('@media print'));expect(print).toContain('body:has(#receiptModal[open]) > :not(#receiptModal) { display:none!important; }');expect(print).toContain('#receiptModal button { display:none!important; }');expect(print).toContain('break-inside:avoid');});});
