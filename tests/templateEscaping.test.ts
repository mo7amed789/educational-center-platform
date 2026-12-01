import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const html = readFileSync('center-admin-v2.html', 'utf8');

// Values staff type into the app: teacher and pupil names, group grades, times,
// phone numbers, rooms. They reach innerHTML through template strings, so every
// one of them has to pass through safeText first.
const freeTextFields = /\.(name|grade|subject|time|phone|parent|days|room|note|notes|email|address)\b/;
const freeTextVariables = /\b(daysText|peerLabel)\b/;
const alreadyEscaped = /safeText|encodeURIComponent|jsArg|Number\(|toLocaleString\(|String\(/;

function unescapedInterpolations(source: string) {
  const found: string[] = [];
  const interpolation = /\$\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = interpolation.exec(source)) !== null) {
    const expression = match[1];
    if (alreadyEscaped.test(expression)) continue;
    if (freeTextFields.test(expression) || freeTextVariables.test(expression)) found.push(expression.trim());
  }
  return found;
}

describe('template escaping', () => {
  it('never puts staff-entered text into innerHTML unescaped', () => {
    expect(unescapedInterpolations(html)).toEqual([]);
  });

  it('catches an unescaped field if one is introduced', () => {
    expect(unescapedInterpolations('<h3>${teacher.name}</h3>')).toEqual(['teacher.name']);
    expect(unescapedInterpolations('<td>${daysText}</td>')).toEqual(['daysText']);
    expect(unescapedInterpolations('<h3>${safeText(teacher.name)}</h3>')).toEqual([]);
  });

  it('escapes markup instead of rendering it', () => {
    const start = html.indexOf('function safeText');
    const source = html.slice(start, html.indexOf('function localReportDate'));
    const ctx: any = {};
    vm.createContext(ctx);
    vm.runInContext(source + '\nthis.safeText = safeText;', ctx);
    expect(ctx.safeText('<b>أ. محمود</b>')).toBe('&lt;b&gt;أ. محمود&lt;/b&gt;');
    expect(ctx.safeText('O\'Brien "x" & y')).toBe('O&#39;Brien &quot;x&quot; &amp; y');
    expect(ctx.safeText(null)).toBe('');
    expect(ctx.safeText(0)).toBe('0');
  });
});
