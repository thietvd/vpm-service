import { loginSchema, TICKET_TYPE, toVnIso } from '@vpm/shared';
import { missingCreateFields } from '@vpm/ticket-rules';
import { http, HttpResponse } from 'msw';
import { findAccountByUsername, toMeDto } from '../db/accounts';
import { buildAlertEmailContent } from '../db/emails-sample';
import { CUSTOMER_SPECS, FAULT_DESCRIPTIONS, maskedPhone } from '../db/names';
import { DEMO_EQUIPMENT } from '../db/seed';
import { nextTicketNo, vnDateKey, type StoredEmail, type StoredTicket } from '../db/selectors';
import { mockDb } from '../db/store';
import {
  checkOrigin,
  errorResponse,
  parseJsonBody,
  requireSession,
  withMockErrorHandling,
} from './request';
import { hasAnyRole } from './scope';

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

  http.post(
    '*/api/v1/__mock/emails/simulate',
    withMockErrorHandling(({ request }) => {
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
        return errorResponse(403, 'FORBIDDEN', 'Only coordinators or admins can simulate emails');
      }

      const eq = db.equipment.find((e) => e.id === DEMO_EQUIPMENT.A_VTM);
      if (!eq) {
        return errorResponse(500, 'INTERNAL_ERROR', 'Demo VTM equipment missing');
      }

      const now = new Date();
      const nowIso = toVnIso(now);
      const nextEmailId = db.emails.reduce((m, e) => Math.max(m, e.id), 0) + 1;
      const nextTicketId = db.tickets.reduce((m, t) => Math.max(m, t.id), 0) + 1;
      const ticketNo = nextTicketNo(db.tickets, now);
      const refNo = `INC${vnDateKey(now)}${String(nextEmailId).padStart(4, '0')}`;
      const problem = FAULT_DESCRIPTIONS[nextEmailId % FAULT_DESCRIPTIONS.length]!;
      const contactName = `Cán bộ chi nhánh ${nextEmailId}`;
      const contactPhone = maskedPhone(600 + nextEmailId);

      const missing = missingCreateFields(
        {
          equipment_id: eq.id,
          station_id: eq.station_id,
          contact_name: contactName,
          contact_phone: contactPhone,
          ticket_type: TICKET_TYPE.CORRECTIVE,
          fault_description: problem,
          equipment_type: eq.equipment_type,
          tower: 'LEFT',
        },
        { manual: false },
      );
      if (missing.length > 0) {
        return errorResponse(400, 'VALIDATION_FAILED', 'Simulated email missing required fields', {
          issues: missing.map((f) => ({ path: [f], code: 'custom' })),
        });
      }

      const custSpec = CUSTOMER_SPECS.find((c) => c.id === eq.customer_id)!;
      const content = buildAlertEmailContent({
        customerName: eq.customer_name,
        customerEmailPrefix: custSpec.emailDomainPrefix,
        equipmentType: eq.equipment_type,
        branchName: eq.branch_name,
        branchAddress: eq.branch_address,
        terminalNo: eq.terminal_no,
        serialNo: eq.serial_no,
        referenceNo: refNo,
        contactName,
        contactPhone,
        problem,
        tower: 'LEFT',
        step: 'Assigned',
        receivedAt: nowIso,
      });

      const sla = db.slaLevels.find((s) => s.id === eq.sla_level_id);
      const newEmail: StoredEmail = {
        id: nextEmailId,
        station_id: eq.station_id,
        sender: content.sender,
        subject: content.subject,
        body: content.body,
        received_at: nowIso,
        state: 'DA_TAO_TICKET',
        ticket_id: nextTicketId,
        ticket_no: ticketNo,
      };

      const newTicket: StoredTicket = {
        id: nextTicketId,
        ticket_no: ticketNo,
        status: 'NEW',
        source: 'EMAIL',
        ticket_type: TICKET_TYPE.CORRECTIVE,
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
        commit_tat_hours: sla?.commitments.without_part.tat_hours ?? null,
        submission_no: 0,
        reference_no: refNo,
        contact_name: contactName,
        contact_phone: contactPhone,
        tower: 'LEFT',
        fault_level: 3,
        fault_description: problem,
        call_in_time: nowIso,
        slm_appointment_time: null,
        cit_appointment_time: null,
        email_message_id: nextEmailId,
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
            user_id: null,
            user_name: null,
            source: 'SYSTEM',
            note: null,
          },
        ],
        log: [],
        dup_flags: [],
      };

      db.emails.push(newEmail);
      db.tickets.push(newTicket);
      mockDb.save(db);

      return HttpResponse.json(
        {
          email_id: nextEmailId,
          ticket_id: nextTicketId,
          ticket_no: ticketNo,
        },
        { status: 200 },
      );
    }),
  ),
];
