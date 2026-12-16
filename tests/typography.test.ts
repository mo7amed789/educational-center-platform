import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';

const html = readFileSync(new URL('../center-admin-v2.html', import.meta.url), 'utf8');
const theme = readFileSync(new URL('../assets/platform-theme.css', import.meta.url), 'utf8');
const fontsCss = readFileSync(new URL('../assets/fonts.css', import.meta.url), 'utf8');

describe('Arabic typography', () => {
  it('puts the self-hosted IBM Plex Sans Arabic first in every font-family token', () => {
    const tokens = [...html.matchAll(/--font-(?:sans|num):([^;]*);/g), ...theme.matchAll(/--font-(?:sans|num):([^;]*);/g)].map((m) => m[1].trim());
    expect(tokens.length).toBeGreaterThanOrEqual(3);
    for (const token of tokens) expect(token.startsWith("'IBM Plex Sans Arabic'")).toBe(true);
  });

  it('loads no external font service, so Arabic renders the same offline', () => {
    expect(html).not.toContain('fonts.googleapis.com');
    expect(html).not.toContain('fonts.gstatic.com');
    expect(html).toContain('<link rel="stylesheet" href="/assets/fonts.css">');
    expect(fontsCss).not.toMatch(/https?:\/\//);
  });

  it('embeds Arabic and Latin subsets for every weight the UI uses, with the OFL license', () => {
    const faces = [...fontsCss.matchAll(/@font-face \{[^}]*font-weight: (\d+);[^}]*src: url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\) format\('woff2'\);[^}]*unicode-range: ([^;]+);/g)];
    expect(faces).toHaveLength(8);
    for (const weight of ['400', '500', '600', '700']) {
      const subsets = faces.filter((face) => face[1] === weight);
      expect(subsets).toHaveLength(2);
      // One Arabic subset and one Latin subset per weight, each a real font.
      expect(subsets.some((face) => face[3].includes('U+0600-06FF'))).toBe(true);
      expect(subsets.some((face) => face[3].includes('U+0000-00FF'))).toBe(true);
      for (const face of subsets) expect(Buffer.from(face[2], 'base64').length).toBeGreaterThan(10000);
    }
    expect(fontsCss).not.toContain('/assets/fonts/');
    expect(readFileSync(new URL('../assets/fonts/OFL.txt', import.meta.url), 'utf8')).toContain('SIL Open Font License');
  });

  it('serves the embedded-font stylesheet without login and no font file routes', async () => {
    const app = buildApp();
    try {
      const css = await app.inject({ method: 'GET', url: '/assets/fonts.css' });
      expect(css.statusCode).toBe(200);
      expect(css.headers['content-type']).toContain('text/css');
      expect(css.body).toBe(fontsCss);
      const unknown = await app.inject({ method: 'GET', url: '/assets/fonts/anything.woff2' });
      expect(unknown.statusCode).toBe(404);
    } finally { await app.close(); }
  });

  it('never letter-spaces Arabic headings or labels, so joined letters stay connected', () => {
    expect(theme).toMatch(/\[data-theme\] h1, \[data-theme\] h2, \[data-theme\] h3, \[data-theme\] h4,[\s\S]*?letter-spacing: normal;/);
    expect(theme).toContain('[data-theme] body { line-height: 1.7; }');
  });
});
