import type { SlaLevelDto } from '@vpm/shared';
import { http, HttpResponse } from 'msw';
import { errorResponse, requireSession, withMockErrorHandling } from './request';
import { hasPermission } from './scope';

export const slaHandlers = [
  http.get(
    '*/api/v1/sla/levels',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      if (!hasPermission(auth.ctx.account, 'sla.manage')) {
        return errorResponse(403, 'FORBIDDEN', 'Insufficient permissions');
      }

      const items: SlaLevelDto[] = [...auth.ctx.db.slaLevels].sort((a, b) => a.id - b.id);
      return HttpResponse.json(items, { status: 200 });
    }),
  ),
];
