import { http } from 'msw';
import { authHandlers } from './auth';
import { mockOnlyHandlers } from './mock-only';
import { errorResponse } from './request';

export const handlers = [
  ...authHandlers,
  ...mockOnlyHandlers,
  http.all('*/api/v1/*', () => errorResponse(404, 'NOT_FOUND', 'Endpoint not found')),
];
