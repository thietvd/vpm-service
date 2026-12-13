import { z } from 'zod';

export const STATION_TYPES = ['OPT', 'BRANCH'] as const;
export type StationType = (typeof STATION_TYPES)[number];

export const M1_STATION_ERROR_CODES = ['STATION_CYCLE'] as const;
export type M1StationErrorCode = (typeof M1_STATION_ERROR_CODES)[number];

const PG_INT_MAX = 2_147_483_647;

const stationIdSchema = z.number().int().min(1).max(PG_INT_MAX);

const nullableLocationField = z.union([
  z
    .string()
    .trim()
    .max(200)
    .transform((val) => (val.length === 0 ? null : val)),
  z.null(),
]);

export const createStationSchema = z.strictObject({
  parent_id: stationIdSchema.nullable().optional().default(null),
  name: z.string().trim().min(1).max(200),
  type: z.enum(STATION_TYPES),
  province: nullableLocationField.optional().default(null),
  city: nullableLocationField.optional().default(null),
  active: z.boolean().optional().default(true),
});

export type CreateStationInput = z.infer<typeof createStationSchema>;

export const updateStationSchema = z.strictObject({
  parent_id: stationIdSchema.nullable(),
  name: z.string().trim().min(1).max(200),
  type: z.enum(STATION_TYPES),
  province: nullableLocationField.optional().default(null),
  city: nullableLocationField.optional().default(null),
  active: z.boolean(),
});

export type UpdateStationInput = z.infer<typeof updateStationSchema>;

export interface StationDto {
  id: number;
  parent_id: number | null;
  name: string;
  type: StationType;
  province: string | null;
  city: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
}
