import type { Prisma } from '@prisma/client';

export function studentSearchWhere(search?: string): Prisma.StudentWhereInput {
  const term = search?.trim();
  if (!term) return {};
  const normalized = term.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15));
  const code = normalized.match(/^(?:student\s*:\s*|#\s*)?(\d+)$/i);
  const id = Number(code?.[1]);
  if (code && /^(?:student|#)/i.test(normalized)) return Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? { id } : { id: { in: [] } };
  const matches: Prisma.StudentWhereInput[] = [{ name: { contains: term } }];
  if (code && id > 0 && id <= 2_147_483_647) matches.unshift({ id });
  if (/^\+?[\d\s().-]+$/.test(normalized)) {
    const digits = normalized.replace(/\D/g, '');
    if (digits.length >= 3) {
      const phoneTerms = new Set([term, normalized, digits, digits.replace(/\d/g, (value) => '٠١٢٣٤٥٦٧٨٩'[Number(value)]), digits.replace(/\d/g, (value) => '۰۱۲۳۴۵۶۷۸۹'[Number(value)])]);
      for (const phone of phoneTerms) matches.push({ phone: { contains: phone } }, { parent: { contains: phone } });
    }
  }
  return { OR: matches };
}
