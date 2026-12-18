import { loginSchema } from '@vpm/shared';
import { http, HttpResponse } from 'msw';
import { DEMO_PASSWORD, findAccountByUsername, toMeDto } from '../db/accounts';
import { maskedPhone } from '../db/names';
import { mockDb } from '../db/store';
import {
  checkOrigin,
  errorResponse,
  parseJsonBody,
  requireSession,
  withMockErrorHandling,
} from './request';

const REDACTED_CONTACT_NAME = 'Liên hệ mẫu';

function redactedContactPhone(ticketId: number, currentPhone: string | null): string | null {
  if (currentPhone === null) {
    return null;
  }
  const candidate = maskedPhone(ticketId);
  return candidate === currentPhone ? maskedPhone(ticketId + 1) : candidate;
}

export const authHandlers = [
  http.post(
    '*/api/v1/auth/login',
    withMockErrorHandling(async ({ request }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }

      const parsed = await parseJsonBody(request, loginSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const account = findAccountByUsername(parsed.data.username);
      if (!account || parsed.data.password !== DEMO_PASSWORD) {
        return errorResponse(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }

      const csrfToken = crypto.randomUUID();
      const db = mockDb.load();
      db.session = { user_id: account.user.id, csrf_token: csrfToken };
      mockDb.save(db);

      return HttpResponse.json({ user: toMeDto(account, csrfToken) }, { status: 200 });
    }),
  ),

  http.post(
    '*/api/v1/auth/logout',
    withMockErrorHandling(({ request }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }

      const auth = requireSession(request);
      if (!auth.ok) {
        return auth.response;
      }

      const db = mockDb.load();
      db.session = null;
      for (const ticket of db.tickets) {
        if (ticket.has_manual_contact) {
          ticket.contact_name = REDACTED_CONTACT_NAME;
          ticket.contact_phone = redactedContactPhone(ticket.id, ticket.contact_phone);
          delete ticket.has_manual_contact;
        }
      }
      mockDb.save(db);

      return new HttpResponse(null, { status: 204 });
    }),
  ),

  http.get(
    '*/api/v1/me',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }

      return HttpResponse.json(toMeDto(auth.ctx.account, auth.ctx.session.csrf_token), {
        status: 200,
      });
    }),
  ),
];
