import { z } from 'zod';
import type { CatalogGroup } from '../catalog.js';

const PG_INT_MAX = 2_147_483_647;

export const CATALOG_CODE_RE = /^[A-Za-z0-9_.-]{1,40}$/;

const optionalBoolQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional()
    .default(false),
);

export const listCatalogQuerySchema = z.object({
  include_inactive: optionalBoolQuery,
});

export type ListCatalogQuery = z.infer<typeof listCatalogQuerySchema>;

const nullableParentCodeSchema = z.union([
  z
    .string()
    .trim()
    .transform((val) => (val.length === 0 ? null : val))
    .pipe(
      z.union([
        z.string().regex(CATALOG_CODE_RE, 'parent_code must match ^[A-Za-z0-9_.-]{1,40}$'),
        z.null(),
      ]),
    ),
  z.null(),
]);

export const catalogItemInputSchema = z.strictObject({
  code: z.string().trim().regex(CATALOG_CODE_RE, 'code must match ^[A-Za-z0-9_.-]{1,40}$'),
  parent_code: nullableParentCodeSchema.optional().default(null),
  label_vi: z.string().trim().min(1).max(200),
  label_en: z.string().trim().min(1).max(200),
  sort: z.number().int().min(0).max(PG_INT_MAX),
  active: z.boolean(),
});

export type CatalogItemInput = z.infer<typeof catalogItemInputSchema>;

export const upsertCatalogSchema = z.strictObject({
  items: z.array(catalogItemInputSchema).max(500),
});

export type UpsertCatalogInput = z.infer<typeof upsertCatalogSchema>;

export interface CatalogItemDto {
  id: number;
  group: CatalogGroup;
  code: string;
  parent_code: string | null;
  label_vi: string;
  label_en: string;
  sort: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}
