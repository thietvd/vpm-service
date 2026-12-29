import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  createBranchSchema,
  createContactSchema,
  createCustomerSchema,
  createEquipmentSchema,
  createRoleSchema,
  createStationSchema,
  createTeamSchema,
  createUserSchema,
  updateBranchSchema,
  updateContactSchema,
  updateCustomerConfigSchema,
  updateCustomerSchema,
  updateEquipmentContactsSchema,
  updateEquipmentSchema,
  updateRoleSchema,
  updateStationSchema,
  updateTeamSchema,
  updateUserSchema,
} from '../src/index.js';

interface SchemaCase {
  name: string;
  schema: z.ZodType;
  /** Valid body without `base_version`. */
  body: Record<string, unknown>;
}

const branchBody = { name: 'Chi nhánh thử' };
const contactBody = { name: 'Liên hệ thử', gender: 'MALE', mobile_phone: '0900000101' };
const customerBody = { name: 'Ngân hàng thử', register_address: 'Số 1 Đường Mẫu' };
const equipmentBody = {
  serial_no: 'SN-THU-001',
  equipment_type: 'I60XL',
  customer_id: 1,
  station_id: 1,
};
const stationBody = {
  parent_id: null,
  name: 'Trạm thử',
  type: 'OPT',
  province: 'Hà Nội',
  city: 'Hà Nội',
  active: true,
};
const teamUpdateBody = {
  name: 'Nhóm thử',
  lead_user_id: 1,
  active: true,
  member_ids: [],
};
const teamCreateBody = {
  station_id: 1,
  name: 'Nhóm thử',
  lead_user_id: 1,
  active: true,
};

const UPDATE_CASES: SchemaCase[] = [
  {
    name: 'user',
    schema: updateUserSchema,
    body: {
      full_name: 'Người thử',
      locale: 'vi',
      role_codes: ['ENG'],
      station_ids: [1],
      all_stations: false,
      locked: false,
    },
  },
  {
    name: 'role',
    schema: updateRoleSchema,
    body: { name_vi: 'Vai trò', name_en: 'Role', permissions: [] },
  },
  { name: 'customer', schema: updateCustomerSchema, body: customerBody },
  { name: 'branch', schema: updateBranchSchema, body: branchBody },
  { name: 'contact', schema: updateContactSchema, body: contactBody },
  { name: 'equipment', schema: updateEquipmentSchema, body: equipmentBody },
  { name: 'station', schema: updateStationSchema, body: stationBody },
  { name: 'team', schema: updateTeamSchema, body: teamUpdateBody },
  {
    name: 'customer_config',
    schema: updateCustomerConfigSchema,
    body: {
      bank_notify_config: {
        to: [],
        cc: [],
        events: {
          NEW: false,
          ASSIGN: false,
          PAUSE: false,
          ARRIVED: false,
          SOLVING: false,
          SOLVED: false,
          APPROVAL: false,
        },
      },
      d10_review_rules: [],
    },
  },
];

const CREATE_CASES: SchemaCase[] = [
  {
    name: 'user',
    schema: createUserSchema,
    body: {
      username: 'nguoi.thu',
      full_name: 'Người thử',
      role_codes: ['ENG'],
      station_ids: [1],
    },
  },
  {
    name: 'role',
    schema: createRoleSchema,
    body: { code: 'TEST_ROLE', name_vi: 'Vai trò', name_en: 'Role', permissions: [] },
  },
  { name: 'customer', schema: createCustomerSchema, body: customerBody },
  { name: 'branch', schema: createBranchSchema, body: branchBody },
  { name: 'contact', schema: createContactSchema, body: contactBody },
  { name: 'equipment', schema: createEquipmentSchema, body: equipmentBody },
  { name: 'station', schema: createStationSchema, body: stationBody },
  { name: 'team', schema: createTeamSchema, body: teamCreateBody },
];

/** Reports only issue codes and paths, never the submitted values. */
function issuesOf(schema: z.ZodType, body: unknown): string[] {
  const result = schema.safeParse(body);
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}:${i.code}`);
}

describe('base_version in update schemas (#153)', () => {
  it.each(UPDATE_CASES)(
    'V-S1: update schema of $name requires an integer base_version in 1..2147483647',
    ({ name, schema, body }) => {
      expect(issuesOf(schema, { ...body, base_version: 1 })).toEqual([]);
      expect(issuesOf(schema, { ...body, base_version: 2_147_483_647 })).toEqual([]);
      const parsed = schema.parse({ ...body, base_version: 7 }) as { base_version: number };
      expect(parsed.base_version).toBe(7);

      expect(issuesOf(schema, body)).toEqual(['base_version:invalid_type']);
      for (const invalid of [0, -1, 1.5, '1', 2_147_483_648]) {
        const issues = issuesOf(schema, { ...body, base_version: invalid });
        expect(issues, `base_version ${typeof invalid} ${invalid}`).toHaveLength(1);
        expect(issues[0]?.startsWith('base_version:'), `issue path for ${invalid}`).toBe(true);
      }

      const nullIssues = issuesOf(schema, { ...body, base_version: null });
      expect(nullIssues).toEqual(name === 'customer_config' ? [] : ['base_version:invalid_type']);
    },
  );

  it.each(CREATE_CASES)('V-S1: create schema of $name rejects base_version', ({ schema, body }) => {
    expect(issuesOf(schema, body)).toEqual([]);
    expect(issuesOf(schema, { ...body, base_version: 1 })).toEqual([':unrecognized_keys']);
  });

  it.each(
    UPDATE_CASES.filter((c) => ['branch', 'contact', 'equipment', 'station', 'team'].includes(c.name)),
  )(
    'V-S1: update schema of $name still rejects unknown keys',
    ({ schema, body }) => {
      expect(issuesOf(schema, { ...body, base_version: 1, extra: 'x' })).toEqual([
        ':unrecognized_keys',
      ]);
    },
  );

  it('13V-9: update schema of equipment contacts requires base_contact_ids', () => {
    const schema = updateEquipmentContactsSchema;
    const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
    expect(issuesOf(schema, { contact_ids: [], base_contact_ids: ids(1000) })).toEqual([]);
    expect(issuesOf(schema, { contact_ids: [] })).toEqual(['base_contact_ids:invalid_type']);
    expect(issuesOf(schema, { contact_ids: [], base_contact_ids: null })).toEqual([
      'base_contact_ids:invalid_type',
    ]);
    expect(issuesOf(schema, { contact_ids: [], base_contact_ids: ids(1001) })).toEqual([
      'base_contact_ids:too_big',
    ]);
    expect(issuesOf(schema, { contact_ids: [], base_contact_ids: [0] })).toEqual([
      'base_contact_ids.0:too_small',
    ]);
  });

  it('13V-10: an omitted price or BIOS password stays distinct from null', () => {
    const base = { ...equipmentBody, base_version: 1 };
    const keys = ['bios_password', 'list_price', 'sales_price', 'settlement_price', 'cost_price'];
    const omitted = updateEquipmentSchema.parse(base) as Record<string, unknown>;
    const cleared = updateEquipmentSchema.parse({
      ...base,
      ...Object.fromEntries(keys.map((key) => [key, null])),
    }) as Record<string, unknown>;
    expect(keys.filter((key) => omitted[key] !== undefined)).toEqual([]);
    expect(keys.filter((key) => cleared[key] !== null)).toEqual([]);
  });
});
