import { loginSchema } from '@vpm/shared';
import { http, HttpResponse } from 'msw';
import { findAccountByUsername, toMeDto } from '../db/accounts';
import { mockDb } from '../db/store';
import {
  checkOrigin,
  errorResponse,
  parseJsonBody,
  requireSession,
  withMockErrorHandling,
} from './request';

const switchRoleSchema = loginSchema.pick({ username: true });

export const mockOnlyHandlers = [
  http.post(
    '*/api/v1/__mock/reset',
    withMockErrorHandling(({ request }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }

      const auth = requireSession(request);
      if (!auth.ok) {
        return auth.response;
      }

      mockDb.reset();
      return HttpResponse.json(
        { user: toMeDto(auth.ctx.account, auth.ctx.session.csrf_token) },
        { status: 200 },
      );
    }),
  ),

  http.post(
    '*/api/v1/__mock/switch-role',
    withMockErrorHandling(async ({ request }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }

      const auth = requireSession(request);
      if (!auth.ok) {
        return auth.response;
      }

      const parsed = await parseJsonBody(request, switchRoleSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const targetAccount = findAccountByUsername(parsed.data.username);
      if (!targetAccount) {
        return errorResponse(400, 'VALIDATION_FAILED', 'Unknown demo account', {
          issues: [{ path: ['username'], code: 'custom' }],
        });
      }

      // Re-verify session and CSRF token immediately before committing new session
      const recheckAuth = requireSession(request);
      if (!recheckAuth.ok) {
        return recheckAuth.response;
      }

      const nextCsrf = crypto.randomUUID();
      const db = mockDb.load();
      db.session = { user_id: targetAccount.user.id, csrf_token: nextCsrf };
      mockDb.save(db);

      return HttpResponse.json({ user: toMeDto(targetAccount, nextCsrf) }, { status: 200 });
    }),
  ),
];
