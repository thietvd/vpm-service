import type { EquipmentDetailDto, EquipmentModuleNodeDto, ImportResult } from '@vpm/shared';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { getPgError } from '../../src/db/pg-utils.js';
import { equipmentModules } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { sendJson } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { makeWorkbookBuffer, type ExcelCell } from '../helpers/web-excel.js';
import { awaitSensitiveRequest } from '../helpers/writer-verification.js';

const MODULE_HEADERS = [
  'equipment_serial_no',
  'sparepart_code',
  'serial_no',
  'factory_serial_no',
  'description',
  'brand',
  'made_date',
  'warranty_start',
  'warranty_end',
] as const;

/** Phần của một nút cần so khi kiểm hình dạng cây. */
interface TreeShape {
  id: number;
  equipment_id: number;
  parent_id: number | null;
  sparepart_code: string;
  children: TreeShape[];
}

function shapeOf(nodes: readonly EquipmentModuleNodeDto[]): TreeShape[] {
  return nodes.map((node) => ({
    id: node.id,
    equipment_id: node.equipment_id,
    parent_id: node.parent_id,
    sparepart_code: node.sparepart_code,
    children: shapeOf(node.children),
  }));
}

describe('M3 Equipment module fields and tree (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let stationId: number;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    stationId = (await insertTestStation(testApp.db, { name: 'HN Modules' })).id;
    customerId = (await insertTestCustomer(testApp.db, { name: 'Modules Bank' })).id;
    adminUser = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'm3.modules.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function createMachine(serialNo: string): Promise<number> {
    const res = await sendJson(testApp.app.getHttpServer(), adminUser, 'post', '/equipment', {
      serial_no: serialNo,
      equipment_type: 'I60XL',
      customer_id: customerId,
      station_id: stationId,
    });
    expect(res.status).toBe(201);
    return (res.body as EquipmentDetailDto).id;
  }

  async function importModules(rows: readonly (readonly ExcelCell[])[]): Promise<void> {
    const file = await makeWorkbookBuffer([MODULE_HEADERS, ...rows]);
    const res = await awaitSensitiveRequest(
      'POST import-modules',
      request(testApp.app.getHttpServer())
        .post('/api/v1/equipment/import-modules')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .field('mode', 'ALL_OR_NOTHING')
        .field('dry_run', 'false')
        .attach('file', file, 'modules.xlsx'),
    );
    expect(res.status).toBe(200);
    expectSafeEqual(
      res.body as ImportResult,
      {
        total_rows: rows.length,
        valid_rows: rows.length,
        imported_rows: rows.length,
        created: rows.length,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'every module row must be imported without errors',
    );
  }

  async function getModules(equipmentId: number): Promise<EquipmentModuleNodeDto[]> {
    const res = await sendJson(
      testApp.app.getHttpServer(),
      adminUser,
      'get',
      `/equipment/${equipmentId}/modules`,
    );
    expect(res.status).toBe(200);
    return res.body as EquipmentModuleNodeDto[];
  }

  async function storedModules(equipmentId: number) {
    return testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, equipmentId))
      .orderBy(asc(equipmentModules.id));
  }

  async function insertModule(
    equipmentId: number,
    code: string,
    parentId: number | null = null,
  ): Promise<number> {
    const [row] = await testApp.db
      .insert(equipmentModules)
      .values({ equipment_id: equipmentId, parent_id: parentId, sparepart_code: code })
      .returning({ id: equipmentModules.id });
    return row!.id;
  }

  /** Mã lỗi và tên ràng buộc CSDL của một lệnh ghi phải bị từ chối; `null` nếu lệnh ghi được. */
  async function databaseErrorOf(write: Promise<unknown>) {
    try {
      await write;
      return null;
    } catch (err: unknown) {
      return getPgError(err);
    }
  }

  it('T376-61: blank description, brand and serial_no cells clear the old module values and machines outside the file keep all modules', async () => {
    const machineId = await createMachine('SN-T61-IN-FILE');
    const otherId = await createMachine('SN-T61-NOT-IN-FILE');
    await importModules([
      [
        'SN-T61-IN-FILE',
        'PART-T61',
        'MOD-T61-OLD',
        'FACTORY-T61-OLD',
        'Old description',
        'Old brand',
        '2020-01-02',
        '2020-02-03',
        '2023-02-03',
      ],
      [
        'SN-T61-NOT-IN-FILE',
        'PART-T61-OTHER',
        'MOD-T61-OTHER',
        'FACTORY-T61-OTHER',
        'Other description',
        'Other brand',
        '2021-01-02',
        '2021-02-03',
        '2024-02-03',
      ],
      ['SN-T61-NOT-IN-FILE', 'PART-T61-SECOND', null, null, null, null, null, null, null],
    ]);
    const [oldModule] = await storedModules(machineId);
    expectSafe(
      oldModule?.description === 'Old description' &&
        oldModule.brand === 'Old brand' &&
        oldModule.serial_no === 'MOD-T61-OLD',
      'the old module must start with a description, a brand and a serial number',
    );
    const otherBefore = await storedModules(otherId);
    expect(otherBefore.length).toBe(2);

    await importModules([['SN-T61-IN-FILE', 'PART-T61', null, null, null, null, null, null, null]]);

    const after = await storedModules(machineId);
    expect(after.length).toBe(1);
    const [module] = after;
    expectSafe(module!.description === null, 'a blank description cell must clear the old value');
    expectSafe(module!.brand === null, 'a blank brand cell must clear the old value');
    expectSafe(module!.serial_no === null, 'a blank serial_no cell must clear the old value');
    expectSafeEqual(
      [
        module!.sparepart_code,
        module!.factory_serial_no,
        module!.made_date,
        module!.warranty_start,
        module!.warranty_end,
      ],
      ['PART-T61', null, null, null, null],
      'the other blank cells must be stored blank and the part code must stay',
    );
    expectSafeEqual(
      await storedModules(otherId),
      otherBefore,
      'a machine outside the file must keep every module column',
    );
  });

  it('T376-64: import stores and GET /equipment/:id/modules returns both serial numbers and the three dates of every module', async () => {
    const machineId = await createMachine('SN-T64-A');
    const otherId = await createMachine('SN-T64-B');
    // Mọi giá trị khác nhau, để tráo hai cột hay hai dòng bất kỳ đều lộ ra.
    const first = {
      sparepart_code: 'PART-T64-1',
      serial_no: 'MOD-T64-1',
      factory_serial_no: 'FACTORY-T64-1',
      made_date: '2022-01-11',
      warranty_start: '2022-02-12',
      warranty_end: '2025-03-13',
    };
    const second = {
      sparepart_code: 'PART-T64-2',
      serial_no: 'MOD-T64-2',
      factory_serial_no: 'FACTORY-T64-2',
      made_date: '2023-04-14',
      warranty_start: '2023-05-15',
      warranty_end: '2026-06-16',
    };
    const other = {
      sparepart_code: 'PART-T64-3',
      serial_no: 'MOD-T64-3',
      factory_serial_no: 'FACTORY-T64-3',
      made_date: '2024-07-17',
      warranty_start: '2024-08-18',
      warranty_end: '2027-09-19',
    };
    const rowOf = (machineSerial: string, module: typeof first) => [
      machineSerial,
      module.sparepart_code,
      module.serial_no,
      module.factory_serial_no,
      null,
      null,
      module.made_date,
      module.warranty_start,
      module.warranty_end,
    ];
    await importModules([
      rowOf('SN-T64-A', first),
      rowOf('SN-T64-B', other),
      rowOf('SN-T64-A', second),
    ]);

    for (const [equipmentId, wanted] of [
      [machineId, [first, second]],
      [otherId, [other]],
    ] as const) {
      const rows = await storedModules(equipmentId);
      expect(rows.length).toBe(wanted.length);
      const nodes = await getModules(equipmentId);
      expect(nodes.length).toBe(wanted.length);
      for (const [index, fields] of wanted.entries()) {
        const row = rows[index]!;
        const node = nodes[index]!;
        for (const [name, value] of Object.entries(fields)) {
          expect(`${name}: ${String(row[name as keyof typeof fields])}`).toBe(`${name}: ${value}`);
        }
        const { created_at, updated_at, ...rest } = node;
        expectSafe(
          created_at.length > 0 && updated_at.length > 0,
          'the module must carry its timestamps',
        );
        expect(rest).toEqual({
          id: row.id,
          equipment_id: equipmentId,
          parent_id: null,
          ...fields,
          description: null,
          brand: null,
          model_type: null,
          hardware_version: null,
          software_version: null,
          ticket_id: null,
          children: [],
        });
      }
    }
  });

  it('T376-65: GET /equipment/:id/modules returns the exact four-level tree with children ordered by id', async () => {
    const machineId = await createMachine('SN-T65-A');
    const otherId = await createMachine('SN-T65-B');
    const rootA = await insertModule(machineId, 'ROOT-A');
    const rootB = await insertModule(machineId, 'ROOT-B');
    const childA1 = await insertModule(machineId, 'CHILD-A1', rootA);
    const childB1 = await insertModule(machineId, 'CHILD-B1', rootB);
    const childA2 = await insertModule(machineId, 'CHILD-A2', rootA);
    const grandA1 = await insertModule(machineId, 'GRAND-A1', childA1);
    const grandB1 = await insertModule(machineId, 'GRAND-B1', childB1);
    const grandA2 = await insertModule(machineId, 'GRAND-A2', childA1);
    const greatA1 = await insertModule(machineId, 'GREAT-A1', grandA1);
    const otherRoot = await insertModule(otherId, 'OTHER-ROOT');
    const otherChild = await insertModule(otherId, 'OTHER-CHILD', otherRoot);
    // Dời nút đầu mỗi tầng sang cha khác rồi trả về. Cột parent_id có chỉ mục nên cả bảng lẫn chỉ mục
    // đều ghi dòng mới: không sắp theo id thì các nút này ra sau anh em của chúng.
    for (const [id, otherParent, ownParent] of [
      [rootA, rootB, null],
      [childA1, rootB, rootA],
      [grandA1, childB1, childA1],
    ] as const) {
      for (const parentId of [otherParent, ownParent]) {
        await testApp.db
          .update(equipmentModules)
          .set({ parent_id: parentId })
          .where(eq(equipmentModules.id, id));
      }
    }

    const node = (
      id: number,
      code: string,
      parentId: number | null,
      children: TreeShape[] = [],
      equipmentId = machineId,
    ): TreeShape => ({
      id,
      equipment_id: equipmentId,
      parent_id: parentId,
      sparepart_code: code,
      children,
    });
    expect(shapeOf(await getModules(machineId))).toEqual([
      node(rootA, 'ROOT-A', null, [
        node(childA1, 'CHILD-A1', rootA, [
          node(grandA1, 'GRAND-A1', childA1, [node(greatA1, 'GREAT-A1', grandA1)]),
          node(grandA2, 'GRAND-A2', childA1),
        ]),
        node(childA2, 'CHILD-A2', rootA),
      ]),
      node(rootB, 'ROOT-B', null, [
        node(childB1, 'CHILD-B1', rootB, [node(grandB1, 'GRAND-B1', childB1)]),
      ]),
    ]);
    expect(shapeOf(await getModules(otherId))).toEqual([
      node(
        otherRoot,
        'OTHER-ROOT',
        null,
        [node(otherChild, 'OTHER-CHILD', otherRoot, [], otherId)],
        otherId,
      ),
    ]);
  });

  it('T376-66: a module whose parent belongs to another machine is refused on insert and on update, and nothing changes', async () => {
    const machineId = await createMachine('SN-T66-A');
    const otherId = await createMachine('SN-T66-B');
    const parentId = await insertModule(machineId, 'PARENT-A');
    const childId = await insertModule(machineId, 'CHILD-A', parentId);
    const otherParentId = await insertModule(otherId, 'PARENT-B');
    const before = [await storedModules(machineId), await storedModules(otherId)];
    const refused = { code: '23503', constraint: 'equipment_module_same_equipment_parent_fk' };

    expect(await databaseErrorOf(insertModule(machineId, 'CROSS', otherParentId))).toEqual(refused);
    expect(
      await databaseErrorOf(
        testApp.db
          .update(equipmentModules)
          .set({ parent_id: otherParentId })
          .where(eq(equipmentModules.id, childId)),
      ),
    ).toEqual(refused);
    expectSafeEqual(
      [await storedModules(machineId), await storedModules(otherId)],
      before,
      'a refused parent must leave the modules of both machines unchanged',
    );

    // Đối chứng: cùng lệnh ghi đó với nút cha cùng máy thì được.
    const siblingId = await insertModule(machineId, 'CHILD-A2', parentId);
    await testApp.db
      .update(equipmentModules)
      .set({ parent_id: siblingId })
      .where(eq(equipmentModules.id, childId));
    const parents = (await storedModules(machineId)).map((row) => [row.id, row.parent_id]);
    expect(parents).toEqual([
      [parentId, null],
      [childId, siblingId],
      [siblingId, parentId],
    ]);
  });
});
