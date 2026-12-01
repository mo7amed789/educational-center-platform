import type { Prisma } from '@prisma/client';

const ARABIC_LETTER_FORMS = [
  ['ا', 'أ', 'إ', 'آ'],
  ['ي', 'ى'],
  ['ه', 'ة'],
];

/** Staff type names fast and skip the hamza, so "احمد" has to find "أحمد" and "علي" has to find "على". */
export function arabicSearchVariants(term: string, limit = 24): string[] {
  const cleaned = term
    .replace(/[\u0640]/g, '')
    .replace(/[\u064B-\u0652\u0670]/g, '');
  if (!cleaned) return [];
  let variants = [cleaned];
  for (const forms of ARABIC_LETTER_FORMS) {
    const next: string[] = [];
    for (const variant of variants) {
      next.push(variant);
      for (const form of forms) {
        if (!variant.includes(form)) continue;
        for (const other of forms) {
          if (other === form) continue;
          const replaced = variant.split(form).join(other);
          if (!next.includes(replaced)) next.push(replaced);
        }
      }
    }
    variants = next.slice(0, limit);
  }
  return [...new Set([term.trim(), ...variants])];
}

export function studentSearchWhere(search?: string): Prisma.StudentWhereInput {
  const term = search?.trim();
  if (!term) return {};
  const normalized = term.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15));
  const code = normalized.match(/^(?:student\s*:\s*|#\s*)?(\d+)$/i);
  const id = Number(code?.[1]);
  if (code && /^(?:student|#)/i.test(normalized)) return Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? { id } : { id: { in: [] } };
  const matches: Prisma.StudentWhereInput[] = arabicSearchVariants(term).map((variant) => ({ name: { contains: variant } }));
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
