// TẠM: chốt lại khi máy chủ có module khách hàng M2 (GĐ1 đợt 1.2 Task 5). Không dùng ở apps/api.

import { pageQuerySchema, type SignatureStage } from '@vpm/shared';
import { z } from 'zod';

export interface CustomerItem {
  id: number;
  name: string;
  alias: string;
  active: boolean;
  signature_stage?: SignatureStage;
}

export interface BranchItem {
  id: number;
  customer_id: number;
  name: string;
  address: string;
}

const optionalBoolQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
);

export const listCustomersQuerySchema = pageQuerySchema.extend({
  q: z
    .string()
    .trim()
    .max(200)
    .transform((val) => (val.length === 0 ? undefined : val))
    .optional(),
  active: optionalBoolQuery,
});

export interface ListCustomersQuery {
  q?: string;
  active?: boolean;
  page?: number;
  page_size?: number;
}
