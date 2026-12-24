import {
  ApiRequestError,
  createHttp,
  listBranches,
  listCandidates,
  listCatalog,
  listCustomers,
  listEquipment,
  listSlaLevels,
  listStations,
  listUsers,
  login,
} from '@vpm/api-client';
import type { BranchDto, CustomerDto, EquipmentListItemDto, SlaLevelDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD } from '../db/accounts';
import { mockDb } from '../db/store';
import { server } from '../node';

const http = createHttp({ baseUrl: 'http://localhost/api/v1' });

const CUSTOMER_DTO_KEYS = [
  'id',
  'name',
  'alias',
  'register_address',
  'email',
  'level',
  'active',
  'version',
  'created_at',
  'updated_at',
].sort();

async function signInAs(username: string): Promise<void> {
  const { user } = await login(http, { username, password: DEMO_PASSWORD });
  http.setCsrfToken(user.csrf_token);
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  http.setCsrfToken(null);
});

afterAll(() => {
  server.close();
});

describe('MSW org, customers, equipment, SLA, catalog handlers', () => {
  it('admin sees 3 stations, 18 users, 60 equipment DTOs (no prices), 3 CustomerDtos (no signature_stage), 20 branches, 4 SlaLevelDtos', async () => {
    await signInAs('admin');

    const stations = await listStations(http);
    expect(stations).toHaveLength(3);
    expect(stations.map((s) => s.id)).toEqual([1, 2, 3]);

    const users = await listUsers(http, { page_size: 50 });
    expect(users.total).toBe(18);
    expect(users.items).toHaveLength(18);

    const equipment = await listEquipment(http, { page_size: 100 });
    expect(equipment.total).toBe(60);
    expect(equipment.items).toHaveLength(60);
    const firstEq: EquipmentListItemDto | undefined = equipment.items[0];
    expect(firstEq).toBeDefined();
    expect(firstEq?.customer.name).toBeTruthy();
    expect(firstEq?.station.name).toBeTruthy();
    expect(firstEq?.branch?.name).toBeTruthy();
    expect(firstEq?.sla_level?.name).toBeTruthy();
    for (const eq of equipment.items) {
      expect(Object.hasOwn(eq, 'list_price')).toBe(false);
      expect(Object.hasOwn(eq, 'sales_price')).toBe(false);
      expect(Object.hasOwn(eq, 'settlement_price')).toBe(false);
      expect(Object.hasOwn(eq, 'cost_price')).toBe(false);
    }

    const customers = await listCustomers(http);
    expect(customers.total).toBe(3);
    expect(customers.items.map((c) => c.level)).toEqual(['VIP', 'MEDIUM', 'NORMAL']);
    for (const c of customers.items) {
      const dto: CustomerDto = c;
      expect(Object.keys(dto).sort()).toEqual(CUSTOMER_DTO_KEYS);
      expect(Object.hasOwn(dto, 'signature_stage')).toBe(false);
    }

    const branches: BranchDto[] = await listBranches(http, 1);
    expect(branches).toHaveLength(20);
    expect(branches[0]?.customer_id).toBe(1);
    expect(branches[0]?.created_at).toBeTruthy();

    const slaLevels: SlaLevelDto[] = await listSlaLevels(http);
    expect(slaLevels).toHaveLength(4);
    expect(slaLevels[0]?.commitments.without_part?.tat_hours).toBe(4);
    expect(slaLevels[0]?.commitments.with_part).toBeNull();
  });

  it('dieuphoi.mb sees 1 station, 20 equipment, 3 CustomerDtos with level and without signature_stage, 5 KTV candidates in North, 404 for South', async () => {
    await signInAs('dieuphoi.mb');

    const stations = await listStations(http);
    expect(stations).toHaveLength(1);
    expect(stations[0]?.id).toBe(1);

    const equipment = await listEquipment(http, { page_size: 100 });
    expect(equipment.total).toBe(20);
    expect(equipment.items.every((e) => e.station_id === 1 && e.station.id === 1)).toBe(true);

    const customers = await listCustomers(http);
    expect(customers.total).toBe(3);
    expect(customers.items.map((c) => c.level)).toEqual(['VIP', 'MEDIUM', 'NORMAL']);
    for (const c of customers.items) {
      expect(Object.keys(c).sort()).toEqual(CUSTOMER_DTO_KEYS);
      expect(Object.hasOwn(c, 'signature_stage')).toBe(false);
    }

    const candidates = await listCandidates(http, { station_id: 1 });
    const ktvCandidates = candidates.filter(
      (c) => c.roles.includes('ENG') || c.roles.includes('TEAM_LEAD'),
    );
    expect(ktvCandidates).toHaveLength(5);

    await expect(listCandidates(http, { station_id: 3 })).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    } satisfies Partial<ApiRequestError>);
  });

  it('filters each customer/equipment query parameter individually and combined with contrasting control records, verifies page 2 exact IDs, and honors AbortSignal', async () => {
    await signInAs('admin');

    const db = mockDb.load();
    const seededAt = db.customers[0]!.created_at;
    db.customers.push({
      id: 99,
      name: 'Ngân hàng Chưa Phân Hạng',
      alias: null,
      register_address: 'Số 99 Đường Mẫu',
      email: null,
      level: null,
      active: false,
      version: 1,
      created_at: seededAt,
      updated_at: seededAt,
      signature_stage: 'BEFORE_SUBMIT',
    });
    // Target equipment with leading-zero codes, null branch/model/SLA, module_count=0
    db.equipment.push({
      id: 999,
      serial_no: '00999',
      terminal_no: '00099',
      equipment_type: 'ATM',
      equipment_line: 'ATM_LINE',
      model: null,
      manufacturer: null,
      distributor: null,
      customer_id: 99,
      customer: { id: 99, name: 'Ngân hàng Chưa Phân Hạng' },
      branch_id: null,
      branch: null,
      station_id: 1,
      station: { id: 1, name: 'Trạm Miền Bắc' },
      equipment_status: 'SUSPENDED_SERVICE',
      service_status: 'OUT_OF_SERVICE',
      sla_level_id: null,
      sla_level: null,
      contract_no: '0077',
      install_date: null,
      service_date: null,
      relocation_date: null,
      manufacture_date: null,
      ship_date: null,
      warranty_start: null,
      warranty_end: null,
      software_version: null,
      firmware_version: null,
      os: null,
      os_version: null,
      note: null,
      has_bios_password: false,
      module_count: 0,
      version: 1,
      created_at: seededAt,
      updated_at: seededAt,
    });
    // Contrasting control equipment: non-zero modules, non-leading-zero codes ('999', '99', '77'), different type/line/branch/status/SLA
    db.equipment.push({
      id: 998,
      serial_no: '999',
      terminal_no: '99',
      equipment_type: 'VTM',
      equipment_line: 'VTM_LINE',
      model: 'VPM-V998',
      manufacturer: null,
      distributor: null,
      customer_id: 1,
      customer: { id: 1, name: 'Ngân hàng A' },
      branch_id: 1,
      branch: { id: 1, name: 'Chi nhánh NHA-MB-01', address: 'Số 13 Đường Mẫu' },
      station_id: 1,
      station: { id: 1, name: 'Trạm Miền Bắc' },
      equipment_status: 'IN_USE',
      service_status: 'IN_SERVICE',
      sla_level_id: 2,
      sla_level: { id: 2, name: 'Service Level B' },
      contract_no: '77',
      install_date: null,
      service_date: null,
      relocation_date: null,
      manufacture_date: null,
      ship_date: null,
      warranty_start: null,
      warranty_end: null,
      software_version: null,
      firmware_version: null,
      os: 'WIN10',
      os_version: null,
      note: null,
      has_bios_password: false,
      module_count: 3,
      version: 1,
      created_at: seededAt,
      updated_at: seededAt,
    });
    db.slaLevels.push({
      id: 99,
      name: 'Service Level Trống',
      active: false,
      commitments: {
        without_part: null,
        with_part: null,
      },
      created_at: seededAt,
      updated_at: seededAt,
    });
    mockDb.save(db);

    // Customers: individual active=false, active=true, q with alias=null, and page 2 exact IDs
    const inactiveCustomers = await listCustomers(http, { active: false });
    expect(inactiveCustomers.total).toBe(1);
    expect(inactiveCustomers.items.map((c) => c.id)).toEqual([99]);
    expect(inactiveCustomers.items[0]?.alias).toBeNull();
    expect(inactiveCustomers.items[0]?.level).toBeNull();
    expect(Object.hasOwn(inactiveCustomers.items[0]!, 'signature_stage')).toBe(false);

    const activeCustomers = await listCustomers(http, { active: true });
    expect(activeCustomers.total).toBe(3);
    expect(activeCustomers.items.map((c) => c.id)).toEqual([1, 2, 3]);

    const searchedNullAlias = await listCustomers(http, { q: 'Chưa Phân Hạng' });
    expect(searchedNullAlias.total).toBe(1);
    expect(searchedNullAlias.items.map((c) => c.id)).toEqual([99]);

    const customersPage2 = await listCustomers(http, { page: 2, page_size: 2 });
    expect(customersPage2.total).toBe(4);
    expect(customersPage2.items.map((c) => c.id)).toEqual([3, 99]);

    // COORD also sees level=null without signature_stage
    await signInAs('dieuphoi.mb');
    const coordInactive = await listCustomers(http, { active: false });
    expect(coordInactive.total).toBe(1);
    expect(coordInactive.items[0]?.level).toBeNull();
    expect(Object.hasOwn(coordInactive.items[0]!, 'signature_stage')).toBe(false);

    await signInAs('admin');

    // Equipment: test EACH filter individually against the contrasting control record (998 vs 999 + 60 seeded)
    const bySerial = await listEquipment(http, { serial_no: '00999' });
    expect(bySerial.total).toBe(1);
    expect(bySerial.items.map((e) => e.id)).toEqual([999]);

    const byTerminal = await listEquipment(http, { terminal_no: '00099' });
    expect(byTerminal.total).toBe(1);
    expect(byTerminal.items.map((e) => e.id)).toEqual([999]);

    const byContract = await listEquipment(http, { contract_no: '0077' });
    expect(byContract.total).toBe(1);
    expect(byContract.items.map((e) => e.id)).toEqual([999]);

    const byType = await listEquipment(http, { equipment_type: 'VTM', page_size: 100 });
    expect(byType.items.every((e) => e.equipment_type === 'VTM')).toBe(true);
    expect(byType.items.some((e) => e.id === 998)).toBe(true);
    expect(byType.items.some((e) => e.id === 999)).toBe(false);

    const byLineAtm = await listEquipment(http, { equipment_line: 'ATM_LINE' });
    expect(byLineAtm.total).toBe(1);
    expect(byLineAtm.items.map((e) => e.id)).toEqual([999]);

    const byLineVtm = await listEquipment(http, { equipment_line: 'VTM_LINE' });
    expect(byLineVtm.total).toBe(1);
    expect(byLineVtm.items.map((e) => e.id)).toEqual([998]);

    const byStation = await listEquipment(http, { station_id: 2, page_size: 100 });
    expect(byStation.total).toBe(20);
    expect(byStation.items.every((e) => e.station_id === 2)).toBe(true);

    const byCustomer = await listEquipment(http, { customer_id: 99 });
    expect(byCustomer.total).toBe(1);
    expect(byCustomer.items.map((e) => e.id)).toEqual([999]);

    const byBranch = await listEquipment(http, { branch_id: 1, page_size: 100 });
    expect(byBranch.items.length).toBeGreaterThan(0);
    expect(byBranch.items.every((e) => e.branch_id === 1)).toBe(true);
    expect(byBranch.items.some((e) => e.id === 998)).toBe(true);
    expect(byBranch.items.some((e) => e.id === 999)).toBe(false);

    const byEqStatus = await listEquipment(http, { equipment_status: 'SUSPENDED_SERVICE' });
    expect(byEqStatus.total).toBe(1);
    expect(byEqStatus.items.map((e) => e.id)).toEqual([999]);

    const bySvcStatus = await listEquipment(http, { service_status: 'OUT_OF_SERVICE' });
    expect(bySvcStatus.total).toBe(1);
    expect(bySvcStatus.items.map((e) => e.id)).toEqual([999]);

    const hasModulesTrue = await listEquipment(http, { has_modules: true });
    expect(hasModulesTrue.total).toBe(1);
    expect(hasModulesTrue.items.map((e) => e.id)).toEqual([998]);

    const hasModulesFalse = await listEquipment(http, { has_modules: false, page_size: 100 });
    expect(hasModulesFalse.total).toBe(61);
    expect(hasModulesFalse.items.some((e) => e.id === 998)).toBe(false);
    expect(hasModulesFalse.items.some((e) => e.id === 999)).toBe(true);

    const bySlaLevel = await listEquipment(http, { sla_level_id: 2, page_size: 100 });
    expect(bySlaLevel.items.every((e) => e.sla_level_id === 2)).toBe(true);
    expect(bySlaLevel.items.some((e) => e.id === 998)).toBe(true);
    expect(bySlaLevel.items.some((e) => e.id === 999)).toBe(false);

    const hasSlaFalse = await listEquipment(http, { has_sla: false });
    expect(hasSlaFalse.total).toBe(1);
    expect(hasSlaFalse.items.map((e) => e.id)).toEqual([999]);

    const hasSlaTrue = await listEquipment(http, { has_sla: true, page_size: 100 });
    expect(hasSlaTrue.total).toBe(61);
    expect(hasSlaTrue.items.every((e) => e.sla_level_id !== null)).toBe(true);
    expect(hasSlaTrue.items.some((e) => e.id === 998)).toBe(true);
    expect(hasSlaTrue.items.some((e) => e.id === 999)).toBe(false);

    // Combined filter case
    const combinedEq = await listEquipment(http, {
      has_sla: false,
      has_modules: false,
      equipment_type: 'ATM',
      equipment_line: 'ATM_LINE',
      equipment_status: 'SUSPENDED_SERVICE',
      service_status: 'OUT_OF_SERVICE',
      contract_no: '0077',
      terminal_no: '00099',
      serial_no: '00999',
    });
    expect(combinedEq.total).toBe(1);
    expect(combinedEq.items.map((e) => e.id)).toEqual([999]);
    expect(combinedEq.items[0]?.branch).toBeNull();
    expect(combinedEq.items[0]?.model).toBeNull();
    expect(combinedEq.items[0]?.sla_level).toBeNull();

    // Pagination page 1 & page 2: hardcoded expected IDs derived independently from seed.ts
    // Sort order: serial_no ASC ('00999'=999, '999'=998, 'ATM-001'=2, 'ATM-002'=6, 'ATM-003'=10,
    // 'ATM-004'=14, 'ATM-005'=18, 'ATM-006'=22, 'ATM-007'=26, 'ATM-008'=30, ...), id ASC.
    const eqPage1 = await listEquipment(http, { page: 1, page_size: 5 });
    expect(eqPage1.total).toBe(62);
    expect(eqPage1.items.map((e) => e.id)).toEqual([999, 998, 2, 6, 10]);

    const eqPage2 = await listEquipment(http, { page: 2, page_size: 5 });
    expect(eqPage2.total).toBe(62);
    expect(eqPage2.items.map((e) => e.id)).toEqual([14, 18, 22, 26, 30]);

    // SLA levels include level with both commitments null
    const levels = await listSlaLevels(http);
    const emptyLevel = levels.find((l) => l.id === 99);
    expect(emptyLevel).toBeDefined();
    expect(emptyLevel?.commitments.without_part).toBeNull();
    expect(emptyLevel?.commitments.with_part).toBeNull();

    // AbortSignal cancellation across list endpoints (pre-aborted and in-flight)
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(listCustomers(http, undefined, preAborted.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(listBranches(http, 1, preAborted.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(listEquipment(http, undefined, preAborted.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(listSlaLevels(http, preAborted.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });

    let markRequestReceived!: () => void;
    const requestReceived = new Promise<void>((resolve) => {
      markRequestReceived = resolve;
    });
    let releaseDelayed!: () => void;
    const delayed = new Promise<void>((resolve) => {
      releaseDelayed = resolve;
    });
    let handlerEntered = false;
    server.use(
      mswHttp.get('*/api/v1/equipment', async () => {
        handlerEntered = true;
        markRequestReceived();
        await delayed;
        return HttpResponse.json({ total: 0, items: [] }, { status: 200 });
      }),
    );
    const inFlightController = new AbortController();
    const pendingEq = listEquipment(http, { page: 1 }, inFlightController.signal);
    await requestReceived;
    expect(handlerEntered).toBe(true);
    inFlightController.abort();
    await expect(pendingEq).rejects.toMatchObject({ name: 'AbortError' });
    releaseDelayed();
  });

  it('nganhang.a gets 403 on stations, 200 on valid catalog group, 404 on unknown catalog group', async () => {
    await signInAs('nganhang.a');

    await expect(listStations(http)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    } satisfies Partial<ApiRequestError>);

    const items = await listCatalog(http, 'EQUIPMENT_TYPE');
    expect(items.length).toBeGreaterThan(0);

    await expect(listCatalog(http, 'UNKNOWN_GROUP')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    } satisfies Partial<ApiRequestError>);
  });
});
