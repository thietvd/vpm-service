export function normalizeText(v: string | null | undefined): string | null {
  if (v === null || v === undefined) {
    return null;
  }
  const normalized = v.normalize('NFC').trim().replace(/^'+/, '').trim();
  return normalized.length === 0 ? null : normalized;
}

export function digitsOnly(s: string): string {
  return s.replace(/\D/g, '');
}
