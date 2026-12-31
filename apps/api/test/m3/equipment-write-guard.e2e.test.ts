import type { AuditLogDto, EquipmentDetailDto, Page, Permission } from '@vpm/shared';
import { and, asc, eq, gt } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { CatalogService } from '../../src/modules/m1-platform/core/catalog.service.js';
import { auditLog, rolePermissions } from '../../src/modules/m1-platform/schema.js';
import { contacts } from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { errorOf, errorWithoutDetails, sendJson, versionOf } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { makeWorkbookBuffer } from '../helpers/web-excel.js';
import {
  awaitSensitiveRequest,
  createCustomRole,
  getMaxAuditId,
} from '../helpers/writer-verification.js';

const INITIAL_PRICES = {
  list_price: 410000.5,
  sales_price: 390000.25,
  settlement_price: 385000,
  cost_price: 370000,
};
const INITIAL_BIOS = ['bios', 'guard', 'initial'].join('-');
const OTHER_BIOS = ['bios', 'guard', 'other'].join('-');

/** Nhãn cho tên ca, trường gửi lên, giá trị gửi lên. Tên ca chỉ in nhãn. */
const SENSITIVE_CASES: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ['list_price', { list_price: 123 }],
  ['list_price = null', { list_price: null }],
  ['sales_price', { sales_price: 123 }],
  ['sales_price = null', { sales_price: null }],
  ['settlement_price', { settlement_price: 123 }],
  ['settlement_price = null', { settlement_price: null }],
  ['cost_price', { cost_price: 123 }],
  ['cost_price = null', { cost_price: null }],
  ['bios_password', { bios_password: OTHER_BIOS }],
  ['bios_password = null', { bios_password: null }],
];

interface LogRow {
  entity: string;
  entity_id: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
}

function sortedLogRows(rows: readonly LogRow[]): LogRow[] {
  const keyOf = (r: LogRow) =>
    JSON.stringify([r.entity, r.entity_id, r.field, r.old_value, r.new_value]);
  return rows
    .map(({ entity, entity_id, field, old_value, new_value }) => ({
      entity,
      entity_id,
      field,
      old_value,
      new_value,
    }))
    .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
}

describe('M3 Equipment write guards (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let viewer: LoggedInTestUser;
  let manager: LoggedInTestUser;
  let hnId: number;
  let hcmId: number;
  let customerId: number;
  let otherCustomerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    hnId = (await insertTestStation(testApp.db, { name: 'HN Guard' })).id;
    hcmId = (await insertTestStation(testApp.db, { name: 'HCM Guard' })).id;
    otherCustomerId = (await insertTestCustomer(testApp.db, { name: 'Decoy Guard Bank' })).id;
    customerId = (await insertTestCustomer(testApp.db, { name: 'Guard Bank' })).id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm3.guard.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    await createCustomRole(testApp.db, {
      code: 'GUARD_VIEWER',
      permissions: ['equipment.view', 'equipment.view_sensitive', 'contact.manage'],
    });
    viewer = await createAndLoginUser(testApp.db, server, {
      username: 'm3.guard.viewer',
      roleCodes: ['GUARD_VIEWER'],
      stationIds: [hnId],
    });
    await createCustomRole(testApp.db, {
      code: 'GUARD_MANAGER',
      permissions: ['equipment.view', 'equipment.manage'],
    });
    manager = await createAndLoginUser(testApp.db, server, {
      username: 'm3.guard.manager',
      roleCodes: ['GUARD_MANAGER'],
      stationIds: [hnId],
    });

    // Máy mồi: có sẵn trước mọi ca, khác khách hàng, khác loại, có giá và BIOS.
    const decoy = await sendJson(server, adminUser, 'post', '/equipment', {
      serial_no: 'SN-GUARD-DECOY',
      equipment_type: 'H68VL',
      model: 'Decoy Model',
      customer_id: otherCustomerId,
      station_id: hcmId,
      ...INITIAL_PRICES,
      bios_password: OTHER_BIOS,
    });
    expect(decoy.status).toBe(201);
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  /** Mọi dòng máy và mọi dòng nhật ký, đủ cột. */
  async function readState() {
    return {
      machines: await testApp.db.select().from(equipment).orderBy(asc(equipment.id)),
      logRows: await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id)),
    };
  }

  async function machineRow(id: number) {
    const [row] = await testApp.db.select().from(equipment).where(eq(equipment.id, id));
    expectSafe(row !== undefined, 'the machine must be stored');
    return row!;
  }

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

  /** Người dùng có đủ quyền nêu trong `permissions`, kèm hàm gỡ một quyền khỏi vai trò. */
  async function createRevocableUser(suffix: string, permissions: Permission[]) {
    const role = await createCustomRole(testApp.db, {
      code: `GUARD_REVOKE_${suffix.toUpperCase()}`,
      permissions,
    });
    const user = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: `m3.guard.revoke.${suffix}`,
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

  it.each(['equipment_type', 'customer_id'] as const)(
    'T376-48: POST /equipment without %s returns 400 VALIDATION_FAILED and stores no machine and no audit row',
    async (missingField) => {
      const server = testApp.app.getHttpServer();
      const fullBody: Record<string, unknown> = {
        serial_no: `SN-T48-${missingField}`,
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hnId,
      };
      const body = Object.fromEntries(
        Object.entries(fullBody).filter(([field]) => field !== missingField),
      );
      const before = await readState();

      const res = await sendJson(server, adminUser, 'post', '/equipment', body);
      expectSafeEqual(
        errorOf(res),
        { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
        'POST without a required field must return 400 VALIDATION_FAILED',
      );
      expectSafeEqual(
        await readState(),
        before,
        'POST without a required field must leave machines and audit rows unchanged',
      );

      // Cùng dữ liệu, đủ trường thì tạo được: lỗi trên chỉ do thiếu trường.
      const accepted = await sendJson(server, adminUser, 'post', '/equipment', fullBody);
      expect(accepted.status).toBe(201);
    },
  );

  it('T376-49: POST /equipment without equipment.manage returns 403 and leaves machines and audit rows unchanged', async () => {
    const server = testApp.app.getHttpServer();
    const body = {
      serial_no: 'SN-T49-POST',
      equipment_type: 'I60XL',
      customer_id: customerId,
      station_id: hnId,
    };
    const before = await readState();

    const denied = await sendJson(server, viewer, 'post', '/equipment', body);
    expectSafeEqual(
      errorOf(denied),
      errorWithoutDetails(403, 'FORBIDDEN'),
      'POST without equipment.manage must return 403 FORBIDDEN',
    );
    // Quyền được kiểm trước dữ liệu gửi lên: dữ liệu sai vẫn 403, không phải 400.
    const deniedInvalid = await sendJson(server, viewer, 'post', '/equipment', {});
    expectSafeEqual(
      errorOf(deniedInvalid),
      errorWithoutDetails(403, 'FORBIDDEN'),
      'POST without equipment.manage must be refused before the body is read',
    );
    expectSafeEqual(
      await readState(),
      before,
      'refused POST must leave machines and audit rows unchanged',
    );

    expect((await sendJson(server, adminUser, 'post', '/equipment', body)).status).toBe(201);
  });

  it('T376-49: PUT /equipment/:id without equipment.manage returns 403 and leaves machines and audit rows unchanged', async () => {
    const server = testApp.app.getHttpServer();
    const id = await createMachine({ serial_no: 'SN-T49-PUT', model: 'Before T49' });
    const body = {
      serial_no: 'SN-T49-PUT',
      equipment_type: 'I60XL',
      model: 'After T49',
      customer_id: customerId,
      station_id: hnId,
      base_version: await versionOf(testApp.db, 'equipment', id),
    };
    const before = await readState();

    const denied = await sendJson(server, viewer, 'put', `/equipment/${id}`, body);
    expectSafeEqual(
      errorOf(denied),
      errorWithoutDetails(403, 'FORBIDDEN'),
      'PUT without equipment.manage must return 403 FORBIDDEN',
    );
    const deniedInvalid = await sendJson(server, viewer, 'put', `/equipment/${id}`, {});
    expectSafeEqual(
      errorOf(deniedInvalid),
      errorWithoutDetails(403, 'FORBIDDEN'),
      'PUT without equipment.manage must be refused before the body is read',
    );
    expectSafeEqual(
      await readState(),
      before,
      'refused PUT must leave machines and audit rows unchanged',
    );

    expect((await sendJson(server, adminUser, 'put', `/equipment/${id}`, body)).status).toBe(200);
    expectSafe((await machineRow(id)).model === 'After T49', 'allowed PUT must store the model');
  });

  it.each(['post', 'put'] as const)(
    'T376-49: equipment.manage revoked after the guard and before the write transaction makes %s return 403 with nothing stored',
    async (method) => {
      const server = testApp.app.getHttpServer();
      const { user, revoke } = await createRevocableUser(method, [
        'equipment.view',
        'equipment.manage',
      ]);
      const existingId = await createMachine({
        serial_no: `SN-T49-REVOKE-${method}`,
        model: 'Before revoke',
      });
      const path = method === 'post' ? '/equipment' : `/equipment/${existingId}`;
      const body = {
        serial_no: method === 'post' ? 'SN-T49-REVOKE-NEW' : `SN-T49-REVOKE-${method}`,
        equipment_type: 'I60XL',
        model: 'After revoke',
        customer_id: customerId,
        station_id: hnId,
        ...(method === 'put' ? { base_version: 1 } : {}),
      };
      const before = await readState();

      // Danh mục loại máy được đọc sau guard và trước giao dịch ghi: gỡ quyền đúng lúc đó.
      const catalogService = testApp.app.get(CatalogService);
      const list = catalogService.list.bind(catalogService);
      const spy = vi.spyOn(catalogService, 'list').mockImplementationOnce(async (...args) => {
        await revoke('equipment.manage');
        return list(...args);
      });
      try {
        const res = await sendJson(server, user, method, path, body);
        expect(spy.mock.calls.length).toBe(1);
        expectSafeEqual(
          errorOf(res),
          errorWithoutDetails(403, 'FORBIDDEN'),
          'a write whose permission was just revoked must return 403 FORBIDDEN',
        );
      } finally {
        spy.mockRestore();
      }
      expectSafeEqual(
        await readState(),
        before,
        'a write whose permission was just revoked must leave everything unchanged',
      );

      const allowed = await sendJson(server, adminUser, method, path, body);
      expect(allowed.status).toBe(method === 'post' ? 201 : 200);
    },
  );

  it('T376-50: POST /equipment at a station outside the caller scope returns 404, adds no machine and writes no audit row', async () => {
    const server = testApp.app.getHttpServer();
    const body = {
      serial_no: 'SN-T50-HCM',
      equipment_type: 'I60XL',
      customer_id: customerId,
      station_id: hcmId,
    };
    const before = await readState();

    const res = await sendJson(server, manager, 'post', '/equipment', body);
    expectSafeEqual(
      errorOf(res),
      errorWithoutDetails(404, 'NOT_FOUND'),
      'POST at an out-of-scope station must return 404 NOT_FOUND',
    );
    const after = await readState();
    expectSafeEqual(after.machines, before.machines, 'refused POST must add no machine');
    expectSafeEqual(after.logRows, before.logRows, 'refused POST must write no audit row');

    // Cùng người đó tạo được ở trạm của mình; cùng dữ liệu đó, người đủ phạm vi tạo được.
    const inScope = await sendJson(server, manager, 'post', '/equipment', {
      ...body,
      serial_no: 'SN-T50-HN',
      station_id: hnId,
    });
    expect(inScope.status).toBe(201);
    expect((await sendJson(server, adminUser, 'post', '/equipment', body)).status).toBe(201);
  });

  it.each(SENSITIVE_CASES)(
    'T376-51: a WEB session without equipment.view_sensitive that sends %s creates nothing with POST and changes no field or version with PUT',
    async (label, sensitivePart) => {
      const server = testApp.app.getHttpServer();
      const serialNo = `SN-T51-${label}`;
      const id = await createMachine({
        serial_no: serialNo,
        model: 'Before T51',
        ...INITIAL_PRICES,
        bios_password: INITIAL_BIOS,
      });
      const postBody = {
        serial_no: `${serialNo}-NEW`,
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hnId,
        ...sensitivePart,
      };
      const putBody = {
        serial_no: serialNo,
        equipment_type: 'I60XL',
        model: 'After T51',
        customer_id: customerId,
        station_id: hnId,
        base_version: 1,
        ...sensitivePart,
      };
      const before = await readState();

      const post = await sendJson(server, manager, 'post', '/equipment', postBody);
      expectSafeEqual(
        errorOf(post),
        errorWithoutDetails(403, 'FORBIDDEN'),
        'POST with a sensitive field must return 403 FORBIDDEN',
      );
      expectSafeEqual(
        await readState(),
        before,
        'POST with a sensitive field must create no machine and no audit row',
      );

      const put = await sendJson(server, manager, 'put', `/equipment/${id}`, putBody);
      expectSafeEqual(
        errorOf(put),
        errorWithoutDetails(403, 'FORBIDDEN'),
        'PUT with a sensitive field must return 403 FORBIDDEN',
      );
      const row = await machineRow(id);
      expectSafe(row.model === 'Before T51', 'refused PUT must not store the ordinary field');
      expect(row.version).toBe(1);
      expectSafeEqual(
        await readState(),
        before,
        'PUT with a sensitive field must leave every column and audit row unchanged',
      );

      // Cùng dữ liệu đó, người có quyền gửi thì được: lỗi trên chỉ do thiếu quyền.
      const allowedPost = await sendJson(server, adminUser, 'post', '/equipment', postBody);
      expect(allowedPost.status).toBe(201);
      const allowedPut = await sendJson(server, adminUser, 'put', `/equipment/${id}`, putBody);
      expect(allowedPut.status).toBe(200);
      const saved = await machineRow(id);
      expectSafe(saved.model === 'After T51', 'allowed PUT must store the ordinary field');
      expect(saved.version).toBe(2);
    },
  );

  it('T376-52: bios_password_enc never holds the plain password after POST or PUT, and GET bios-password still returns it', async () => {
    const server = testApp.app.getHttpServer();

    async function expectEncrypted(id: number, plain: string): Promise<void> {
      const stored = (await machineRow(id)).bios_password_enc;
      expectSafe(stored !== null && stored.length > 0, 'the BIOS column must be filled');
      const plainBytes = Buffer.from(plain, 'utf8');
      expectSafe(!stored!.includes(plainBytes), 'the BIOS column must not hold the plain bytes');
      expectSafe(
        !stored!.includes(Buffer.from(plainBytes.toString('base64'), 'utf8')),
        'the BIOS column must not hold the password in base64',
      );
      expectSafe(
        !stored!.includes(Buffer.from(plainBytes.toString('hex'), 'utf8')),
        'the BIOS column must not hold the password in hex',
      );
      const res = await sendJson(server, adminUser, 'get', `/equipment/${id}/bios-password`);
      expect(res.status).toBe(200);
      expectSafeEqual(
        res.body,
        { bios_password: plain },
        'GET bios-password must return exactly the password that was set',
      );
    }

    const id = await createMachine({ serial_no: 'SN-T52', bios_password: INITIAL_BIOS });
    await expectEncrypted(id, INITIAL_BIOS);

    const put = await sendJson(server, adminUser, 'put', `/equipment/${id}`, {
      serial_no: 'SN-T52',
      equipment_type: 'I60XL',
      customer_id: customerId,
      station_id: hnId,
      bios_password: OTHER_BIOS,
      base_version: 1,
    });
    expect(put.status).toBe(200);
    await expectEncrypted(id, OTHER_BIOS);
  });

  it('T376-53: GET /equipment/:id/log returns exactly the machine, module and contact link rows of that machine', async () => {
    const server = testApp.app.getHttpServer();
    const seeds = [
      { serial_no: 'SN-T53-A', part: 'PART-A', contactName: 'Contact T53 A', phone: '0900000531' },
      { serial_no: 'SN-T53-B', part: 'PART-B', contactName: 'Contact T53 B', phone: '0900000532' },
    ];
    const contactRows = await awaitSensitiveDb(
      'insert contacts',
      testApp.db
        .insert(contacts)
        .values(
          seeds.map((seed) => ({
            customer_id: customerId,
            name: seed.contactName,
            gender: 'MALE',
            mobile_phone: seed.phone,
          })),
        )
        .returning({ id: contacts.id }),
    );

    const auditStart = await getMaxAuditId(testApp.db);
    const machineIds: number[] = [];
    for (const seed of seeds) {
      machineIds.push(await createMachine({ serial_no: seed.serial_no }));
    }
    const file = await makeWorkbookBuffer([
      ['equipment_serial_no', 'sparepart_code'],
      ...seeds.map((seed) => [seed.serial_no, seed.part]),
    ]);
    const imported = await awaitSensitiveRequest(
      'POST import-modules',
      request(server)
        .post('/api/v1/equipment/import-modules')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .field('mode', 'ALL_OR_NOTHING')
        .field('dry_run', 'false')
        .attach('file', file, 'modules.xlsx'),
    );
    expect(imported.status).toBe(200);
    for (const [index, id] of machineIds.entries()) {
      const linked = await sendJson(server, adminUser, 'put', `/equipment/${id}/contacts`, {
        contact_ids: [contactRows[index]!.id],
        base_contact_ids: [],
      });
      expect(linked.status).toBe(200);
    }
    // Dòng mồi: thực thể khác trùng số id với máy A.
    await testApp.db.insert(auditLog).values({
      entity: 'customer',
      entity_id: String(machineIds[0]),
      field: 'name',
      old_value: 'Decoy old',
      new_value: 'Decoy new',
      user_id: adminUser.id,
      at: new Date(),
      source: 'WEB',
    });

    for (const [index, id] of machineIds.entries()) {
      const seed = seeds[index]!;
      const base = { entity_id: String(id), old_value: null };
      const expected: LogRow[] = [
        { ...base, entity: 'equipment', field: 'serial_no', new_value: seed.serial_no },
        { ...base, entity: 'equipment', field: 'equipment_type', new_value: 'I60XL' },
        { ...base, entity: 'equipment', field: 'customer_id', new_value: String(customerId) },
        { ...base, entity: 'equipment', field: 'station_id', new_value: String(hnId) },
        {
          ...base,
          entity: 'equipment_module',
          field: 'module',
          new_value: JSON.stringify({
            parent_id: null,
            sparepart_code: seed.part,
            description: null,
            brand: null,
            model_type: null,
            serial_no: null,
            factory_serial_no: null,
            hardware_version: null,
            software_version: null,
            made_date: null,
            warranty_start: null,
            warranty_end: null,
            ticket_id: null,
          }),
        },
        {
          ...base,
          entity: 'equipment_contact',
          field: 'contact_id',
          new_value: String(contactRows[index]!.id),
        },
      ];
      const res = await sendJson(server, adminUser, 'get', `/equipment/${id}/log?page_size=200`);
      expect(res.status).toBe(200);
      const body = res.body as Page<AuditLogDto>;
      expect(body.total).toBe(6);
      expectSafeEqual(
        sortedLogRows(body.items),
        sortedLogRows(expected),
        'the log must hold exactly the rows of the requested machine',
      );
    }

    // Cả hai máy đều đã có nhật ký đủ ba loại: 6 dòng mỗi máy, thêm một dòng mồi.
    const written = await testApp.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(gt(auditLog.id, auditStart));
    expect(written.length).toBe(13);
  });
});
