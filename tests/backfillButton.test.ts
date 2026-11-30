import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync(new URL('../center-admin-v2.html', import.meta.url), 'utf8');

describe('backfill payments button in the billing view', () => {
  it('is shown to owner and admins only, previews first and sends the previewed count on confirm', () => {
    expect(html).toContain("['SUPER_ADMIN', 'CENTER_OWNER', 'CENTER_ADMIN'].indexOf(STATE.currentRole) >= 0");
    expect(html).toMatch(/function backfillPreview[\s\S]*?body: JSON\.stringify\(\{ month: month \}\)/);
    expect(html).toMatch(/function backfillConfirm[\s\S]*?confirm: true, expectedCount: BACKFILL\.count/);
    expect(html).toContain('PREVIEW_OUT_OF_DATE');
  });
});
