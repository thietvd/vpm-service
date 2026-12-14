// TẠM: chốt lại khi máy chủ có module thiết bị M3 (GĐ1 đợt 1.2 Task 6). Không dùng ở apps/api.

import { pageQuerySchema } from '@vpm/shared';
import { z } from 'zod';

const PG_INT_MAX = 2_147_483_647;

export interface EquipmentItem {
  id: number;
  serial_no: string;
  terminal_no: string | null;
  equipment_type: string;
  model: string;
  customer_id: number;
  customer_name: string;
  station_id: number;
  station_name: string;
  branch_id: number;
  branch_name: string;
  branch_address: string;
  warranty_end: string | null;
  sla_level_id: number;
}

const optionalPositiveIntQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z.coerce.number().int().min(1).max(PG_INT_MAX).optional(),
);

const optionalSearchQuery = z
  .string()
  .trim()
  .max(200)
  .transform((val) => (val.length === 0 ? undefined : val))
  .optional();

export const listEquipmentQuerySchema = pageQuerySchema.extend({
  serial_no: optionalSearchQuery,
  terminal_no: optionalSearchQuery,
  customer_id: optionalPositiveIntQuery,
  station_id: optionalPositiveIntQuery,
});

export interface ListEquipmentQuery {
  serial_no?: string;
  terminal_no?: string;
  customer_id?: number;
  station_id?: number;
  page?: number;
  page_size?: number;
}
