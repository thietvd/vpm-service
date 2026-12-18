import { TICKET_STATUSES, TICKET_TYPE } from '@vpm/shared';
import { hasFieldSigns, missingCreateFields, missingProcessFields } from '@vpm/ticket-rules';
import { describe, expect, it } from 'vitest';
import { DEMO_EQUIPMENT, DEMO_TICKETS, seedData } from './seed';
import { getDeadline } from './selectors';

const FIXED_ISO = '2026-12-14T15:00:00+07:00';
const FIXED_DATE = new Date(FIXED_ISO);
const MASKED_PHONE_RE = /^09xx xxx \d{3}$/;
const TICKET_NO_RE = /^T\d{12}$/;

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, out);
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) {
      collectStrings(v, out);
    }
  }
  return out;
}

describe('seedData deterministic fixture invariants', () => {
  it('produces identical output for the same seeded_at with fixed timestamps and no secrets', () => {
    const a = seedData(FIXED_ISO);
    const b = seedData(FIXED_ISO);
    expect(a).toEqual(b);
    expect(a.session).toBeNull();
    expect(a.users.every((u) => u.created_at === FIXED_ISO && u.updated_at === FIXED_ISO)).toBe(
      true,
    );
  });

  it('satisfies organization, equipment, SLA, ticket, and email counts', () => {
    const data = seedData(FIXED_ISO);
    expect(data.stations).toHaveLength(3);
    expect(data.customers).toHaveLength(3);
    expect(data.customers.map((c) => c.signature_stage)).toEqual([
      'BOTH',
      'BEFORE_SUBMIT',
      'AT_APPROVAL',
    ]);
    expect(data.customers.map((c) => c.level)).toEqual(['VIP', 'MEDIUM', 'NORMAL']);
    for (const customer of data.customers) {
      expect(customer.register_address.length).toBeGreaterThan(0);
      expect(customer.created_at).toBe(FIXED_ISO);
      expect(customer.updated_at).toBe(FIXED_ISO);
    }

    expect(data.branches).toHaveLength(60);
    for (const customer of data.customers) {
      const custBranches = data.branches.filter((b) => b.customer_id === customer.id);
      expect(custBranches).toHaveLength(20);
      for (const b of custBranches) {
        expect(b.created_at).toBe(FIXED_ISO);
        expect(b.updated_at).toBe(FIXED_ISO);
        expect(b.cit_company).toBeNull();
        expect(b.latitude).toBeNull();
        expect(b.longitude).toBeNull();
      }
    }

    expect(data.equipment).toHaveLength(60);
    for (const station of data.stations) {
      const stEq = data.equipment.filter((e) => e.station_id === station.id);
      expect(stEq).toHaveLength(20);
      expect(new Set(stEq.map((e) => e.equipment_type))).toEqual(
        new Set(['ATM', 'CDM', 'VTM', 'CRS']),
      );
    }
    for (const eq of data.equipment) {
      expect(eq.customer).toEqual({
        id: eq.customer_id,
        name: data.customers.find((c) => c.id === eq.customer_id)?.name,
      });
      expect(eq.station).toEqual({
        id: eq.station_id,
        name: data.stations.find((s) => s.id === eq.station_id)?.name,
      });
      expect(eq.branch).not.toBeNull();
      expect(eq.branch?.id).toBe(eq.branch_id);
      expect(eq.sla_level).not.toBeNull();
      expect(eq.sla_level?.id).toBe(eq.sla_level_id);
      expect(eq.has_bios_password).toBe(false);
      expect(eq.module_count).toBe(0);
      expect(eq.created_at).toBe(FIXED_ISO);
      expect(eq.updated_at).toBe(FIXED_ISO);
      expect(Object.hasOwn(eq, 'list_price')).toBe(false);
      expect(Object.hasOwn(eq, 'sales_price')).toBe(false);
      expect(Object.hasOwn(eq, 'settlement_price')).toBe(false);
      expect(Object.hasOwn(eq, 'cost_price')).toBe(false);
      expect(Object.hasOwn(eq, 'customer_name')).toBe(false);
      expect(Object.hasOwn(eq, 'station_name')).toBe(false);
      expect(Object.hasOwn(eq, 'branch_name')).toBe(false);
      expect(Object.hasOwn(eq, 'branch_address')).toBe(false);
    }

    const vtm1 = data.equipment.find((e) => e.id === DEMO_EQUIPMENT.A_VTM);
    expect(vtm1).toBeDefined();
    expect(vtm1?.serial_no).toBe('VTM-001');
    expect(vtm1?.terminal_no).toBe('0001');
    expect(vtm1?.station_id).toBe(1);
    expect(vtm1?.customer_id).toBe(1);

    expect(data.users).toHaveLength(18);
    for (const station of data.stations) {
      const stationKtvs = data.users.filter(
        (u) => u.roles.includes('ENG') && u.station_ids.includes(station.id),
      );
      expect(stationKtvs).toHaveLength(5);
    }

    expect(data.slaLevels).toHaveLength(4);
    expect(data.slaLevels.map((s) => s.commitments.without_part?.tat_hours)).toEqual([4, 6, 8, 12]);
    for (const sla of data.slaLevels) {
      expect(sla.created_at).toBe(FIXED_ISO);
      expect(sla.updated_at).toBe(FIXED_ISO);
      expect(sla.commitments.with_part).toBeNull();
      expect(sla.commitments.without_part).not.toBeNull();
      expect(sla.commitments.without_part?.sla_level_id).toBe(sla.id);
      expect(sla.commitments.without_part?.with_part).toBe(false);
      expect(sla.commitments.without_part?.version).toBe(1);
      expect(sla.commitments.without_part?.created_at).toBe(FIXED_ISO);
      expect(sla.commitments.without_part?.updated_at).toBe(FIXED_ISO);
    }
    expect(data.tickets).toHaveLength(45);
    expect(data.emails).toHaveLength(20);
  });

  it('has unique ticket_no, masked phones, @example.com emails, and no future timestamps', () => {
    const data = seedData(FIXED_ISO);
    const ticketNos = data.tickets.map((t) => t.ticket_no);
    expect(new Set(ticketNos).size).toBe(ticketNos.length);
    for (const no of ticketNos) {
      expect(no).toMatch(TICKET_NO_RE);
    }

    const phones: string[] = [];
    for (const u of data.users) {
      if (u.phone) phones.push(u.phone);
    }
    for (const t of data.tickets) {
      if (t.contact_phone) phones.push(t.contact_phone);
      for (const s of t.signs) {
        if (s.signer_phone) phones.push(s.signer_phone);
      }
    }
    expect(phones.length).toBeGreaterThan(0);
    for (const phone of phones) {
      expect(phone).toMatch(MASKED_PHONE_RE);
    }

    const allStrings = collectStrings(data);
    const emailLike = allStrings.filter((s) => s.includes('@'));
    expect(emailLike.length).toBeGreaterThan(0);
    for (const str of emailLike) {
      const matches = str.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
      expect(matches.length).toBeGreaterThan(0);
      for (const email of matches) {
        expect(email.toLowerCase().endsWith('@example.com')).toBe(true);
      }
    }

    const seededMs = FIXED_DATE.getTime();
    for (const t of data.tickets) {
      expect(Date.parse(t.call_in_time)).toBeLessThanOrEqual(seededMs);
      for (const st of t.steps) {
        expect(Date.parse(st.at)).toBeLessThanOrEqual(seededMs);
      }
    }
    for (const e of data.emails) {
      expect(Date.parse(e.received_at)).toBeLessThanOrEqual(seededMs);
    }
  });

  it('covers all 10 non-DISCARD statuses and all guaranteed North fixtures', () => {
    const data = seedData(FIXED_ISO);
    const presentStatuses = new Set(data.tickets.map((t) => t.status));
    for (const status of TICKET_STATUSES) {
      if (status !== 'DISCARD') {
        expect(presentStatuses.has(status), `missing status ${status}`).toBe(true);
      }
    }

    const byId = (id: number) => {
      const found = data.tickets.find((t) => t.id === id);
      expect(found, `missing DEMO_TICKET id=${id}`).toBeDefined();
      return found!;
    };

    const a1 = byId(DEMO_TICKETS.A_APPROVAL_1);
    expect(a1.customer_id).toBe(1);
    expect(a1.station_id).toBe(1);
    expect(a1.status).toBe('APPROVAL');
    expect(a1.engineer_id).toBe(3);
    expect(a1.submission_no).toBe(1);
    expect(missingProcessFields(a1)).toEqual([]);
    expect(hasFieldSigns(a1)).toBe(true);

    const a2 = byId(DEMO_TICKETS.A_APPROVAL_2);
    expect(a2.customer_id).toBe(1);
    expect(a2.station_id).toBe(1);
    expect(a2.status).toBe('APPROVAL');
    expect(a2.engineer_id).toBe(4);
    expect(a2.submission_no).toBe(1);
    expect(missingProcessFields(a2)).toEqual([]);
    expect(hasFieldSigns(a2)).toBe(true);

    const b1 = byId(DEMO_TICKETS.B_APPROVAL);
    expect(b1.customer_id).toBe(2);
    expect(b1.station_id).toBe(1);
    expect(b1.status).toBe('APPROVAL');
    expect(b1.engineer_id).toBe(3);
    expect(b1.submission_no).toBe(1);
    expect(missingProcessFields(b1)).toEqual([]);
    expect(hasFieldSigns(b1)).toBe(true);

    const c1 = byId(DEMO_TICKETS.C_APPROVAL);
    expect(c1.customer_id).toBe(3);
    expect(c1.station_id).toBe(1);
    expect(c1.status).toBe('APPROVAL');
    expect(c1.engineer_id).toBe(4);
    expect(c1.submission_no).toBe(1);
    expect(missingProcessFields(c1)).toEqual([]);

    const rej1 = byId(DEMO_TICKETS.REJECTED_1);
    expect(rej1.customer_id).toBe(1);
    expect(rej1.station_id).toBe(1);
    expect(rej1.status).toBe('REJECTED');
    expect(rej1.engineer_id).toBe(4);
    expect(rej1.submission_no).toBe(1);
    expect(missingProcessFields(rej1)).toEqual([]);
    expect(hasFieldSigns(rej1)).toBe(true);

    const emailNew = byId(DEMO_TICKETS.NEW_FROM_EMAIL);
    expect(emailNew.customer_id).toBe(1);
    expect(emailNew.station_id).toBe(1);
    expect(emailNew.status).toBe('NEW');
    expect(emailNew.source).toBe('EMAIL');
    expect(emailNew.email_message_id).not.toBeNull();

    const northTickets = data.tickets.filter((t) => t.station_id === 1);
    const activeStatuses = new Set(['ASSIGN', 'RECEIVING', 'STARTOFF', 'ARRIVED', 'SOLVING']);
    expect(northTickets.some((t) => t.engineer_id === 3 && activeStatuses.has(t.status))).toBe(
      true,
    );
    expect(northTickets.some((t) => t.engineer_id === 4 && activeStatuses.has(t.status))).toBe(
      true,
    );

    const mb1WithAppt = northTickets.filter(
      (t) =>
        t.engineer_id === 3 &&
        t.slm_appointment_time !== null &&
        t.status !== 'APPROVAL' &&
        t.status !== 'SUCCESS' &&
        t.status !== 'DISCARD',
    );
    expect(new Set(mb1WithAppt.map((t) => t.slm_appointment_time)).size).toBeGreaterThanOrEqual(2);

    const mb2NoAppt = northTickets.filter(
      (t) =>
        t.engineer_id === 4 &&
        t.slm_appointment_time === null &&
        t.status !== 'APPROVAL' &&
        t.status !== 'SUCCESS' &&
        t.status !== 'DISCARD',
    );
    expect(new Set(mb2NoAppt.map((t) => t.call_in_time)).size).toBeGreaterThanOrEqual(2);

    const overdueNorth = northTickets.filter((t) => getDeadline(t, FIXED_DATE).is_overtime);
    expect(overdueNorth.length).toBeGreaterThanOrEqual(3);

    const sameDayOpenOnTime = northTickets.filter((t) => {
      const d = getDeadline(t, FIXED_DATE);
      return (
        t.call_in_time.startsWith('2026-12-14') &&
        t.status !== 'APPROVAL' &&
        t.status !== 'SUCCESS' &&
        t.status !== 'DISCARD' &&
        !d.is_overtime
      );
    });
    expect(sameDayOpenOnTime.length).toBeGreaterThanOrEqual(2);

    expect(northTickets.filter((t) => t.status === 'SOLVED').length).toBeGreaterThanOrEqual(6);
    expect(northTickets.some((t) => t.customer_id === 1 && t.status === 'SOLVING')).toBe(true);
    expect(
      northTickets.some(
        (t) =>
          (t.status === 'ASSIGN' || t.status === 'RECEIVING' || t.status === 'STARTOFF') &&
          t.tms_closed_at !== null,
      ),
    ).toBe(true);

    const vtm1Tickets = northTickets.filter((t) => t.equipment_id === DEMO_EQUIPMENT.A_VTM);
    expect(vtm1Tickets.some((t) => t.ticket_type === TICKET_TYPE.CORRECTIVE)).toBe(true);
    expect(vtm1Tickets.some((t) => t.ticket_type === TICKET_TYPE.PREVENTIVE)).toBe(true);

    expect(data.tickets.some((t) => t.station_id !== 1)).toBe(true);
    expect(data.emails.some((e) => e.station_id === 1 && e.state === 'HANG_DOI_TAY')).toBe(true);
    expect(data.emails.some((e) => e.station_id === 1 && e.state === 'CHO_XAC_NHAN')).toBe(true);
    expect(data.emails.some((e) => e.station_id === 3)).toBe(true);
  });

  it('maintains valid step actors, region-matched branches, bidirectional email links, submission_no=0 field signs, and fault_level=3 on NEW_FROM_EMAIL', () => {
    const data = seedData(FIXED_ISO);
    const userById = new Map(data.users.map((u) => [u.id, u]));
    const custById = new Map(data.customers.map((c) => [c.id, c]));
    const ticketById = new Map(data.tickets.map((t) => [t.id, t]));
    const stationCodeById: Record<number, string> = { 1: 'MB', 2: 'MT', 3: 'MN' };

    // VTM-001 in North must have a North branch
    const vtm1 = data.equipment.find((e) => e.id === DEMO_EQUIPMENT.A_VTM)!;
    expect(vtm1.branch?.name).toContain('-MB-');

    // Every equipment belongs to a branch in the same region/station
    for (const eq of data.equipment) {
      expect(eq.branch?.name, `eq ${eq.id} branch region mismatch`).toContain(
        `-${stationCodeById[eq.station_id]!}-`,
      );
    }

    // Every NEW ticket created from email defaults to fault_level = 3 (Normal)
    const emailNew = ticketById.get(DEMO_TICKETS.NEW_FROM_EMAIL)!;
    expect(emailNew.fault_level).toBe(3);
    const allNewEmailTickets = data.tickets.filter(
      (t) => t.source === 'EMAIL' && t.status === 'NEW',
    );
    expect(allNewEmailTickets.length).toBeGreaterThanOrEqual(3);
    for (const t of allNewEmailTickets) {
      expect(t.fault_level, `NEW email ticket ${t.id} fault_level`).toBe(3);
    }

    // Bank C (AT_APPROVAL) has no demo bank signer -> must never be SUCCESS
    for (const t of data.tickets) {
      const cust = custById.get(t.customer_id)!;
      if (cust.signature_stage === 'AT_APPROVAL') {
        expect(t.status, `Bank C ticket ${t.id} should not be SUCCESS`).not.toBe('SUCCESS');
      }

      // Every seeded ticket satisfies missingCreateFields
      expect(
        missingCreateFields(
          {
            equipment_id: t.equipment_id,
            station_id: t.station_id,
            contact_name: t.contact_name,
            contact_phone: t.contact_phone,
            ticket_type: t.ticket_type,
            fault_description: t.fault_description,
            equipment_type: t.equipment_type,
            tower: t.tower,
          },
          { manual: t.source === 'MANUAL' || t.source === 'PHONE' },
        ),
      ).toEqual([]);

      // Field signs created prior to first submission carry submission_no = 0
      for (const s of t.signs) {
        if (s.stage === 'SOLVED') {
          expect(s.submission_no, `ticket ${t.id} field sign submission_no`).toBe(0);
        }
      }

      // Every step actor must have scope covering the ticket's station/customer
      for (const step of t.steps) {
        if (step.user_id === null) {
          expect(step.source).toBe('SYSTEM');
          continue;
        }
        const actor = userById.get(step.user_id);
        expect(
          actor,
          `ticket ${t.id} step ${step.status} missing actor ${step.user_id}`,
        ).toBeDefined();
        if (actor!.roles.includes('CUSTOMER_SIGNER')) {
          expect(actor!.customer_id).toBe(t.customer_id);
        } else {
          expect(
            actor!.all_stations || actor!.station_ids.includes(t.station_id),
            `ticket ${t.id} (station ${t.station_id}) step ${step.status} actor ${actor!.username} out of scope`,
          ).toBe(true);
        }
      }
    }

    // Every DA_TAO_TICKET email has strict bidirectional link with its ticket
    for (const email of data.emails) {
      if (email.state === 'DA_TAO_TICKET') {
        expect(email.ticket_id).not.toBeNull();
        const linked = ticketById.get(email.ticket_id!);
        expect(linked).toBeDefined();
        expect(linked!.email_message_id).toBe(email.id);
        expect(linked!.ticket_no).toBe(email.ticket_no);
      }
    }
  });
});
