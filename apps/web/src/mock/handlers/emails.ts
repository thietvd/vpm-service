import { listEmailsQuerySchema, type EmailDetail, type EmailItem } from '@vpm/api-client';
import { http, HttpResponse } from 'msw';
import type { StoredEmail } from '../db/selectors';
import {
  errorResponse,
  parsePositiveIntParam,
  parseQueryObject,
  requireSession,
  withMockErrorHandling,
} from './request';
import { hasAnyRole, inStationScope } from './scope';

function toEmailItem(email: StoredEmail): EmailItem {
  return {
    id: email.id,
    sender: email.sender,
    subject: email.subject,
    received_at: email.received_at,
    state: email.state,
    ticket_id: email.ticket_id,
    ticket_no: email.ticket_no,
  };
}

function toEmailDetail(email: StoredEmail): EmailDetail {
  return {
    ...toEmailItem(email),
    body: email.body,
  };
}

export const emailHandlers = [
  http.get(
    '*/api/v1/emails',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasAnyRole(account, ['ADMIN', 'COORD'])) {
        return errorResponse(403, 'FORBIDDEN', 'Only coordinators or admins can view emails');
      }

      const url = new URL(request.url);
      const parsed = parseQueryObject(
        Object.fromEntries(url.searchParams.entries()),
        listEmailsQuerySchema,
      );
      if (!parsed.ok) {
        return parsed.response;
      }

      const q = parsed.data;
      let list = db.emails.filter((e) => inStationScope(account, e.station_id));
      if (q.state !== undefined) {
        list = list.filter((e) => e.state === q.state);
      }
      list.sort((a, b) => {
        const diff = Date.parse(b.received_at) - Date.parse(a.received_at);
        return diff !== 0 ? diff : b.id - a.id;
      });

      const total = list.length;
      const offset = (q.page - 1) * q.page_size;
      const items = list.slice(offset, offset + q.page_size).map(toEmailItem);

      return HttpResponse.json({ total, items }, { status: 200 });
    }),
  ),

  http.get(
    '*/api/v1/emails/:id',
    withMockErrorHandling(({ request, params }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasAnyRole(account, ['ADMIN', 'COORD'])) {
        return errorResponse(403, 'FORBIDDEN', 'Only coordinators or admins can view emails');
      }

      const id = parsePositiveIntParam(params['id']);
      if (id === null) {
        return errorResponse(400, 'VALIDATION_FAILED', 'Invalid email id');
      }

      const email = db.emails.find((e) => e.id === id);
      if (!email || !inStationScope(account, email.station_id)) {
        return errorResponse(404, 'NOT_FOUND', 'Email not found');
      }

      return HttpResponse.json(toEmailDetail(email), { status: 200 });
    }),
  ),
];
