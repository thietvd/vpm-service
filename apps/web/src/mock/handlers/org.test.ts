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

  it('handles nullable CustomerDto, EquipmentListItemDto, SlaLevelDto and filters active=false, has_sla=false, has_modules=false, leading-zero codes', async () => {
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
      created_at: seededAt,
      updated_at: seededAt,
      signature_stage: 'BEFORE_SUBMIT',
    });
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

    // active=false + search with alias=null + level=null
    const inactiveCustomers = await listCustomers(http, { active: false, q: 'Chưa Phân Hạng' });
    expect(inactiveCustomers.total).toBe(1);
    expect(inactiveCustomers.items[0]?.alias).toBeNull();
    expect(inactiveCustomers.items[0]?.level).toBeNull();
    expect(Object.hasOwn(inactiveCustomers.items[0]!, 'signature_stage')).toBe(false);

    // COORD also sees level=null without signature_stage
    await signInAs('dieuphoi.mb');
    const coordInactive = await listCustomers(http, { active: false });
    expect(coordInactive.total).toBe(1);
    expect(coordInactive.items[0]?.level).toBeNull();
    expect(Object.hasOwn(coordInactive.items[0]!, 'signature_stage')).toBe(false);

    // Equipment filters: has_sla=false, has_modules=false, equipment_line, contract_no, terminal_no leading zeros
    await signInAs('admin');
    const noSlaEq = await listEquipment(http, {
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
    expect(noSlaEq.total).toBe(1);
    expect(noSlaEq.items[0]?.id).toBe(999);
    expect(noSlaEq.items[0]?.branch).toBeNull();
    expect(noSlaEq.items[0]?.model).toBeNull();
    expect(noSlaEq.items[0]?.sla_level).toBeNull();

    // has_sla=true excludes the null-SLA equipment
    const withSlaEq = await listEquipment(http, { has_sla: true, page_size: 100 });
    expect(withSlaEq.total).toBe(60);
    expect(withSlaEq.items.every((e) => e.sla_level_id !== null)).toBe(true);

    // SLA levels include level with both commitments null
    const levels = await listSlaLevels(http);
    const emptyLevel = levels.find((l) => l.id === 99);
    expect(emptyLevel).toBeDefined();
    expect(emptyLevel?.commitments.without_part).toBeNull();
    expect(emptyLevel?.commitments.with_part).toBeNull();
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
