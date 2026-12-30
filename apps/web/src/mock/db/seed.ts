import type { TicketPart, TicketSign, TicketStep, TicketTower } from '@vpm/api-client';
import {
  FAULT_CAUSES,
  FIELD_SOLUTION_STATUSES,
  TICKET_TYPE,
  toVnIso,
  type BranchDto,
  type CatalogItemDto,
  type CustomerLevel,
  type EmailState,
  type EquipmentListItemDto,
  type FaultCause,
  type FieldSolutionStatus,
  type SlaLevelDto,
  type StationDto,
  type TicketSource,
  type TicketStatus,
  type TicketType,
  type UserDto,
} from '@vpm/shared';
import { missingCreateFields } from '@vpm/ticket-rules';
import { MOCK_ACCOUNTS } from './accounts';
import { buildAlertEmailContent, buildManualQueueEmailContent } from './emails-sample';
import {
  CUSTOMER_SPECS,
  EQUIPMENT_TYPES,
  FAULT_DESCRIPTIONS,
  PROBLEM_DESCRIPTIONS,
  SAMPLE_SIGN_PATH_CUSTOMER,
  SAMPLE_SIGN_PATH_ENG,
  SERVICE_DETAILS,
  SPAREPART_SAMPLES,
  STATION_SPECS,
  SYNTHETIC_MODELS,
  maskedPhone,
} from './names';
import { createRng, MOCK_SEED } from './rng';
import {
  nextTicketNo,
  type StoredCustomer,
  type StoredEmail,
  type StoredTicket,
} from './selectors';
import type { MockData } from './store';

export const DEMO_EQUIPMENT = {
  A_VTM: 1,
} as const;

export const DEMO_TICKETS = {
  A_APPROVAL_1: 1,
  A_APPROVAL_2: 2,
  B_APPROVAL: 3,
  C_APPROVAL: 4,
  REJECTED_1: 5,
  NEW_FROM_EMAIL: 6,
} as const;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function isoAt(ms: number): string {
  return toVnIso(new Date(ms));
}

function buildStations(seededAt: string): StationDto[] {
  return STATION_SPECS.map((s) => ({
    id: s.id,
    parent_id: null,
    name: s.name,
    type: 'OPT',
    province: s.province,
    city: s.city,
    active: true,
    version: 1,
    created_at: seededAt,
    updated_at: seededAt,
  }));
}

const CUSTOMER_SEED_META: Record<
  number,
  { level: CustomerLevel; register_address: string; email: string }
> = {
  1: {
    level: 'VIP',
    register_address: 'Số 01 Đường Mẫu Bắc 01, Quận Hoàn Kiếm, Hà Nội',
    email: 'contact.nha@example.com',
  },
  2: {
    level: 'MEDIUM',
    register_address: 'Số 02 Đường Mẫu Trung 01, Quận Hải Châu, Đà Nẵng',
    email: 'contact.nhb@example.com',
  },
  3: {
    level: 'NORMAL',
    register_address: 'Số 03 Đường Mẫu Nam 01, Quận 1, TP. Hồ Chí Minh',
    email: 'contact.nhc@example.com',
  },
};

function buildCustomers(seededAt: string): StoredCustomer[] {
  return CUSTOMER_SPECS.map((c) => {
    const meta = CUSTOMER_SEED_META[c.id];
    return {
      id: c.id,
      name: c.name,
      alias: c.alias,
      register_address: meta?.register_address ?? `Số ${c.id} Đường Mẫu`,
      email: meta?.email ?? null,
      level: meta?.level ?? null,
      active: true,
      version: 1,
      created_at: seededAt,
      updated_at: seededAt,
      signature_stage: c.signature_stage,
    };
  });
}

function buildBranches(seededAt: string): BranchDto[] {
  const branches: BranchDto[] = [];
  let id = 1;
  for (const customer of CUSTOMER_SPECS) {
    for (let i = 1; i <= 20; i += 1) {
      const stationIdx = (i - 1) % 3;
      const station = STATION_SPECS[stationIdx]!;
      const street = station.streets[(i + customer.id) % station.streets.length]!;
      const num = String(i).padStart(2, '0');
      branches.push({
        id,
        customer_id: customer.id,
        name: `Chi nhánh ${customer.alias}-${station.code}-${num}`,
        address: `Số ${10 + i * 3} ${street}`,
        type: i % 2 === 1 ? 'ONSITE' : 'OFFSITE',
        cit_company: null,
        latitude: null,
        longitude: null,
        version: 1,
        created_at: seededAt,
        updated_at: seededAt,
      });
      id += 1;
    }
  }
  return branches;
}

function buildSlaLevels(seededAt: string): SlaLevelDto[] {
  const specs = [
    { id: 1, name: 'Service Level A', response: 1, handling: 3, tat: 4 },
    { id: 2, name: 'Service Level B', response: 2, handling: 4, tat: 6 },
    { id: 3, name: 'Service Level C', response: 2, handling: 6, tat: 8 },
    { id: 4, name: 'Service Level D', response: 4, handling: 8, tat: 12 },
  ];
  return specs.map((s) => ({
    id: s.id,
    name: s.name,
    active: true,
    commitments: {
      without_part: {
        id: s.id,
        sla_level_id: s.id,
        with_part: false,
        response_hours: s.response,
        handling_hours: s.handling,
        tat_hours: s.tat,
        early_arrival_warn_minutes: null,
        version: 1,
        created_at: seededAt,
        updated_at: seededAt,
      },
      with_part: null,
    },
    created_at: seededAt,
    updated_at: seededAt,
  }));
}

function buildCatalogs(seededAt: string): CatalogItemDto[] {
  const rows: Array<Omit<CatalogItemDto, 'id' | 'created_at' | 'updated_at'>> = [
    {
      group: 'EQUIPMENT_STATUS',
      code: 'IN_USE',
      parent_code: null,
      label_vi: 'Đang sử dụng',
      label_en: 'In Use',
      sort: 1,
      active: true,
    },
    {
      group: 'EQUIPMENT_STATUS',
      code: 'SUSPENDED_SERVICE',
      parent_code: null,
      label_vi: 'Tạm ngưng dịch vụ',
      label_en: 'Suspended Service',
      sort: 2,
      active: true,
    },
    {
      group: 'SERVICE_STATUS',
      code: 'IN_SERVICE',
      parent_code: null,
      label_vi: 'Trong dịch vụ',
      label_en: 'In Service',
      sort: 1,
      active: true,
    },
    {
      group: 'SERVICE_STATUS',
      code: 'OUT_OF_SERVICE',
      parent_code: null,
      label_vi: 'Ngoài dịch vụ',
      label_en: 'Out of Service',
      sort: 2,
      active: true,
    },
    {
      group: 'BRANCH_TYPE',
      code: 'ONSITE',
      parent_code: null,
      label_vi: 'Tại chi nhánh',
      label_en: 'Onsite',
      sort: 1,
      active: true,
    },
    {
      group: 'BRANCH_TYPE',
      code: 'OFFSITE',
      parent_code: null,
      label_vi: 'Ngoài chi nhánh',
      label_en: 'Offsite',
      sort: 2,
      active: true,
    },
    {
      group: 'GENDER',
      code: 'MALE',
      parent_code: null,
      label_vi: 'Nam',
      label_en: 'Male',
      sort: 1,
      active: true,
    },
    {
      group: 'GENDER',
      code: 'FEMALE',
      parent_code: null,
      label_vi: 'Nữ',
      label_en: 'Female',
      sort: 2,
      active: true,
    },
    {
      group: 'OS',
      code: 'WIN10',
      parent_code: null,
      label_vi: 'Windows 10',
      label_en: 'Windows 10',
      sort: 1,
      active: true,
    },
    {
      group: 'OS',
      code: 'WIN7',
      parent_code: null,
      label_vi: 'Windows 7',
      label_en: 'Windows 7',
      sort: 2,
      active: false,
    },
    {
      group: 'EQUIPMENT_TYPE',
      code: 'VTM',
      parent_code: null,
      label_vi: 'VTM',
      label_en: 'VTM',
      sort: 1,
      active: true,
    },
    {
      group: 'EQUIPMENT_TYPE',
      code: 'ATM',
      parent_code: null,
      label_vi: 'ATM',
      label_en: 'ATM',
      sort: 2,
      active: true,
    },
    {
      group: 'EQUIPMENT_TYPE',
      code: 'CDM',
      parent_code: null,
      label_vi: 'CDM',
      label_en: 'CDM',
      sort: 3,
      active: true,
    },
    {
      group: 'EQUIPMENT_TYPE',
      code: 'CRS',
      parent_code: null,
      label_vi: 'CRS',
      label_en: 'CRS',
      sort: 4,
      active: true,
    },
  ];
  return rows.map((row, idx) => ({
    ...row,
    id: idx + 1,
    created_at: seededAt,
    updated_at: seededAt,
  }));
}

function buildUsers(seededAt: string): UserDto[] {
  const baseUsers: UserDto[] = MOCK_ACCOUNTS.map((acc) => ({
    ...acc.user,
    roles: [...acc.user.roles],
    station_ids: [...acc.user.station_ids],
    created_at: seededAt,
    updated_at: seededAt,
  }));

  const extraEngineers: Array<{
    username: string;
    full_name: string;
    station_id: number;
  }> = [
    { username: 'ktv.mb3', full_name: 'KTV Miền Bắc 3', station_id: 1 },
    { username: 'ktv.mb4', full_name: 'KTV Miền Bắc 4', station_id: 1 },
    { username: 'ktv.mb5', full_name: 'KTV Miền Bắc 5', station_id: 1 },
    { username: 'ktv.mt1', full_name: 'KTV Miền Trung 1', station_id: 2 },
    { username: 'ktv.mt2', full_name: 'KTV Miền Trung 2', station_id: 2 },
    { username: 'ktv.mt3', full_name: 'KTV Miền Trung 3', station_id: 2 },
    { username: 'ktv.mt4', full_name: 'KTV Miền Trung 4', station_id: 2 },
    { username: 'ktv.mt5', full_name: 'KTV Miền Trung 5', station_id: 2 },
    { username: 'ktv.mn1', full_name: 'KTV Miền Nam 1', station_id: 3 },
    { username: 'ktv.mn2', full_name: 'KTV Miền Nam 2', station_id: 3 },
    { username: 'ktv.mn3', full_name: 'KTV Miền Nam 3', station_id: 3 },
    { username: 'ktv.mn4', full_name: 'KTV Miền Nam 4', station_id: 3 },
    { username: 'ktv.mn5', full_name: 'KTV Miền Nam 5', station_id: 3 },
  ];

  let nextId = baseUsers.length + 1;
  for (const eng of extraEngineers) {
    baseUsers.push({
      id: nextId,
      username: eng.username,
      full_name: eng.full_name,
      email: `${eng.username}@example.com`,
      phone: maskedPhone(100 + nextId),
      locale: 'vi',
      must_change_password: false,
      locked: false,
      all_stations: false,
      team_id: null,
      customer_id: null,
      last_login_at: null,
      roles: ['ENG'],
      station_ids: [eng.station_id],
      version: 1,
      created_at: seededAt,
      updated_at: seededAt,
    });
    nextId += 1;
  }
  return baseUsers;
}

function buildEquipment(
  stations: readonly StationDto[],
  customers: readonly StoredCustomer[],
  branches: readonly BranchDto[],
  slaLevels: readonly SlaLevelDto[],
  seededAt: string,
): EquipmentListItemDto[] {
  const equipment: EquipmentListItemDto[] = [];
  const slaById = new Map(slaLevels.map((s) => [s.id, s]));
  let eqId = 1;
  const typeCounters: Record<string, number> = { VTM: 0, ATM: 0, CDM: 0, CRS: 0 };

  for (const station of stations) {
    const stationSpec = STATION_SPECS.find((s) => s.id === station.id)!;
    const regionTag = `-${stationSpec.code}-`;
    for (let i = 0; i < 20; i += 1) {
      const eqType = EQUIPMENT_TYPES[i % EQUIPMENT_TYPES.length]!;
      const customer = customers[i % customers.length]!;
      const custRegionBranches = branches.filter(
        (b) => b.customer_id === customer.id && b.name.includes(regionTag),
      );
      const branch = custRegionBranches[i % custRegionBranches.length]!;

      const nextCount = (typeCounters[eqType] ?? 0) + 1;
      typeCounters[eqType] = nextCount;
      const serialNo =
        eqId === DEMO_EQUIPMENT.A_VTM
          ? 'VTM-001'
          : `${eqType}-${String(nextCount).padStart(3, '0')}`;
      const terminalNo = eqId === DEMO_EQUIPMENT.A_VTM ? '0001' : String(eqId).padStart(4, '0');
      const models = SYNTHETIC_MODELS[eqType];
      const model = models[i % models.length]!;
      const resolvedSlaLevelId = eqId === DEMO_EQUIPMENT.A_VTM ? 1 : (i % 4) + 1;
      const slaLevel = slaById.get(resolvedSlaLevelId) ?? null;
      const warrantyYear = i % 3 === 0 ? 2027 : 2028;
      const warrantyMonth = String((i % 12) + 1).padStart(2, '0');

      equipment.push({
        id: eqId,
        serial_no: serialNo,
        terminal_no: terminalNo,
        equipment_type: eqType,
        equipment_line: null,
        model,
        manufacturer: null,
        distributor: null,
        customer_id: customer.id,
        customer: { id: customer.id, name: customer.name },
        branch_id: branch.id,
        branch: { id: branch.id, name: branch.name, address: branch.address },
        station_id: station.id,
        station: { id: station.id, name: station.name },
        equipment_status: 'IN_USE',
        service_status: 'IN_SERVICE',
        sla_level_id: slaLevel ? slaLevel.id : null,
        sla_level: slaLevel ? { id: slaLevel.id, name: slaLevel.name } : null,
        contract_no: null,
        install_date: null,
        service_date: null,
        relocation_date: null,
        manufacture_date: null,
        ship_date: null,
        warranty_start: null,
        warranty_end: `${warrantyYear}-${warrantyMonth}-28`,
        software_version: null,
        firmware_version: null,
        os: 'WIN10',
        os_version: null,
        note: null,
        has_bios_password: false,
        module_count: 0,
        version: 1,
        created_at: seededAt,
        updated_at: seededAt,
      });
      eqId += 1;
    }
  }
  return equipment;
}

interface BuildTicketSpec {
  id: number;
  equipment: EquipmentListItemDto;
  status: TicketStatus;
  source: TicketSource;
  ticketType: TicketType;
  engineer: UserDto | null;
  callInMs: number;
  seededMs: number;
  slmAppointmentMs: number | null;
  receivingOverrideMs?: number;
  tmsClosedMs?: number | null;
  tower?: TicketTower | null;
  faultLevel?: number | null;
  faultDescription: string;
  referenceNo: string | null;
  emailMessageId: number | null;
  slaTatHours: number | null;
  customerSignatureStage: 'BEFORE_SUBMIT' | 'AT_APPROVAL' | 'BOTH';
  includeFieldSigns: boolean;
  includeApprovalSign?: boolean;
  includePart?: boolean;
  includePhoto?: boolean;
  faultCause?: FaultCause;
  solutionStatus?: FieldSolutionStatus;
  satisfaction?: number | null;
  reviewComment?: string | null;
  customerReviewComment?: string | null;
  rejectNote?: string | null;
  discardNote?: string | null;
  problemDescription?: string;
  serviceDetails?: string;
  nextSignId: () => number;
  nextPartId: () => number;
  nextFileId: () => number;
  existingTickets: readonly StoredTicket[];
}

function createStoredTicket(spec: BuildTicketSpec): StoredTicket {
  const clamp = (ms: number) => Math.min(ms, spec.seededMs);
  const callInMs = clamp(spec.callInMs);
  const ticketNo = nextTicketNo(spec.existingTickets, new Date(callInMs));

  const statusOrder: TicketStatus[] = [
    'NEW',
    'ASSIGN',
    'RECEIVING',
    'STARTOFF',
    'ARRIVED',
    'SOLVING',
    'SOLVED',
    'APPROVAL',
    'SUCCESS',
  ];

  const reached = (target: TicketStatus): boolean => {
    if (spec.status === 'REJECTED') {
      return target !== 'SUCCESS';
    }
    if (spec.status === 'DISCARD') {
      return target === 'NEW';
    }
    return statusOrder.indexOf(spec.status) >= statusOrder.indexOf(target);
  };

  const assignedMs = reached('ASSIGN') ? clamp(callInMs + 10 * 60_000) : null;
  const receivingMs = reached('RECEIVING')
    ? clamp(spec.receivingOverrideMs ?? callInMs + 20 * 60_000)
    : null;
  const setoffMs = reached('STARTOFF') ? clamp((receivingMs ?? callInMs) + 15 * 60_000) : null;
  const arriveMs = reached('ARRIVED') ? clamp((setoffMs ?? callInMs) + 25 * 60_000) : null;
  const startMs = reached('SOLVING') ? clamp((arriveMs ?? callInMs) + 10 * 60_000) : null;
  const completionMs = reached('SOLVED') ? clamp((startMs ?? callInMs) + 45 * 60_000) : null;
  const submittedMs = reached('APPROVAL') ? clamp((completionMs ?? callInMs) + 15 * 60_000) : null;
  const approvedMs =
    spec.status === 'SUCCESS' ? clamp((submittedMs ?? callInMs) + 30 * 60_000) : null;
  const rejectedMs =
    spec.status === 'REJECTED' ? clamp((submittedMs ?? callInMs) + 25 * 60_000) : null;
  const discardedMs = spec.status === 'DISCARD' ? clamp(callInMs + 30 * 60_000) : null;

  const isNorth = spec.equipment.station_id === 1;
  const coordUserId = isNorth ? 2 : 1;
  const coordUserName = isNorth ? 'Điều phối viên Miền Bắc' : 'Quản trị viên';

  const steps: TicketStep[] = [
    {
      status: 'NEW',
      at: isoAt(callInMs),
      user_id: spec.source === 'EMAIL' ? null : coordUserId,
      user_name: spec.source === 'EMAIL' ? null : coordUserName,
      source: spec.source === 'EMAIL' ? 'SYSTEM' : 'WEB',
      note: null,
    },
  ];

  if (assignedMs !== null && spec.engineer) {
    steps.push({
      status: 'ASSIGN',
      at: isoAt(assignedMs),
      user_id: coordUserId,
      user_name: coordUserName,
      source: 'WEB',
      note: null,
    });
  }
  if (receivingMs !== null && spec.engineer) {
    steps.push({
      status: 'RECEIVING',
      at: isoAt(receivingMs),
      user_id: spec.engineer.id,
      user_name: spec.engineer.full_name,
      source: 'APP',
      note: null,
    });
  }
  if (setoffMs !== null && spec.engineer) {
    steps.push({
      status: 'STARTOFF',
      at: isoAt(setoffMs),
      user_id: spec.engineer.id,
      user_name: spec.engineer.full_name,
      source: 'APP',
      note: null,
    });
  }
  if (arriveMs !== null && spec.engineer) {
    steps.push({
      status: 'ARRIVED',
      at: isoAt(arriveMs),
      user_id: spec.engineer.id,
      user_name: spec.engineer.full_name,
      source: 'APP',
      note: null,
    });
  }
  if (startMs !== null && spec.engineer) {
    steps.push({
      status: 'SOLVING',
      at: isoAt(startMs),
      user_id: spec.engineer.id,
      user_name: spec.engineer.full_name,
      source: 'APP',
      note: null,
    });
  }
  if (completionMs !== null && spec.engineer) {
    steps.push({
      status: 'SOLVED',
      at: isoAt(completionMs),
      user_id: spec.engineer.id,
      user_name: spec.engineer.full_name,
      source: 'APP',
      note: null,
    });
  }
  if (submittedMs !== null && spec.engineer) {
    steps.push({
      status: 'APPROVAL',
      at: isoAt(submittedMs),
      user_id: spec.engineer.id,
      user_name: spec.engineer.full_name,
      source: 'APP',
      note: null,
    });
  }
  if (rejectedMs !== null) {
    steps.push({
      status: 'REJECTED',
      at: isoAt(rejectedMs),
      user_id: coordUserId,
      user_name: coordUserName,
      source: 'WEB',
      note: spec.rejectNote ?? 'Cần bổ sung chi tiết xử lý',
    });
  }
  if (approvedMs !== null) {
    const isBankSign = spec.customerSignatureStage === 'BOTH';
    steps.push({
      status: 'SUCCESS',
      at: isoAt(approvedMs),
      user_id: isBankSign ? 5 : coordUserId,
      user_name: isBankSign ? 'Người ký Ngân hàng A' : coordUserName,
      source: 'WEB',
      note: null,
    });
  }
  if (discardedMs !== null) {
    steps.push({
      status: 'DISCARD',
      at: isoAt(discardedMs),
      user_id: coordUserId,
      user_name: coordUserName,
      source: 'WEB',
      note: spec.discardNote ?? 'Chi nhánh xác nhận máy đã tự hoạt động lại',
    });
  }

  const hasProcessed = reached('SOLVED');
  const submissionNo = reached('APPROVAL') ? 1 : 0;

  const signs: TicketSign[] = [];
  if (spec.includeFieldSigns && completionMs !== null && spec.engineer) {
    // Field signs recorded at SOLVED before first submission carry submission_no = 0
    signs.push({
      id: spec.nextSignId(),
      stage: 'SOLVED',
      signer_type: 'ENG',
      submission_no: 0,
      signer_name: spec.engineer.full_name,
      signer_phone: spec.engineer.phone,
      signer_position: 'Kỹ thuật viên',
      path_d: SAMPLE_SIGN_PATH_ENG,
      signed_at: isoAt(clamp(completionMs + 3 * 60_000)),
      invalidated_at: null,
    });
    signs.push({
      id: spec.nextSignId(),
      stage: 'SOLVED',
      signer_type: 'CUSTOMER',
      submission_no: 0,
      signer_name: `Cán bộ chi nhánh ${spec.id}`,
      signer_phone: maskedPhone(400 + spec.id),
      signer_position: 'Giao dịch viên',
      path_d: SAMPLE_SIGN_PATH_CUSTOMER,
      signed_at: isoAt(clamp(completionMs + 5 * 60_000)),
      invalidated_at: null,
    });
  }

  if (spec.includeApprovalSign && approvedMs !== null) {
    signs.push({
      id: spec.nextSignId(),
      stage: 'APPROVAL',
      signer_type: 'CUSTOMER',
      submission_no: submissionNo,
      signer_name: `Đại diện ${spec.equipment.customer.name}`,
      signer_phone: maskedPhone(500 + spec.id),
      signer_position: 'Quản lý dịch vụ',
      path_d: SAMPLE_SIGN_PATH_CUSTOMER,
      signed_at: isoAt(approvedMs),
      invalidated_at: null,
    });
  }

  const parts: TicketPart[] = [];
  if (spec.includePart) {
    const sample = SPAREPART_SAMPLES[spec.id % SPAREPART_SAMPLES.length]!;
    parts.push({
      id: spec.nextPartId(),
      kind: 'REPLACE',
      sparepart_code: sample.code,
      description: sample.description,
      serial_no: `SP-${String(spec.id).padStart(4, '0')}`,
      qty: 1,
      module_level: sample.module_level,
    });
  }

  const files = spec.includePhoto
    ? [{ id: spec.nextFileId(), kind: 'PHOTO' as const, sample: 'anh-1' as const }]
    : [];

  const contactName = `Cán bộ chi nhánh ${String(spec.id).padStart(2, '0')}`;
  const needsTower = missingCreateFields(
    {
      equipment_id: spec.equipment.id,
      station_id: spec.equipment.station_id,
      contact_name: contactName,
      ticket_type: spec.ticketType,
      fault_description: spec.faultDescription,
      equipment_type: spec.equipment.equipment_type,
      tower: null,
    },
    { manual: false },
  ).includes('tower');

  return {
    id: spec.id,
    ticket_no: ticketNo,
    status: spec.status,
    source: spec.source,
    ticket_type: spec.ticketType,
    customer_id: spec.equipment.customer_id,
    customer_name: spec.equipment.customer.name,
    station_id: spec.equipment.station_id,
    branch_id: spec.equipment.branch_id,
    branch_name: spec.equipment.branch?.name ?? '',
    branch_address: spec.equipment.branch?.address ?? '',
    equipment_id: spec.equipment.id,
    equipment_type: spec.equipment.equipment_type,
    terminal_no: spec.equipment.terminal_no,
    serial_no: spec.equipment.serial_no,
    warranty_end: spec.equipment.warranty_end,
    commit_tat_hours: spec.ticketType === TICKET_TYPE.CORRECTIVE ? spec.slaTatHours : null,
    submission_no: submissionNo,
    reference_no: spec.referenceNo,
    contact_name: contactName,
    contact_phone: maskedPhone(200 + spec.id),
    tower: spec.tower !== undefined ? spec.tower : needsTower ? 'LEFT' : null,
    fault_level:
      spec.faultLevel !== undefined
        ? spec.faultLevel
        : spec.ticketType === TICKET_TYPE.CORRECTIVE
          ? spec.source === 'EMAIL' && spec.status === 'NEW'
            ? 3
            : (spec.id % 3) + 1
          : null,
    fault_description: spec.faultDescription,
    call_in_time: isoAt(callInMs),
    slm_appointment_time:
      spec.slmAppointmentMs !== null ? isoAt(clamp(spec.slmAppointmentMs)) : null,
    cit_appointment_time: null,
    email_message_id: spec.emailMessageId,
    engineer_id: spec.engineer?.id ?? null,
    engineer_name: spec.engineer?.full_name ?? null,
    tms_closed_at:
      spec.tmsClosedMs !== undefined && spec.tmsClosedMs !== null
        ? isoAt(clamp(spec.tmsClosedMs))
        : null,
    assigned_at: assignedMs !== null ? isoAt(assignedMs) : null,
    receiving_time: receivingMs !== null ? isoAt(receivingMs) : null,
    setoff_time: setoffMs !== null ? isoAt(setoffMs) : null,
    arrive_time: arriveMs !== null ? isoAt(arriveMs) : null,
    start_time: startMs !== null ? isoAt(startMs) : null,
    completion_time: completionMs !== null ? isoAt(completionMs) : null,
    submitted_at: submittedMs !== null ? isoAt(submittedMs) : null,
    approved_at: approvedMs !== null ? isoAt(approvedMs) : null,
    problem_description: hasProcessed
      ? (spec.problemDescription ?? PROBLEM_DESCRIPTIONS[spec.id % PROBLEM_DESCRIPTIONS.length]!)
      : null,
    service_details: hasProcessed
      ? (spec.serviceDetails ?? SERVICE_DETAILS[spec.id % SERVICE_DETAILS.length]!)
      : null,
    fault_cause: hasProcessed
      ? (spec.faultCause ?? FAULT_CAUSES[spec.id % FAULT_CAUSES.length]!)
      : null,
    solution_status: hasProcessed
      ? (spec.solutionStatus ?? FIELD_SOLUTION_STATUSES[spec.id % FIELD_SOLUTION_STATUSES.length]!)
      : null,
    parts,
    files,
    signs,
    satisfaction: spec.satisfaction ?? null,
    customer_review_comment: spec.customerReviewComment ?? null,
    review_comment: spec.reviewComment ?? null,
    steps,
    log: [],
    dup_flags: spec.id === 14 ? ['CANH_BAO_LAP'] : [],
  };
}

export function seedData(seededAt: string): MockData {
  const rng = createRng(MOCK_SEED);
  const seededMs = Date.parse(seededAt);
  if (Number.isNaN(seededMs)) {
    throw new RangeError(`Invalid seededAt timestamp: ${seededAt}`);
  }

  const stations = buildStations(seededAt);
  const customers = buildCustomers(seededAt);
  const branches = buildBranches(seededAt);
  const slaLevels = buildSlaLevels(seededAt);
  const catalogs = buildCatalogs(seededAt);
  const users = buildUsers(seededAt);
  const equipment = buildEquipment(stations, customers, branches, slaLevels, seededAt);

  const slaById = new Map(slaLevels.map((s) => [s.id, s]));
  const custById = new Map(customers.map((c) => [c.id, c]));
  const eqById = new Map(equipment.map((e) => [e.id, e]));
  const userById = new Map(users.map((u) => [u.id, u]));

  const northEqs = equipment.filter((e) => e.station_id === 1);
  const centralEqs = equipment.filter((e) => e.station_id === 2);
  const southEqs = equipment.filter((e) => e.station_id === 3);

  const northEngs = users.filter((u) => u.roles.includes('ENG') && u.station_ids.includes(1));
  const centralEngs = users.filter((u) => u.roles.includes('ENG') && u.station_ids.includes(2));
  const southEngs = users.filter((u) => u.roles.includes('ENG') && u.station_ids.includes(3));

  const ktvMb1 = userById.get(3)!;
  const ktvMb2 = userById.get(4)!;
  const vtm001 = eqById.get(DEMO_EQUIPMENT.A_VTM)!;
  const northBankA = northEqs.filter((e) => e.customer_id === 1);
  const northBankB = northEqs.filter((e) => e.customer_id === 2);
  const northBankC = northEqs.filter((e) => e.customer_id === 3);

  let signSeq = 1;
  let partSeq = 1;
  let fileSeq = 1;
  const nextSignId = () => signSeq++;
  const nextPartId = () => partSeq++;
  const nextFileId = () => fileSeq++;

  const tickets: StoredTicket[] = [];
  const tatOf = (eq: EquipmentListItemDto): number | null => {
    if (eq.sla_level_id === null) {
      return null;
    }
    return slaById.get(eq.sla_level_id)?.commitments.without_part?.tat_hours ?? null;
  };
  const stageOf = (eq: EquipmentListItemDto) => custById.get(eq.customer_id)!.signature_stage;

  const pushTicket = (
    partial: Omit<
      BuildTicketSpec,
      | 'seededMs'
      | 'slaTatHours'
      | 'customerSignatureStage'
      | 'nextSignId'
      | 'nextPartId'
      | 'nextFileId'
      | 'existingTickets'
    >,
  ): StoredTicket => {
    const t = createStoredTicket({
      ...partial,
      seededMs,
      slaTatHours: tatOf(partial.equipment),
      customerSignatureStage: stageOf(partial.equipment),
      nextSignId,
      nextPartId,
      nextFileId,
      existingTickets: tickets,
    });
    tickets.push(t);
    return t;
  };

  // --- Guaranteed North fixtures (IDs 1..6 match DEMO_TICKETS) ---

  // 1: A_APPROVAL_1 (Ngân hàng A, APPROVAL, ktv.mb1, valid field signs)
  pushTicket({
    id: DEMO_TICKETS.A_APPROVAL_1,
    equipment: vtm001,
    status: 'APPROVAL',
    source: 'EMAIL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: ktvMb1,
    callInMs: seededMs - 2 * DAY_MS - 3 * HOUR_MS,
    slmAppointmentMs: null,
    tower: 'LEFT',
    faultDescription: FAULT_DESCRIPTIONS[0],
    referenceNo: 'INC202612120001',
    emailMessageId: 6,
    includeFieldSigns: true,
    includePart: true,
    includePhoto: true,
    faultCause: 'THF',
    solutionStatus: 'SUSP',
  });

  // 2: A_APPROVAL_2 (Ngân hàng A, APPROVAL, ktv.mb2, valid field signs)
  pushTicket({
    id: DEMO_TICKETS.A_APPROVAL_2,
    equipment: northBankA[1]!,
    status: 'APPROVAL',
    source: 'EMAIL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: ktvMb2,
    callInMs: seededMs - 3 * DAY_MS - 2 * HOUR_MS,
    slmAppointmentMs: null,
    faultDescription: FAULT_DESCRIPTIONS[1],
    referenceNo: 'INC202612110002',
    emailMessageId: 7,
    includeFieldSigns: true,
    includePhoto: true,
    faultCause: 'CLI',
    solutionStatus: 'SWUP',
  });

  // 3: B_APPROVAL (Ngân hàng B, APPROVAL, ktv.mb1, valid field signs)
  pushTicket({
    id: DEMO_TICKETS.B_APPROVAL,
    equipment: northBankB[0]!,
    status: 'APPROVAL',
    source: 'MANUAL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: ktvMb1,
    callInMs: seededMs - 2 * DAY_MS - 1 * HOUR_MS,
    slmAppointmentMs: null,
    faultDescription: FAULT_DESCRIPTIONS[2],
    referenceNo: null,
    emailMessageId: null,
    includeFieldSigns: true,
    includePhoto: true,
    faultCause: 'TAC',
    solutionStatus: 'SWUP',
  });

  // 4: C_APPROVAL (Ngân hàng C, APPROVAL, ktv.mb2, AT_APPROVAL -> no field signs)
  pushTicket({
    id: DEMO_TICKETS.C_APPROVAL,
    equipment: northBankC[0]!,
    status: 'APPROVAL',
    source: 'EMAIL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: ktvMb2,
    callInMs: seededMs - 1 * DAY_MS - 4 * HOUR_MS,
    slmAppointmentMs: null,
    faultDescription: FAULT_DESCRIPTIONS[3],
    referenceNo: 'INC202612130004',
    emailMessageId: 8,
    includeFieldSigns: false,
    includePhoto: true,
    faultCause: 'TSP',
    solutionStatus: 'SWUP',
  });

  // 5: REJECTED_1 (Ngân hàng A, REJECTED, ktv.mb2, valid field signs, no appointment -> ktv.mb2 #1)
  pushTicket({
    id: DEMO_TICKETS.REJECTED_1,
    equipment: vtm001,
    status: 'REJECTED',
    source: 'EMAIL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: ktvMb2,
    callInMs: seededMs - 1 * DAY_MS - 3 * HOUR_MS,
    slmAppointmentMs: null,
    tower: 'RIGHT',
    faultDescription: FAULT_DESCRIPTIONS[4],
    referenceNo: 'INC202612130005',
    emailMessageId: 9,
    includeFieldSigns: true,
    includePhoto: true,
    faultCause: 'TNP',
    solutionStatus: 'SWUP',
    rejectNote: 'Vui lòng mô tả rõ bước kiểm tra đường truyền mạng',
  });

  // 6: NEW_FROM_EMAIL (Ngân hàng A, NEW, from email, fault_level=3, same day -> open non-overdue #1)
  pushTicket({
    id: DEMO_TICKETS.NEW_FROM_EMAIL,
    equipment: vtm001,
    status: 'NEW',
    source: 'EMAIL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: null,
    callInMs: seededMs - 1 * HOUR_MS,
    slmAppointmentMs: null,
    tower: 'LEFT',
    faultLevel: 3,
    faultDescription: FAULT_DESCRIPTIONS[0],
    referenceNo: 'INC202612140006',
    emailMessageId: 1,
    includeFieldSigns: false,
  });

  // 7: SOLVING of Bank A on VTM-001, ktv.mb1 with appointment #1 (same day, on time -> open non-overdue #2)
  pushTicket({
    id: 7,
    equipment: vtm001,
    status: 'SOLVING',
    source: 'MANUAL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: ktvMb1,
    callInMs: seededMs - 2 * HOUR_MS,
    slmAppointmentMs: seededMs - 1 * HOUR_MS,
    tower: 'LEFT',
    faultDescription: FAULT_DESCRIPTIONS[5],
    referenceNo: null,
    emailMessageId: null,
    includeFieldSigns: false,
  });

  // 8: ASSIGN of Bank A, ktv.mb1 with appointment #2 (different from #7), tms_closed_at != null, same day on time (#3)
  pushTicket({
    id: 8,
    equipment: northBankA[2]!,
    status: 'ASSIGN',
    source: 'EMAIL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: ktvMb1,
    callInMs: seededMs - 90 * 60_000,
    slmAppointmentMs: seededMs - 30 * 60_000,
    tmsClosedMs: seededMs - 20 * 60_000,
    faultDescription: FAULT_DESCRIPTIONS[6],
    referenceNo: 'INC202612140008',
    emailMessageId: 10,
    includeFieldSigns: false,
  });

  // 9: RECEIVING in North, ktv.mb2 without appointment (#2), OVERDUE #1 (received 6h ago, TAT 4h)
  const northTat4B = northBankB.find((e) => tatOf(e) === 4) ?? northBankB[0]!;
  pushTicket({
    id: 9,
    equipment: northTat4B,
    status: 'RECEIVING',
    source: 'PHONE',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: ktvMb2,
    callInMs: seededMs - 7 * HOUR_MS,
    slmAppointmentMs: null,
    receivingOverrideMs: seededMs - 6 * HOUR_MS - 30 * 60_000,
    faultDescription: FAULT_DESCRIPTIONS[1],
    referenceNo: null,
    emailMessageId: null,
    includeFieldSigns: false,
  });

  // 10: STARTOFF PM on VTM-001, ktv.mb2 without appointment (#3), ensures VTM-001 has both CM and PM
  pushTicket({
    id: 10,
    equipment: vtm001,
    status: 'STARTOFF',
    source: 'SCHEDULED',
    ticketType: TICKET_TYPE.PREVENTIVE,
    engineer: ktvMb2,
    callInMs: seededMs - 3 * HOUR_MS,
    slmAppointmentMs: null,
    tower: null,
    faultDescription: FAULT_DESCRIPTIONS[9],
    referenceNo: null,
    emailMessageId: null,
    includeFieldSigns: false,
  });

  // 11: ARRIVED in North, ktv.mb1, OVERDUE #2
  pushTicket({
    id: 11,
    equipment: vtm001,
    status: 'ARRIVED',
    source: 'EMAIL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: ktvMb1,
    callInMs: seededMs - 10 * HOUR_MS,
    slmAppointmentMs: null,
    receivingOverrideMs: seededMs - 9 * HOUR_MS,
    tower: 'LEFT',
    faultDescription: FAULT_DESCRIPTIONS[2],
    referenceNo: 'INC202612140011',
    emailMessageId: 11,
    includeFieldSigns: false,
  });

  // 12: SOLVING in North, ktv.mb3, OVERDUE #3
  pushTicket({
    id: 12,
    equipment: vtm001,
    status: 'SOLVING',
    source: 'MANUAL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: northEngs[2]!,
    callInMs: seededMs - 12 * HOUR_MS,
    slmAppointmentMs: null,
    receivingOverrideMs: seededMs - 11 * HOUR_MS,
    tower: 'RIGHT',
    faultDescription: FAULT_DESCRIPTIONS[7],
    referenceNo: null,
    emailMessageId: null,
    includeFieldSigns: false,
  });

  // 13: SOLVING in North, ktv.mb4, OVERDUE #4 (same day morning)
  pushTicket({
    id: 13,
    equipment: northBankA[3]!,
    status: 'SOLVING',
    source: 'MANUAL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: northEngs[3]!,
    callInMs: seededMs - 6 * HOUR_MS,
    slmAppointmentMs: null,
    receivingOverrideMs: seededMs - 5 * HOUR_MS - 30 * 60_000,
    faultDescription: FAULT_DESCRIPTIONS[8],
    referenceNo: null,
    emailMessageId: null,
    includeFieldSigns: false,
  });

  // 14..19: 6 SOLVED tickets in North (for page=2&page_size=5 pagination test)
  for (let i = 0; i < 6; i += 1) {
    const eq = i === 0 ? vtm001 : northEqs[(i + 4) % northEqs.length]!;
    const eng = northEngs[i % northEngs.length]!;
    pushTicket({
      id: 14 + i,
      equipment: eq,
      status: 'SOLVED',
      source: i % 2 === 0 ? 'EMAIL' : 'MANUAL',
      ticketType: TICKET_TYPE.CORRECTIVE,
      engineer: eng,
      callInMs: seededMs - (4 + i) * DAY_MS - (i + 1) * HOUR_MS,
      slmAppointmentMs: null,
      faultDescription: FAULT_DESCRIPTIONS[(i + 2) % FAULT_DESCRIPTIONS.length]!,
      referenceNo: i % 2 === 0 ? `INC202612${String(10 - i).padStart(2, '0')}00${14 + i}` : null,
      emailMessageId: null,
      includeFieldSigns: i % 2 === 0 && stageOf(eq) !== 'AT_APPROVAL',
    });
  }

  // 20..25: 6 SUCCESS tickets in North (only Bank A & Bank B so Bank C never reaches SUCCESS)
  const northBankAB = northEqs.filter((e) => e.customer_id === 1 || e.customer_id === 2);
  for (let i = 0; i < 6; i += 1) {
    const eq = i <= 1 ? vtm001 : northBankAB[(i + 2) % northBankAB.length]!;
    const eng = northEngs[(i + 1) % northEngs.length]!;
    const callInMs =
      i === 0 ? seededMs - 5 * HOUR_MS : seededMs - (7 + i * 3) * DAY_MS - 2 * HOUR_MS;
    pushTicket({
      id: 20 + i,
      equipment: eq,
      status: 'SUCCESS',
      source: i % 2 === 0 ? 'MANUAL' : 'EMAIL',
      ticketType: TICKET_TYPE.CORRECTIVE,
      engineer: eng,
      callInMs,
      slmAppointmentMs: null,
      faultDescription: FAULT_DESCRIPTIONS[(i + 3) % FAULT_DESCRIPTIONS.length]!,
      referenceNo: i % 2 === 1 ? `INC202611${String(20 + i).padStart(2, '0')}00${20 + i}` : null,
      emailMessageId: null,
      includeFieldSigns: stageOf(eq) !== 'AT_APPROVAL',
      includeApprovalSign: stageOf(eq) !== 'BEFORE_SUBMIT',
      satisfaction: (i % 3) + 1,
    });
  }

  // 26: NEW manual in North; 27: DISCARD in North
  pushTicket({
    id: 26,
    equipment: northBankB[2]!,
    status: 'NEW',
    source: 'MANUAL',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: null,
    callInMs: seededMs - 4 * HOUR_MS,
    slmAppointmentMs: null,
    faultDescription: FAULT_DESCRIPTIONS[3],
    referenceNo: null,
    emailMessageId: null,
    includeFieldSigns: false,
  });

  pushTicket({
    id: 27,
    equipment: northBankC[2]!,
    status: 'DISCARD',
    source: 'PHONE',
    ticketType: TICKET_TYPE.CORRECTIVE,
    engineer: null,
    callInMs: seededMs - 8 * DAY_MS,
    slmAppointmentMs: null,
    faultDescription: FAULT_DESCRIPTIONS[4],
    referenceNo: null,
    emailMessageId: null,
    includeFieldSigns: false,
  });

  // 28..36: 9 tickets in Central (station 2); SUCCESS uses Bank A signed by nganhang.a
  const centralBankA = centralEqs.filter((e) => e.customer_id === 1);
  const regionalStatuses: TicketStatus[] = [
    'NEW',
    'ASSIGN',
    'RECEIVING',
    'STARTOFF',
    'ARRIVED',
    'SOLVING',
    'SOLVED',
    'APPROVAL',
    'SUCCESS',
  ];
  for (let i = 0; i < 9; i += 1) {
    const st = regionalStatuses[i]!;
    const eq = st === 'SUCCESS' ? centralBankA[0]! : centralEqs[(i * 2) % centralEqs.length]!;
    const eng = st === 'NEW' ? null : centralEngs[i % centralEngs.length]!;
    const daysBack = rng.int(1, 25);
    pushTicket({
      id: 28 + i,
      equipment: eq,
      status: st,
      source: i % 2 === 0 ? 'EMAIL' : 'MANUAL',
      ticketType: i === 4 ? TICKET_TYPE.PREVENTIVE : TICKET_TYPE.CORRECTIVE,
      engineer: eng,
      callInMs: seededMs - daysBack * DAY_MS - rng.int(1, 6) * HOUR_MS,
      slmAppointmentMs: null,
      faultDescription: rng.pick(FAULT_DESCRIPTIONS),
      referenceNo: i % 2 === 0 ? `INC2026120100${28 + i}` : null,
      emailMessageId: null,
      includeFieldSigns: (st === 'APPROVAL' || st === 'SUCCESS') && stageOf(eq) !== 'AT_APPROVAL',
      includeApprovalSign: st === 'SUCCESS' && stageOf(eq) !== 'BEFORE_SUBMIT',
      satisfaction: st === 'SUCCESS' ? rng.int(1, 3) : null,
    });
  }

  // 37..45: 9 tickets in South (station 3); SUCCESS uses Bank A signed by nganhang.a
  const southBankA = southEqs.filter((e) => e.customer_id === 1);
  for (let i = 0; i < 9; i += 1) {
    const st = regionalStatuses[i]!;
    const eq = st === 'SUCCESS' ? southBankA[0]! : southEqs[(i * 2) % southEqs.length]!;
    const eng = st === 'NEW' ? null : southEngs[i % southEngs.length]!;
    const daysBack = rng.int(1, 25);
    pushTicket({
      id: 37 + i,
      equipment: eq,
      status: st,
      source: i % 2 === 0 ? 'EMAIL' : 'MANUAL',
      ticketType: i === 5 ? TICKET_TYPE.PREVENTIVE : TICKET_TYPE.CORRECTIVE,
      engineer: eng,
      callInMs: seededMs - daysBack * DAY_MS - rng.int(1, 6) * HOUR_MS,
      slmAppointmentMs: null,
      faultDescription: rng.pick(FAULT_DESCRIPTIONS),
      referenceNo: i % 2 === 0 ? `INC2026120200${37 + i}` : null,
      emailMessageId: null,
      includeFieldSigns: (st === 'APPROVAL' || st === 'SUCCESS') && stageOf(eq) !== 'AT_APPROVAL',
      includeApprovalSign: st === 'SUCCESS' && stageOf(eq) !== 'BEFORE_SUBMIT',
      satisfaction: st === 'SUCCESS' ? rng.int(1, 3) : null,
    });
  }

  // --- Build 20 synthetic emails ---
  const ticketById = new Map(tickets.map((t) => [t.id, t]));
  const emails: StoredEmail[] = [];

  const addLinkedEmail = (emailId: number, ticketId: number) => {
    const t = ticketById.get(ticketId)!;
    // Enforce bidirectional link between email and ticket
    t.email_message_id = emailId;
    t.source = 'EMAIL';
    if (t.steps[0]) {
      t.steps[0] = {
        ...t.steps[0],
        user_id: null,
        user_name: null,
        source: 'SYSTEM',
      };
    }
    const custSpec = CUSTOMER_SPECS.find((c) => c.id === t.customer_id)!;
    const content = buildAlertEmailContent({
      customerName: t.customer_name,
      customerEmailPrefix: custSpec.emailDomainPrefix,
      equipmentType: t.equipment_type,
      branchName: t.branch_name,
      branchAddress: t.branch_address,
      terminalNo: t.terminal_no,
      serialNo: t.serial_no,
      referenceNo: t.reference_no ?? `INC20261214${String(emailId).padStart(4, '0')}`,
      contactName: t.contact_name ?? 'Cán bộ chi nhánh',
      contactPhone: t.contact_phone ?? maskedPhone(300 + emailId),
      problem: t.fault_description,
      tower: t.tower,
      step: 'Assigned',
      receivedAt: t.call_in_time,
    });
    emails.push({
      id: emailId,
      station_id: t.station_id,
      sender: content.sender,
      subject: content.subject,
      body: content.body,
      received_at: t.call_in_time,
      state: 'DA_TAO_TICKET',
      ticket_id: t.id,
      ticket_no: t.ticket_no,
    });
  };

  const addQueueEmail = (
    emailId: number,
    stationId: number,
    customerId: number,
    state: EmailState,
    hoursAgo: number,
    reasonNote: string,
  ) => {
    const custSpec = CUSTOMER_SPECS.find((c) => c.id === customerId)!;
    const eq = equipment.find((e) => e.station_id === stationId && e.customer_id === customerId)!;
    const content = buildManualQueueEmailContent({
      customerName: custSpec.name,
      customerEmailPrefix: custSpec.emailDomainPrefix,
      branchName: eq.branch?.name ?? '',
      problem: FAULT_DESCRIPTIONS[emailId % FAULT_DESCRIPTIONS.length]!,
      reasonNote,
    });
    emails.push({
      id: emailId,
      station_id: stationId,
      sender: content.sender,
      subject: content.subject,
      body: content.body,
      received_at: isoAt(seededMs - hoursAgo * HOUR_MS),
      state,
      ticket_id: null,
      ticket_no: null,
    });
  };

  // Email 1 -> ticket 6 (NEW_FROM_EMAIL)
  addLinkedEmail(1, DEMO_TICKETS.NEW_FROM_EMAIL);
  // Emails 2..3 -> North HANG_DOI_TAY
  addQueueEmail(2, 1, 1, 'HANG_DOI_TAY', 2, 'Không khớp mẫu bảng 9 cột');
  addQueueEmail(3, 1, 2, 'HANG_DOI_TAY', 5, 'Thiếu mã thiết bị trong nội dung');
  // Emails 4..5 -> North CHO_XAC_NHAN
  addQueueEmail(4, 1, 1, 'CHO_XAC_NHAN', 3, 'Cần điều phối viên xác nhận trước khi tạo ticket');
  addQueueEmail(5, 1, 3, 'CHO_XAC_NHAN', 6, 'Chế độ hỗ trợ chờ xác nhận');
  // Emails 6..11 -> linked to North tickets
  addLinkedEmail(6, DEMO_TICKETS.A_APPROVAL_1);
  addLinkedEmail(7, DEMO_TICKETS.A_APPROVAL_2);
  addLinkedEmail(8, DEMO_TICKETS.C_APPROVAL);
  addLinkedEmail(9, DEMO_TICKETS.REJECTED_1);
  addLinkedEmail(10, 8);
  addLinkedEmail(11, 11);
  // Email 12 -> North BO_QUA
  addQueueEmail(12, 1, 2, 'BO_QUA', 14, 'Thư chuyển tiếp RE/FW bỏ qua');
  // Emails 13..15 -> Central
  addQueueEmail(13, 2, 1, 'HANG_DOI_TAY', 4, 'Không tìm thấy thiết bị tại trạm Miền Trung');
  addQueueEmail(14, 2, 2, 'CHO_XAC_NHAN', 9, 'Chờ xác nhận trạm Miền Trung');
  addLinkedEmail(15, 28);
  // Emails 16..20 -> South
  addQueueEmail(16, 3, 1, 'HANG_DOI_TAY', 3, 'Hàng đợi xử lý tay trạm Miền Nam');
  addQueueEmail(17, 3, 2, 'CHO_XAC_NHAN', 7, 'Chờ xác nhận trạm Miền Nam');
  addLinkedEmail(18, 37);
  addLinkedEmail(19, 39);
  addQueueEmail(20, 3, 3, 'BO_QUA', 18, 'Thư tự động lặp tại Miền Nam');

  return {
    session: null,
    counters: {
      ticket: tickets.length,
      email: emails.length,
      part: partSeq - 1,
      file: fileSeq - 1,
      sign: signSeq - 1,
    },
    users,
    userBranches: {},
    stations,
    catalogs,
    customers,
    branches,
    equipment,
    slaLevels,
    tickets,
    emails,
    idempotency: [],
  };
}
