export interface ContactLine {
  raw: string;
  name: string;
  phone: string | null;
  email: string | null;
}

/** D59: strip spaces and dots, a leading +84 becomes 0, then 9-11 digits starting with 0. */
export function normalizePhone(cell: string): string | null {
  const compact = cell.replace(/[\s.]/g, '').replace(/^\+84/, '0');
  return /^0\d{8,10}$/.test(compact) ? compact : null;
}

/**
 * Line format: `Tên - SĐT - email`; the name itself may contain " - ". `cellLines` trims each line,
 * so an empty name column arrives as a leading "- " and an empty email column as a trailing " -".
 * The lookahead leaves the space after a dash for the next one, which keeps an empty middle column.
 */
export function parseContactLine(raw: string): ContactLine {
  const parts = raw.split(/(?:^|\s)-(?=\s|$)/).map((part) => part.trim());
  const last = parts.at(-1) ?? '';
  const hasEmailColumn = parts.length >= 3 || (parts.length === 2 && last.includes('@'));
  const beforeEmail = hasEmailColumn ? parts.slice(0, -1) : parts;
  const hasPhoneColumn = beforeEmail.length >= 2;
  return {
    raw,
    name: (hasPhoneColumn ? beforeEmail.slice(0, -1) : beforeEmail).join(' - '),
    phone: hasPhoneColumn ? normalizePhone(beforeEmail.at(-1) ?? '') : null,
    email: hasEmailColumn && last.includes('@') ? last : null,
  };
}

/** The first line with a valid phone number. */
export function primaryContact(lines: readonly ContactLine[]): ContactLine | null {
  return lines.find((line) => line.phone !== null) ?? null;
}
