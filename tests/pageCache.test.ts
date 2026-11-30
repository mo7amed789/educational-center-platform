import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { prisma } from '../src/prisma.js';

describe('front-end files are revalidated so an update shows after a normal refresh', () => {
  const app = buildApp();
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });
  it.each(['/', '/center-admin-v2.html', '/assets/platform-theme.css', '/assets/teacher-attendance.js'])('%s sends Cache-Control: no-cache', async (url) => {
    const res = await app.inject({ url });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
  });
});
