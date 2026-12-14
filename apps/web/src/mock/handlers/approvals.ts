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
  type StoredTicket,
} from '../db/selectors';
import { mockDb } from '../db/store';
import {
  errorResponse,
  parseQueryObject,
  requireSession,
  withFreshWrite,
  withMockErrorHandling,
  type SessionContext,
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
import { logFieldChange, resolvePrecheckedTicket } from './tickets';

function precheckTransitionStatus(
  ctx: SessionContext,
  ticket: StoredTicket,
  to: 'SUCCESS' | 'REJECTED',
) {
  const ruleTicket = toRuleTicket(ctx.db, ticket);
  const check = canTransition(ruleTicket, toRuleActor(ctx.account), to);
  return !check.ok && check.reason === 'NOT_ALLOWED_FROM_STATUS'
    ? transitionErrorResponse(check.reason, ruleTicket, to)
    : null;
}

function checkReviewStatus({ status }: StoredTicket): Response | null {
  return status === 'APPROVAL'
    ? null
    : errorResponse(409, 'CONFLICT', 'Review comment can only be saved in APPROVAL status', {
        reason: 'NOT_ALLOWED_FROM_STATUS',
        status,
      });
}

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
    withMockErrorHandling(({ request, params }) =>
      withFreshWrite(
        request,
        approveTicketSchema,
        (ctx, data) => {
          const { account, db } = ctx;
          const resolved = resolvePrecheckedTicket(params['id'], ctx);
          if (!resolved.ok) {
            return resolved.response;
          }
          const ticket = resolved.ticket;

          if (!hasRole(account, 'COORD')) {
            return errorResponse(403, 'FORBIDDEN', 'Only coordinators can approve tickets', {
              reason: 'ROLE_NOT_ALLOWED',
            });
          }

          const ruleTicket = toRuleTicket(db, ticket);
          const actor = toRuleActor(account);
          const check = canTransition(ruleTicket, actor, 'SUCCESS');
          if (!check.ok) {
            return transitionErrorResponse(check.reason, ruleTicket, 'SUCCESS');
          }

          const now = new Date();
          const nowIso = toVnIso(now);
          const prevStatus = ticket.status;
          const prevApprovedAt = ticket.approved_at;
          const prevSat = ticket.satisfaction === null ? null : String(ticket.satisfaction);
          const prevCustComment = ticket.customer_review_comment;
          const prevReviewComment = ticket.review_comment;

          ticket.status = 'SUCCESS';
          ticket.approved_at = nowIso;
          ticket.satisfaction = data.satisfaction;
          if (data.customer_review_comment !== undefined) {
            ticket.customer_review_comment = data.customer_review_comment;
          }
          if (data.review_comment !== undefined) {
            ticket.review_comment = data.review_comment;
          }

          ticket.steps.push({
            status: 'SUCCESS',
            at: nowIso,
            user_id: account.user.id,
            user_name: account.user.full_name,
            source: 'WEB',
            note: null,
          });

          logFieldChange(ticket, 'status', prevStatus, 'SUCCESS', account, 'WEB', nowIso);
          logFieldChange(ticket, 'approved_at', prevApprovedAt, nowIso, account, 'WEB', nowIso);
          logFieldChange(
            ticket,
            'satisfaction',
            prevSat,
            String(ticket.satisfaction),
            account,
            'WEB',
            nowIso,
          );
          logFieldChange(
            ticket,
            'customer_review_comment',
            prevCustComment,
            ticket.customer_review_comment,
            account,
            'WEB',
            nowIso,
          );
          logFieldChange(
            ticket,
            'review_comment',
            prevReviewComment,
            ticket.review_comment,
            account,
            'WEB',
            nowIso,
          );

          mockDb.save(db);
          return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
        },
        {
          precheck: (ctx) => {
            const resolved = resolvePrecheckedTicket(params['id'], ctx);
            if (!resolved.ok) {
              return resolved.response;
            }
            if (!hasRole(ctx.account, 'COORD')) {
              return errorResponse(403, 'FORBIDDEN', 'Only coordinators can approve tickets', {
                reason: 'ROLE_NOT_ALLOWED',
              });
            }
            return precheckTransitionStatus(ctx, resolved.ticket, 'SUCCESS');
          },
        },
      ),
    ),
  ),

  http.put(
    '*/api/v1/tickets/:id/review-comment',
    withMockErrorHandling(({ request, params }) =>
      withFreshWrite(
        request,
        saveReviewCommentSchema,
        (ctx, data) => {
          const { account, db } = ctx;
          const resolved = resolvePrecheckedTicket(params['id'], ctx);
          if (!resolved.ok) {
            return resolved.response;
          }
          const ticket = resolved.ticket;

          if (!hasRole(account, 'COORD')) {
            return errorResponse(
              403,
              'FORBIDDEN',
              'Only coordinators can save internal review comments',
              { reason: 'ROLE_NOT_ALLOWED' },
            );
          }

          const conflict = checkReviewStatus(ticket);
          if (conflict) {
            return conflict;
          }

          const now = new Date();
          const nowIso = toVnIso(now);
          const prev = ticket.review_comment;
          const next = data.review_comment;
          ticket.review_comment = next;
          logFieldChange(ticket, 'review_comment', prev, next, account, 'WEB', nowIso);

          mockDb.save(db);
          return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
        },
        {
          precheck: (ctx) => {
            const resolved = resolvePrecheckedTicket(params['id'], ctx);
            if (!resolved.ok) {
              return resolved.response;
            }
            if (!hasRole(ctx.account, 'COORD')) {
              return errorResponse(
                403,
                'FORBIDDEN',
                'Only coordinators can save internal review comments',
                { reason: 'ROLE_NOT_ALLOWED' },
              );
            }
            return checkReviewStatus(resolved.ticket);
          },
        },
      ),
    ),
  ),

  http.post(
    '*/api/v1/tickets/:id/reject',
    withMockErrorHandling(({ request, params }) =>
      withFreshWrite(
        request,
        rejectTicketSchema,
        (ctx, data) => {
          const { account, db } = ctx;
          const resolved = resolvePrecheckedTicket(params['id'], ctx);
          if (!resolved.ok) {
            return resolved.response;
          }
          const ticket = resolved.ticket;

          if (!hasAnyRole(account, ['COORD', 'CUSTOMER_SIGNER'])) {
            return errorResponse(
              403,
              'FORBIDDEN',
              'Only coordinators or customer signers can reject tickets',
              { reason: 'ROLE_NOT_ALLOWED' },
            );
          }

          const ruleTicket = toRuleTicket(db, ticket);
          const actor = toRuleActor(account);
          const check = canTransition(ruleTicket, actor, 'REJECTED');
          if (!check.ok) {
            return transitionErrorResponse(check.reason, ruleTicket, 'REJECTED');
          }

          const now = new Date();
          const nowIso = toVnIso(now);
          const note = data.comment ?? null;
          const prevStatus = ticket.status;

          ticket.status = 'REJECTED';
          ticket.signs = invalidateSigns(
            ticket.signs,
            { kind: 'TRANSITION', from: 'APPROVAL', to: 'REJECTED' },
            nowIso,
          );
          logFieldChange(ticket, 'status', prevStatus, 'REJECTED', account, 'WEB', nowIso);

          if (note !== null) {
            if (isCustomerSigner(account)) {
              const prev = ticket.customer_review_comment;
              ticket.customer_review_comment = note;
              logFieldChange(ticket, 'customer_review_comment', prev, note, account, 'WEB', nowIso);
            } else {
              const prev = ticket.review_comment;
              ticket.review_comment = note;
              logFieldChange(ticket, 'review_comment', prev, note, account, 'WEB', nowIso);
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
        },
        {
          precheck: (ctx) => {
            const resolved = resolvePrecheckedTicket(params['id'], ctx);
            if (!resolved.ok) {
              return resolved.response;
            }
            if (!hasAnyRole(ctx.account, ['COORD', 'CUSTOMER_SIGNER'])) {
              return errorResponse(
                403,
                'FORBIDDEN',
                'Only coordinators or customer signers can reject tickets',
                { reason: 'ROLE_NOT_ALLOWED' },
              );
            }
            return precheckTransitionStatus(ctx, resolved.ticket, 'REJECTED');
          },
        },
      ),
    ),
  ),
];
