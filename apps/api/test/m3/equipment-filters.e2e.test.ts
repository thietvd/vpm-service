import type {
  EquipmentDetailDto,
  EquipmentListItemDto,
  EquipmentLookupResponse,
  ImportResult,
  Page,
} from '@vpm/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { sendJson } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { makeWorkbookBuffer } from '../helpers/web-excel.js';
import { awaitSensitiveRequest } from '../helpers/writer-verification.js';

// Viết cứng theo danh mục của đặc tả mục 7, không lấy từ hằng số hay CSDL đang được kiểm.
const EQUIPMENT_STATUSES = [
  'IN_USE',
  'TO_BE_INSTALLED',
  'SUSPENDED_SERVICE',
  'SCRAPPED',
  'RETURNED_BACK',
  'DEMO',
  'PILOT',
  'TEST',
] as const;
const SERVICE_STATUSES = ['IN_SERVICE', 'OUT_OF_SERVICE'] as const;
const NOT_IN_USE_STATUSES = [
  'TO_BE_INSTALLED',
  'SCRAPPED',
  'RETURNED_BACK',
  'DEMO',
  'PILOT',
  'TEST',
] as const;

describe('M3 Equipment status and type filters (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let station: { id: number; name: string };
  let statusCustomer: { id: number; name: string };
  let typeCustomer: { id: number; name: string };
  const idsByStatus = new Map<string, number[]>();
  const idsByServiceStatus = new Map<string, number[]>();

  beforeAll(async () => {
    testApp = await createTestApp();
    station = await insertTestStation(testApp.db, { name: 'HN Filter' });
    statusCustomer = await insertTestCustomer(testApp.db, { name: 'Status Filter Bank' });
    typeCustomer = await insertTestCustomer(testApp.db, { name: 'Type Filter Bank' });
    adminUser = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'm3.filters.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    // Hai máy cho IN_USE và IN_SERVICE để số lượng khác các mã còn lại.
    const machines: Array<{ equipment_status?: string; service_status?: string }> = [
      ...EQUIPMENT_STATUSES.map((code) => ({ equipment_status: code })),
      { equipment_status: 'IN_USE' },
      ...SERVICE_STATUSES.map((code) => ({ service_status: code })),
      { service_status: 'IN_SERVICE' },
      {},
    ];
    for (const [index, statuses] of machines.entries()) {
      const id = await createMachine({
        serial_no: `SN-FILTER-${index}`,
        terminal_no: `TML-FILTER-${index}`,
        customer_id: statusCustomer.id,
        ...statuses,
      });
      if (statuses.equipment_status !== undefined) {
        const ids = idsByStatus.get(statuses.equipment_status) ?? [];
        idsByStatus.set(statuses.equipment_status, [...ids, id]);
      }
      if (statuses.service_status !== undefined) {
        const ids = idsByServiceStatus.get(statuses.service_status) ?? [];
        idsByServiceStatus.set(statuses.service_status, [...ids, id]);
      }
    }
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function createMachine(body: Record<string, unknown>): Promise<number> {
    const res = await sendJson(testApp.app.getHttpServer(), adminUser, 'post', '/equipment', {
      equipment_type: 'H68VL',
      station_id: station.id,
      ...body,
    });
    expect(res.status).toBe(201);
    return (res.body as EquipmentDetailDto).id;
  }

  async function listMachines(query: string): Promise<Page<EquipmentListItemDto>> {
    const res = await sendJson(
      testApp.app.getHttpServer(),
      adminUser,
      'get',
      `/equipment?page_size=200&${query}`,
    );
    expect(res.status).toBe(200);
    return res.body as Page<EquipmentListItemDto>;
  }

  async function storedType(serialNo: string): Promise<string | undefined> {
    const [row] = await testApp.db
      .select({ equipment_type: equipment.equipment_type })
      .from(equipment)
      .where(eq(equipment.serial_no, serialNo));
    return row?.equipment_type;
  }

  it.each(EQUIPMENT_STATUSES)(
    'T376-54: GET /equipment?equipment_status=%s returns exactly the machines with that status',
    async (code) => {
      const expectedCount = code === 'IN_USE' ? 2 : 1;
      const wanted = idsByStatus.get(code) ?? [];
      expect(wanted.length).toBe(expectedCount);

      const page = await listMachines(`equipment_status=${code}`);
      expect(page.total).toBe(expectedCount);
      expectExactIdSet(
        page.items.map((item) => item.id),
        wanted,
        'machines returned for the equipment status',
      );
      expectSafe(
        page.items.every((item) => item.equipment_status === code),
        'every returned machine must carry the requested equipment status',
      );
    },
  );

  it.each(SERVICE_STATUSES)(
    'T376-55: GET /equipment?service_status=%s returns exactly the machines with that service status',
    async (code) => {
      const expectedCount = code === 'IN_SERVICE' ? 2 : 1;
      const wanted = idsByServiceStatus.get(code) ?? [];
      expect(wanted.length).toBe(expectedCount);

      const page = await listMachines(`service_status=${code}`);
      expect(page.total).toBe(expectedCount);
      expectExactIdSet(
        page.items.map((item) => item.id),
        wanted,
        'machines returned for the service status',
      );
      expectSafe(
        page.items.every((item) => item.service_status === code),
        'every returned machine must carry the requested service status',
      );
    },
  );

  it.each(NOT_IN_USE_STATUSES)(
    'T376-56: lookup of a machine with status %s returns KHONG_CON_SU_DUNG with that machine and its status, by S/N and by Terminal No.',
    async (code) => {
      const server = testApp.app.getHttpServer();
      const index = EQUIPMENT_STATUSES.indexOf(code);
      const expected: EquipmentLookupResponse = {
        result: 'KHONG_CON_SU_DUNG',
        items: [
          {
            equipment_id: idsByStatus.get(code)![0]!,
            serial_no: `SN-FILTER-${index}`,
            terminal_no: `TML-FILTER-${index}`,
            customer: { id: statusCustomer.id, name: 'Status Filter Bank' },
            branch: null,
            equipment_type: 'H68VL',
            model: null,
            station: { id: station.id, name: 'HN Filter' },
            equipment_status: code,
            warranty_start: null,
            warranty_end: null,
            sla_level: null,
          },
        ],
      };
      for (const query of [
        `no_type=1&code=SN-FILTER-${index}`,
        `no_type=2&code=TML-FILTER-${index}`,
      ]) {
        const res = await sendJson(server, adminUser, 'get', `/equipment/lookup?${query}`);
        expect(res.status).toBe(200);
        expectSafeEqual(
          res.body,
          expected,
          'lookup must return KHONG_CON_SU_DUNG with exactly the stored machine and status',
        );
      }

      // Đối chứng: máy đang sử dụng tra bằng cùng cách thì ra TIM_THAY.
      const inUse = await sendJson(
        server,
        adminUser,
        'get',
        '/equipment/lookup?no_type=1&code=SN-FILTER-0',
      );
      expect((inUse.body as EquipmentLookupResponse).result).toBe('TIM_THAY');
    },
  );

  it('T376-57: GET /equipment?equipment_type=I60Xl returns exactly the machines stored as I60XL', async () => {
    const wanted = [
      await createMachine({
        serial_no: 'SN-T57-LIST-1',
        equipment_type: 'I60XL',
        customer_id: typeCustomer.id,
      }),
      await createMachine({
        serial_no: 'SN-T57-LIST-2',
        equipment_type: 'I60XL',
        customer_id: typeCustomer.id,
      }),
    ];
    await createMachine({ serial_no: 'SN-T57-LIST-DECOY', customer_id: typeCustomer.id });

    const page = await listMachines(`equipment_type=I60Xl&customer_id=${typeCustomer.id}`);
    expect(page.total).toBe(2);
    expectExactIdSet(
      page.items.map((item) => item.id),
      wanted,
      'machines returned for the equipment type',
    );
  });

  it('T376-57: PUT /equipment/:id with equipment_type I60Xl stores the catalog code I60XL', async () => {
    const id = await createMachine({ serial_no: 'SN-T57-PUT', customer_id: typeCustomer.id });
    await createMachine({ serial_no: 'SN-T57-PUT-DECOY', customer_id: typeCustomer.id });
    expect(await storedType('SN-T57-PUT')).toBe('H68VL');

    const res = await sendJson(testApp.app.getHttpServer(), adminUser, 'put', `/equipment/${id}`, {
      serial_no: 'SN-T57-PUT',
      equipment_type: 'I60Xl',
      customer_id: typeCustomer.id,
      station_id: station.id,
      base_version: 1,
    });
    expect(res.status).toBe(200);
    expect((res.body as EquipmentDetailDto).equipment_type).toBe('I60XL');
    expect(await storedType('SN-T57-PUT')).toBe('I60XL');
    expect(await storedType('SN-T57-PUT-DECOY')).toBe('H68VL');
  });

  it('T376-57: importing equipment_type I60Xl stores the catalog code I60XL for a new and for an existing machine', async () => {
    await createMachine({ serial_no: 'SN-T57-IMPORT-OLD', customer_id: typeCustomer.id });
    await createMachine({ serial_no: 'SN-T57-IMPORT-DECOY', customer_id: typeCustomer.id });
    expect(await storedType('SN-T57-IMPORT-OLD')).toBe('H68VL');

    const file = await makeWorkbookBuffer([
      ['serial_no', 'equipment_type', 'customer_name', 'station_name'],
      ['SN-T57-IMPORT-NEW', 'I60Xl', 'Type Filter Bank', 'HN Filter'],
      ['SN-T57-IMPORT-OLD', 'I60Xl', 'Type Filter Bank', 'HN Filter'],
    ]);
    const res = await awaitSensitiveRequest(
      'POST import',
      request(testApp.app.getHttpServer())
        .post('/api/v1/equipment/import')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .field('mode', 'ALL_OR_NOTHING')
        .field('dry_run', 'false')
        .field('create_missing_branches', 'false')
        .attach('file', file, 'equipment.xlsx'),
    );
    expect(res.status).toBe(200);
    expectSafeEqual(
      res.body as ImportResult,
      {
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 2,
        created: 1,
        updated: 1,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'the import must create one machine and update one machine without errors',
    );
    expect(await storedType('SN-T57-IMPORT-NEW')).toBe('I60XL');
    expect(await storedType('SN-T57-IMPORT-OLD')).toBe('I60XL');
    expect(await storedType('SN-T57-IMPORT-DECOY')).toBe('H68VL');
  });
});
