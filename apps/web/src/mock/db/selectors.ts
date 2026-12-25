import type {
  BankTicketListItem,
  BankTicketView,
  DemoPhotoSample,
  TicketDetail,
  TicketFile,
  TicketHistoryItem,
  TicketListItem,
  TicketLogEntry,
  TicketPart,
  TicketReportRow,
  TicketSign,
  TicketStep,
  TicketTower,
} from '@vpm/api-client';
import {
  TICKET_TYPE,
  toVnIso,
  type CustomerDto,
  type DupFlag,
  type EmailState,
  type FaultCause,
  type FieldSolutionStatus,
  type SignatureStage,
  type TicketSource,
  type TicketStatus,
  type TicketType,
} from '@vpm/shared';
import { OVERDUE_STATUSES } from '@vpm/ticket-rules';
import type { MockData } from './store';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const OVERDUE_STATUS_SET: ReadonlySet<TicketStatus> = new Set(OVERDUE_STATUSES);

export interface StoredTicketFile {
  id: number;
  kind: 'PHOTO';
  sample: DemoPhotoSample;
}

export interface StoredTicket {
  id: number;
  ticket_no: string;
  status: TicketStatus;
  source: TicketSource;
  ticket_type: TicketType;
  customer_id: number;
  customer_name: string;
  station_id: number;
  branch_id: number | null;
  branch_name: string;
  branch_address: string;
  equipment_id: number;
  equipment_type: string;
  terminal_no: string | null;
  serial_no: string;
  warranty_end: string | null;
  commit_tat_hours: number | null;
  submission_no: number;
  reference_no: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  has_manual_contact?: boolean;
  tower: TicketTower | null;
  fault_level: number | null;
  fault_description: string;
  call_in_time: string;
  slm_appointment_time: string | null;
  cit_appointment_time: string | null;
  email_message_id: number | null;
  engineer_id: number | null;
  engineer_name: string | null;
  tms_closed_at: string | null;
  assigned_at: string | null;
  receiving_time: string | null;
  setoff_time: string | null;
  arrive_time: string | null;
  start_time: string | null;
  completion_time: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  problem_description: string | null;
  service_details: string | null;
  fault_cause: FaultCause | null;
  solution_status: FieldSolutionStatus | null;
  parts: TicketPart[];
  files: StoredTicketFile[];
  signs: TicketSign[];
  satisfaction: number | null;
  customer_review_comment: string | null;
  review_comment: string | null;
  steps: TicketStep[];
  log: TicketLogEntry[];
  dup_flags: DupFlag[];
}

export interface StoredEmail {
  id: number;
  station_id: number;
  sender: string;
  subject: string;
  body: string;
  received_at: string;
  state: EmailState;
  ticket_id: number | null;
  ticket_no: string | null;
}

export interface StoredCustomer extends CustomerDto {
  signature_stage: SignatureStage;
}

export function toCustomerDto(customer: StoredCustomer): CustomerDto {
  return {
    id: customer.id,
    name: customer.name,
    alias: customer.alias,
    register_address: customer.register_address,
    email: customer.email,
    level: customer.level,
    active: customer.active,
    version: customer.version,
    created_at: customer.created_at,
    updated_at: customer.updated_at,
  };
}

export interface IdempotencyRecord {
  user_id: number;
  path: string;
  key: string;
  body_hash: string;
  ticket_id: number;
  status: number;
}

export interface DeadlineInput {
  ticket_type: TicketType;
  status: TicketStatus;
  commit_tat_hours: number | null;
  slm_appointment_time: string | null;
  receiving_time: string | null;
}

export function getDeadline(
  ticket: DeadlineInput,
  now: Date,
): { due_at: string | null; is_overtime: boolean } {
  if (ticket.ticket_type !== TICKET_TYPE.CORRECTIVE || ticket.commit_tat_hours === null) {
    return { due_at: null, is_overtime: false };
  }
  const baseIso = ticket.slm_appointment_time ?? ticket.receiving_time;
  if (!baseIso) {
    return { due_at: null, is_overtime: false };
  }
  const baseMs = Date.parse(baseIso);
  if (Number.isNaN(baseMs)) {
    return { due_at: null, is_overtime: false };
  }
  const dueMs = baseMs + ticket.commit_tat_hours * 3_600_000;
  const dueAt = toVnIso(new Date(dueMs));
  const isOvertime = OVERDUE_STATUS_SET.has(ticket.status) && now.getTime() > dueMs;
  return { due_at: dueAt, is_overtime: isOvertime };
}

export function mapStoredFile(file: StoredTicketFile): TicketFile {
  return {
    id: file.id,
    kind: file.kind,
    sample: file.sample,
    url: `/mau/${file.sample}.webp`,
  };
}

export function getCustomerSignatureStage(db: MockData, customerId: number): SignatureStage {
  const customer = db.customers.find((c) => c.id === customerId);
  if (!customer) {
    throw new Error(`Missing customer ${customerId} in mock db`);
  }
  return customer.signature_stage;
}

export function toTicketListItem(ticket: StoredTicket, now: Date): TicketListItem {
  const { due_at, is_overtime } = getDeadline(ticket, now);
  return {
    id: ticket.id,
    ticket_no: ticket.ticket_no,
    status: ticket.status,
    source: ticket.source,
    ticket_type: ticket.ticket_type,
    customer_id: ticket.customer_id,
    customer_name: ticket.customer_name,
    station_id: ticket.station_id,
    branch_id: ticket.branch_id,
    branch_name: ticket.branch_name,
    equipment_id: ticket.equipment_id,
    equipment_type: ticket.equipment_type,
    terminal_no: ticket.terminal_no,
    serial_no: ticket.serial_no,
    engineer_id: ticket.engineer_id,
    engineer_name: ticket.engineer_name,
    tms_closed_at: ticket.tms_closed_at,
    call_in_time: ticket.call_in_time,
    slm_appointment_time: ticket.slm_appointment_time,
    due_at,
    is_overtime,
  };
}

export function toTicketReportRow(ticket: StoredTicket, now: Date): TicketReportRow {
  return {
    ...toTicketListItem(ticket, now),
    commit_tat_hours: ticket.commit_tat_hours,
    qualified: null,
  };
}

export function buildTicketHistory(db: MockData, ticket: StoredTicket): TicketHistoryItem[] {
  return db.tickets
    .filter(
      (other) =>
        other.id !== ticket.id &&
        other.equipment_id === ticket.equipment_id &&
        other.station_id === ticket.station_id,
    )
    .sort((a, b) => {
      const diff = Date.parse(b.call_in_time) - Date.parse(a.call_in_time);
      return diff !== 0 ? diff : b.id - a.id;
    })
    .slice(0, 10)
    .map((other) => ({
      id: other.id,
      ticket_no: other.ticket_no,
      reference_no: other.reference_no,
      tower: other.tower,
      call_in_time: other.call_in_time,
      status: other.status,
      fault_description: other.fault_description,
      fault_cause: other.fault_cause,
      solution_status: other.solution_status,
      parts: other.parts.map((p) => ({ ...p })),
      engineer_name: other.engineer_name,
      dup_flags: [...other.dup_flags],
    }));
}

export function toTicketDetail(db: MockData, ticket: StoredTicket, now: Date): TicketDetail {
  const listItem = toTicketListItem(ticket, now);
  return {
    ...listItem,
    signature_stage: getCustomerSignatureStage(db, ticket.customer_id),
    submission_no: ticket.submission_no,
    reference_no: ticket.reference_no,
    branch_address: ticket.branch_address,
    contact_name: ticket.contact_name,
    contact_phone: ticket.contact_phone,
    tower: ticket.tower,
    warranty_end: ticket.warranty_end,
    fault_level: ticket.fault_level,
    fault_description: ticket.fault_description,
    cit_appointment_time: ticket.cit_appointment_time,
    email_message_id: ticket.email_message_id,
    assigned_at: ticket.assigned_at,
    receiving_time: ticket.receiving_time,
    setoff_time: ticket.setoff_time,
    arrive_time: ticket.arrive_time,
    start_time: ticket.start_time,
    completion_time: ticket.completion_time,
    submitted_at: ticket.submitted_at,
    approved_at: ticket.approved_at,
    problem_description: ticket.problem_description,
    service_details: ticket.service_details,
    fault_cause: ticket.fault_cause,
    solution_status: ticket.solution_status,
    pauses: [],
    parts: ticket.parts.map((p) => ({ ...p })),
    files: ticket.files.map(mapStoredFile),
    signs: ticket.signs.map((s) => ({ ...s })),
    satisfaction: ticket.satisfaction,
    customer_review_comment: ticket.customer_review_comment,
    review_comment: ticket.review_comment,
    history: buildTicketHistory(db, ticket),
    steps: ticket.steps.map((s) => ({ ...s })),
    log: ticket.log.map((l) => ({ ...l })),
    appointments: [],
    notes: [],
    sla: null,
  };
}

/**
 * Explicitly allowlist fields for CUSTOMER_SIGNER (never spread full StoredTicket).
 */
export function toBankTicketView(db: MockData, ticket: StoredTicket, now: Date): BankTicketView {
  const { is_overtime } = getDeadline(ticket, now);
  const validFieldSigns: TicketSign[] = ticket.signs
    .filter((s) => s.stage === 'SOLVED' && s.invalidated_at === null)
    .map((s) => ({
      id: s.id,
      stage: s.stage,
      signer_type: s.signer_type,
      submission_no: s.submission_no,
      signer_name: s.signer_name,
      signer_phone: s.signer_phone,
      signer_position: s.signer_position,
      path_d: s.path_d,
      signed_at: s.signed_at,
      invalidated_at: s.invalidated_at,
    }));

  return {
    id: ticket.id,
    ticket_no: ticket.ticket_no,
    status: ticket.status,
    is_overtime,
    signature_stage: getCustomerSignatureStage(db, ticket.customer_id),
    submission_no: ticket.submission_no,
    customer_name: ticket.customer_name,
    branch_name: ticket.branch_name,
    branch_address: ticket.branch_address,
    contact_name: ticket.contact_name,
    contact_phone: ticket.contact_phone,
    equipment_type: ticket.equipment_type,
    serial_no: ticket.serial_no,
    terminal_no: ticket.terminal_no,
    tower: ticket.tower,
    warranty_end: ticket.warranty_end,
    ticket_type: ticket.ticket_type,
    fault_level: ticket.fault_level,
    fault_description: ticket.fault_description,
    call_in_time: ticket.call_in_time,
    slm_appointment_time: ticket.slm_appointment_time,
    cit_appointment_time: ticket.cit_appointment_time,
    engineer_id: ticket.engineer_id,
    engineer_name: ticket.engineer_name,
    receiving_time: ticket.receiving_time,
    setoff_time: ticket.setoff_time,
    arrive_time: ticket.arrive_time,
    start_time: ticket.start_time,
    completion_time: ticket.completion_time,
    submitted_at: ticket.submitted_at,
    approved_at: ticket.approved_at,
    problem_description: ticket.problem_description,
    service_details: ticket.service_details,
    fault_cause: ticket.fault_cause,
    solution_status: ticket.solution_status,
    parts: ticket.parts.map((p) => ({
      id: p.id,
      kind: p.kind,
      sparepart_code: p.sparepart_code,
      description: p.description,
      serial_no: p.serial_no,
      qty: p.qty,
      module_level: p.module_level,
    })),
    files: ticket.files.map(mapStoredFile),
    signs: validFieldSigns,
    satisfaction: ticket.satisfaction,
    customer_review_comment: ticket.customer_review_comment,
  };
}

/**
 * Explicitly allowlist fields for BankTicketListItem.
 */
export function toBankTicketListItem(ticket: StoredTicket): BankTicketListItem {
  return {
    id: ticket.id,
    ticket_no: ticket.ticket_no,
    status: ticket.status,
    branch_name: ticket.branch_name,
    terminal_no: ticket.terminal_no,
    serial_no: ticket.serial_no,
    call_in_time: ticket.call_in_time,
  };
}

export function vnDateKey(d: Date): string {
  const shifted = new Date(d.getTime() + VN_OFFSET_MS);
  const y = String(shifted.getUTCFullYear()).padStart(4, '0');
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

export function vnDayBounds(d: Date): { from: string; to: string } {
  const shifted = new Date(d.getTime() + VN_OFFSET_MS);
  const y = String(shifted.getUTCFullYear()).padStart(4, '0');
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return {
    from: `${y}-${m}-${day}T00:00:00+07:00`,
    to: `${y}-${m}-${day}T23:59:59+07:00`,
  };
}

export function vn30DayBounds(d: Date): { from: string; to: string } {
  const { to } = vnDayBounds(d);
  const startDate = new Date(d.getTime() - 29 * 86_400_000);
  const { from } = vnDayBounds(startDate);
  return { from, to };
}

export function nextTicketNo(tickets: readonly { ticket_no: string }[], at: Date): string {
  const prefix = `T${vnDateKey(at)}`;
  let maxSeq = 0;
  for (const t of tickets) {
    if (t.ticket_no.startsWith(prefix) && t.ticket_no.length === prefix.length + 4) {
      const seq = Number(t.ticket_no.slice(prefix.length));
      if (Number.isInteger(seq) && seq > maxSeq) {
        maxSeq = seq;
      }
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

export function sortTicketsDesc(a: StoredTicket, b: StoredTicket): number {
  const diff = Date.parse(b.call_in_time) - Date.parse(a.call_in_time);
  return diff !== 0 ? diff : b.id - a.id;
}

export interface ParsedTicketFilter {
  status?: TicketStatus[];
  station_id?: number;
  customer_id?: number;
  equipment_id?: number;
  engineer_id?: number;
  ticket_type?: TicketType;
  q?: string;
  overtime?: boolean;
  call_in_from?: string;
  call_in_to?: string;
}

export function filterTickets(
  tickets: readonly StoredTicket[],
  filter: ParsedTicketFilter,
  now: Date,
): StoredTicket[] {
  const statusSet = filter.status && filter.status.length > 0 ? new Set(filter.status) : null;
  const qLower = filter.q?.trim().toLowerCase();
  const fromMs = filter.call_in_from ? Date.parse(filter.call_in_from) : null;
  const toMs = filter.call_in_to ? Date.parse(filter.call_in_to) : null;

  return tickets.filter((t) => {
    if (statusSet && !statusSet.has(t.status)) {
      return false;
    }
    if (filter.station_id !== undefined && t.station_id !== filter.station_id) {
      return false;
    }
    if (filter.customer_id !== undefined && t.customer_id !== filter.customer_id) {
      return false;
    }
    if (filter.equipment_id !== undefined && t.equipment_id !== filter.equipment_id) {
      return false;
    }
    if (filter.engineer_id !== undefined && t.engineer_id !== filter.engineer_id) {
      return false;
    }
    if (filter.ticket_type !== undefined && t.ticket_type !== filter.ticket_type) {
      return false;
    }
    if (qLower) {
      const haystacks = [t.ticket_no, t.serial_no, t.terminal_no ?? ''];
      if (!haystacks.some((h) => h.toLowerCase().includes(qLower))) {
        return false;
      }
    }
    if (filter.overtime !== undefined) {
      const { is_overtime } = getDeadline(t, now);
      if (is_overtime !== filter.overtime) {
        return false;
      }
    }
    const callInMs = Date.parse(t.call_in_time);
    if (fromMs !== null && callInMs < fromMs) {
      return false;
    }
    if (toMs !== null && callInMs > toMs) {
      return false;
    }
    return true;
  });
}
