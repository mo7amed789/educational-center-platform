import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync(new URL('../center-admin-v2.html', import.meta.url), 'utf8');
const theme = readFileSync(new URL('../assets/platform-theme.css', import.meta.url), 'utf8');

describe('Apple-style typography', () => {
  it('puts the Apple system font first in every font-family token, with Inter and an Arabic fallback behind it', () => {
    const tokens = [...html.matchAll(/--font-sans:([^;]*);/g), ...theme.matchAll(/--font-sans:([^;]*);/g)].map((m) => m[1].trim());
    expect(tokens.length).toBeGreaterThanOrEqual(3);
    for (const token of tokens) expect(token.startsWith("-apple-system, BlinkMacSystemFont, 'SF Pro Text'")).toBe(true);
    for (const token of tokens) { expect(token).toContain("'Inter'"); expect(token).toContain("'IBM Plex Sans Arabic'"); }
  });
});
