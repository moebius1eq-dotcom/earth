const integer = new Intl.NumberFormat('zh-CN');

/** 12345 → "12,345". */
export function formatCount(n: number): string {
  return integer.format(n);
}

/** "city · category" style secondary line; empty parts are skipped. */
export function joinParts(...parts: (string | undefined | null)[]): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join(' · ');
}
