import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  createBranchSchema,
  createContactSchema,
  createCustomerSchema,
  createRoleSchema,
  createUserSchema,
  updateBranchSchema,
  updateContactSchema,
  updateCustomerConfigSchema,
  updateCustomerSchema,
  updateRoleSchema,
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

  it.each(UPDATE_CASES.filter((c) => c.name === 'branch' || c.name === 'contact'))(
    'V-S1: update schema of $name still rejects unknown keys',
    ({ schema, body }) => {
      expect(issuesOf(schema, { ...body, base_version: 1, extra: 'x' })).toEqual([
        ':unrecognized_keys',
      ]);
    },
  );
});
