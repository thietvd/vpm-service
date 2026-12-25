import {
  addPartSchema,
  addPhotoSchema,
  assignTicketSchema,
  createTicketSchema,
  signTicketSchema,
  ticketQuerySchema,
  transitionTicketSchema,
  updateTicketSchema,
  type TicketPart,
  type TicketSign,
} from '@vpm/api-client';
import {
  pageQuerySchema,
  TICKET_TYPE,
  toVnIso,
  type StepSource,
  type TicketStatus,
} from '@vpm/shared';
import {
  canTransition,
  invalidateSigns,
  missingCreateFields,
  OPEN_STATUSES,
  PROCESS_FIELDS,
  type ProcessField,
} from '@vpm/ticket-rules';
import { http, HttpResponse } from 'msw';
import type { MockAccount } from '../db/accounts';
import {
  filterTickets,
  getCustomerSignatureStage,
  nextTicketNo,
  sortTicketsDesc,
  toBankTicketListItem,
  toBankTicketView,
  toTicketDetail,
  toTicketListItem,
  type StoredTicket,
} from '../db/selectors';
import { mockDb } from '../db/store';
import {
  checkOrigin,
  errorResponse,
  hashBodyCanonical,
  parsePositiveIntParam,
  parseQueryObject,
  requireIdempotencyKey,
  requireSession,
  withFreshWrite,
  withMockErrorHandling,
  type SessionContext,
} from './request';
import { transitionErrorResponse } from './rule-errors';
import {
  canReadTicket,
  hasAnyRole,
  inStationScope,
  isCustomerSigner,
  stepSourceFor,
  toRuleActor,
  toRuleTicket,
} from './scope';

const OPEN_STATUS_SET: ReadonlySet<TicketStatus> = new Set(OPEN_STATUSES);

function parseTicketSearchParams(url: URL): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (key !== 'status') {
      raw[key] = value;
    }
  }
  const statuses = url.searchParams.getAll('status');
  if (statuses.length > 0) {
    raw['status'] = statuses;
  }
  return raw;
}

export function logFieldChange(
  ticket: StoredTicket,
  field: string,
  oldValue: string | null,
  newValue: string | null,
  account: MockAccount,
  source: StepSource,
  at: string,
): void {
  if (oldValue === newValue) {
    return;
  }
  ticket.log.push({
    field,
    old_value: oldValue,
    new_value: newValue,
    user_id: account.user.id,
    user_name: account.user.full_name,
    source,
    at,
  });
}

export function resolvePrecheckedTicket(
  rawId: unknown,
  ctx: SessionContext,
): { ok: true; ticket: StoredTicket } | { ok: false; response: Response } {
  const id = parsePositiveIntParam(rawId);
  if (id === null) {
    return {
      ok: false,
      response: errorResponse(400, 'VALIDATION_FAILED', 'Invalid ticket id'),
    };
  }
  const ticket = ctx.db.tickets.find((t) => t.id === id);
  if (!ticket || !canReadTicket(ctx.db, ticket, ctx.account)) {
    return {
      ok: false,
      response: errorResponse(404, 'NOT_FOUND', 'Ticket not found'),
    };
  }
  return { ok: true, ticket };
}

function statusConflict(status: TicketStatus, message: string): Response {
  return errorResponse(409, 'CONFLICT', message, { reason: 'NOT_ALLOWED_FROM_STATUS', status });
}

function checkAssignmentStatus({ status }: StoredTicket): Response | null {
  // B10: Bản mẫu chỉ giao việc từ NEW, kể cả khi quy tắc cho giao lại từ REJECTED.
  return status === 'NEW'
    ? null
    : statusConflict(status, 'Demo only supports assigning from NEW status');
}

const editMessages = {
  update: 'Processing fields can only be edited in SOLVING or REJECTED status',
  parts: 'Parts can only be added in SOLVING or REJECTED',
  files: 'Photos can only be attached in SOLVING or REJECTED',
};

function checkEditStatus(
  { status }: StoredTicket,
  action: keyof typeof editMessages,
): Response | null {
  return status === 'SOLVING' || status === 'REJECTED'
    ? null
    : statusConflict(status, editMessages[action]);
}

function checkFieldSignStatus({ status }: StoredTicket): Response | null {
  return status === 'SOLVED' || status === 'REJECTED'
    ? null
    : statusConflict(status, 'Field signatures are only allowed in SOLVED or REJECTED');
}

function findPreviousWrite({ db, account }: SessionContext, path: string, key: string) {
  return db.idempotency.find(
    (r) => r.user_id === account.user.id && r.path === path && r.key === key,
  );
}

function precheckCreation(ctx: SessionContext, request: Request, conflict: Response | null) {
  const idem = requireIdempotencyKey(request);
  if (!conflict) {
    return idem.ok ? null : idem.response;
  }
  // Chỉ đọc thân khi có thể là lần thử lại. Đối chiếu mã băm trên kho mới sau khi đọc.
  if (idem.ok && findPreviousWrite(ctx, new URL(request.url).pathname, idem.key)) {
    return { onInvalidBody: conflict };
  }
  return conflict;
}

export const ticketHandlers = [
  http.get(
    '*/api/v1/tickets',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      const url = new URL(request.url);
      const parsed = parseQueryObject(parseTicketSearchParams(url), ticketQuerySchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const now = new Date();
      const q = parsed.data;
      const scoped = db.tickets.filter((t) => canReadTicket(db, t, account));
      const filtered = filterTickets(scoped, q, now).sort(sortTicketsDesc);
      const total = filtered.length;
      const offset = (q.page - 1) * q.page_size;
      const pageItems = filtered.slice(offset, offset + q.page_size);

      if (isCustomerSigner(account)) {
        return HttpResponse.json(
          { total, items: pageItems.map(toBankTicketListItem) },
          { status: 200 },
        );
      }

      return HttpResponse.json(
        { total, items: pageItems.map((t) => toTicketListItem(t, now)) },
        { status: 200 },
      );
    }),
  ),

  http.get(
    '*/api/v1/me/tickets',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasAnyRole(account, ['ENG', 'TEAM_LEAD'])) {
        return errorResponse(403, 'FORBIDDEN', 'Only engineers can access assigned work list');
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
      const list = db.tickets
        .filter(
          (t) =>
            canReadTicket(db, t, account) &&
            t.engineer_id === account.user.id &&
            OPEN_STATUS_SET.has(t.status),
        )
        .sort((a, b) => {
          const keyA = Date.parse(a.slm_appointment_time ?? a.call_in_time);
          const keyB = Date.parse(b.slm_appointment_time ?? b.call_in_time);
          if (keyA !== keyB) {
            return keyA - keyB;
          }
          const callDiff = Date.parse(a.call_in_time) - Date.parse(b.call_in_time);
          return callDiff !== 0 ? callDiff : a.id - b.id;
        });

      const total = list.length;
      const offset = (parsed.data.page - 1) * parsed.data.page_size;
      const items = list
        .slice(offset, offset + parsed.data.page_size)
        .map((t) => toTicketListItem(t, now));

      return HttpResponse.json({ total, items }, { status: 200 });
    }),
  ),

  http.get(
    '*/api/v1/tickets/:id',
    withMockErrorHandling(({ request, params }) => {
      const auth = requireSession(request, { checkCsrf: false });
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

      const now = new Date();
      if (isCustomerSigner(account)) {
        return HttpResponse.json(toBankTicketView(db, ticket, now), { status: 200 });
      }
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),

  http.post(
    '*/api/v1/tickets',
    withMockErrorHandling(({ request }) => {
      const idem = requireIdempotencyKey(request);
      return withFreshWrite(
        request,
        createTicketSchema,
        ({ account, db }, data) => {
          if (!hasAnyRole(account, ['ADMIN', 'COORD'])) {
            return errorResponse(
              403,
              'FORBIDDEN',
              'Only coordinators or admins can create tickets',
            );
          }
          if (!idem.ok) {
            return idem.response;
          }

          const eq = db.equipment.find((e) => e.id === data.equipment_id);
          if (!eq || !inStationScope(account, eq.station_id)) {
            return errorResponse(404, 'NOT_FOUND', 'Equipment not found');
          }

          const pathname = new URL(request.url).pathname;
          const bodyHash = hashBodyCanonical(data);
          const existingIdem = db.idempotency.find(
            (r) => r.user_id === account.user.id && r.path === pathname && r.key === idem.key,
          );
          if (existingIdem) {
            if (existingIdem.body_hash !== bodyHash) {
              return errorResponse(
                409,
                'CONFLICT',
                'Idempotency key reused with different payload',
              );
            }
            const existingTicket = db.tickets.find((t) => t.id === existingIdem.ticket_id);
            if (!existingTicket || !canReadTicket(db, existingTicket, account)) {
              return errorResponse(404, 'NOT_FOUND', 'Ticket not found');
            }
            return HttpResponse.json(toTicketDetail(db, existingTicket, new Date()), {
              status: existingIdem.status,
            });
          }

          const missing = missingCreateFields(
            {
              equipment_id: eq.id,
              station_id: eq.station_id,
              contact_name: data.contact_name,
              contact_phone: data.contact_phone ?? null,
              ticket_type: data.ticket_type,
              fault_description: data.fault_description,
              equipment_type: eq.equipment_type,
              tower: data.tower ?? null,
            },
            { manual: true },
          );
          if (missing.length > 0) {
            return errorResponse(400, 'VALIDATION_FAILED', 'Missing required fields', {
              issues: missing.map((field) => ({ path: [field], code: 'custom' })),
            });
          }

          const now = new Date();
          const nowIso = toVnIso(now);
          const sla =
            eq.sla_level_id !== null
              ? db.slaLevels.find((s) => s.id === eq.sla_level_id)
              : undefined;
          const commitTat =
            data.ticket_type === TICKET_TYPE.CORRECTIVE
              ? (sla?.commitments.without_part?.tat_hours ?? null)
              : null;
          const source = stepSourceFor(account);

          db.counters.ticket += 1;
          const newTicket: StoredTicket = {
            id: db.counters.ticket,
            ticket_no: nextTicketNo(db.tickets, now),
            status: 'NEW',
            source: data.source,
            ticket_type: data.ticket_type,
            customer_id: eq.customer_id,
            customer_name: eq.customer.name,
            station_id: eq.station_id,
            branch_id: eq.branch_id,
            branch_name: eq.branch?.name ?? '',
            branch_address: eq.branch?.address ?? '',
            equipment_id: eq.id,
            equipment_type: eq.equipment_type,
            terminal_no: eq.terminal_no,
            serial_no: eq.serial_no,
            warranty_end: eq.warranty_end,
            commit_tat_hours: commitTat,
            submission_no: 0,
            reference_no: null,
            contact_name: data.contact_name,
            contact_phone: data.contact_phone ?? null,
            has_manual_contact: true,
            tower: data.tower ?? null,
            fault_level: null,
            fault_description: data.fault_description,
            call_in_time: nowIso,
            slm_appointment_time: null,
            cit_appointment_time: null,
            email_message_id: null,
            engineer_id: null,
            engineer_name: null,
            tms_closed_at: null,
            assigned_at: null,
            receiving_time: null,
            setoff_time: null,
            arrive_time: null,
            start_time: null,
            completion_time: null,
            submitted_at: null,
            approved_at: null,
            problem_description: null,
            service_details: null,
            fault_cause: null,
            solution_status: null,
            parts: [],
            files: [],
            signs: [],
            satisfaction: null,
            customer_review_comment: null,
            review_comment: null,
            steps: [
              {
                status: 'NEW',
                at: nowIso,
                user_id: account.user.id,
                user_name: account.user.full_name,
                source,
                note: null,
              },
            ],
            log: [],
            dup_flags: [],
          };

          db.tickets.push(newTicket);
          db.idempotency.push({
            user_id: account.user.id,
            path: pathname,
            key: idem.key,
            body_hash: bodyHash,
            ticket_id: newTicket.id,
            status: 201,
          });
          mockDb.save(db);

          return HttpResponse.json(toTicketDetail(db, newTicket, now), { status: 201 });
        },
        {
          precheck: ({ account }) => {
            if (!hasAnyRole(account, ['ADMIN', 'COORD'])) {
              return errorResponse(
                403,
                'FORBIDDEN',
                'Only coordinators or admins can create tickets',
              );
            }
            if (!idem.ok) {
              return idem.response;
            }
            return null;
          },
        },
      );
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/assign',
    withMockErrorHandling(({ request, params }) =>
      withFreshWrite(
        request,
        assignTicketSchema,
        (ctx, data) => {
          const { account, db } = ctx;
          const resolved = resolvePrecheckedTicket(params['id'], ctx);
          if (!resolved.ok) {
            return resolved.response;
          }
          const ticket = resolved.ticket;

          if (!hasAnyRole(account, ['ADMIN', 'COORD'])) {
            return errorResponse(
              403,
              'FORBIDDEN',
              'Only coordinators or admins can assign tickets',
              {
                reason: 'ROLE_NOT_ALLOWED',
              },
            );
          }

          const conflict = checkAssignmentStatus(ticket);
          if (conflict) {
            return conflict;
          }

          const targetUser = db.users.find((u) => u.id === data.engineer_id);
          const assignee = targetUser
            ? {
                user_id: targetUser.id,
                is_engineer:
                  targetUser.roles.includes('ENG') || targetUser.roles.includes('TEAM_LEAD'),
                in_ticket_station:
                  targetUser.customer_id === null &&
                  !targetUser.roles.includes('CUSTOMER_SIGNER') &&
                  (targetUser.all_stations || targetUser.station_ids.includes(ticket.station_id)),
              }
            : undefined;

          const ruleTicket = toRuleTicket(db, ticket);
          const actor = toRuleActor(account);
          const check = canTransition(ruleTicket, actor, 'ASSIGN', { assignee });
          if (!check.ok) {
            return transitionErrorResponse(check.reason, ruleTicket, 'ASSIGN');
          }

          const now = new Date();
          const nowIso = toVnIso(now);
          const source = stepSourceFor(account);
          const prevStatus = ticket.status;
          const prevEngineer = ticket.engineer_id === null ? null : String(ticket.engineer_id);
          const prevEngineerName = ticket.engineer_name;
          const prevAssignedAt = ticket.assigned_at;

          ticket.status = 'ASSIGN';
          ticket.engineer_id = targetUser!.id;
          ticket.engineer_name = targetUser!.full_name;
          ticket.assigned_at = nowIso;
          ticket.steps.push({
            status: 'ASSIGN',
            at: nowIso,
            user_id: account.user.id,
            user_name: account.user.full_name,
            source,
            note: null,
          });
          logFieldChange(ticket, 'status', prevStatus, 'ASSIGN', account, source, nowIso);
          logFieldChange(
            ticket,
            'engineer_id',
            prevEngineer,
            String(targetUser!.id),
            account,
            source,
            nowIso,
          );
          logFieldChange(
            ticket,
            'engineer_name',
            prevEngineerName,
            targetUser!.full_name,
            account,
            source,
            nowIso,
          );
          logFieldChange(ticket, 'assigned_at', prevAssignedAt, nowIso, account, source, nowIso);

          mockDb.save(db);
          return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
        },
        {
          precheck: (ctx) => {
            const resolved = resolvePrecheckedTicket(params['id'], ctx);
            if (!resolved.ok) {
              return resolved.response;
            }
            if (!hasAnyRole(ctx.account, ['ADMIN', 'COORD'])) {
              return errorResponse(
                403,
                'FORBIDDEN',
                'Only coordinators or admins can assign tickets',
                {
                  reason: 'ROLE_NOT_ALLOWED',
                },
              );
            }
            return checkAssignmentStatus(resolved.ticket);
          },
        },
      ),
    ),
  ),

  http.post(
    '*/api/v1/tickets/:id/transition',
    withMockErrorHandling(({ request, params }) =>
      withFreshWrite(
        request,
        transitionTicketSchema,
        (ctx, data) => {
          const { account, db } = ctx;
          const resolved = resolvePrecheckedTicket(params['id'], ctx);
          if (!resolved.ok) {
            return resolved.response;
          }
          const ticket = resolved.ticket;

          if (!hasAnyRole(account, ['ENG', 'TEAM_LEAD'])) {
            return errorResponse(
              403,
              'FORBIDDEN',
              'Only assigned engineers can transition tickets',
              {
                reason: 'ROLE_NOT_ALLOWED',
              },
            );
          }

          const to = data.to;
          const note = data.note ?? null;
          const ruleTicket = toRuleTicket(db, ticket);
          const actor = toRuleActor(account);
          const check = canTransition(ruleTicket, actor, to, { note: note ?? undefined });
          if (!check.ok) {
            return transitionErrorResponse(check.reason, ruleTicket, to);
          }

          const now = new Date();
          const nowIso = toVnIso(now);
          const source = stepSourceFor(account);
          const prevStatus = ticket.status;

          ticket.status = to;
          logFieldChange(ticket, 'status', prevStatus, to, account, source, nowIso);

          if (to === 'RECEIVING') {
            const prev = ticket.receiving_time;
            ticket.receiving_time = nowIso;
            logFieldChange(ticket, 'receiving_time', prev, nowIso, account, source, nowIso);
          } else if (to === 'STARTOFF') {
            const prev = ticket.setoff_time;
            ticket.setoff_time = nowIso;
            logFieldChange(ticket, 'setoff_time', prev, nowIso, account, source, nowIso);
          } else if (to === 'ARRIVED') {
            const prev = ticket.arrive_time;
            ticket.arrive_time = nowIso;
            logFieldChange(ticket, 'arrive_time', prev, nowIso, account, source, nowIso);
          } else if (to === 'SOLVING') {
            const prev = ticket.start_time;
            ticket.start_time = nowIso;
            logFieldChange(ticket, 'start_time', prev, nowIso, account, source, nowIso);
          } else if (to === 'SOLVED' && ticket.completion_time === null) {
            ticket.completion_time = nowIso;
            logFieldChange(ticket, 'completion_time', null, nowIso, account, source, nowIso);
          } else if (to === 'APPROVAL') {
            const prevSubAt = ticket.submitted_at;
            const prevSubNo = String(ticket.submission_no);
            ticket.submitted_at = nowIso;
            ticket.submission_no += 1;
            logFieldChange(ticket, 'submitted_at', prevSubAt, nowIso, account, source, nowIso);
            logFieldChange(
              ticket,
              'submission_no',
              prevSubNo,
              String(ticket.submission_no),
              account,
              source,
              nowIso,
            );
          }

          ticket.steps.push({
            status: to,
            at: nowIso,
            user_id: account.user.id,
            user_name: account.user.full_name,
            source,
            note,
          });

          mockDb.save(db);
          return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
        },
        {
          precheck: (ctx) => {
            const resolved = resolvePrecheckedTicket(params['id'], ctx);
            if (!resolved.ok) {
              return resolved.response;
            }
            if (!hasAnyRole(ctx.account, ['ENG', 'TEAM_LEAD'])) {
              return errorResponse(
                403,
                'FORBIDDEN',
                'Only assigned engineers can transition tickets',
                {
                  reason: 'ROLE_NOT_ALLOWED',
                },
              );
            }
            return null;
          },
        },
      ),
    ),
  ),

  http.put(
    '*/api/v1/tickets/:id',
    withMockErrorHandling(({ request, params }) =>
      withFreshWrite(
        request,
        updateTicketSchema,
        (ctx, data) => {
          const { account, db } = ctx;
          const resolved = resolvePrecheckedTicket(params['id'], ctx);
          if (!resolved.ok) {
            return resolved.response;
          }
          const ticket = resolved.ticket;

          if (
            !hasAnyRole(account, ['ENG', 'TEAM_LEAD']) ||
            ticket.engineer_id !== account.user.id
          ) {
            return errorResponse(
              403,
              'FORBIDDEN',
              'Only assigned engineer can edit processing fields',
            );
          }

          const conflict = checkEditStatus(ticket, 'update');
          if (conflict) {
            return conflict;
          }

          const now = new Date();
          const nowIso = toVnIso(now);
          const source = stepSourceFor(account);

          for (const field of PROCESS_FIELDS) {
            const key: ProcessField = field;
            const oldVal = ticket[key];
            const newVal = data[key];
            if (oldVal !== newVal) {
              if (key === 'fault_cause') {
                ticket.fault_cause = data.fault_cause;
              } else if (key === 'solution_status') {
                ticket.solution_status = data.solution_status;
              } else if (key === 'problem_description') {
                ticket.problem_description = data.problem_description;
              } else {
                ticket.service_details = data.service_details;
              }
              logFieldChange(ticket, key, oldVal, newVal, account, source, nowIso);
            }
          }

          mockDb.save(db);
          return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
        },
        {
          precheck: (ctx) => {
            const resolved = resolvePrecheckedTicket(params['id'], ctx);
            if (!resolved.ok) {
              return resolved.response;
            }
            if (
              !hasAnyRole(ctx.account, ['ENG', 'TEAM_LEAD']) ||
              resolved.ticket.engineer_id !== ctx.account.user.id
            ) {
              return errorResponse(
                403,
                'FORBIDDEN',
                'Only assigned engineer can edit processing fields',
              );
            }
            return checkEditStatus(resolved.ticket, 'update');
          },
        },
      ),
    ),
  ),

  http.post(
    '*/api/v1/tickets/:id/parts',
    withMockErrorHandling(({ request, params }) => {
      return withFreshWrite(
        request,
        addPartSchema,
        (ctx, data) => {
          const { account, db } = ctx;
          const resolved = resolvePrecheckedTicket(params['id'], ctx);
          if (!resolved.ok) {
            return resolved.response;
          }
          const ticket = resolved.ticket;

          if (
            !hasAnyRole(account, ['ENG', 'TEAM_LEAD']) ||
            ticket.engineer_id !== account.user.id
          ) {
            return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can add parts');
          }
          const idem = requireIdempotencyKey(request);
          if (!idem.ok) {
            return idem.response;
          }

          const pathname = new URL(request.url).pathname;
          const bodyHash = hashBodyCanonical(data);
          const existingIdem = findPreviousWrite(ctx, pathname, idem.key);
          if (existingIdem) {
            if (existingIdem.body_hash !== bodyHash) {
              return errorResponse(
                409,
                'CONFLICT',
                'Idempotency key reused with different payload',
              );
            }
            return HttpResponse.json(toTicketDetail(db, ticket, new Date()), {
              status: existingIdem.status,
            });
          }

          const conflict = checkEditStatus(ticket, 'parts');
          if (conflict) {
            return conflict;
          }

          const now = new Date();
          const nowIso = toVnIso(now);
          const source = stepSourceFor(account);
          db.counters.part += 1;
          const newPart: TicketPart = {
            id: db.counters.part,
            kind: data.kind,
            sparepart_code: data.sparepart_code,
            description: data.description,
            serial_no: data.serial_no ?? null,
            qty: data.qty,
            module_level: data.module_level ?? null,
          };
          ticket.parts.push(newPart);
          logFieldChange(
            ticket,
            'part',
            null,
            `${newPart.kind}:${newPart.sparepart_code}`,
            account,
            source,
            nowIso,
          );
          db.idempotency.push({
            user_id: account.user.id,
            path: pathname,
            key: idem.key,
            body_hash: bodyHash,
            ticket_id: ticket.id,
            status: 201,
          });

          mockDb.save(db);
          return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 201 });
        },
        {
          precheck: (ctx) => {
            const resolved = resolvePrecheckedTicket(params['id'], ctx);
            if (!resolved.ok) {
              return resolved.response;
            }
            if (
              !hasAnyRole(ctx.account, ['ENG', 'TEAM_LEAD']) ||
              resolved.ticket.engineer_id !== ctx.account.user.id
            ) {
              return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can add parts');
            }
            return precheckCreation(ctx, request, checkEditStatus(resolved.ticket, 'parts'));
          },
        },
      );
    }),
  ),

  http.delete(
    '*/api/v1/tickets/:id/parts/:part_id',
    withMockErrorHandling(({ request, params }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }
      const auth = requireSession(request);
      if (!auth.ok) {
        return auth.response;
      }
      const id = parsePositiveIntParam(params['id']);
      const partId = parsePositiveIntParam(params['part_id']);
      if (id === null || partId === null) {
        return errorResponse(400, 'VALIDATION_FAILED', 'Invalid id parameter');
      }
      const { account, db } = auth.ctx;
      const ticket = db.tickets.find((t) => t.id === id);
      if (!ticket || !canReadTicket(db, ticket, account)) {
        return errorResponse(404, 'NOT_FOUND', 'Ticket not found');
      }

      if (!hasAnyRole(account, ['ENG', 'TEAM_LEAD']) || ticket.engineer_id !== account.user.id) {
        return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can delete parts');
      }

      if (ticket.status !== 'SOLVING' && ticket.status !== 'REJECTED') {
        return errorResponse(409, 'CONFLICT', 'Parts can only be deleted in SOLVING or REJECTED', {
          status: ticket.status,
        });
      }

      const idx = ticket.parts.findIndex((p) => p.id === partId);
      if (idx === -1) {
        return errorResponse(404, 'NOT_FOUND', 'Part not found');
      }
      const [removed] = ticket.parts.splice(idx, 1);
      const now = new Date();
      const nowIso = toVnIso(now);
      logFieldChange(
        ticket,
        'part',
        `${removed!.kind}:${removed!.sparepart_code}`,
        null,
        account,
        stepSourceFor(account),
        nowIso,
      );

      mockDb.save(db);
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/files',
    withMockErrorHandling(({ request, params }) => {
      return withFreshWrite(
        request,
        addPhotoSchema,
        (ctx, data) => {
          const { account, db } = ctx;
          const resolved = resolvePrecheckedTicket(params['id'], ctx);
          if (!resolved.ok) {
            return resolved.response;
          }
          const ticket = resolved.ticket;

          if (
            !hasAnyRole(account, ['ENG', 'TEAM_LEAD']) ||
            ticket.engineer_id !== account.user.id
          ) {
            return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can attach photos');
          }
          const idem = requireIdempotencyKey(request);
          if (!idem.ok) {
            return idem.response;
          }

          const pathname = new URL(request.url).pathname;
          const bodyHash = hashBodyCanonical(data);
          const existingIdem = findPreviousWrite(ctx, pathname, idem.key);
          if (existingIdem) {
            if (existingIdem.body_hash !== bodyHash) {
              return errorResponse(
                409,
                'CONFLICT',
                'Idempotency key reused with different payload',
              );
            }
            return HttpResponse.json(toTicketDetail(db, ticket, new Date()), {
              status: existingIdem.status,
            });
          }

          const conflict = checkEditStatus(ticket, 'files');
          if (conflict) {
            return conflict;
          }

          if (ticket.files.some((f) => f.sample === data.sample)) {
            return errorResponse(409, 'CONFLICT', 'Photo sample already attached to this ticket', {
              field: 'sample',
            });
          }

          const now = new Date();
          const nowIso = toVnIso(now);
          db.counters.file += 1;
          const newFile = {
            id: db.counters.file,
            kind: 'PHOTO' as const,
            sample: data.sample,
          };
          ticket.files.push(newFile);
          logFieldChange(
            ticket,
            'file',
            null,
            `${newFile.kind}:${newFile.sample}`,
            account,
            stepSourceFor(account),
            nowIso,
          );
          db.idempotency.push({
            user_id: account.user.id,
            path: pathname,
            key: idem.key,
            body_hash: bodyHash,
            ticket_id: ticket.id,
            status: 201,
          });

          mockDb.save(db);
          return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 201 });
        },
        {
          precheck: (ctx) => {
            const resolved = resolvePrecheckedTicket(params['id'], ctx);
            if (!resolved.ok) {
              return resolved.response;
            }
            if (
              !hasAnyRole(ctx.account, ['ENG', 'TEAM_LEAD']) ||
              resolved.ticket.engineer_id !== ctx.account.user.id
            ) {
              return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can attach photos');
            }
            return precheckCreation(ctx, request, checkEditStatus(resolved.ticket, 'files'));
          },
        },
      );
    }),
  ),

  http.delete(
    '*/api/v1/tickets/:id/files/:file_id',
    withMockErrorHandling(({ request, params }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }
      const auth = requireSession(request);
      if (!auth.ok) {
        return auth.response;
      }
      const id = parsePositiveIntParam(params['id']);
      const fileId = parsePositiveIntParam(params['file_id']);
      if (id === null || fileId === null) {
        return errorResponse(400, 'VALIDATION_FAILED', 'Invalid id parameter');
      }
      const { account, db } = auth.ctx;
      const ticket = db.tickets.find((t) => t.id === id);
      if (!ticket || !canReadTicket(db, ticket, account)) {
        return errorResponse(404, 'NOT_FOUND', 'Ticket not found');
      }

      if (!hasAnyRole(account, ['ENG', 'TEAM_LEAD']) || ticket.engineer_id !== account.user.id) {
        return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can delete photos');
      }

      if (ticket.status !== 'SOLVING' && ticket.status !== 'REJECTED') {
        return errorResponse(409, 'CONFLICT', 'Photos can only be deleted in SOLVING or REJECTED', {
          status: ticket.status,
        });
      }

      const idx = ticket.files.findIndex((f) => f.id === fileId);
      if (idx === -1) {
        return errorResponse(404, 'NOT_FOUND', 'File not found');
      }
      const [removed] = ticket.files.splice(idx, 1);
      const now = new Date();
      const nowIso = toVnIso(now);
      logFieldChange(
        ticket,
        'file',
        `${removed!.kind}:${removed!.sample}`,
        null,
        account,
        stepSourceFor(account),
        nowIso,
      );

      mockDb.save(db);
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/signs',
    withMockErrorHandling(({ request, params }) => {
      return withFreshWrite(
        request,
        signTicketSchema,
        (ctx, data) => {
          const { account, db } = ctx;
          const idem = requireIdempotencyKey(request);
          const pathname = new URL(request.url).pathname;
          const bodyHash = hashBodyCanonical(data);
          const resolved = resolvePrecheckedTicket(params['id'], ctx);
          if (!resolved.ok) {
            if (isCustomerSigner(account) && idem.ok) {
              const existingIdem = findPreviousWrite(ctx, pathname, idem.key);
              if (existingIdem) {
                const replayedTicket = db.tickets.find((t) => t.id === existingIdem.ticket_id);
                const sameCustomer =
                  replayedTicket !== undefined &&
                  account.user.customer_id !== null &&
                  replayedTicket.customer_id === account.user.customer_id &&
                  (account.branch_ids.length === 0 ||
                    (replayedTicket.branch_id !== null &&
                      account.branch_ids.includes(replayedTicket.branch_id)));
                if (sameCustomer) {
                  if (existingIdem.body_hash !== bodyHash) {
                    return errorResponse(
                      409,
                      'CONFLICT',
                      'Idempotency key reused with different payload',
                    );
                  }
                  return HttpResponse.json(toBankTicketView(db, replayedTicket, new Date()), {
                    status: existingIdem.status,
                  });
                }
              }
            }
            return resolved.response;
          }
          const ticket = resolved.ticket;
          const isAssignedEngineer =
            hasAnyRole(account, ['ENG', 'TEAM_LEAD']) && ticket.engineer_id === account.user.id;
          if (!isAssignedEngineer && !isCustomerSigner(account)) {
            return errorResponse(
              403,
              'FORBIDDEN',
              'Only assigned engineer or customer signer can sign tickets',
              {
                reason: hasAnyRole(account, ['ENG', 'TEAM_LEAD'])
                  ? 'NOT_ASSIGNEE'
                  : 'ROLE_NOT_ALLOWED',
              },
            );
          }
          if (!idem.ok) {
            return idem.response;
          }

          const existingIdem = findPreviousWrite(ctx, pathname, idem.key);
          if (existingIdem) {
            if (existingIdem.body_hash !== bodyHash) {
              return errorResponse(
                409,
                'CONFLICT',
                'Idempotency key reused with different payload',
              );
            }
            const now = new Date();
            return HttpResponse.json(
              isCustomerSigner(account)
                ? toBankTicketView(db, ticket, now)
                : toTicketDetail(db, ticket, now),
              { status: existingIdem.status },
            );
          }

          const now = new Date();
          const nowIso = toVnIso(now);

          if (data.stage === 'SOLVED') {
            if (
              !hasAnyRole(account, ['ENG', 'TEAM_LEAD']) ||
              ticket.engineer_id !== account.user.id
            ) {
              return errorResponse(
                403,
                'FORBIDDEN',
                'Only assigned engineer can record field signs',
                {
                  reason: hasAnyRole(account, ['ENG', 'TEAM_LEAD'])
                    ? 'NOT_ASSIGNEE'
                    : 'ROLE_NOT_ALLOWED',
                },
              );
            }

            const conflict = checkFieldSignStatus(ticket);
            if (conflict) {
              return conflict;
            }

            const sigStage = getCustomerSignatureStage(db, ticket.customer_id);
            if (sigStage === 'AT_APPROVAL') {
              return errorResponse(409, 'CONFLICT', 'Customer does not require field signatures', {
                status: ticket.status,
              });
            }

            const nextSigns = invalidateSigns(
              ticket.signs,
              { kind: 'NEW_FIELD_SIGN', signer_type: data.signer_type },
              nowIso,
            );
            db.counters.sign += 1;
            const newSignId = db.counters.sign;
            const newSign: TicketSign = {
              id: newSignId,
              stage: 'SOLVED',
              signer_type: data.signer_type,
              submission_no: ticket.submission_no,
              signer_name:
                data.signer_type === 'ENG' ? account.user.full_name : (data.signer_name ?? null),
              signer_phone:
                data.signer_type === 'ENG' ? account.user.phone : (data.signer_phone ?? null),
              signer_position:
                data.signer_type === 'ENG' ? 'Kỹ thuật viên' : (data.signer_position ?? null),
              path_d: data.path_d,
              signed_at: nowIso,
              invalidated_at: null,
            };
            ticket.signs = [...nextSigns, newSign];

            logFieldChange(
              ticket,
              'sign',
              null,
              `SOLVED:${data.signer_type}:${newSignId}`,
              account,
              stepSourceFor(account),
              nowIso,
            );
            db.idempotency.push({
              user_id: account.user.id,
              path: pathname,
              key: idem.key,
              body_hash: bodyHash,
              ticket_id: ticket.id,
              status: 201,
            });
            mockDb.save(db);
            return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 201 });
          }

          // stage === 'APPROVAL' (CUSTOMER_SIGNER)
          if (!isCustomerSigner(account)) {
            return errorResponse(
              403,
              'FORBIDDEN',
              'Only customer signer can submit approval sign',
              {
                reason: 'ROLE_NOT_ALLOWED',
              },
            );
          }

          const newSignId = db.counters.sign + 1;
          const newSign: TicketSign = {
            id: newSignId,
            stage: 'APPROVAL',
            signer_type: 'CUSTOMER',
            submission_no: ticket.submission_no,
            signer_name: data.signer_name ?? null,
            signer_phone: data.signer_phone ?? null,
            signer_position: data.signer_position ?? null,
            path_d: data.path_d,
            signed_at: nowIso,
            invalidated_at: null,
          };

          const draftTicket: StoredTicket = {
            ...ticket,
            signs: [...ticket.signs, newSign],
          };
          const draftRuleTicket = toRuleTicket(db, draftTicket);
          const actor = toRuleActor(account);
          const check = canTransition(draftRuleTicket, actor, 'SUCCESS');
          if (!check.ok) {
            return transitionErrorResponse(check.reason, draftRuleTicket, 'SUCCESS');
          }

          db.counters.sign = newSignId;
          const prevStatus = ticket.status;
          const prevApprovedAt = ticket.approved_at;
          const prevSat = ticket.satisfaction === null ? null : String(ticket.satisfaction);
          const prevCustComment = ticket.customer_review_comment;

          ticket.signs.push(newSign);
          ticket.status = 'SUCCESS';
          ticket.approved_at = nowIso;
          ticket.satisfaction = data.satisfaction ?? null;
          ticket.customer_review_comment = data.customer_review_comment ?? null;
          ticket.steps.push({
            status: 'SUCCESS',
            at: nowIso,
            user_id: account.user.id,
            user_name: account.user.full_name,
            source: 'WEB',
            note: null,
          });
          logFieldChange(
            ticket,
            'sign',
            null,
            `APPROVAL:CUSTOMER:${newSignId}`,
            account,
            'WEB',
            nowIso,
          );
          logFieldChange(ticket, 'status', prevStatus, 'SUCCESS', account, 'WEB', nowIso);
          logFieldChange(ticket, 'approved_at', prevApprovedAt, nowIso, account, 'WEB', nowIso);
          logFieldChange(
            ticket,
            'satisfaction',
            prevSat,
            ticket.satisfaction === null ? null : String(ticket.satisfaction),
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

          db.idempotency.push({
            user_id: account.user.id,
            path: pathname,
            key: idem.key,
            body_hash: bodyHash,
            ticket_id: ticket.id,
            status: 201,
          });
          mockDb.save(db);

          return HttpResponse.json(toBankTicketView(db, ticket, now), { status: 201 });
        },
        {
          precheck: (ctx) => {
            const resolved = resolvePrecheckedTicket(params['id'], ctx);
            if (!resolved.ok) {
              if (isCustomerSigner(ctx.account)) {
                const idem = requireIdempotencyKey(request);
                if (idem.ok) {
                  const pathname = new URL(request.url).pathname;
                  const existingIdem = findPreviousWrite(ctx, pathname, idem.key);
                  if (existingIdem) {
                    const replayedTicket = ctx.db.tickets.find(
                      (t) => t.id === existingIdem.ticket_id,
                    );
                    const sameCustomer =
                      replayedTicket !== undefined &&
                      ctx.account.user.customer_id !== null &&
                      replayedTicket.customer_id === ctx.account.user.customer_id &&
                      (ctx.account.branch_ids.length === 0 ||
                        (replayedTicket.branch_id !== null &&
                          ctx.account.branch_ids.includes(replayedTicket.branch_id)));
                    if (sameCustomer) {
                      return null;
                    }
                  }
                }
              }
              return resolved.response;
            }
            const isAssignedEngineer =
              hasAnyRole(ctx.account, ['ENG', 'TEAM_LEAD']) &&
              resolved.ticket.engineer_id === ctx.account.user.id;
            if (!isAssignedEngineer && !isCustomerSigner(ctx.account)) {
              return errorResponse(
                403,
                'FORBIDDEN',
                'Only assigned engineer or customer signer can sign tickets',
                {
                  reason: hasAnyRole(ctx.account, ['ENG', 'TEAM_LEAD'])
                    ? 'NOT_ASSIGNEE'
                    : 'ROLE_NOT_ALLOWED',
                },
              );
            }
            const conflict = isAssignedEngineer ? checkFieldSignStatus(resolved.ticket) : null;
            return precheckCreation(ctx, request, conflict);
          },
        },
      );
    }),
  ),
];
