import { z } from 'zod';

export const USER_LOCALES = ['vi', 'en'] as const;
export type UserLocale = (typeof USER_LOCALES)[number];

export const SCREEN_CODE_RE = /^[A-Z]+-\d{2}$/;
export const MAX_PREFERENCE_COLUMNS = 100;
export const MAX_FILTERS_JSON_BYTES = 10 * 1024;

const utf8Encoder = new TextEncoder();

const nullableEmailField = z
  .union([
    z
      .string()
      .trim()
      .transform((val) => (val.length === 0 ? null : val))
      .pipe(z.union([z.email().max(254), z.null()])),
    z.null(),
  ])
  .optional()
  .transform((val) => val ?? null);

const nullablePhoneField = z
  .union([
    z
      .string()
      .trim()
      .max(30)
      .transform((val) => (val.length === 0 ? null : val)),
    z.null(),
  ])
  .optional()
  .transform((val) => val ?? null);

export const updateMeSchema = z.strictObject({
  full_name: z.string().trim().min(1).max(200),
  email: nullableEmailField,
  phone: nullablePhoneField,
  locale: z.enum(USER_LOCALES),
});

export type UpdateMeInput = z.infer<typeof updateMeSchema>;

export const screenCodeSchema = z
  .string()
  .regex(SCREEN_CODE_RE, 'screen_code must match ^[A-Z]+-\\d{2}$');

export const preferenceQuerySchema = z.object({
  screen_code: screenCodeSchema,
});

export type PreferenceQuery = z.infer<typeof preferenceQuerySchema>;

export const upsertPreferenceSchema = z.strictObject({
  screen_code: screenCodeSchema,
  columns_json: z.array(z.string().trim().min(1).max(100)).max(MAX_PREFERENCE_COLUMNS),
  filters_json: z
    .record(z.string(), z.unknown())
    .refine((val) => utf8Encoder.encode(JSON.stringify(val)).byteLength <= MAX_FILTERS_JSON_BYTES, {
      message: 'filters_json must not exceed 10 KB',
    }),
});

export type UpsertPreferenceInput = z.infer<typeof upsertPreferenceSchema>;

export interface MeDto {
  id: number;
  username: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  locale: UserLocale;
  must_change_password: boolean;
  roles: string[];
  permissions: string[];
  stations: {
    all: boolean;
    ids: number[];
  };
  team_id: number | null;
  csrf_token: string;
}

export interface UserPreferenceDto {
  screen_code: string;
  columns_json: string[] | null;
  filters_json: Record<string, unknown> | null;
}
