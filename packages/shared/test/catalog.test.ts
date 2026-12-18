import { describe, expect, it } from 'vitest';
import {
  CATALOG_GROUPS,
  CATALOG_LEGACY_CODES,
  EQUIPMENT_SENSITIVE_FIELDS,
  isCatalogGroup,
  legacyCodeOf,
  listAuditQuerySchema,
  resolveAuditDateRange,
} from '../src/index.js';

describe('catalog constants and bidirectional legacy mapping', () => {
  it('defines extensibility flags and parentGroup for all GĐ1 catalog groups', () => {
    expect(CATALOG_GROUPS).toEqual({
      EQUIPMENT_STATUS: { extensible: false },
      SERVICE_STATUS: { extensible: false },
      BRANCH_TYPE: { extensible: false },
      GENDER: { extensible: false },
      OS: { extensible: true },
      EQUIPMENT_LINE: { extensible: true },
      EQUIPMENT_TYPE: { extensible: true, parentGroup: 'EQUIPMENT_LINE' },
    });
    expect(isCatalogGroup('OS')).toBe(true);
    expect(isCatalogGroup('EQUIPMENT_LINE')).toBe(true);
    expect(isCatalogGroup('UNKNOWN')).toBe(false);
  });

  it('maps legacy numeric codes bidirectionally per spec section 7', () => {
    expect(CATALOG_LEGACY_CODES.EQUIPMENT_STATUS?.['1']).toBe('IN_USE');
    expect(CATALOG_LEGACY_CODES.EQUIPMENT_STATUS?.['3']).toBe('SUSPENDED_SERVICE');
    expect(CATALOG_LEGACY_CODES.EQUIPMENT_STATUS?.['8']).toBe('TEST');
    expect(CATALOG_LEGACY_CODES.SERVICE_STATUS?.['2']).toBe('OUT_OF_SERVICE');
    expect(CATALOG_LEGACY_CODES.BRANCH_TYPE?.['1']).toBe('ONSITE');
    expect(CATALOG_LEGACY_CODES.GENDER?.['2']).toBe('FEMALE');
    expect(CATALOG_LEGACY_CODES.OS).toBeUndefined();

    expect(legacyCodeOf('EQUIPMENT_STATUS', 'SUSPENDED_SERVICE')).toBe('3');
    expect(legacyCodeOf('EQUIPMENT_STATUS', 'in_use')).toBe('1');
    expect(legacyCodeOf('SERVICE_STATUS', 'OUT_OF_SERVICE')).toBe('2');
    expect(legacyCodeOf('BRANCH_TYPE', 'TEST')).toBe('3');
    expect(legacyCodeOf('GENDER', 'MALE')).toBe('1');
    expect(legacyCodeOf('OS', 'WIN_10')).toBeNull();
    expect(legacyCodeOf('EQUIPMENT_STATUS', 'NON_EXISTENT')).toBeNull();
  });

  it('exports the 4 sensitive equipment price fields', () => {
    expect(EQUIPMENT_SENSITIVE_FIELDS).toEqual([
      'list_price',
      'sales_price',
      'settlement_price',
      'cost_price',
    ]);
  });
});

describe('listAuditQuerySchema', () => {
  it('parses defaults, date-only boundaries in +07:00, and ISO datetimes', () => {
    const def = listAuditQuerySchema.parse({});
    expect(def.page).toBe(1);
    expect(def.page_size).toBe(50);

    const bounded = listAuditQuerySchema.parse({
      entity: 'station',
      entity_id: '42',
      user_id: '7',
      from: '2026-12-12',
      to: '2026-12-12',
    });
    expect(bounded.user_id).toBe(7);
    expect(bounded.from).toBe('2026-12-12');
    expect(bounded.to).toBe('2026-12-12');

    const resolvedBounded = resolveAuditDateRange(bounded);
    expect(resolvedBounded.ok).toBe(true);
    if (resolvedBounded.ok) {
      expect(resolvedBounded.range.from.toISOString()).toBe('2026-12-11T17:00:00.000Z');
      expect(resolvedBounded.range.to.toISOString()).toBe('2026-12-12T17:00:00.000Z');
      expect(resolvedBounded.range.toExclusive).toBe(true);
    }

    const iso = listAuditQuerySchema.parse({
      from: '2026-12-12T08:30:00+07:00',
    });
    expect(iso.from).toBe('2026-12-12T08:30:00+07:00');
    const resolvedIso = resolveAuditDateRange(iso);
    expect(resolvedIso.ok).toBe(true);
    if (resolvedIso.ok) {
      expect(resolvedIso.range.from.toISOString()).toBe('2026-12-12T01:30:00.000Z');
    }
  });

  it('rejects page_size > 200 and invalid dates', () => {
    expect(() => listAuditQuerySchema.parse({ page_size: '201' })).toThrow();
    expect(() => listAuditQuerySchema.parse({ from: '2026-02-30' })).toThrow();
    expect(() => listAuditQuerySchema.parse({ to: 'not-a-date' })).toThrow();
  });
});
