import { listCustomersQuerySchema, type CustomerDto } from '@vpm/shared';
import { http, HttpResponse } from 'msw';
import { toCustomerDto } from '../db/selectors';
import {
  errorResponse,
  parsePositiveIntParam,
  parseQueryObject,
  requireSession,
  withMockErrorHandling,
} from './request';
import { hasPermission } from './scope';

export const customerHandlers = [
  http.get(
    '*/api/v1/customers',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasPermission(account, 'customer.view')) {
        return errorResponse(403, 'FORBIDDEN', 'Insufficient permissions');
      }

      const url = new URL(request.url);
      const parsed = parseQueryObject(
        Object.fromEntries(url.searchParams.entries()),
        listCustomersQuerySchema,
      );
      if (!parsed.ok) {
        return parsed.response;
      }

      const q = parsed.data;
      let list = [...db.customers];
      if (q.q !== undefined) {
        const needle = q.q.normalize('NFC').toLowerCase();
        list = list.filter(
          (c) =>
            c.name.normalize('NFC').toLowerCase().includes(needle) ||
            (c.alias ?? '').normalize('NFC').toLowerCase().includes(needle),
        );
      }
      if (q.active !== undefined) {
        list = list.filter((c) => c.active === q.active);
      }

      list.sort((a, b) => a.id - b.id);
      const total = list.length;
      const offset = (q.page - 1) * q.page_size;
      const items: CustomerDto[] = list.slice(offset, offset + q.page_size).map(toCustomerDto);

      return HttpResponse.json({ total, items }, { status: 200 });
    }),
  ),

  http.get(
    '*/api/v1/customers/:id/branches',
    withMockErrorHandling(({ request, params }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasPermission(account, 'customer.view')) {
        return errorResponse(403, 'FORBIDDEN', 'Insufficient permissions');
      }

      const customerId = parsePositiveIntParam(params['id']);
      if (customerId === null) {
        return errorResponse(400, 'VALIDATION_FAILED', 'Invalid customer id');
      }
      const exists = db.customers.some((c) => c.id === customerId);
      if (!exists) {
        return errorResponse(404, 'NOT_FOUND', 'Customer not found');
      }

      const items = db.branches
        .filter((b) => b.customer_id === customerId)
        .sort((a, b) => a.id - b.id);

      return HttpResponse.json(items, { status: 200 });
    }),
  ),
];
