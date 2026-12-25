import { z } from 'zod';
import { pageQuerySchema } from '../api.js';
import { normalizeText } from '../text.js';
import { baseVersionSchema } from './base-version.js';

export const CUSTOMER_LEVELS = ['VIP', 'MEDIUM', 'NORMAL'] as const;
export type CustomerLevel = (typeof CUSTOMER_LEVELS)[number];

export const BANK_NOTIFY_EVENTS = [
  'NEW',
  'ASSIGN',
  'PAUSE',
  'ARRIVED',
  'SOLVING',
  'SOLVED',
  'APPROVAL',
] as const;
export type BankNotifyEvent = (typeof BANK_NOTIFY_EVENTS)[number];

export const BRANCH_TYPES = ['ONSITE', 'OFFSITE', 'TEST'] as const;
export type BranchType = (typeof BRANCH_TYPES)[number];

export const CONTACT_GENDERS = ['MALE', 'FEMALE'] as const;
export type ContactGender = (typeof CONTACT_GENDERS)[number];

const requiredNormalizedText = (maxLen: number) =>
  z
    .string()
    .transform((val) => normalizeText(val) ?? '')
    .pipe(z.string().min(1).max(maxLen));

const optionalNullableNormalizedText = (maxLen: number) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => normalizeText(val))
    .pipe(z.union([z.string().max(maxLen), z.null()]));

const optionalNullableEmail = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => normalizeText(val))
  .pipe(z.union([z.email().max(254), z.null()]));

const configEmailAddress = z
  .string()
  .transform((val) => normalizeText(val) ?? '')
  .pipe(z.email().max(254));

const optionalSearchQuery = z
  .string()
  .trim()
  .max(200)
  .transform((val) => (val.length === 0 ? undefined : val))
  .optional();

// --- Customers ---

export const listCustomersQuerySchema = pageQuerySchema.extend({
  q: optionalSearchQuery,
  active: z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
});

export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;

export const createCustomerSchema = z.strictObject({
  name: requiredNormalizedText(200),
  alias: optionalNullableNormalizedText(200),
  register_address: requiredNormalizedText(500),
  email: optionalNullableEmail,
  level: z.enum(CUSTOMER_LEVELS).nullable().optional().default(null),
  active: z.boolean().optional().default(true),
});

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;

export const updateCustomerSchema = z.strictObject({
  name: requiredNormalizedText(200),
  alias: optionalNullableNormalizedText(200),
  register_address: requiredNormalizedText(500),
  email: optionalNullableEmail,
  level: z.enum(CUSTOMER_LEVELS).nullable().optional().default(null),
  active: z.boolean().optional(),
  base_version: baseVersionSchema,
});

export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;

export interface CustomerDto {
  id: number;
  name: string;
  alias: string | null;
  register_address: string;
  email: string | null;
  level: CustomerLevel | null;
  active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

// --- Branches ---

const branchTypeField = z
  .string()
  .transform((val) => (normalizeText(val) ?? '').toUpperCase())
  .pipe(z.enum(BRANCH_TYPES));

const latitudeField = z.number().finite().min(-90).max(90).nullable().optional().default(null);
const longitudeField = z.number().finite().min(-180).max(180).nullable().optional().default(null);

export const createBranchSchema = z.strictObject({
  name: requiredNormalizedText(200),
  address: optionalNullableNormalizedText(500),
  type: branchTypeField.nullable().optional().default(null),
  cit_company: optionalNullableNormalizedText(200),
  latitude: latitudeField,
  longitude: longitudeField,
});

export type CreateBranchInput = z.infer<typeof createBranchSchema>;

export const updateBranchSchema = createBranchSchema.extend({
  base_version: baseVersionSchema,
});
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>;

export interface BranchDto {
  id: number;
  customer_id: number;
  name: string;
  address: string | null;
  type: BranchType | null;
  cit_company: string | null;
  latitude: number | null;
  longitude: number | null;
  version: number;
  created_at: string;
  updated_at: string;
}

// --- Contacts ---

const contactGenderField = z
  .string()
  .transform((val) => (normalizeText(val) ?? '').toUpperCase())
  .pipe(z.enum(CONTACT_GENDERS));

export const listContactsQuerySchema = pageQuerySchema.extend({
  q: optionalSearchQuery,
});

export type ListContactsQuery = z.infer<typeof listContactsQuerySchema>;

export const createContactSchema = z.strictObject({
  name: requiredNormalizedText(200),
  gender: contactGenderField,
  title: optionalNullableNormalizedText(200),
  duty: optionalNullableNormalizedText(200),
  office_phone: optionalNullableNormalizedText(30),
  mobile_phone: requiredNormalizedText(30),
  home_phone: optionalNullableNormalizedText(30),
  email: optionalNullableEmail,
});

export type CreateContactInput = z.infer<typeof createContactSchema>;

export const updateContactSchema = createContactSchema.extend({
  base_version: baseVersionSchema,
});
export type UpdateContactInput = z.infer<typeof updateContactSchema>;

export interface ContactDto {
  id: number;
  customer_id: number;
  name: string;
  gender: ContactGender;
  title: string | null;
  duty: string | null;
  office_phone: string | null;
  mobile_phone: string;
  home_phone: string | null;
  email: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

// --- Customer Config (no signature_stage per 15/12/2026 decision) ---

export const bankNotifyEventsSchema = z.strictObject({
  NEW: z.boolean(),
  ASSIGN: z.boolean(),
  PAUSE: z.boolean(),
  ARRIVED: z.boolean(),
  SOLVING: z.boolean(),
  SOLVED: z.boolean(),
  APPROVAL: z.boolean(),
});

export type BankNotifyEvents = z.infer<typeof bankNotifyEventsSchema>;

export const bankNotifyConfigSchema = z.strictObject({
  to: z.array(configEmailAddress).max(20),
  cc: z.array(configEmailAddress).max(20),
  events: bankNotifyEventsSchema,
});

export type BankNotifyConfig = z.infer<typeof bankNotifyConfigSchema>;

export const d10ReviewRuleSchema = z.strictObject({
  match: z.enum(['prefix', 'contains']),
  pattern: z
    .string()
    .transform((val) => normalizeText(val) ?? '')
    .pipe(z.string().min(1).max(200)),
});

export type D10ReviewRule = z.infer<typeof d10ReviewRuleSchema>;

export const updateCustomerConfigSchema = z.strictObject({
  bank_notify_config: bankNotifyConfigSchema,
  d10_review_rules: z.array(d10ReviewRuleSchema).max(50),
  // null: the client saw the default config, which has no stored row yet.
  base_version: baseVersionSchema.nullable(),
});

export type UpdateCustomerConfigInput = z.infer<typeof updateCustomerConfigSchema>;

export interface CustomerConfigDto {
  bank_notify_config: BankNotifyConfig;
  d10_review_rules: D10ReviewRule[];
  is_default: boolean;
  /** null while `is_default` is true (no stored row yet). */
  version: number | null;
}
