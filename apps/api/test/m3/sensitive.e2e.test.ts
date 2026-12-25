import { randomBytes } from 'node:crypto';
import type { AuditLogDto, EquipmentDetailDto, EquipmentListItemDto, Page } from '@vpm/shared';
import { EQUIPMENT_SENSITIVE_FIELDS } from '@vpm/shared';
import { asc, eq, gt, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { extractSessionCookie } from '../helpers/test-user.js';
import { awaitSensitiveRequest } from '../helpers/writer-verification.js';

interface SimpleAuditRow {
  entity: string;
  entity_id: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
}

function normalizeAuditRows(
  rows: ReadonlyArray<{
    entity: string;
    entity_id: string;
    field: string | null;
    old_value: string | null;
    new_value: string | null;
  }>,
): SimpleAuditRow[] {
  return rows
    .map((r) => ({
      entity: r.entity,
      entity_id: r.entity_id,
      field: r.field,
      old_value: r.old_value,
      new_value: r.new_value,
    }))
    .sort((a, b) =>
      `${a.entity}|${a.entity_id}|${a.field ?? ''}|${a.old_value ?? ''}|${a.new_value ?? ''}`.localeCompare(
        `${b.entity}|${b.entity_id}|${b.field ?? ''}|${b.old_value ?? ''}|${b.new_value ?? ''}`,
      ),
    );
}

async function getMaxAuditId(db: TestApp['db']): Promise<number> {
  const [row] = await db
    .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
    .from(auditLog);
  return row?.maxId ?? 0;
}

async function getAuditRowsAfter(db: TestApp['db'], afterId: number) {
  return db.select().from(auditLog).where(gt(auditLog.id, afterId)).orderBy(asc(auditLog.id));
}

function hasExactPrices(
  obj: unknown,
  expected: {
    list_price: number;
    sales_price: number;
    settlement_price: number;
    cost_price: number;
  },
): boolean {
  if (!obj || typeof obj !== 'object') {
    return false;
  }
  const rec = obj as Record<string, unknown>;
  return (
    rec['list_price'] === expected.list_price &&
    rec['sales_price'] === expected.sales_price &&
    rec['settlement_price'] === expected.settlement_price &&
    rec['cost_price'] === expected.cost_price
  );
}

/** Prices written by `createFreshSensitiveEq`. */
const INITIAL_PRICES = {
  list_price: 100000.5,
  sales_price: 90000.25,
  settlement_price: 85000,
  cost_price: 70000,
};

function sameDbValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) {
    return a.equals(b);
  }
  return false;
}

function sameEquipmentRecord(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean {
  if (!a || !b) {
    return false;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  return keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameDbValue(a[k], b[k]));
}

function sameAuditRows(
  actual: ReadonlyArray<SimpleAuditRow>,
  expected: ReadonlyArray<SimpleAuditRow>,
): boolean {
  const normA = normalizeAuditRows(actual);
  const normB = normalizeAuditRows(expected);
  if (normA.length !== normB.length) {
    return false;
  }
  return normA.every((row, idx) => {
    const exp = normB[idx]!;
    return (
      row.entity === exp.entity &&
      row.entity_id === exp.entity_id &&
      row.field === exp.field &&
      row.old_value === exp.old_value &&
      row.new_value === exp.new_value
    );
  });
}

function expectNoSensitiveKeys(obj: Record<string, unknown>) {
  for (const field of EQUIPMENT_SENSITIVE_FIELDS) {
    expect(field in obj).toBe(false);
  }
  expect('bios_password_enc' in obj).toBe(false);
  expect('bios_password' in obj).toBe(false);
}

describe('M3 Sensitive Fields, BIOS Password & Masking (e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let nonSensitiveMgr: LoggedInTestUser;
  let hcmSensitiveViewer: LoggedInTestUser;
  let stationHnId: number;
  let stationHcmId: number;
  let customerId: number;

  async function createFreshSensitiveEq(serialNo: string, biosPassword = "'abc ") {
    const server = testApp.app.getHttpServer();
    const maxBefore = await getMaxAuditId(testApp.db);

    const createRes = await awaitSensitiveRequest(
      'Create fresh sensitive equipment',
      request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          ...INITIAL_PRICES,
          bios_password: biosPassword,
        }),
    );
    expect(createRes.status).toBe(201);
    const id = (createRes.body as EquipmentDetailDto).id;

    const createAuditRows = await getAuditRowsAfter(testApp.db, maxBefore);

    const [createdRow] = await testApp.db
      .select({ bios_password_enc: equipment.bios_password_enc })
      .from(equipment)
      .where(eq(equipment.id, id))
      .limit(1);
    expect(
      createdRow?.bios_password_enc !== null && createdRow?.bios_password_enc !== undefined,
    ).toBe(true);
    const initialBiosCipherHex = createdRow!.bios_password_enc!.toString('hex');

    return { id, serialNo, initialBiosCipherHex, createAuditRows };
  }

  async function loginAdminSession(headerValue?: string) {
    const server = testApp.app.getHttpServer();
    const req = request(server).post('/api/v1/auth/login');
    if (headerValue !== undefined) {
      req.set('X-VPM-Client', headerValue);
    }
    const res = await awaitSensitiveRequest(
      'Test admin login',
      req.send({ username: adminUser.username, password: adminUser.password }),
    );
    expect(res.status).toBe(200);
    const { cookiePair } = extractSessionCookie(res.headers['set-cookie']);
    const csrfToken = (res.body as { user: { csrf_token: string } }).user.csrf_token;
    return { cookie: cookiePair, csrfToken };
  }

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN Sens', type: 'OPT' });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM Sens', type: 'OPT' });
    stationHnId = hn.id;
    stationHcmId = hcm.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm3.sens.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'm3.sens.coord',
      roleCodes: ['COORD'],
      stationIds: [stationHnId],
    });

    // Custom role: equipment.view + equipment.manage WITHOUT equipment.view_sensitive (Điểm 2)
    const mgrRole = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'EQ_NO_SENS',
        name_vi: 'QL thiết bị không xem giá',
        name_en: 'Equipment Manager Without Sensitive',
        permissions: ['equipment.view', 'equipment.manage'],
      });
    expect(mgrRole.status).toBe(201);

    nonSensitiveMgr = await createAndLoginUser(testApp.db, server, {
      username: 'm3.sens.mgr',
      roleCodes: ['EQ_NO_SENS'],
      stationIds: [stationHnId],
    });

    // Custom role with equipment.view_sensitive scoped ONLY to HCM
    const sensRole = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'EQ_SENS_HCM',
        name_vi: 'Xem nhạy cảm HCM',
        name_en: 'HCM Sensitive Viewer',
        permissions: ['equipment.view', 'equipment.view_sensitive'],
      });
    expect(sensRole.status).toBe(201);

    hcmSensitiveViewer = await createAndLoginUser(testApp.db, server, {
      username: 'm3.sens.hcm',
      roleCodes: ['EQ_SENS_HCM'],
      stationIds: [stationHcmId],
    });

    const cust = await insertTestCustomer(testApp.db, { name: 'Sensitive Bank Test' });
    customerId = cust.id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('exposes price fields only to equipment.view_sensitive on WEB and never exposes bios_password_enc', async () => {
    const server = testApp.app.getHttpServer();
    const { id: eqId, serialNo, createAuditRows } = await createFreshSensitiveEq('SN-SENS-VIS-001');

    // Verify exact unfiltered creation audit_log rows (no entity/entity_id filter)
    expect(
      sameAuditRows(createAuditRows, [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'serial_no',
          old_value: null,
          new_value: serialNo,
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'customer_id',
          old_value: null,
          new_value: String(customerId),
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'station_id',
          old_value: null,
          new_value: String(stationHnId),
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'equipment_status',
          old_value: null,
          new_value: 'IN_USE',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'bios_password_enc',
          old_value: null,
          new_value: '***',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'list_price',
          old_value: null,
          new_value: '100000.5',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'sales_price',
          old_value: null,
          new_value: '90000.25',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'settlement_price',
          old_value: null,
          new_value: '85000',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'cost_price',
          old_value: null,
          new_value: '70000',
        },
      ]),
    ).toBe(true);

    // ADMIN sees prices on detail and list; never sees bios_password_enc
    const adminDetail = await awaitSensitiveRequest(
      'ADMIN GET equipment detail',
      request(server).get(`/api/v1/equipment/${eqId}`).set('Cookie', adminUser.cookie),
    );
    expect(adminDetail.status).toBe(200);
    expect(
      hasExactPrices(adminDetail.body, {
        list_price: 100000.5,
        sales_price: 90000.25,
        settlement_price: 85000,
        cost_price: 70000,
      }),
    ).toBe(true);
    expect((adminDetail.body as EquipmentDetailDto).has_bios_password).toBe(true);
    expect('bios_password_enc' in (adminDetail.body as Record<string, unknown>)).toBe(false);
    expect('bios_password' in (adminDetail.body as Record<string, unknown>)).toBe(false);

    // COORD does NOT have any of the 4 price keys or bios_password_enc in detail OR list
    const coordDetail = await awaitSensitiveRequest(
      'COORD GET equipment detail',
      request(server).get(`/api/v1/equipment/${eqId}`).set('Cookie', coordUser.cookie),
    );
    expect(coordDetail.status).toBe(200);
    expectNoSensitiveKeys(coordDetail.body as Record<string, unknown>);

    const coordList = await awaitSensitiveRequest(
      'COORD GET equipment list',
      request(server).get('/api/v1/equipment').set('Cookie', coordUser.cookie),
    );
    expect(coordList.status).toBe(200);
    const listItem = (coordList.body as Page<EquipmentListItemDto>).items.find(
      (i) => i.id === eqId,
    ) as unknown as Record<string, unknown>;
    expect(listItem !== undefined).toBe(true);
    expectNoSensitiveKeys(listItem);
  });

  it('GET /equipment/{id}/bios-password enforces view_sensitive & scope, returns verbatim password, and writes exact BIOS_PASSWORD_VIEWED audit row', async () => {
    const server = testApp.app.getHttpServer();
    const { id: eqId } = await createFreshSensitiveEq('SN-SENS-BIOS-VIEW-001');

    const maxBeforeDenied = await getMaxAuditId(testApp.db);

    // COORD -> 403
    const coordBios = await awaitSensitiveRequest(
      'COORD GET equipment bios-password',
      request(server)
        .get(`/api/v1/equipment/${eqId}/bios-password`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordBios.status).toBe(403);

    // Out-of-scope viewer WITH equipment.view_sensitive -> 404
    const hcmBios = await awaitSensitiveRequest(
      'Out-of-scope GET equipment bios-password',
      request(server)
        .get(`/api/v1/equipment/${eqId}/bios-password`)
        .set('Cookie', hcmSensitiveViewer.cookie),
    );
    expect(hcmBios.status).toBe(404);

    // Neither denied request writes any audit_log row
    expect((await getAuditRowsAfter(testApp.db, maxBeforeDenied)).length).toBe(0);

    // ADMIN on WEB -> 200 with exact verbatim password "'abc "
    const maxBeforeAdminView = await getMaxAuditId(testApp.db);
    const adminBios = await awaitSensitiveRequest(
      'ADMIN GET equipment bios-password',
      request(server)
        .get(`/api/v1/equipment/${eqId}/bios-password`)
        .set('Cookie', adminUser.cookie),
    );
    expect(adminBios.status).toBe(200);
    const adminBiosBody = adminBios.body as Record<string, unknown>;
    expect(
      Object.keys(adminBiosBody).join(',') === 'bios_password' &&
        adminBiosBody['bios_password'] === "'abc ",
    ).toBe(true);

    // Exactly 1 new audit row across entire audit_log: BIOS_PASSWORD_VIEWED with null old/new
    const added = await getAuditRowsAfter(testApp.db, maxBeforeAdminView);
    expect(
      sameAuditRows(added, [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'BIOS_PASSWORD_VIEWED',
          old_value: null,
          new_value: null,
        },
      ]),
    ).toBe(true);
    expect(added[0]?.user_id).toBe(adminUser.id);
  });

  it('masks all 4 price fields as *** for COORD in both GET /equipment/{id}/log and GET /audit, while ADMIN sees exact values (Fix 5)', async () => {
    const server = testApp.app.getHttpServer();
    const { id: eqId, serialNo } = await createFreshSensitiveEq('SN-SENS-MASK-001');

    const maxBeforeUpdate = await getMaxAuditId(testApp.db);

    // ADMIN updates ALL 4 prices (preserving bios_password by omitting it)
    const upd = await awaitSensitiveRequest(
      'ADMIN PUT equipment prices',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          list_price: 110000,
          sales_price: 95000,
          settlement_price: 88000,
          cost_price: 72000,
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(upd.status).toBe(200);

    // Exact 4 new audit rows across entire audit_log
    const addedAfterUpdate = await getAuditRowsAfter(testApp.db, maxBeforeUpdate);
    expect(
      sameAuditRows(addedAfterUpdate, [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'list_price',
          old_value: '100000.5',
          new_value: '110000',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'sales_price',
          old_value: '90000.25',
          new_value: '95000',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'settlement_price',
          old_value: '85000',
          new_value: '88000',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'cost_price',
          old_value: '70000',
          new_value: '72000',
        },
      ]),
    ).toBe(true);

    const expectedMaskedPriceLogs = normalizeAuditRows([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'list_price',
        old_value: null,
        new_value: '***',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'sales_price',
        old_value: null,
        new_value: '***',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'settlement_price',
        old_value: null,
        new_value: '***',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'cost_price',
        old_value: null,
        new_value: '***',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'list_price',
        old_value: '***',
        new_value: '***',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'sales_price',
        old_value: '***',
        new_value: '***',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'settlement_price',
        old_value: '***',
        new_value: '***',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'cost_price',
        old_value: '***',
        new_value: '***',
      },
    ]);

    const expectedRealPriceLogs = normalizeAuditRows([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'list_price',
        old_value: null,
        new_value: '100000.5',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'sales_price',
        old_value: null,
        new_value: '90000.25',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'settlement_price',
        old_value: null,
        new_value: '85000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'cost_price',
        old_value: null,
        new_value: '70000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'list_price',
        old_value: '100000.5',
        new_value: '110000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'sales_price',
        old_value: '90000.25',
        new_value: '95000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'settlement_price',
        old_value: '85000',
        new_value: '88000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'cost_price',
        old_value: '70000',
        new_value: '72000',
      },
    ]);

    const isPriceRow = (r: AuditLogDto) =>
      r.entity === 'equipment' &&
      r.field !== null &&
      (EQUIPMENT_SENSITIVE_FIELDS as readonly string[]).includes(r.field);

    // COORD GET /equipment/{id}/log -> ALL 4 prices masked as ***
    const coordEqLog = await awaitSensitiveRequest(
      'COORD GET equipment log',
      request(server)
        .get(`/api/v1/equipment/${eqId}/log?page_size=200`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordEqLog.status).toBe(200);
    expect(
      sameAuditRows(
        (coordEqLog.body as Page<AuditLogDto>).items.filter(isPriceRow),
        expectedMaskedPriceLogs,
      ),
    ).toBe(true);

    // ADMIN GET /equipment/{id}/log -> ALL 4 prices show exact values
    const adminEqLog = await awaitSensitiveRequest(
      'ADMIN GET equipment log',
      request(server)
        .get(`/api/v1/equipment/${eqId}/log?page_size=200`)
        .set('Cookie', adminUser.cookie),
    );
    expect(adminEqLog.status).toBe(200);
    expect(
      sameAuditRows(
        (adminEqLog.body as Page<AuditLogDto>).items.filter(isPriceRow),
        expectedRealPriceLogs,
      ),
    ).toBe(true);

    // GET /audit -> ALL 4 prices masked for COORD, exact values for ADMIN
    const coordAudit = await awaitSensitiveRequest(
      'COORD GET equipment audit',
      request(server)
        .get(`/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordAudit.status).toBe(200);
    expect(
      sameAuditRows(
        (coordAudit.body as Page<AuditLogDto>).items.filter(isPriceRow),
        expectedMaskedPriceLogs,
      ),
    ).toBe(true);

    const adminAudit = await awaitSensitiveRequest(
      'ADMIN GET equipment audit',
      request(server)
        .get(`/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`)
        .set('Cookie', adminUser.cookie),
    );
    expect(adminAudit.status).toBe(200);
    expect(
      sameAuditRows(
        (adminAudit.body as Page<AuditLogDto>).items.filter(isPriceRow),
        expectedRealPriceLogs,
      ),
    ).toBe(true);
  });

  it('việc 35 (WEB -> opposite app header & omitted): WEB sessions keep all 4 prices, BIOS, unmasked /log & /audit, and source=WEB', async () => {
    const server = testApp.app.getHttpServer();
    const generatedBios = `bios-web-${randomBytes(12).toString('base64url')}`;
    const { id: eqId, serialNo } = await createFreshSensitiveEq(
      'SN-V35-WEB-OPP-001',
      generatedBios,
    );
    const explicitWebSession = await loginAdminSession('web');

    // Update all 4 prices from default WEB session while sending opposite header (X-VPM-Client: app)
    const updatedPrices = {
      list_price: 110000,
      sales_price: 95000,
      settlement_price: 88000,
      cost_price: 72000,
    };
    const maxBeforeWebPut = await getMaxAuditId(testApp.db);
    const upd = await awaitSensitiveRequest(
      'WEB PUT prices with app header',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .set('X-VPM-Client', 'app')
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          ...updatedPrices,
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(upd.status).toBe(200);
    expect(hasExactPrices(upd.body, updatedPrices)).toBe(true);
    const webPutAudits = await getAuditRowsAfter(testApp.db, maxBeforeWebPut);
    expect(webPutAudits.length).toBeGreaterThanOrEqual(4);
    expect(webPutAudits.every((r) => r.source === 'WEB')).toBe(true);

    const expectedRealPriceLogs = normalizeAuditRows([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'list_price',
        old_value: null,
        new_value: '100000.5',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'sales_price',
        old_value: null,
        new_value: '90000.25',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'settlement_price',
        old_value: null,
        new_value: '85000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'cost_price',
        old_value: null,
        new_value: '70000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'list_price',
        old_value: '100000.5',
        new_value: '110000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'sales_price',
        old_value: '90000.25',
        new_value: '95000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'settlement_price',
        old_value: '85000',
        new_value: '88000',
      },
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'cost_price',
        old_value: '70000',
        new_value: '72000',
      },
    ]);

    // Check both default WEB login & explicit 'web' login, both with opposite 'app' header and omitted header
    for (const webSess of [adminUser, explicitWebSession]) {
      for (const reqHdr of ['app', undefined]) {
        const listReq = request(server).get('/api/v1/equipment').set('Cookie', webSess.cookie);
        if (reqHdr !== undefined) listReq.set('X-VPM-Client', reqHdr);
        const listRes = await awaitSensitiveRequest('WEB GET /equipment', listReq);
        expect(listRes.status).toBe(200);
        const listItem = (listRes.body as Page<EquipmentListItemDto>).items.find(
          (i) => i.id === eqId,
        );
        expect(hasExactPrices(listItem, updatedPrices)).toBe(true);

        const detailReq = request(server)
          .get(`/api/v1/equipment/${eqId}`)
          .set('Cookie', webSess.cookie);
        if (reqHdr !== undefined) detailReq.set('X-VPM-Client', reqHdr);
        const detailRes = await awaitSensitiveRequest('WEB GET /equipment/:id', detailReq);
        expect(detailRes.status).toBe(200);
        expect(hasExactPrices(detailRes.body, updatedPrices)).toBe(true);

        const biosReq = request(server)
          .get(`/api/v1/equipment/${eqId}/bios-password`)
          .set('Cookie', webSess.cookie);
        if (reqHdr !== undefined) biosReq.set('X-VPM-Client', reqHdr);
        const biosRes = await awaitSensitiveRequest('WEB GET bios-password', biosReq);
        expect(biosRes.status).toBe(200);
        const fetchedBios = (biosRes.body as { bios_password?: unknown }).bios_password;
        expect(fetchedBios === generatedBios).toBe(true);

        for (const auditPath of [
          `/api/v1/equipment/${eqId}/log?page_size=200`,
          `/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`,
        ]) {
          const auditReq = request(server).get(auditPath).set('Cookie', webSess.cookie);
          if (reqHdr !== undefined) auditReq.set('X-VPM-Client', reqHdr);
          const auditRes = await awaitSensitiveRequest('WEB GET price audit', auditReq);
          expect(auditRes.status).toBe(200);
          const priceRows = (auditRes.body as Page<AuditLogDto>).items.filter(
            (r) =>
              r.entity === 'equipment' &&
              r.field !== null &&
              (EQUIPMENT_SENSITIVE_FIELDS as readonly string[]).includes(r.field),
          );
          expect(sameAuditRows(priceRows, expectedRealPriceLogs)).toBe(true);
        }
      }
    }

    // POST /equipment from WEB sending opposite X-VPM-Client: app with price & generated BIOS -> 201, source='WEB'
    const postBios = `bios-post-${randomBytes(12).toString('base64url')}`;
    const maxBeforeWebPost = await getMaxAuditId(testApp.db);
    const webPostWithAppHdr = await awaitSensitiveRequest(
      'WEB POST with app header',
      request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .set('X-VPM-Client', 'app')
        .send({
          serial_no: 'SN-V35-WEB-POST-APP-HDR',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          sales_price: 55000,
          bios_password: postBios,
        }),
    );
    expect(webPostWithAppHdr.status).toBe(201);
    expect((webPostWithAppHdr.body as EquipmentDetailDto).sales_price === 55000).toBe(true);
    const webPostAudits = await getAuditRowsAfter(testApp.db, maxBeforeWebPost);
    expect(webPostAudits.length).toBeGreaterThan(0);
    expect(webPostAudits.every((r) => r.source === 'WEB')).toBe(true);
  });

  async function verifyAppSessionRestrictions(reqHdr: 'web' | undefined, suffix: string) {
    const server = testApp.app.getHttpServer();
    const generatedBios = `bios-app-${randomBytes(12).toString('base64url')}`;
    const {
      id: eqId,
      serialNo,
      initialBiosCipherHex,
    } = await createFreshSensitiveEq(`SN-V35-APP-${suffix}`, generatedBios);
    const appSession = await loginAdminSession('app');

    // Update all 4 prices from WEB so /log and /audit contain both null->old and old->new price rows
    const updatedPrices = {
      list_price: 115000,
      sales_price: 97000,
      settlement_price: 89000,
      cost_price: 73000,
    };
    const webUpd = await awaitSensitiveRequest(
      'WEB seed updated prices',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          ...updatedPrices,
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(webUpd.status).toBe(200);

    const expectedMaskedPriceLogs = normalizeAuditRows(
      EQUIPMENT_SENSITIVE_FIELDS.flatMap((field) => {
        const row = { entity: 'equipment', entity_id: String(eqId), field, new_value: '***' };
        return [
          { ...row, old_value: null },
          { ...row, old_value: '***' },
        ];
      }),
    );

    // 1. GET /equipment & GET /equipment/:id omit all 4 price keys and BIOS keys
    const listReq = request(server).get('/api/v1/equipment').set('Cookie', appSession.cookie);
    if (reqHdr !== undefined) listReq.set('X-VPM-Client', reqHdr);
    const appList = await awaitSensitiveRequest('APP GET /equipment', listReq);
    expect(appList.status).toBe(200);
    const appListItem = (appList.body as Page<EquipmentListItemDto>).items.find(
      (i) => i.id === eqId,
    ) as unknown as Record<string, unknown>;
    expect(appListItem !== undefined).toBe(true);
    expectNoSensitiveKeys(appListItem);

    const detailReq = request(server)
      .get(`/api/v1/equipment/${eqId}`)
      .set('Cookie', appSession.cookie);
    if (reqHdr !== undefined) detailReq.set('X-VPM-Client', reqHdr);
    const appDetail = await awaitSensitiveRequest('APP GET /equipment/:id', detailReq);
    expect(appDetail.status).toBe(200);
    expectNoSensitiveKeys(appDetail.body as Record<string, unknown>);

    // 2. GET /equipment/:id/log & GET /audit mask all 4 price fields as *** while preserving null
    for (const auditPath of [
      `/api/v1/equipment/${eqId}/log?page_size=200`,
      `/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`,
    ]) {
      const auditReq = request(server).get(auditPath).set('Cookie', appSession.cookie);
      if (reqHdr !== undefined) auditReq.set('X-VPM-Client', reqHdr);
      const appAuditRes = await awaitSensitiveRequest('APP GET price audit', auditReq);
      expect(appAuditRes.status).toBe(200);
      const appPriceLogs = (appAuditRes.body as Page<AuditLogDto>).items.filter(
        (r) =>
          r.entity === 'equipment' &&
          r.field !== null &&
          (EQUIPMENT_SENSITIVE_FIELDS as readonly string[]).includes(r.field),
      );
      expect(sameAuditRows(appPriceLogs, expectedMaskedPriceLogs)).toBe(true);
    }

    // 3. GET /equipment/:id/bios-password -> 403 FORBIDDEN (0 audit rows, never leaks body)
    const maxBeforeAppBios = await getMaxAuditId(testApp.db);
    const biosReq = request(server)
      .get(`/api/v1/equipment/${eqId}/bios-password`)
      .set('Cookie', appSession.cookie);
    if (reqHdr !== undefined) biosReq.set('X-VPM-Client', reqHdr);
    const appBios = await awaitSensitiveRequest('APP GET bios-password', biosReq);
    expect(appBios.status).toBe(403);
    expect((appBios.body as { code?: unknown }).code === 'FORBIDDEN').toBe(true);
    expect((await getAuditRowsAfter(testApp.db, maxBeforeAppBios)).length).toBe(0);

    // 4. POST /equipment sending price or bios_password (both non-null AND null) -> 403, 0 machines created, 0 audit rows
    const deniedSerials = [
      `SN-APP-DENY-P-${suffix}`,
      `SN-APP-DENY-PN-${suffix}`,
      `SN-APP-DENY-B-${suffix}`,
      `SN-APP-DENY-BN-${suffix}`,
    ];
    const maxBeforeAppPostDeny = await getMaxAuditId(testApp.db);
    const deniedPayloads = [
      { serial_no: deniedSerials[0]!, sales_price: 100 },
      { serial_no: deniedSerials[1]!, list_price: null },
      {
        serial_no: deniedSerials[2]!,
        bios_password: `deny-${randomBytes(8).toString('base64url')}`,
      },
      { serial_no: deniedSerials[3]!, bios_password: null },
    ];
    for (const payload of deniedPayloads) {
      const req = request(server)
        .post('/api/v1/equipment')
        .set('Cookie', appSession.cookie)
        .set('X-CSRF-Token', appSession.csrfToken);
      if (reqHdr !== undefined) req.set('X-VPM-Client', reqHdr);
      const res = await awaitSensitiveRequest(
        'APP POST sensitive denied',
        req.send({
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          ...payload,
        }),
      );
      expect(res.status).toBe(403);
      expect((res.body as { code?: unknown }).code === 'FORBIDDEN').toBe(true);
    }
    expect((await getAuditRowsAfter(testApp.db, maxBeforeAppPostDeny)).length).toBe(0);
    const createdDeniedRows = await testApp.db
      .select({ id: equipment.id })
      .from(equipment)
      .where(inArray(equipment.serial_no, deniedSerials));
    expect(createdDeniedRows.length).toBe(0);

    // 5. POST /equipment omitting price & BIOS -> 201, no sensitive keys, DB NULLs, audit source='APP'
    const okSerial = `SN-APP-OK-${suffix}`;
    const maxBeforeAppPostOk = await getMaxAuditId(testApp.db);
    const postOkReq = request(server)
      .post('/api/v1/equipment')
      .set('Cookie', appSession.cookie)
      .set('X-CSRF-Token', appSession.csrfToken);
    if (reqHdr !== undefined) postOkReq.set('X-VPM-Client', reqHdr);
    const appPostOk = await awaitSensitiveRequest(
      'APP POST non-sensitive',
      postOkReq.send({
        serial_no: okSerial,
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
      }),
    );
    expect(appPostOk.status).toBe(201);
    expectNoSensitiveKeys(appPostOk.body as Record<string, unknown>);
    const appCreatedId = (appPostOk.body as EquipmentDetailDto).id;

    const [appCreatedRow] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, appCreatedId))
      .limit(1);
    expect(
      appCreatedRow !== undefined &&
        appCreatedRow.list_price === null &&
        appCreatedRow.sales_price === null &&
        appCreatedRow.settlement_price === null &&
        appCreatedRow.cost_price === null &&
        appCreatedRow.bios_password_enc === null,
    ).toBe(true);
    const appPostAudits = await getAuditRowsAfter(testApp.db, maxBeforeAppPostOk);
    expect(appPostAudits.every((r) => r.source === 'APP')).toBe(true);
    expect(
      sameAuditRows(appPostAudits, [
        {
          entity: 'equipment',
          entity_id: String(appCreatedId),
          field: 'serial_no',
          old_value: null,
          new_value: okSerial,
        },
        {
          entity: 'equipment',
          entity_id: String(appCreatedId),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(appCreatedId),
          field: 'customer_id',
          old_value: null,
          new_value: String(customerId),
        },
        {
          entity: 'equipment',
          entity_id: String(appCreatedId),
          field: 'station_id',
          old_value: null,
          new_value: String(stationHnId),
        },
        {
          entity: 'equipment',
          entity_id: String(appCreatedId),
          field: 'equipment_status',
          old_value: null,
          new_value: 'IN_USE',
        },
      ]),
    ).toBe(true);

    // 6. PUT /equipment/:id sending price or bios_password (BOTH non-null AND null) -> 403, DB row unchanged, 0 audit rows
    const [rowBeforeAppPutDeny] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    const maxBeforeAppPutDeny = await getMaxAuditId(testApp.db);
    const deniedPutPatches: Array<Record<string, unknown>> = [
      { model: 'Should Not Persist Price', sales_price: 999999 },
      { model: 'Should Not Persist Null Price', list_price: null },
      {
        model: 'Should Not Persist Bios',
        bios_password: `overwrite-${randomBytes(8).toString('base64url')}`,
      },
      { model: 'Should Not Persist Null Bios', bios_password: null },
    ];
    for (const patch of deniedPutPatches) {
      const req = request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', appSession.cookie)
        .set('X-CSRF-Token', appSession.csrfToken);
      if (reqHdr !== undefined) req.set('X-VPM-Client', reqHdr);
      const res = await awaitSensitiveRequest(
        'APP PUT sensitive denied',
        req.send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          ...patch,
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
      );
      expect(res.status).toBe(403);
      expect((res.body as { code?: unknown }).code === 'FORBIDDEN').toBe(true);
    }
    expect((await getAuditRowsAfter(testApp.db, maxBeforeAppPutDeny)).length).toBe(0);
    const [rowAfterAppPutDeny] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    expect(sameEquipmentRecord(rowAfterAppPutDeny, rowBeforeAppPutDeny)).toBe(true);

    // 7. PUT /equipment/:id omitting price & BIOS -> 200, preserves exact prices & exact BIOS ciphertext + plaintext, source='APP'
    const maxBeforeAppPutSafe = await getMaxAuditId(testApp.db);
    const putSafeReq = request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', appSession.cookie)
      .set('X-CSRF-Token', appSession.csrfToken);
    if (reqHdr !== undefined) putSafeReq.set('X-VPM-Client', reqHdr);
    const appPutSafe = await awaitSensitiveRequest(
      'APP PUT non-sensitive',
      putSafeReq.send({
        serial_no: serialNo,
        equipment_type: 'I60XL',
        model: `Updated From App ${suffix}`,
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        base_version: await versionOf(testApp.db, 'equipment', eqId),
      }),
    );
    expect(appPutSafe.status).toBe(200);
    expectNoSensitiveKeys(appPutSafe.body as Record<string, unknown>);
    const appPutAudits = await getAuditRowsAfter(testApp.db, maxBeforeAppPutSafe);
    expect(appPutAudits.every((r) => r.source === 'APP')).toBe(true);
    expect(
      sameAuditRows(appPutAudits, [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'model',
          old_value: null,
          new_value: `Updated From App ${suffix}`,
        },
      ]),
    ).toBe(true);

    const [rowAfterAppPut] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    expect(
      hasExactPrices(rowAfterAppPut, updatedPrices) &&
        rowAfterAppPut?.bios_password_enc?.toString('hex') === initialBiosCipherHex,
    ).toBe(true);

    // Verify via WEB GET /bios-password that decrypted BIOS still matches the exact original generated BIOS
    const verifyBiosAfterPut = await awaitSensitiveRequest(
      'WEB verify BIOS preserved after APP PUT',
      request(server)
        .get(`/api/v1/equipment/${eqId}/bios-password`)
        .set('Cookie', adminUser.cookie),
    );
    expect(verifyBiosAfterPut.status).toBe(200);
    expect(
      (verifyBiosAfterPut.body as { bios_password?: unknown }).bios_password === generatedBios,
    ).toBe(true);

    // 8. Unchanged PUT /equipment/:id from APP -> 200, omits sensitive keys, 0 new audit rows, exact DB values preserved
    const maxBeforeAppPutNoop = await getMaxAuditId(testApp.db);
    const putNoopReq = request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', appSession.cookie)
      .set('X-CSRF-Token', appSession.csrfToken);
    if (reqHdr !== undefined) putNoopReq.set('X-VPM-Client', reqHdr);
    const appPutNoop = await awaitSensitiveRequest(
      'APP PUT noop',
      putNoopReq.send({
        serial_no: serialNo,
        equipment_type: 'I60XL',
        model: `Updated From App ${suffix}`,
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        base_version: await versionOf(testApp.db, 'equipment', eqId),
      }),
    );
    expect(appPutNoop.status).toBe(200);
    expectNoSensitiveKeys(appPutNoop.body as Record<string, unknown>);
    expect((await getAuditRowsAfter(testApp.db, maxBeforeAppPutNoop)).length).toBe(0);

    const [rowAfterAppNoop] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    expect(
      hasExactPrices(rowAfterAppNoop, updatedPrices) &&
        rowAfterAppNoop?.bios_password_enc?.toString('hex') === initialBiosCipherHex,
    ).toBe(true);
  }

  it('việc 35 (APP -> opposite web header): APP session blocks prices, BIOS, and sensitive writes while masking /log & /audit and logging source=APP', async () => {
    await verifyAppSessionRestrictions('web', 'WEB-HDR');
  });

  it('việc 35 (APP -> omitted header): APP session blocks prices, BIOS, and sensitive writes while masking /log & /audit and logging source=APP', async () => {
    await verifyAppSessionRestrictions(undefined, 'NO-HDR');
  });

  it('việc 35 (WEB without equipment.view_sensitive): blocks prices & BIOS and logs source=WEB regardless of X-VPM-Client header', async () => {
    const server = testApp.app.getHttpServer();
    const generatedBios = `bios-nonsens-${randomBytes(12).toString('base64url')}`;
    const { id: eqId, serialNo } = await createFreshSensitiveEq(
      'SN-V35-NONSENS-WEB-001',
      generatedBios,
    );

    const webUpd = await awaitSensitiveRequest(
      'WEB update prices for non-sensitive test',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          list_price: 120000,
          sales_price: 98000,
          settlement_price: 90000,
          cost_price: 75000,
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(webUpd.status).toBe(200);

    const expectedMaskedPriceLogs = normalizeAuditRows(
      EQUIPMENT_SENSITIVE_FIELDS.flatMap((field) => {
        const row = { entity: 'equipment', entity_id: String(eqId), field, new_value: '***' };
        return [
          { ...row, old_value: null },
          { ...row, old_value: '***' },
        ];
      }),
    );

    for (const reqHdr of ['app', 'web', undefined]) {
      const listReq = request(server).get('/api/v1/equipment').set('Cookie', coordUser.cookie);
      if (reqHdr !== undefined) listReq.set('X-VPM-Client', reqHdr);
      const listRes = await awaitSensitiveRequest('COORD GET /equipment', listReq);
      expect(listRes.status).toBe(200);
      const item = (listRes.body as Page<EquipmentListItemDto>).items.find(
        (i) => i.id === eqId,
      ) as unknown as Record<string, unknown>;
      expect(item !== undefined).toBe(true);
      expectNoSensitiveKeys(item);

      const detailReq = request(server)
        .get(`/api/v1/equipment/${eqId}`)
        .set('Cookie', coordUser.cookie);
      if (reqHdr !== undefined) detailReq.set('X-VPM-Client', reqHdr);
      const detailRes = await awaitSensitiveRequest('COORD GET /equipment/:id', detailReq);
      expect(detailRes.status).toBe(200);
      expectNoSensitiveKeys(detailRes.body as Record<string, unknown>);

      const biosReq = request(server)
        .get(`/api/v1/equipment/${eqId}/bios-password`)
        .set('Cookie', coordUser.cookie);
      if (reqHdr !== undefined) biosReq.set('X-VPM-Client', reqHdr);
      const biosRes = await awaitSensitiveRequest('COORD GET bios-password', biosReq);
      expect(biosRes.status).toBe(403);
      expect((biosRes.body as { code?: unknown }).code === 'FORBIDDEN').toBe(true);

      for (const auditPath of [
        `/api/v1/equipment/${eqId}/log?page_size=200`,
        `/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`,
      ]) {
        const resReq = request(server).get(auditPath).set('Cookie', coordUser.cookie);
        if (reqHdr !== undefined) resReq.set('X-VPM-Client', reqHdr);
        const res = await awaitSensitiveRequest('COORD GET audit', resReq);
        expect(res.status).toBe(200);
        const priceRows = (res.body as Page<AuditLogDto>).items.filter(
          (r) =>
            r.entity === 'equipment' &&
            r.field !== null &&
            (EQUIPMENT_SENSITIVE_FIELDS as readonly string[]).includes(r.field),
        );
        expect(sameAuditRows(priceRows, expectedMaskedPriceLogs)).toBe(true);
      }

      // Non-sensitive WEB write with opposite 'app' header still logs source='WEB'
      const maxBeforeNonSensWrite = await getMaxAuditId(testApp.db);
      const nonSensReq = request(server)
        .post('/api/v1/equipment')
        .set('Cookie', nonSensitiveMgr.cookie)
        .set('X-CSRF-Token', nonSensitiveMgr.csrfToken);
      if (reqHdr !== undefined) nonSensReq.set('X-VPM-Client', reqHdr);
      const nonSensWrite = await awaitSensitiveRequest(
        'Non-sensitive WEB POST',
        nonSensReq.send({
          serial_no: `SN-NONSENS-WEB-${reqHdr ?? 'none'}`,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
        }),
      );
      expect(nonSensWrite.status).toBe(201);
      const nonSensAudits = await getAuditRowsAfter(testApp.db, maxBeforeNonSensWrite);
      expect(nonSensAudits.length).toBeGreaterThan(0);
      expect(nonSensAudits.every((r) => r.source === 'WEB')).toBe(true);
    }
  });

  it('Điểm 2 & Fix 9: equipment.manage without view_sensitive preserves prices/BIOS when omitted and gets 403 even when sending null', async () => {
    const server = testApp.app.getHttpServer();
    const { id: eqId, serialNo } = await createFreshSensitiveEq('SN-SENS-NOSENS-001');

    // PUT without price fields or bios_password -> 200, preserves existing prices + BIOS, exact 1 audit row
    const maxBeforeSafePut = await getMaxAuditId(testApp.db);
    const safePut = await awaitSensitiveRequest(
      'Non-sensitive PUT equipment safe',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', nonSensitiveMgr.cookie)
        .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          model: 'Updated By Non-Sensitive Mgr',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(safePut.status).toBe(200);
    expectNoSensitiveKeys(safePut.body as Record<string, unknown>);
    expect(
      sameAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeSafePut), [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'model',
          old_value: null,
          new_value: 'Updated By Non-Sensitive Mgr',
        },
      ]),
    ).toBe(true);

    // Read directly from DB: prices and bios_password_enc are intact!
    const [dbRow] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    expect(
      hasExactPrices(dbRow, {
        list_price: 100000.5,
        sales_price: 90000.25,
        settlement_price: 85000,
        cost_price: 70000,
      }),
    ).toBe(true);
    expect(dbRow?.bios_password_enc !== null).toBe(true);

    // PUT sending sales_price (number OR null) or bios_password (string OR null) -> 403 (0 audit rows)
    const maxBeforeDenied = await getMaxAuditId(testApp.db);
    for (const extra of [
      { sales_price: 123 },
      { sales_price: null },
      { bios_password: 'hack' },
      { bios_password: null },
    ]) {
      const res = await awaitSensitiveRequest(
        'Non-sensitive PUT equipment denied',
        request(server)
          .put(`/api/v1/equipment/${eqId}`)
          .set('Cookie', nonSensitiveMgr.cookie)
          .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
          .send({
            serial_no: serialNo,
            equipment_type: 'I60XL',
            customer_id: customerId,
            station_id: stationHnId,
            ...extra,
            base_version: await versionOf(testApp.db, 'equipment', eqId),
          }),
      );
      expect(res.status).toBe(403);
      expect((res.body as { code?: unknown } | null)?.code === 'FORBIDDEN').toBe(true);
    }

    // POST sending price (number OR null) or bios_password (string OR null) -> 403 (0 audit rows)
    for (const [idx, extra] of [
      { sales_price: 500 },
      { sales_price: null },
      { bios_password: 'abc' },
      { bios_password: null },
    ].entries()) {
      const res = await awaitSensitiveRequest(
        'Non-sensitive POST equipment denied',
        request(server)
          .post('/api/v1/equipment')
          .set('Cookie', nonSensitiveMgr.cookie)
          .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
          .send({
            serial_no: `SN-NOSENS-POST-${idx}`,
            equipment_type: 'I60XL',
            customer_id: customerId,
            station_id: stationHnId,
            ...extra,
          }),
      );
      expect(res.status).toBe(403);
      expect((res.body as { code?: unknown } | null)?.code === 'FORBIDDEN').toBe(true);
    }
    expect((await getAuditRowsAfter(testApp.db, maxBeforeDenied)).length).toBe(0);

    // POST omitting prices & bios_password -> 201 with NULLs in DB and no sensitive keys in response
    const postOk = await awaitSensitiveRequest(
      'Non-sensitive POST equipment ok',
      request(server)
        .post('/api/v1/equipment')
        .set('Cookie', nonSensitiveMgr.cookie)
        .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
        .send({
          serial_no: 'SN-NOSENS-POST-OK',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
        }),
    );
    expect(postOk.status).toBe(201);
    expectNoSensitiveKeys(postOk.body as Record<string, unknown>);
    const createdId = (postOk.body as EquipmentDetailDto).id;
    const [createdRow] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, createdId))
      .limit(1);
    expect(
      createdRow !== undefined &&
        createdRow.list_price === null &&
        createdRow.sales_price === null &&
        createdRow.settlement_price === null &&
        createdRow.cost_price === null &&
        createdRow.bios_password_enc === null,
    ).toBe(true);
  });

  it('13V-10: ADMIN omitting prices keeps them, null clears only the price that was sent', async () => {
    const server = testApp.app.getHttpServer();
    const { id: eqId, serialNo } = await createFreshSensitiveEq('SN-SENS-PRICE-OMIT-001');

    const putPrices = async (label: string, prices: Record<string, unknown>) => {
      const baseVersion = await versionOf(testApp.db, 'equipment', eqId);
      const maxBefore = await getMaxAuditId(testApp.db);
      const res = await awaitSensitiveRequest(
        label,
        request(server)
          .put(`/api/v1/equipment/${eqId}`)
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            serial_no: serialNo,
            equipment_type: 'I60XL',
            customer_id: customerId,
            station_id: stationHnId,
            equipment_status: 'IN_USE',
            base_version: baseVersion,
            ...prices,
          }),
      );
      expect(res.status).toBe(200);
      const [row] = await testApp.db.select().from(equipment).where(eq(equipment.id, eqId));
      return {
        body: res.body as unknown,
        row,
        audits: await getAuditRowsAfter(testApp.db, maxBefore),
      };
    };

    const omitted = await putPrices('ADMIN PUT without prices', {});
    expectSafe(
      hasExactPrices(omitted.body, INITIAL_PRICES) && hasExactPrices(omitted.row, INITIAL_PRICES),
      'Omitted prices must be kept',
    );
    expect(omitted.audits.length).toBe(0);

    // One price at a time: each key must be handled on its own, the others stay.
    const expected: Record<string, number | null> = { ...INITIAL_PRICES };
    for (const field of EQUIPMENT_SENSITIVE_FIELDS) {
      const oldValue = String(expected[field]);
      const cleared = await putPrices('ADMIN PUT clearing one price', { [field]: null });
      expected[field] = null;
      expectSafe(
        [cleared.body, cleared.row].every((record) =>
          EQUIPMENT_SENSITIVE_FIELDS.every(
            (key) => (record as Record<string, unknown>)[key] === expected[key],
          ),
        ),
        'null must clear only the price that was sent',
      );
      expectSafe(
        sameAuditRows(cleared.audits, [
          {
            entity: 'equipment',
            entity_id: String(eqId),
            field,
            old_value: oldValue,
            new_value: null,
          },
        ]),
        'Clearing one price must write exactly one audit row',
      );
    }
  });

  it('handles bios_password omit, change, clear by null and empty string with exact audit_log and zero plaintext/ciphertext leakage (Fix 5 & Fix 9)', async () => {
    const server = testApp.app.getHttpServer();
    const {
      id: eqId,
      serialNo,
      initialBiosCipherHex,
    } = await createFreshSensitiveEq('SN-SENS-BIOS-LIFECYCLE-001');

    // Omitting bios_password keeps "'abc " intact; omitting prices by ADMIN keeps them too (#166)
    const maxBeforeOmit = await getMaxAuditId(testApp.db);
    const omitRes = await awaitSensitiveRequest(
      'ADMIN PUT equipment omit bios',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          model: 'Keep BIOS',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(omitRes.status).toBe(200);
    const omitBody = omitRes.body as EquipmentDetailDto;
    expectSafe(
      omitBody.has_bios_password === true && hasExactPrices(omitBody, INITIAL_PRICES),
      'Omitted prices and BIOS password must be kept',
    );

    expect(
      sameAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeOmit), [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'model',
          old_value: null,
          new_value: 'Keep BIOS',
        },
      ]),
    ).toBe(true);

    const maxBeforeViewStill = await getMaxAuditId(testApp.db);
    const biosStillThere = await awaitSensitiveRequest(
      'ADMIN GET equipment bios-password after omit',
      request(server)
        .get(`/api/v1/equipment/${eqId}/bios-password`)
        .set('Cookie', adminUser.cookie),
    );
    expect(biosStillThere.status).toBe(200);
    const biosStillBody = biosStillThere.body as Record<string, unknown>;
    expect(
      Object.keys(biosStillBody).join(',') === 'bios_password' &&
        biosStillBody['bios_password'] === "'abc ",
    ).toBe(true);
    expect(
      sameAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeViewStill), [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'BIOS_PASSWORD_VIEWED',
          old_value: null,
          new_value: null,
        },
      ]),
    ).toBe(true);

    // Changing bios_password -> exact 1 row across entire audit_log: old='***', new='***'
    const maxBeforeChange = await getMaxAuditId(testApp.db);
    const changeBios = await awaitSensitiveRequest(
      'ADMIN PUT change bios_password',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          model: 'Keep BIOS',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          bios_password: 'new-secret-999',
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(changeBios.status).toBe(200);

    const [changedRow] = await testApp.db
      .select({ bios_password_enc: equipment.bios_password_enc })
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    const changedCipherHex = changedRow!.bios_password_enc!.toString('hex');

    expect(
      sameAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeChange), [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'bios_password_enc',
          old_value: '***',
          new_value: '***',
        },
      ]),
    ).toBe(true);

    // Sending exact same bios_password writes 0 audit rows across entire audit_log
    const maxBeforeSame = await getMaxAuditId(testApp.db);
    const sameBios = await awaitSensitiveRequest(
      'ADMIN PUT same bios_password',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          model: 'Keep BIOS',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          bios_password: 'new-secret-999',
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(sameBios.status).toBe(200);
    expect((await getAuditRowsAfter(testApp.db, maxBeforeSame)).length).toBe(0);

    // Clearing bios_password via null -> exact 1 row across entire audit_log: old='***', new=null
    const maxBeforeClearNull = await getMaxAuditId(testApp.db);
    const clearNull = await awaitSensitiveRequest(
      'ADMIN PUT clear bios_password null',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          model: 'Keep BIOS',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          bios_password: null,
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(clearNull.status).toBe(200);
    expect(
      (clearNull.body as { has_bios_password?: unknown } | null)?.has_bios_password === false,
    ).toBe(true);

    expect(
      sameAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeClearNull), [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'bios_password_enc',
          old_value: '***',
          new_value: null,
        },
      ]),
    ).toBe(true);

    // Set BIOS again, then clear with empty string '' -> exact set + clear rows (Fix 9)
    const maxBeforeReSet = await getMaxAuditId(testApp.db);
    const setAgain = await awaitSensitiveRequest(
      'ADMIN PUT set bios_password again',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          model: 'Keep BIOS',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          bios_password: 'temp-bios-clear-empty',
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(setAgain.status).toBe(200);
    expect(
      (setAgain.body as { has_bios_password?: unknown } | null)?.has_bios_password === true,
    ).toBe(true);

    const [reSetRow] = await testApp.db
      .select({ bios_password_enc: equipment.bios_password_enc })
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    const reSetCipherHex = reSetRow!.bios_password_enc!.toString('hex');

    expect(
      sameAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeReSet), [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'bios_password_enc',
          old_value: null,
          new_value: '***',
        },
      ]),
    ).toBe(true);

    const maxBeforeClearEmpty = await getMaxAuditId(testApp.db);
    const clearEmpty = await awaitSensitiveRequest(
      'ADMIN PUT clear bios_password empty',
      request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          model: 'Keep BIOS',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
          bios_password: '',
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        }),
    );
    expect(clearEmpty.status).toBe(200);
    expect(
      (clearEmpty.body as { has_bios_password?: unknown } | null)?.has_bios_password === false,
    ).toBe(true);

    expect(
      sameAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeClearEmpty), [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'bios_password_enc',
          old_value: '***',
          new_value: null,
        },
      ]),
    ).toBe(true);

    const maxBeforeViewCleared = await getMaxAuditId(testApp.db);
    const biosCleared = await awaitSensitiveRequest(
      'ADMIN GET equipment bios-password after clear',
      request(server)
        .get(`/api/v1/equipment/${eqId}/bios-password`)
        .set('Cookie', adminUser.cookie),
    );
    expect(biosCleared.status).toBe(200);
    const biosClearedBody = biosCleared.body as Record<string, unknown>;
    expect(
      Object.keys(biosClearedBody).join(',') === 'bios_password' &&
        biosClearedBody['bios_password'] === null,
    ).toBe(true);
    expect(
      sameAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeViewCleared), [
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'BIOS_PASSWORD_VIEWED',
          old_value: null,
          new_value: null,
        },
      ]),
    ).toBe(true);

    // Exhaustive scan across ALL rows and ALL 5 columns of audit_log: no plaintext password or ciphertext hex
    const allAuditRows = await testApp.db.select().from(auditLog);
    const forbiddenSubstrings = [
      "'abc ",
      'new-secret-999',
      'temp-bios-clear-empty',
      initialBiosCipherHex,
      changedCipherHex,
      reSetCipherHex,
    ];
    for (const row of allAuditRows) {
      const columns = [
        row.entity,
        row.entity_id,
        row.field ?? '',
        row.old_value ?? '',
        row.new_value ?? '',
      ];
      for (const col of columns) {
        for (const secret of forbiddenSubstrings) {
          expect(col.includes(secret)).toBe(false);
        }
      }
    }
  });
});
