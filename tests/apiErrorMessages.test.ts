import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync('center-admin-v2.html', 'utf8');
const source = html.slice(html.indexOf('function api(endpoint, options)'), html.indexOf('\nfunction snack('));

const ARABIC = /[\u0600-\u06FF]/;

type Banner = { hidden: boolean; visible: boolean };

function harness(responder: (endpoint: string) => Promise<unknown>) {
  const banner: Banner = { hidden: true, visible: false };
  const bannerElement = {
    get hidden() { return banner.hidden; },
    set hidden(value: boolean) { banner.hidden = value; },
    classList: {
      add: (name: string) => { if (name === 'visible') banner.visible = true; },
      remove: (name: string) => { if (name === 'visible') banner.visible = false; },
    },
  };
  class FakeFormData {}
  const context: Record<string, unknown> = {
    API_BASE: '',
    FormData: FakeFormData,
    document: { getElementById: (id: string) => (id === 'connectionBanner' ? bannerElement : null) },
    fetch: responder,
  };
  runInNewContext(source, context);
  const api = context.api as (endpoint: string, options?: unknown) => Promise<unknown>;
  return { api, banner };
}

function jsonResponse(status: number, body: unknown) {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as { message: string; code: string; status: number; network?: boolean };
  }
  throw new Error('request unexpectedly succeeded');
}

describe('browser API failure messages', () => {
  it('explains a wrong email or password in Arabic instead of showing the server code', async () => {
    const { api } = harness(jsonResponse(401, { error: 'INVALID_CREDENTIALS' }));
    const error = await failure(api('/api/auth/login', { method: 'POST', body: JSON.stringify({}) }));
    expect(error.code).toBe('INVALID_CREDENTIALS');
    expect(error.status).toBe(401);
    expect(error.message).toMatch(ARABIC);
    expect(error.message).not.toContain('INVALID_CREDENTIALS');
  });

  it('keeps the MFA code on the error so the sign-in form can ask for the code', async () => {
    const { api } = harness(jsonResponse(401, { error: 'MFA_REQUIRED' }));
    const error = await failure(api('/api/auth/login', { method: 'POST', body: JSON.stringify({}) }));
    expect(error.code).toBe('MFA_REQUIRED');
    expect(error.message).toMatch(ARABIC);
  });

  it('tells the user to sign in again when the session ended', async () => {
    const { api } = harness(jsonResponse(401, { error: 'UNAUTHENTICATED' }));
    const error = await failure(api('/api/reports/monthly'));
    expect(error.code).toBe('UNAUTHENTICATED');
    expect(error.message).toContain('انتهت الجلسة');
  });

  it('turns a permission refusal into a readable Arabic sentence', async () => {
    const { api } = harness(jsonResponse(403, { error: 'FORBIDDEN' }));
    const error = await failure(api('/api/center/exams'));
    expect(error.message).toContain('صلاحية');
  });

  it('keeps a specific server message when the server sends one', async () => {
    const { api } = harness(jsonResponse(422, { error: 'TEACHER_HAS_ACTIVE_GROUPS', message: 'لا يمكن حذف مدرس مرتبط بمجموعات دراسية نشطة' }));
    const error = await failure(api('/api/teachers/1', { method: 'DELETE' }));
    expect(error.message).toBe('لا يمكن حذف مدرس مرتبط بمجموعات دراسية نشطة');
  });

  it('reports a stopped or unreachable app in Arabic and shows the connection banner', async () => {
    const { api, banner } = harness(async () => { throw new TypeError('Failed to fetch'); });
    const error = await failure(api('/api/reports/monthly'));
    expect(error.code).toBe('NETWORK_ERROR');
    expect(error.status).toBe(0);
    expect(error.network).toBe(true);
    expect(error.message).toMatch(ARABIC);
    expect(error.message).not.toContain('Failed to fetch');
    expect(banner.hidden).toBe(false);
    expect(banner.visible).toBe(true);
  });

  it('hides the banner again once a request reaches the server', async () => {
    let online = false;
    const { api, banner } = harness(async () => {
      if (!online) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });
    await failure(api('/api/reports/monthly'));
    expect(banner.visible).toBe(true);
    online = true;
    await api('/api/reports/monthly');
    expect(banner.hidden).toBe(true);
    expect(banner.visible).toBe(false);
  });

  it('does not report a rejected request as a connection problem', async () => {
    const { api, banner } = harness(jsonResponse(403, { error: 'FORBIDDEN' }));
    await failure(api('/api/center/exams'));
    expect(banner.visible).toBe(false);
  });

  it('ships the banner element and styling the transport relies on', () => {
    expect(html).toContain('id="connectionBanner"');
    expect(html).toContain('.connection-banner');
    expect(html).toMatch(/id="connectionBanner"[^>]*role="alert"/);
    expect(html).toContain("if (err.code === 'MFA_REQUIRED' || err.message === 'MFA_REQUIRED')");
  });
});
