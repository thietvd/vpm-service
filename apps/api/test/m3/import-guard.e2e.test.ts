import type { EquipmentDetailDto, ImportErrorItem, ImportResult, Permission } from '@vpm/shared';
import { and, asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import * as excelImport from '../../src/common/excel/excel-import.js';
import { auditLog, rolePermissions } from '../../src/modules/m1-platform/schema.js';
import { branches, contacts } from '../../src/modules/m2-customers/schema.js';
import {
  equipment,
  equipmentContacts,
  equipmentModules,
} from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import {
  errorOf,
  errorWithoutDetails,
  sendJson,
  type ApiResult,
} from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { makeWorkbookBuffer, type ExcelCell } from '../helpers/web-excel.js';
import { awaitSensitiveRequest, createCustomRole } from '../helpers/writer-verification.js';

vi.mock('../../src/common/excel/excel-import.js', async (importOriginal) => {
  const actual = await importOriginal<typeof excelImport>();
  return { ...actual, parseSheetDetailed: vi.fn(actual.parseSheetDetailed) };
});

const INITIAL_PRICES = {
  list_price: 710000,
  sales_price: 720000,
  settlement_price: 730000,
  cost_price: 740000,
};
const PRICE_COLUMNS = ['list_price', 'sales_price', 'settlement_price', 'cost_price'] as const;
const INITIAL_BIOS = ['bios', 'import', 'initial'].join('-');
const OTHER_BIOS = ['bios', 'import', 'other'].join('-');

const IMPORT_APIS = ['import', 'import-modules', 'import-contacts'] as const;
type ImportApi = (typeof IMPORT_APIS)[number];

const CUSTOMER_NAME = 'Import Guard Bank';
const HIDDEN_CUSTOMER_NAME = 'Hidden Import Bank';

const EMPTY_RESULT = {
  imported_rows: 0,
  created: 0,
  updated: 0,
  branches_created: [],
  errors: [],
  warnings: [],
};

describe('M3 Import guards (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let hnId: number;
  let hcmId: number;
  let customerId: number;
  let hiddenCustomerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    hnId = (await insertTestStation(testApp.db, { name: 'HN Import' })).id;
    hcmId = (await insertTestStation(testApp.db, { name: 'HCM Import' })).id;
    customerId = (await insertTestCustomer(testApp.db, { name: CUSTOMER_NAME })).id;
    hiddenCustomerId = (await insertTestCustomer(testApp.db, { name: HIDDEN_CUSTOMER_NAME })).id;
    adminUser = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'm3.import.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    // Máy mồi không có trong tệp nào: mọi ảnh chụp trước, sau đều gồm máy này.
    await createMachine({
      serial_no: 'SN-IMPORT-DECOY',
      model: 'Decoy',
      ...INITIAL_PRICES,
      bios_password: OTHER_BIOS,
    });
  }, 30_000);

  afterEach(() => {
    vi.mocked(excelImport.parseSheetDetailed).mockReset();
  });

  afterAll(async () => {
    await testApp.close();
  });

  async function createMachine(body: Record<string, unknown>): Promise<number> {
    const res = await sendJson(testApp.app.getHttpServer(), adminUser, 'post', '/equipment', {
      equipment_type: 'I60XL',
      customer_id: customerId,
      station_id: hnId,
      ...body,
    });
    expect(res.status).toBe(201);
    return (res.body as EquipmentDetailDto).id;
  }

  /** Người dùng trạm HN với đúng các quyền nêu ra, kèm hàm gỡ một quyền khỏi vai trò. */
  async function createHnUser(suffix: string, permissions: Permission[]) {
    const role = await createCustomRole(testApp.db, {
      code: `IMPORT_${suffix.toUpperCase().replaceAll('-', '_')}`,
      permissions,
    });
    const user = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: `m3.import.${suffix}`,
      roleCodes: [role.code],
      stationIds: [hnId],
    });
    const revoke = async (permission: Permission) => {
      await testApp.db
        .delete(rolePermissions)
        .where(
          and(eq(rolePermissions.role_id, role.id), eq(rolePermissions.permission, permission)),
        );
    };
    return { user, revoke };
  }

  async function postImport(
    api: ImportApi,
    user: LoggedInTestUser,
    rows: readonly (readonly ExcelCell[])[],
    fields: Record<string, string>,
  ): Promise<ApiResult> {
    const file = await makeWorkbookBuffer(rows);
    let req = request(testApp.app.getHttpServer())
      .post(`/api/v1/equipment/${api}`)
      .set('Cookie', user.cookie)
      .set('X-CSRF-Token', user.csrfToken);
    for (const [name, value] of Object.entries(fields)) {
      req = req.field(name, value);
    }
    const res = await awaitSensitiveRequest(
      `POST ${api}`,
      req.attach('file', file, 'equipment.xlsx'),
    );
    return { status: res.status, body: res.body as unknown };
  }

  /** Mọi dòng của mọi bảng mà ba API nhập ghi vào, đủ cột. */
  async function readAllTables() {
    const { db } = testApp;
    return {
      machines: await db.select().from(equipment).orderBy(asc(equipment.id)),
      branchRows: await db.select().from(branches).orderBy(asc(branches.id)),
      moduleRows: await db.select().from(equipmentModules).orderBy(asc(equipmentModules.id)),
      contactRows: await db.select().from(contacts).orderBy(asc(contacts.id)),
      linkRows: await db
        .select()
        .from(equipmentContacts)
        .orderBy(asc(equipmentContacts.equipment_id), asc(equipmentContacts.contact_id)),
      logRows: await db.select().from(auditLog).orderBy(asc(auditLog.id)),
    };
  }

  async function machineBySerial(serialNo: string) {
    const [row] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, serialNo));
    expectSafe(row !== undefined, 'the machine must be stored');
    return row!;
  }

  async function readBios(id: number): Promise<unknown> {
    const res = await sendJson(
      testApp.app.getHttpServer(),
      adminUser,
      'get',
      `/equipment/${id}/bios-password`,
    );
    expect(res.status).toBe(200);
    return res.body;
  }

  /** Gỡ quyền ngay sau khi đọc xong tệp, tức sau guard và trước giao dịch ghi. */
  async function revokeAfterParsing(revoke: () => Promise<void>): Promise<void> {
    const actual = await vi.importActual<typeof excelImport>(
      '../../src/common/excel/excel-import.js',
    );
    vi.mocked(excelImport.parseSheetDetailed).mockImplementationOnce(async (...args) => {
      const parsed = await actual.parseSheetDetailed(...args);
      await revoke();
      return parsed;
    });
  }

  /** Tệp hợp lệ cho từng API: một máy có sẵn, thêm máy và chi nhánh mới ở API nhập thiết bị. */
  async function prepareValidImport(api: ImportApi, tag: string) {
    const serialNo = `SN-${tag}-${api}`;
    await createMachine({ serial_no: serialNo, model: 'Before import' });
    const fields: Record<string, string> = { mode: 'ALL_OR_NOTHING', dry_run: 'false' };
    const one = { ...EMPTY_RESULT, total_rows: 1, valid_rows: 1, imported_rows: 1, created: 1 };
    if (api === 'import-modules') {
      const rows = [
        ['equipment_serial_no', 'sparepart_code'],
        [serialNo, `PART-${tag}`],
      ];
      return { rows, fields, expected: one };
    }
    if (api === 'import-contacts') {
      const rows = [
        ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
        [serialNo, `Contact ${tag}`, 'MALE', '0900000058'],
      ];
      return { rows, fields, expected: one };
    }
    const rows = [
      ['serial_no', 'equipment_type', 'customer_name', 'station_name', 'model', 'branch_name'],
      [serialNo, 'I60XL', CUSTOMER_NAME, 'HN Import', 'After import', null],
      [`${serialNo}-NEW`, 'I60XL', CUSTOMER_NAME, 'HN Import', 'New', `Branch ${tag}`],
    ];
    return {
      rows,
      fields: { ...fields, create_missing_branches: 'true' },
      expected: {
        ...EMPTY_RESULT,
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 2,
        created: 1,
        updated: 1,
        branches_created: [{ customer_name: CUSTOMER_NAME, branch_name: `Branch ${tag}` }],
      },
    };
  }

  const PERMISSIONS_WITHOUT_MANAGE: Permission[] = [
    'equipment.view',
    'equipment.view_sensitive',
    'customer.manage',
    'contact.manage',
  ];

  it.each(IMPORT_APIS)(
    'T376-58: POST /equipment/%s with dry_run=false and without equipment.manage returns 403 and writes to no table',
    async (api) => {
      const { user } = await createHnUser(`denied-${api}`, PERMISSIONS_WITHOUT_MANAGE);
      const { user: allowedUser } = await createHnUser(`allowed-${api}`, [
        ...PERMISSIONS_WITHOUT_MANAGE,
        'equipment.manage',
      ]);
      const { rows, fields, expected } = await prepareValidImport(api, 'T58');
      const before = await readAllTables();

      const denied = await postImport(api, user, rows, fields);
      expectSafeEqual(
        errorOf(denied),
        errorWithoutDetails(403, 'FORBIDDEN'),
        'import without equipment.manage must return 403 FORBIDDEN',
      );
      // Quyền được kiểm trước dữ liệu gửi lên: thiếu mode vẫn 403, không phải 400.
      const deniedInvalid = await postImport(api, user, rows, { dry_run: 'false' });
      expectSafeEqual(
        errorOf(deniedInvalid),
        errorWithoutDetails(403, 'FORBIDDEN'),
        'import without equipment.manage must be refused before the form is read',
      );
      expectSafeEqual(
        await readAllTables(),
        before,
        'import without equipment.manage must leave every table unchanged',
      );

      // Cùng tệp đó, người chỉ hơn đúng quyền equipment.manage nhập được.
      const allowed = await postImport(api, allowedUser, rows, fields);
      expect(allowed.status).toBe(200);
      expectSafeEqual(allowed.body, expected, 'the same file must be imported when allowed');
      const after = await readAllTables();
      expectSafe(
        after.logRows.length > before.logRows.length,
        'the allowed import must write audit rows',
      );
    },
  );

  it.each(IMPORT_APIS)(
    'T376-58: equipment.manage revoked while POST /equipment/%s reads the file returns 403 and writes to no table',
    async (api) => {
      const { user, revoke } = await createHnUser(`revoked-${api}`, [
        ...PERMISSIONS_WITHOUT_MANAGE,
        'equipment.manage',
      ]);
      const { rows, fields, expected } = await prepareValidImport(api, 'T58-REVOKE');
      const before = await readAllTables();

      let revokeCount = 0;
      await revokeAfterParsing(async () => {
        await revoke('equipment.manage');
        revokeCount += 1;
      });
      const denied = await postImport(api, user, rows, fields);
      expect(revokeCount).toBe(1);
      expectSafeEqual(
        errorOf(denied),
        errorWithoutDetails(403, 'FORBIDDEN'),
        'an import whose permission was just revoked must return 403 FORBIDDEN',
      );
      expectSafeEqual(
        await readAllTables(),
        before,
        'an import whose permission was just revoked must leave every table unchanged',
      );

      const allowed = await postImport(api, adminUser, rows, fields);
      expect(allowed.status).toBe(200);
      expectSafeEqual(allowed.body, expected, 'the same file must be imported when allowed');
    },
  );

  /** Một máy đã có đủ giá và BIOS, và tệp đổi model cùng đúng một cột nhạy cảm của máy đó. */
  async function prepareSensitiveImport(column: string, tag: string) {
    const serialNo = `SN-${tag}-${column}`;
    const id = await createMachine({
      serial_no: serialNo,
      model: 'Before import',
      ...INITIAL_PRICES,
      bios_password: INITIAL_BIOS,
    });
    const rows = [
      ['serial_no', 'customer_name', 'station_name', 'model', column],
      [
        serialNo,
        CUSTOMER_NAME,
        'HN Import',
        'After import',
        column === 'bios_password' ? OTHER_BIOS : '123.45',
      ],
    ];
    const fields = {
      mode: 'ALL_OR_NOTHING',
      dry_run: 'false',
      create_missing_branches: 'false',
    };
    return { id, serialNo, rows, fields };
  }

  it.each([...PRICE_COLUMNS, 'bios_password'])(
    'T376-59: a WEB session without equipment.view_sensitive importing column %s for an existing machine gets 403 and changes no table',
    async (column) => {
      const { user } = await createHnUser(`plain-${column}`, [
        'equipment.view',
        'equipment.manage',
      ]);
      const { id, serialNo, rows, fields } = await prepareSensitiveImport(column, 'T59');
      const before = await readAllTables();

      const denied = await postImport('import', user, rows, fields);
      expectSafeEqual(
        errorOf(denied),
        errorWithoutDetails(403, 'FORBIDDEN'),
        'importing a sensitive column must return 403 FORBIDDEN',
      );
      expectSafeEqual(
        await readAllTables(),
        before,
        'the refused import must keep prices, BIOS, every other column and the audit log',
      );
      expectSafeEqual(
        await readBios(id),
        { bios_password: INITIAL_BIOS },
        'the refused import must keep the BIOS password readable and unchanged',
      );

      // Cùng tệp đó, người có quyền xem nhạy cảm nhập được và chỉ đổi đúng cột đó.
      const allowed = await postImport('import', adminUser, rows, fields);
      expect(allowed.status).toBe(200);
      expect((allowed.body as ImportResult).updated).toBe(1);
      const row = await machineBySerial(serialNo);
      expectSafe(row.model === 'After import', 'the allowed import must store the model');
      expectSafeEqual(
        PRICE_COLUMNS.map((field) => row[field]),
        PRICE_COLUMNS.map((field) => (field === column ? 123.45 : INITIAL_PRICES[field])),
        'the allowed import must change only the price column in the file',
      );
      expectSafeEqual(
        await readBios(id),
        { bios_password: column === 'bios_password' ? OTHER_BIOS : INITIAL_BIOS },
        'the allowed import must change the BIOS password only when the file has it',
      );
    },
  );

  it.each(['cost_price', 'bios_password'])(
    'T376-59: equipment.view_sensitive revoked while the file with column %s is read returns 403 and changes no table',
    async (column) => {
      const { user, revoke } = await createHnUser(`revoked-${column}`, [
        'equipment.view',
        'equipment.manage',
        'equipment.view_sensitive',
      ]);
      const { rows, fields } = await prepareSensitiveImport(column, 'T59-REVOKE');
      const before = await readAllTables();

      let revokeCount = 0;
      await revokeAfterParsing(async () => {
        await revoke('equipment.view_sensitive');
        revokeCount += 1;
      });
      const denied = await postImport('import', user, rows, fields);
      expect(revokeCount).toBe(1);
      expectSafeEqual(
        errorOf(denied),
        errorWithoutDetails(403, 'FORBIDDEN'),
        'an import whose sensitive permission was just revoked must return 403 FORBIDDEN',
      );
      expectSafeEqual(
        await readAllTables(),
        before,
        'an import whose sensitive permission was just revoked must leave every table unchanged',
      );

      expect((await postImport('import', adminUser, rows, fields)).status).toBe(200);
    },
  );

  it('T376-60: importing a blank bios_password cell keeps the stored BIOS password while the other columns change', async () => {
    const blankId = await createMachine({
      serial_no: 'SN-T60-BLANK',
      model: 'Before import',
      bios_password: INITIAL_BIOS,
    });
    const filledId = await createMachine({
      serial_no: 'SN-T60-FILLED',
      model: 'Before import',
      bios_password: INITIAL_BIOS,
    });
    const storedBefore = (await machineBySerial('SN-T60-BLANK')).bios_password_enc;

    const res = await postImport(
      'import',
      adminUser,
      [
        ['serial_no', 'customer_name', 'station_name', 'model', 'bios_password'],
        ['SN-T60-BLANK', CUSTOMER_NAME, 'HN Import', 'After import', null],
        ['SN-T60-FILLED', CUSTOMER_NAME, 'HN Import', 'After import', OTHER_BIOS],
      ],
      { mode: 'ALL_OR_NOTHING', dry_run: 'false', create_missing_branches: 'false' },
    );
    expect(res.status).toBe(200);
    expectSafeEqual(
      res.body,
      { ...EMPTY_RESULT, total_rows: 2, valid_rows: 2, imported_rows: 2, updated: 2 },
      'both machines must be updated without errors',
    );

    expectSafeEqual(
      await readBios(blankId),
      { bios_password: INITIAL_BIOS },
      'a blank cell must keep the stored BIOS password',
    );
    expectSafeEqual(
      await readBios(filledId),
      { bios_password: OTHER_BIOS },
      'a filled cell must replace the BIOS password',
    );
    const blankRow = await machineBySerial('SN-T60-BLANK');
    expectSafe(blankRow.model === 'After import', 'the row with the blank cell must be applied');
    expectSafeEqual(
      blankRow.bios_password_enc,
      storedBefore,
      'a blank cell must leave the stored BIOS column untouched',
    );
  });

  it('T376-62: out-of-scope rows report the right column and create no missing branch, for new and existing machines', async () => {
    const { user } = await createHnUser('scope-branches', [
      'equipment.view',
      'equipment.manage',
      'customer.manage',
    ]);
    await createMachine({ serial_no: 'SN-T62-MOVE' });
    await createMachine({ serial_no: 'SN-T62-HCM', station_id: hcmId });
    const rows = [
      ['serial_no', 'equipment_type', 'customer_name', 'station_name', 'branch_name'],
      ['SN-T62-NEW', 'I60XL', CUSTOMER_NAME, 'HCM Import', 'Branch T62 new machine'],
      ['SN-T62-MOVE', 'I60XL', CUSTOMER_NAME, 'HCM Import', 'Branch T62 moved machine'],
      ['SN-T62-HCM', 'I60XL', CUSTOMER_NAME, 'HN Import', 'Branch T62 hidden machine'],
      ['SN-T62-OK', 'I60XL', CUSTOMER_NAME, 'HN Import', 'Branch T62 valid'],
    ];
    const fields = { mode: 'VALID_ONLY', dry_run: 'false', create_missing_branches: 'true' };
    const before = await readAllTables();

    const res = await postImport('import', user, rows, fields);
    expect(res.status).toBe(200);
    const stationError: Omit<ImportErrorItem, 'row'> = {
      column: 'station_name',
      code: 'OUT_OF_SCOPE',
      message: 'Station is outside caller station scope',
    };
    expectSafeEqual(
      res.body,
      {
        total_rows: 4,
        valid_rows: 1,
        imported_rows: 1,
        created: 1,
        updated: 0,
        branches_created: [{ customer_name: CUSTOMER_NAME, branch_name: 'Branch T62 valid' }],
        errors: [
          { row: 2, ...stationError },
          { row: 3, ...stationError },
          {
            row: 4,
            column: 'serial_no',
            code: 'OUT_OF_SCOPE',
            message: 'Existing equipment is outside caller station scope',
          },
        ],
        warnings: [],
      } satisfies ImportResult,
      'only the in-scope row may be imported and each refused row must name the right column',
    );

    // Chỉ thêm đúng một chi nhánh và một máy; mọi dòng cũ giữ nguyên.
    const after = await readAllTables();
    expectSafeEqual(
      after.branchRows.slice(0, before.branchRows.length),
      before.branchRows,
      'existing branches must stay unchanged',
    );
    expectSafeEqual(
      after.branchRows.slice(before.branchRows.length).map((row) => row.name),
      ['Branch T62 valid'],
      'only the branch of the in-scope row may be created',
    );
    expectSafeEqual(
      after.machines.slice(0, before.machines.length),
      before.machines,
      'existing machines must stay unchanged',
    );
    expectSafeEqual(
      after.machines.slice(before.machines.length).map((row) => row.serial_no),
      ['SN-T62-OK'],
      'only the machine of the in-scope row may be created',
    );
    const newLogRows = after.logRows.slice(before.logRows.length);
    const createdBranchId = after.branchRows.at(-1)!.id;
    const createdMachineId = after.machines.at(-1)!.id;
    expectExactIdSet(
      [...new Set(newLogRows.map((row) => `${row.entity}:${row.entity_id}`))],
      [`branch:${createdBranchId}`, `equipment:${createdMachineId}`],
      'records named in the new audit rows',
    );

    // Cùng tệp đó, người đủ phạm vi nhập được cả bốn dòng và tạo ba chi nhánh còn thiếu.
    const allowed = await postImport('import', adminUser, rows, fields);
    expect(allowed.status).toBe(200);
    expectSafeEqual(
      allowed.body,
      {
        total_rows: 4,
        valid_rows: 4,
        imported_rows: 4,
        created: 1,
        updated: 3,
        branches_created: [
          { customer_name: CUSTOMER_NAME, branch_name: 'Branch T62 new machine' },
          { customer_name: CUSTOMER_NAME, branch_name: 'Branch T62 moved machine' },
          { customer_name: CUSTOMER_NAME, branch_name: 'Branch T62 hidden machine' },
        ],
        errors: [],
        warnings: [],
      } satisfies ImportResult,
      'the same file must be fully imported by a caller with every station',
    );
  });

  it.each(['true', 'false'])(
    'T376-63: with dry_run=%s the OUT_OF_SCOPE error of an existing machine holds only row, column, code and message',
    async (dryRun) => {
      const { user } = await createHnUser(`leak-${dryRun}`, ['equipment.view', 'equipment.manage']);
      const serialNo = `SN-T63-${dryRun}`;
      // Mọi giá trị của máy đều khác giá trị trong tệp.
      const hidden = {
        serial_no: serialNo,
        terminal_no: `TML-HIDDEN-${dryRun}`,
        model: 'Hidden model',
        manufacturer: 'Hidden maker',
        distributor: 'Hidden distributor',
        contract_no: 'HIDDEN-CONTRACT',
        software_version: 'hidden-sw',
        note: 'Hidden note',
        install_date: '2021-02-03',
      };
      const id = await createMachine({
        ...hidden,
        equipment_type: 'H68VL',
        customer_id: hiddenCustomerId,
        station_id: hcmId,
      });
      const rows = [
        ['serial_no', 'equipment_type', 'customer_name', 'station_name'],
        [serialNo, 'I60XL', CUSTOMER_NAME, 'HN Import'],
      ];
      const fields = { mode: 'VALID_ONLY', dry_run: dryRun, create_missing_branches: 'false' };
      const before = await readAllTables();

      const res = await postImport('import', user, rows, fields);
      expect(res.status).toBe(200);
      const [error, ...others] = (res.body as ImportResult).errors;
      expect(others.length).toBe(0);
      expectExactIdSet(
        Object.keys(error ?? {}),
        ['row', 'column', 'code', 'message'],
        'fields of the OUT_OF_SCOPE error',
      );
      expectSafeEqual(
        res.body,
        {
          ...EMPTY_RESULT,
          total_rows: 1,
          valid_rows: 0,
          errors: [
            {
              row: 2,
              column: 'serial_no',
              code: 'OUT_OF_SCOPE',
              message: 'Existing equipment is outside caller station scope',
            },
          ],
        },
        'the response must hold exactly the generic OUT_OF_SCOPE error',
      );
      const text = JSON.stringify(res.body);
      const hiddenValues = [
        ...Object.values(hidden),
        'H68VL',
        HIDDEN_CUSTOMER_NAME,
        'HCM Import',
        `"${id}"`,
      ];
      expectSafe(
        hiddenValues.every((value) => !text.includes(value)),
        'the response text must not hold any value of the out-of-scope machine',
      );
      expectSafeEqual(await readAllTables(), before, 'the refused row must write to no table');

      // Cùng tệp đó, người đủ phạm vi không gặp lỗi này.
      const allowed = await postImport('import', adminUser, rows, fields);
      expect(allowed.status).toBe(200);
      expectSafeEqual(
        allowed.body,
        {
          ...EMPTY_RESULT,
          total_rows: 1,
          valid_rows: 1,
          imported_rows: dryRun === 'true' ? 0 : 1,
          updated: dryRun === 'true' ? 0 : 1,
        },
        'the same row must be valid for a caller with every station',
      );
    },
  );
});
