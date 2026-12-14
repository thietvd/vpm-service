// TẠM: chốt lại khi máy chủ có module báo cáo M9 (GĐ5). Không dùng ở apps/api.

import { pageQuerySchema } from '@vpm/shared';
import { z } from 'zod';
import { isValidIsoDateTimeWithTz, type TicketListItem } from './ticket.js';

const PG_INT_MAX = 2_147_483_647;

export interface TicketReportRow extends TicketListItem {
  commit_tat_hours: number | null;
  qualified: null;
}

const optionalPositiveIntQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z.coerce.number().int().min(1).max(PG_INT_MAX).optional(),
);

const optionalIsoQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z
    .string()
    .trim()
    .refine(isValidIsoDateTimeWithTz, { message: 'Invalid ISO 8601 datetime with timezone' })
    .optional(),
);

export const ticketReportQuerySchema = pageQuerySchema.extend({
  call_in_from: optionalIsoQuery,
  call_in_to: optionalIsoQuery,
  station_id: optionalPositiveIntQuery,
});

export interface TicketReportQuery {
  call_in_from?: string;
  call_in_to?: string;
  station_id?: number;
  page?: number;
  page_size?: number;
}
