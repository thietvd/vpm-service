// TẠM: chốt lại khi máy chủ có module hộp thư M5 (GĐ3). Không dùng ở apps/api.

import { EMAIL_STATES, pageQuerySchema, type EmailState } from '@vpm/shared';
import { z } from 'zod';

export interface EmailItem {
  id: number;
  sender: string;
  subject: string;
  received_at: string;
  state: EmailState;
  ticket_id: number | null;
  ticket_no: string | null;
}

export interface EmailDetail extends EmailItem {
  body: string;
}

export const listEmailsQuerySchema = pageQuerySchema.extend({
  state: z.preprocess(
    (val) => (val === '' || val === undefined ? undefined : val),
    z.enum(EMAIL_STATES).optional(),
  ),
});

export interface ListEmailsQuery {
  state?: EmailState;
  page?: number;
  page_size?: number;
}
