import type { TicketStatus } from '@vpm/shared';
import { missingSignatures, type RuleTicket, type TransitionBlockReason } from '@vpm/ticket-rules';
import { errorResponse } from './request';

export function transitionErrorResponse(
  reason: TransitionBlockReason,
  ruleTicket: RuleTicket,
  to: TicketStatus,
  extraMissingFields?: readonly string[],
): Response {
  switch (reason) {
    case 'OUT_OF_SCOPE':
      return errorResponse(404, 'NOT_FOUND', 'Ticket not found');
    case 'ROLE_NOT_ALLOWED':
    case 'NOT_ASSIGNEE':
      return errorResponse(403, 'FORBIDDEN', 'Action not permitted for current actor', {
        reason,
      });
    case 'NOT_ALLOWED_FROM_STATUS':
      return errorResponse(409, 'CONFLICT', 'Transition not allowed from current status', {
        reason,
        status: ruleTicket.status,
      });
    case 'MISSING_FIELDS':
      return errorResponse(422, 'MISSING_FIELDS', 'Required fields are missing', {
        fields: extraMissingFields ? [...extraMissingFields] : [...ruleTicket.missing_fields],
      });
    case 'MISSING_SIGNATURES':
      return errorResponse(422, 'MISSING_SIGNATURES', 'Required signatures are missing', {
        missing: missingSignatures(ruleTicket, to),
      });
    case 'ASSIGNEE_NOT_ALLOWED':
      return errorResponse(
        422,
        'ASSIGNEE_NOT_ALLOWED',
        'Selected engineer cannot be assigned to this ticket',
      );
  }
}
