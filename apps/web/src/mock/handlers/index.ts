import { http } from 'msw';
import { approvalHandlers } from './approvals';
import { authHandlers } from './auth';
import { customerHandlers } from './customers';
import { dashboardHandlers } from './dashboard';
import { emailHandlers } from './emails';
import { equipmentHandlers } from './equipment';
import { mockOnlyHandlers } from './mock-only';
import { orgHandlers } from './org';
import { reportHandlers } from './reports';
import { errorResponse } from './request';
import { slaHandlers } from './sla';
import { ticketHandlers } from './tickets';

export const handlers = [
  ...authHandlers,
  ...mockOnlyHandlers,
  ...orgHandlers,
  ...customerHandlers,
  ...equipmentHandlers,
  ...slaHandlers,
  ...ticketHandlers,
  ...approvalHandlers,
  ...emailHandlers,
  ...dashboardHandlers,
  ...reportHandlers,
  http.all('*/api/v1/*', () => errorResponse(404, 'NOT_FOUND', 'Endpoint not found')),
];
