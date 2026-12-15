import { describe, expect, it } from 'vitest';
import { digitsOnly, normalizeText } from '../src/index.js';

describe('text normalization utilities (FR-M2-05)', () => {
  it('trims whitespace and strips leading single quotes then re-trims', () => {
    expect(normalizeText("  'Ngân hàng A ")).toBe('Ngân hàng A');
    expect(normalizeText("''B")).toBe('B');
    expect(normalizeText("  '''  TPBank Test  ")).toBe('TPBank Test');
    expect(normalizeText("O'Brien")).toBe("O'Brien");
  });

  it('returns null for empty, whitespace-only, quote-only, null, or undefined input', () => {
    expect(normalizeText('   ')).toBeNull();
    expect(normalizeText("  ''  ")).toBeNull();
    expect(normalizeText('')).toBeNull();
    expect(normalizeText(null)).toBeNull();
    expect(normalizeText(undefined)).toBeNull();
  });

  it('extracts digits only from phone strings', () => {
    expect(digitsOnly('0900.000 123')).toBe('0900000123');
    expect(digitsOnly('+84 900-000-123')).toBe('84900000123');
    expect(digitsOnly('abc')).toBe('');
  });
});
