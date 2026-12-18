export const CATALOG_GROUPS = {
  EQUIPMENT_STATUS: { extensible: false },
  SERVICE_STATUS: { extensible: false },
  BRANCH_TYPE: { extensible: false },
  GENDER: { extensible: false },
  OS: { extensible: true },
  EQUIPMENT_LINE: { extensible: true },
  EQUIPMENT_TYPE: { extensible: true, parentGroup: 'EQUIPMENT_LINE' },
} as const satisfies Record<
  string,
  { readonly extensible: boolean; readonly parentGroup?: string }
>;

export type CatalogGroup = keyof typeof CATALOG_GROUPS;

export function isCatalogGroup(value: string): value is CatalogGroup {
  return Object.hasOwn(CATALOG_GROUPS, value);
}

export const CATALOG_LEGACY_CODES: Partial<Record<CatalogGroup, Record<string, string>>> = {
  EQUIPMENT_STATUS: {
    '1': 'IN_USE',
    '2': 'TO_BE_INSTALLED',
    '3': 'SUSPENDED_SERVICE',
    '4': 'SCRAPPED',
    '5': 'RETURNED_BACK',
    '6': 'DEMO',
    '7': 'PILOT',
    '8': 'TEST',
  },
  SERVICE_STATUS: {
    '1': 'IN_SERVICE',
    '2': 'OUT_OF_SERVICE',
  },
  BRANCH_TYPE: {
    '1': 'ONSITE',
    '2': 'OFFSITE',
    '3': 'TEST',
  },
  GENDER: {
    '1': 'MALE',
    '2': 'FEMALE',
  },
};

const REVERSE_LEGACY_CODES: Partial<Record<CatalogGroup, Map<string, string>>> = {};
for (const [group, mapping] of Object.entries(CATALOG_LEGACY_CODES) as Array<
  [CatalogGroup, Record<string, string> | undefined]
>) {
  if (!mapping) {
    continue;
  }
  const reverse = new Map<string, string>();
  for (const [legacy, canonical] of Object.entries(mapping)) {
    reverse.set(canonical.toUpperCase(), legacy);
  }
  REVERSE_LEGACY_CODES[group] = reverse;
}

export function legacyCodeOf(group: CatalogGroup, code: string): string | null {
  const reverse = REVERSE_LEGACY_CODES[group];
  if (!reverse) {
    return null;
  }
  return reverse.get(code.trim().toUpperCase()) ?? null;
}

export const EQUIPMENT_SENSITIVE_FIELDS = [
  'list_price',
  'sales_price',
  'settlement_price',
  'cost_price',
] as const;

export type EquipmentSensitiveField = (typeof EQUIPMENT_SENSITIVE_FIELDS)[number];
