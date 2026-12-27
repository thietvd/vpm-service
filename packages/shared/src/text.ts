export function normalizeText(v: string | null | undefined): string | null {
  if (v === null || v === undefined) {
    return null;
  }
  const normalized = v.normalize('NFC').trim().replace(/^'+/, '').trim();
  return normalized.length === 0 ? null : normalized;
}

/** Two column names of an email table are the same column when their keys are equal. */
export function columnKey(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function digitsOnly(s: string): string {
  return s.replace(/\D/g, '');
}
