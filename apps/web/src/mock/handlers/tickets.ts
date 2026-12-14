import {
  addPartSchema,
  addPhotoSchema,
  assignTicketSchema,
  createTicketSchema,
  signTicketSchema,
  ticketQuerySchema,
  transitionTicketSchema,
  updateTicketSchema,
  type TicketLogEntry,
  type TicketPart,
  type TicketSign,
} from '@vpm/api-client';
import { pageQuerySchema, TICKET_TYPE, toVnIso, type TicketStatus } from '@vpm/shared';
import {
  canTransition,
  invalidateSigns,
  missingCreateFields,
  OPEN_STATUSES,
  PROCESS_FIELDS,
  type ProcessField,
} from '@vpm/ticket-rules';
import { http, HttpResponse } from 'msw';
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
  parseJsonBody,
  parsePositiveIntParam,
  parseQueryObject,
  requireIdempotencyKey,
  requireSession,
  withMockErrorHandling,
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
  const statuses = url.searchParams.getAll('status').filter((s) => s.length > 0);
  if (statuses.length > 0) {
    raw['status'] = statuses;
  }
  return raw;
}

function nextMaxId(items: readonly { id: number }[]): number {
  let max = 0;
  for (const item of items) {
    if (item.id > max) {
      max = item.id;
    }
  }
  return max + 1;
}

function nextTicketChildId(
  tickets: readonly StoredTicket[],
  selector: (t: StoredTicket) => readonly { id: number }[],
): number {
  let max = 0;
  for (const t of tickets) {
    for (const item of selector(t)) {
      if (item.id > max) {
        max = item.id;
      }
    }
  }
  return max + 1;
}

function pushLog(ticket: StoredTicket, entry: Omit<TicketLogEntry, 'at'>, at: string): void {
  ticket.log.push({ ...entry, at });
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
    withMockErrorHandling(async ({ request }) => {
      const originErr = checkOrigin(request);
      if (originErr) {
        return originErr;
      }
      const auth = requireSession(request);
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasAnyRole(account, ['ADMIN', 'COORD'])) {
        return errorResponse(403, 'FORBIDDEN', 'Only coordinators or admins can create tickets');
      }

      const idem = requireIdempotencyKey(request);
      if (!idem.ok) {
        return idem.response;
      }

      const parsed = await parseJsonBody(request, createTicketSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const data = parsed.data;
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
          return errorResponse(409, 'CONFLICT', 'Idempotency key reused with different payload');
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
      const sla = db.slaLevels.find((s) => s.id === eq.sla_level_id);
      const commitTat =
        data.ticket_type === TICKET_TYPE.CORRECTIVE
          ? (sla?.commitments.without_part.tat_hours ?? null)
          : null;
      const source = stepSourceFor(account);

      const newTicket: StoredTicket = {
        id: nextMaxId(db.tickets),
        ticket_no: nextTicketNo(db.tickets, now),
        status: 'NEW',
        source: data.source,
        ticket_type: data.ticket_type,
        customer_id: eq.customer_id,
        customer_name: eq.customer_name,
        station_id: eq.station_id,
        branch_id: eq.branch_id,
        branch_name: eq.branch_name,
        branch_address: eq.branch_address,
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
        tower: data.tower ?? null,
        fault_level: data.ticket_type === TICKET_TYPE.CORRECTIVE ? 3 : null,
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
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/assign',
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

      if (!hasAnyRole(account, ['ADMIN', 'COORD'])) {
        return errorResponse(403, 'FORBIDDEN', 'Only coordinators or admins can assign tickets', {
          reason: 'ROLE_NOT_ALLOWED',
        });
      }

      const parsed = await parseJsonBody(request, assignTicketSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      // B10: Bản mẫu chỉ giao việc từ NEW (REJECTED -> ASSIGN trả 409)
      if (ticket.status !== 'NEW') {
        return errorResponse(409, 'CONFLICT', 'Demo only supports assigning from NEW status', {
          reason: 'NOT_ALLOWED_FROM_STATUS',
          status: ticket.status,
        });
      }

      const targetUser = db.users.find((u) => u.id === parsed.data.engineer_id);
      const assignee = targetUser
        ? {
            user_id: targetUser.id,
            is_engineer: targetUser.roles.includes('ENG') || targetUser.roles.includes('TEAM_LEAD'),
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
      const prevEngineer = ticket.engineer_id === null ? null : String(ticket.engineer_id);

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
      pushLog(
        ticket,
        {
          field: 'engineer_id',
          old_value: prevEngineer,
          new_value: String(targetUser!.id),
          user_id: account.user.id,
          user_name: account.user.full_name,
          source,
        },
        nowIso,
      );

      mockDb.save(db);
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/transition',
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

      if (!hasAnyRole(account, ['ENG', 'TEAM_LEAD'])) {
        return errorResponse(403, 'FORBIDDEN', 'Only assigned engineers can transition tickets', {
          reason: 'ROLE_NOT_ALLOWED',
        });
      }

      const parsed = await parseJsonBody(request, transitionTicketSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const to = parsed.data.to;
      const note = parsed.data.note ?? null;
      const ruleTicket = toRuleTicket(db, ticket);
      const actor = toRuleActor(account);
      const check = canTransition(ruleTicket, actor, to, { note: note ?? undefined });
      if (!check.ok) {
        return transitionErrorResponse(check.reason, ruleTicket, to);
      }

      const now = new Date();
      const nowIso = toVnIso(now);
      const source = stepSourceFor(account);

      ticket.status = to;
      if (to === 'RECEIVING') {
        ticket.receiving_time = nowIso;
      } else if (to === 'STARTOFF') {
        ticket.setoff_time = nowIso;
      } else if (to === 'ARRIVED') {
        ticket.arrive_time = nowIso;
      } else if (to === 'SOLVING') {
        ticket.start_time = nowIso;
      } else if (to === 'SOLVED' && ticket.completion_time === null) {
        ticket.completion_time = nowIso;
      } else if (to === 'APPROVAL') {
        ticket.submitted_at = nowIso;
        ticket.submission_no += 1;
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
    }),
  ),

  http.put(
    '*/api/v1/tickets/:id',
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

      if (!hasAnyRole(account, ['ENG', 'TEAM_LEAD']) || ticket.engineer_id !== account.user.id) {
        return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can edit processing fields');
      }

      if (ticket.status !== 'SOLVING' && ticket.status !== 'REJECTED') {
        return errorResponse(
          409,
          'CONFLICT',
          'Processing fields can only be edited in SOLVING or REJECTED status',
          { status: ticket.status },
        );
      }

      const parsed = await parseJsonBody(request, updateTicketSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const now = new Date();
      const nowIso = toVnIso(now);
      const source = stepSourceFor(account);

      for (const field of PROCESS_FIELDS) {
        const key: ProcessField = field;
        const oldVal = ticket[key];
        const newVal = parsed.data[key];
        if (oldVal !== newVal) {
          if (key === 'fault_cause') {
            ticket.fault_cause = parsed.data.fault_cause;
          } else if (key === 'solution_status') {
            ticket.solution_status = parsed.data.solution_status;
          } else if (key === 'problem_description') {
            ticket.problem_description = parsed.data.problem_description;
          } else {
            ticket.service_details = parsed.data.service_details;
          }
          pushLog(
            ticket,
            {
              field: key,
              old_value: oldVal,
              new_value: newVal,
              user_id: account.user.id,
              user_name: account.user.full_name,
              source,
            },
            nowIso,
          );
        }
      }

      mockDb.save(db);
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/parts',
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

      if (!hasAnyRole(account, ['ENG', 'TEAM_LEAD']) || ticket.engineer_id !== account.user.id) {
        return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can add parts');
      }

      const idem = requireIdempotencyKey(request);
      if (!idem.ok) {
        return idem.response;
      }

      const parsed = await parseJsonBody(request, addPartSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const pathname = new URL(request.url).pathname;
      const bodyHash = hashBodyCanonical(parsed.data);
      const existingIdem = db.idempotency.find(
        (r) => r.user_id === account.user.id && r.path === pathname && r.key === idem.key,
      );
      if (existingIdem) {
        if (existingIdem.body_hash !== bodyHash) {
          return errorResponse(409, 'CONFLICT', 'Idempotency key reused with different payload');
        }
        return HttpResponse.json(toTicketDetail(db, ticket, new Date()), {
          status: existingIdem.status,
        });
      }

      if (ticket.status !== 'SOLVING' && ticket.status !== 'REJECTED') {
        return errorResponse(409, 'CONFLICT', 'Parts can only be added in SOLVING or REJECTED', {
          status: ticket.status,
        });
      }

      const now = new Date();
      const nowIso = toVnIso(now);
      const source = stepSourceFor(account);
      const newPart: TicketPart = {
        id: nextTicketChildId(db.tickets, (t) => t.parts),
        kind: parsed.data.kind,
        sparepart_code: parsed.data.sparepart_code,
        description: parsed.data.description,
        serial_no: parsed.data.serial_no ?? null,
        qty: parsed.data.qty,
        module_level: parsed.data.module_level ?? null,
      };
      ticket.parts.push(newPart);
      pushLog(
        ticket,
        {
          field: 'part',
          old_value: null,
          new_value: `${newPart.kind}:${newPart.sparepart_code}`,
          user_id: account.user.id,
          user_name: account.user.full_name,
          source,
        },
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
      pushLog(
        ticket,
        {
          field: 'part',
          old_value: `${removed!.kind}:${removed!.sparepart_code}`,
          new_value: null,
          user_id: account.user.id,
          user_name: account.user.full_name,
          source: stepSourceFor(account),
        },
        nowIso,
      );

      mockDb.save(db);
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/files',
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

      if (!hasAnyRole(account, ['ENG', 'TEAM_LEAD']) || ticket.engineer_id !== account.user.id) {
        return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can attach photos');
      }

      const idem = requireIdempotencyKey(request);
      if (!idem.ok) {
        return idem.response;
      }

      const parsed = await parseJsonBody(request, addPhotoSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const pathname = new URL(request.url).pathname;
      const bodyHash = hashBodyCanonical(parsed.data);
      const existingIdem = db.idempotency.find(
        (r) => r.user_id === account.user.id && r.path === pathname && r.key === idem.key,
      );
      if (existingIdem) {
        if (existingIdem.body_hash !== bodyHash) {
          return errorResponse(409, 'CONFLICT', 'Idempotency key reused with different payload');
        }
        return HttpResponse.json(toTicketDetail(db, ticket, new Date()), {
          status: existingIdem.status,
        });
      }

      if (ticket.status !== 'SOLVING' && ticket.status !== 'REJECTED') {
        return errorResponse(
          409,
          'CONFLICT',
          'Photos can only be attached in SOLVING or REJECTED',
          {
            status: ticket.status,
          },
        );
      }

      if (ticket.files.some((f) => f.sample === parsed.data.sample)) {
        return errorResponse(409, 'CONFLICT', 'Photo sample already attached to this ticket', {
          field: 'sample',
        });
      }

      const now = new Date();
      const nowIso = toVnIso(now);
      const newFile = {
        id: nextTicketChildId(db.tickets, (t) => t.files),
        kind: 'PHOTO' as const,
        sample: parsed.data.sample,
      };
      ticket.files.push(newFile);
      pushLog(
        ticket,
        {
          field: 'file',
          old_value: null,
          new_value: `${newFile.kind}:${newFile.sample}`,
          user_id: account.user.id,
          user_name: account.user.full_name,
          source: stepSourceFor(account),
        },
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
      pushLog(
        ticket,
        {
          field: 'file',
          old_value: `${removed!.kind}:${removed!.sample}`,
          new_value: null,
          user_id: account.user.id,
          user_name: account.user.full_name,
          source: stepSourceFor(account),
        },
        nowIso,
      );

      mockDb.save(db);
      return HttpResponse.json(toTicketDetail(db, ticket, now), { status: 200 });
    }),
  ),

  http.post(
    '*/api/v1/tickets/:id/signs',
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

      const idem = requireIdempotencyKey(request);
      if (!idem.ok) {
        return idem.response;
      }

      const parsed = await parseJsonBody(request, signTicketSchema);
      if (!parsed.ok) {
        return parsed.response;
      }

      const data = parsed.data;
      const pathname = new URL(request.url).pathname;
      const bodyHash = hashBodyCanonical(data);
      const existingIdem = db.idempotency.find(
        (r) => r.user_id === account.user.id && r.path === pathname && r.key === idem.key,
      );
      if (existingIdem) {
        if (existingIdem.body_hash !== bodyHash) {
          return errorResponse(409, 'CONFLICT', 'Idempotency key reused with different payload');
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
        if (!hasAnyRole(account, ['ENG', 'TEAM_LEAD']) || ticket.engineer_id !== account.user.id) {
          return errorResponse(403, 'FORBIDDEN', 'Only assigned engineer can record field signs', {
            reason: hasAnyRole(account, ['ENG', 'TEAM_LEAD']) ? 'NOT_ASSIGNEE' : 'ROLE_NOT_ALLOWED',
          });
        }

        const sigStage = getCustomerSignatureStage(db, ticket.customer_id);
        if (sigStage === 'AT_APPROVAL') {
          return errorResponse(409, 'CONFLICT', 'Customer does not require field signatures', {
            status: ticket.status,
          });
        }

        if (ticket.status !== 'SOLVED' && ticket.status !== 'REJECTED') {
          return errorResponse(
            409,
            'CONFLICT',
            'Field signatures are only allowed in SOLVED or REJECTED',
            {
              status: ticket.status,
            },
          );
        }

        const nextSigns = invalidateSigns(
          ticket.signs,
          { kind: 'NEW_FIELD_SIGN', signer_type: data.signer_type },
          nowIso,
        );
        const newSignId = nextTicketChildId(db.tickets, (t) => t.signs);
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

        pushLog(
          ticket,
          {
            field: 'sign',
            old_value: null,
            new_value: `SOLVED:${data.signer_type}:${newSignId}`,
            user_id: account.user.id,
            user_name: account.user.full_name,
            source: stepSourceFor(account),
          },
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
        return errorResponse(403, 'FORBIDDEN', 'Only customer signer can submit approval sign', {
          reason: 'ROLE_NOT_ALLOWED',
        });
      }

      const newSignId = nextTicketChildId(db.tickets, (t) => t.signs);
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
      pushLog(
        ticket,
        {
          field: 'sign',
          old_value: null,
          new_value: `APPROVAL:CUSTOMER:${newSignId}`,
          user_id: account.user.id,
          user_name: account.user.full_name,
          source: 'WEB',
        },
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
    }),
  ),
];
