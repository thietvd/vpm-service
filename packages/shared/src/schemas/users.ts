import { z } from 'zod';
import { pageQuerySchema } from '../api.js';
import { USER_LOCALES, type UserLocale } from './me.js';

export const M1_USER_ERROR_CODES = [
  'SIGNER_CUSTOMER_REQUIRED',
  'SIGNER_NO_STATIONS',
  'SIGNER_ROLE_EXCLUSIVE',
  'CUSTOMER_ONLY_FOR_SIGNER',
  'LAST_ADMIN',
] as const;

export type M1UserErrorCode = (typeof M1_USER_ERROR_CODES)[number];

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

export const createUserSchema = z.strictObject({
  username: z.string().trim().min(1).max(128),
  full_name: z.string().trim().min(1).max(200),
  email: nullableEmailField.optional().default(null),
  phone: nullablePhoneField.optional().default(null),
  locale: z.enum(USER_LOCALES).optional().default('vi'),
  role_codes: z.array(z.string().trim().min(1).max(32)).max(50),
  station_ids: z.array(pgIntIdSchema).max(500).optional().default([]),
  all_stations: z.boolean().optional().default(false),
  customer_id: pgIntIdSchema.nullable().optional().default(null),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z.strictObject({
  full_name: z.string().trim().min(1).max(200),
  email: nullableEmailField.optional().default(null),
  phone: nullablePhoneField.optional().default(null),
  locale: z.enum(USER_LOCALES),
  role_codes: z.array(z.string().trim().min(1).max(32)).max(50),
  station_ids: z.array(pgIntIdSchema).max(500),
  all_stations: z.boolean(),
  customer_id: pgIntIdSchema.nullable().optional().default(null),
  locked: z.boolean(),
});

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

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
