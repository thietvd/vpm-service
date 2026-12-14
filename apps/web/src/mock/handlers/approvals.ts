import { approveTicketSchema, rejectTicketSchema, saveReviewCommentSchema } from '@vpm/api-client';
import { pageQuerySchema, toVnIso } from '@vpm/shared';
import { canTransition, invalidateSigns } from '@vpm/ticket-rules';
import { http, HttpResponse } from 'msw';
import {
  sortTicketsDesc,
  toBankTicketListItem,
  toBankTicketView,
  toTicketDetail,
  toTicketListItem,
} from '../db/selectors';
import { mockDb } from '../db/store';
import {
  checkOrigin,
  errorResponse,
  parseJsonBody,
  parsePositiveIntParam,
  parseQueryObject,
  requireSession,
  withMockErrorHandling,
} from './request';
import { transitionErrorResponse } from './rule-errors';
import {
  canReadTicket,
  hasAnyRole,
  hasRole,
  isCustomerSigner,
  toRuleActor,
  toRuleTicket,
} from './scope';

export const approvalHandlers = [
  http.get(
    '*/api/v1/approvals',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasAnyRole(account, ['COORD', 'CUSTOMER_SIGNER'])) {
        return errorResponse(
          403,
          'FORBIDDEN',
          'Only coordinators or customer signers can list approvals',
        );
      }

      const url = new URL(request.url);
      const parsed = parseQueryObject(
        Object.fromEntries(url.searchParams.entries()),
        pageQuerySchema,
      );
      if (!parsed.ok) {
        return parsed.response;
      }

      const now = new Date();
      const filtered = db.tickets
        .filter((t) => t.status === 'APPROVAL' && canReadTicket(db, t, account))
        .sort(sortTicketsDesc);

      const total = filtered.length;
      const offset = (parsed.data.page - 1) * parsed.data.page_size;
      const slice = filtered.slice(offset, offset + parsed.data.page_size);

      if (isCustomerSigner(account)) {
        return HttpResponse.json(
          { total, items: slice.map(toBankTicketListItem) },
          { status: 200 },
        );
      }

      return HttpResponse.json(
        { total, items: slice.map((t) => toTicketListItem(t, now)) },
        { status: 200 },
      );
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/approve',
    withMockErrorHandling(async ({ request, params }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }
      const auth = requireSession(request);
      if (!auth.ok) {
        return auth.response;
      }
      const id = parsePositiveIntParam(params['id']);
      if (id === null) {
        return errorResponse(400, 'VALIDATION_FAILED', 'Invalid ticket id');
      }
      const { account, db } = auth.ctx;
      const ticket = db.tickets.find((t) => t.id === id);
      if (!ticket || !canReadTicket(db, ticket, account)) {
        return errorResponse(404, 'NOT_FOUND', 'Ticket not found');
      }

      if (!hasRole(account, 'COORD')) {
        return errorResponse(403, 'FORBIDDEN', 'Only coordinators can approve tickets', {
          reason: 'ROLE_NOT_ALLOWED',
        });
      }

      const parsed = await parseJsonBody(request, approveTicketSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const ruleTicket = toRuleTicket(db, ticket);
      const actor = toRuleActor(account);
      const check = canTransition(ruleTicket, actor, 'SUCCESS');
      if (!check.ok) {
        return transitionErrorResponse(check.reason, ruleTicket, 'SUCCESS');
      }

      const now = new Date();
      const nowIso = toVnIso(now);
      const prevSat = ticket.satisfaction === null ? null : String(ticket.satisfaction);
      const prevCustComment = ticket.customer_review_comment;
      const prevReviewComment = ticket.review_comment;

      ticket.status = 'SUCCESS';
      ticket.approved_at = nowIso;
      ticket.satisfaction = parsed.data.satisfaction;
      if (parsed.data.customer_review_comment !== undefined) {
        ticket.customer_review_comment = parsed.data.customer_review_comment;
      }
      if (parsed.data.review_comment !== undefined) {
        ticket.review_comment = parsed.data.review_comment;
      }

      ticket.steps.push({
        status: 'SUCCESS',
        at: nowIso,
        user_id: account.user.id,
        user_name: account.user.full_name,
        source: 'WEB',
        note: null,
      });

      if (prevSat !== String(ticket.satisfaction)) {
        ticket.log.push({
          field: 'satisfaction',
          old_value: prevSat,
          new_value: String(ticket.satisfaction),
          user_id: account.user.id,
          user_name: account.user.full_name,
          source: 'WEB',
          at: nowIso,
        });
      }
      if (prevCustComment !== ticket.customer_review_comment) {
        ticket.log.push({
          field: 'customer_review_comment',
          old_value: prevCustComment,
          new_value: ticket.customer_review_comment,
          user_id: account.user.id,
          user_name: account.user.full_name,
          source: 'WEB',
          at: nowIso,
        });
      }
      if (prevReviewComment !== ticket.review_comment) {
        ticket.log.push({
          field: 'review_comment',
          old_value: prevReviewComment,
          new_value: ticket.review_comment,
          user_id: account.user.id,
          user_name: account.user.full_name,
          source: 'WEB',
          at: nowIso,
        });
      }

      mockDb.save(db);
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),

  http.put(
    '*/api/v1/tickets/:id/review-comment',
    withMockErrorHandling(async ({ request, params }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }
      const auth = requireSession(request);
      if (!auth.ok) {
        return auth.response;
      }
      const id = parsePositiveIntParam(params['id']);
      if (id === null) {
        return errorResponse(400, 'VALIDATION_FAILED', 'Invalid ticket id');
      }
      const { account, db } = auth.ctx;
      const ticket = db.tickets.find((t) => t.id === id);
      if (!ticket || !canReadTicket(db, ticket, account)) {
        return errorResponse(404, 'NOT_FOUND', 'Ticket not found');
      }

      if (!hasRole(account, 'COORD')) {
        return errorResponse(
          403,
          'FORBIDDEN',
          'Only coordinators can save internal review comments',
          {
            reason: 'ROLE_NOT_ALLOWED',
          },
        );
      }

      if (ticket.status !== 'APPROVAL') {
        return errorResponse(
          409,
          'CONFLICT',
          'Review comment can only be saved in APPROVAL status',
          {
            status: ticket.status,
          },
        );
      }

      const parsed = await parseJsonBody(request, saveReviewCommentSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const now = new Date();
      const nowIso = toVnIso(now);
      const prev = ticket.review_comment;
      const next = parsed.data.review_comment;
      if (prev !== next) {
        ticket.review_comment = next;
        ticket.log.push({
          field: 'review_comment',
          old_value: prev,
          new_value: next,
          user_id: account.user.id,
          user_name: account.user.full_name,
          source: 'WEB',
          at: nowIso,
        });
      }

      mockDb.save(db);
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/reject',
    withMockErrorHandling(async ({ request, params }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }
      const auth = requireSession(request);
      if (!auth.ok) {
        return auth.response;
      }
      const id = parsePositiveIntParam(params['id']);
      if (id === null) {
        return errorResponse(400, 'VALIDATION_FAILED', 'Invalid ticket id');
      }
      const { account, db } = auth.ctx;
      const ticket = db.tickets.find((t) => t.id === id);
      if (!ticket || !canReadTicket(db, ticket, account)) {
        return errorResponse(404, 'NOT_FOUND', 'Ticket not found');
      }

      if (!hasAnyRole(account, ['COORD', 'CUSTOMER_SIGNER'])) {
        return errorResponse(
          403,
          'FORBIDDEN',
          'Only coordinators or customer signers can reject tickets',
          {
            reason: 'ROLE_NOT_ALLOWED',
          },
        );
      }

      const parsed = await parseJsonBody(request, rejectTicketSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const ruleTicket = toRuleTicket(db, ticket);
      const actor = toRuleActor(account);
      const check = canTransition(ruleTicket, actor, 'REJECTED');
      if (!check.ok) {
        return transitionErrorResponse(check.reason, ruleTicket, 'REJECTED');
      }

      const now = new Date();
      const nowIso = toVnIso(now);
      const note = parsed.data.comment ?? null;

      ticket.status = 'REJECTED';
      ticket.signs = invalidateSigns(
        ticket.signs,
        { kind: 'TRANSITION', from: 'APPROVAL', to: 'REJECTED' },
        nowIso,
      );

      if (note !== null) {
        if (isCustomerSigner(account)) {
          const prev = ticket.customer_review_comment;
          ticket.customer_review_comment = note;
          if (prev !== note) {
            ticket.log.push({
              field: 'customer_review_comment',
              old_value: prev,
              new_value: note,
              user_id: account.user.id,
              user_name: account.user.full_name,
              source: 'WEB',
              at: nowIso,
            });
          }
        } else {
          const prev = ticket.review_comment;
          ticket.review_comment = note;
          if (prev !== note) {
            ticket.log.push({
              field: 'review_comment',
              old_value: prev,
              new_value: note,
              user_id: account.user.id,
              user_name: account.user.full_name,
              source: 'WEB',
              at: nowIso,
            });
          }
        }
      }

      ticket.steps.push({
        status: 'REJECTED',
        at: nowIso,
        user_id: account.user.id,
        user_name: account.user.full_name,
        source: 'WEB',
        note,
      });

      mockDb.save(db);
      if (isCustomerSigner(account)) {
        return HttpResponse.json(toBankTicketView(db, ticket, now), { status: 200 });
      }
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),
];
