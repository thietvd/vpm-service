import { z } from 'zod';
import { pageQuerySchema } from '../api.js';
import { baseVersionSchema } from './base-version.js';
import { USER_LOCALES, type UserLocale } from './me.js';

const PG_INT_MAX = 2_147_483_647;

const pgIntIdSchema = z.number().int().min(1).max(PG_INT_MAX);

const nullableEmailField = z.union([
  z
    .string()
    .trim()
    .transform((val) => (val.length === 0 ? null : val))
    .pipe(z.union([z.email().max(254), z.null()])),
  z.null(),
]);

const nullablePhoneField = z.union([
  z
    .string()
    .trim()
    .max(30)
    .transform((val) => (val.length === 0 ? null : val)),
  z.null(),
]);

export const listUsersQuerySchema = pageQuerySchema.extend({
  q: z
    .string()
    .trim()
    .max(200)
    .transform((val) => (val.length === 0 ? undefined : val))
    .optional(),
  role: z.string().trim().min(1).max(32).optional(),
  station_id: z.coerce.number().int().min(1).max(PG_INT_MAX).optional(),
  locked: z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
});

export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

function enforceInternalUserHasStation(
  val: { role_codes: string[]; station_ids: number[]; all_stations: boolean },
  ctx: z.RefinementCtx,
): void {
  const hasSigner = val.role_codes.includes('CUSTOMER_SIGNER');
  if (!hasSigner && !val.all_stations && val.station_ids.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['station_ids'],
      message: 'Internal user must have all_stations=true or at least one station_id',
    });
  }
}

export const createUserSchema = z
  .strictObject({
    username: z.string().trim().min(1).max(128),
    full_name: z.string().trim().min(1).max(200),
    email: nullableEmailField.optional().default(null),
    phone: nullablePhoneField.optional().default(null),
    locale: z.enum(USER_LOCALES).optional().default('vi'),
    role_codes: z.array(z.string().trim().min(1).max(32)).max(50),
    station_ids: z.array(pgIntIdSchema).max(500).optional().default([]),
    all_stations: z.boolean().optional().default(false),
    team_id: pgIntIdSchema.nullable().optional(),
    customer_id: pgIntIdSchema.nullable().optional().default(null),
    branch_ids: z.array(pgIntIdSchema).max(500).optional(),
  })
  .superRefine(enforceInternalUserHasStation);

export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .strictObject({
    full_name: z.string().trim().min(1).max(200),
    email: nullableEmailField.optional().default(null),
    phone: nullablePhoneField.optional().default(null),
    locale: z.enum(USER_LOCALES),
    role_codes: z.array(z.string().trim().min(1).max(32)).max(50),
    station_ids: z.array(pgIntIdSchema).max(500),
    all_stations: z.boolean(),
    team_id: pgIntIdSchema.nullable().optional(),
    customer_id: pgIntIdSchema.nullable().optional().default(null),
    branch_ids: z.array(pgIntIdSchema).max(500).optional(),
    locked: z.boolean(),
    base_version: baseVersionSchema,
  })
  .superRefine(enforceInternalUserHasStation);

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const resetPasswordBodySchema = z.preprocess(
  (val) => (val === undefined ? {} : val),
  z.strictObject({}),
);

export type ResetPasswordBody = z.infer<typeof resetPasswordBodySchema>;

export interface UserDto {
  id: number;
  username: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  locale: UserLocale;
  must_change_password: boolean;
  locked: boolean;
  all_stations: boolean;
  team_id: number | null;
  customer_id: number | null;
  last_login_at: string | null;
  roles: string[];
  station_ids: number[];
  branch_ids?: number[];
  version: number;
  created_at: string;
  updated_at: string;
}

export interface CreateUserResponse {
  user: UserDto;
  temp_password: string;
}

export interface ResetPasswordResponse {
  temp_password: string;
}
