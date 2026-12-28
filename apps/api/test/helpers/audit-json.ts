/** Reads an audited value. The error of `JSON.parse` would print a part of that value. */
export function parseAuditJson(value: string | null | undefined): unknown {
  try {
    return JSON.parse(value ?? '') as unknown;
  } catch {
    throw new Error('an audited value is not JSON (details withheld)');
  }
}
