import type { AuditLogDto, EquipmentDetailDto, EquipmentListItemDto, Page } from '@vpm/shared';
import { EQUIPMENT_SENSITIVE_FIELDS } from '@vpm/shared';
import { asc, eq, gt, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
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

  async function createFreshSensitiveEq(serialNo: string) {
    const server = testApp.app.getHttpServer();
    const maxBefore = await getMaxAuditId(testApp.db);

    const createRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: serialNo,
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        list_price: 100000.5,
        sales_price: 90000.25,
        settlement_price: 85000,
        cost_price: 70000,
        bios_password: "'abc ",
      });
    expect(createRes.status).toBe(201);
    const id = (createRes.body as EquipmentDetailDto).id;

    const createAuditRows = await getAuditRowsAfter(testApp.db, maxBefore);

    const [createdRow] = await testApp.db
      .select({ bios_password_enc: equipment.bios_password_enc })
      .from(equipment)
      .where(eq(equipment.id, id))
      .limit(1);
    expect(createdRow?.bios_password_enc).not.toBeNull();
    const initialBiosCipherHex = createdRow!.bios_password_enc!.toString('hex');

    return { id, serialNo, initialBiosCipherHex, createAuditRows };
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
    expect(normalizeAuditRows(createAuditRows)).toEqual(
      normalizeAuditRows([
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
    );

    // ADMIN sees prices on detail and list; never sees bios_password_enc
    const adminDetail = await request(server)
      .get(`/api/v1/equipment/${eqId}`)
      .set('Cookie', adminUser.cookie);
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.body).toMatchObject({
      list_price: 100000.5,
      sales_price: 90000.25,
      settlement_price: 85000,
      cost_price: 70000,
      has_bios_password: true,
    });
    expect('bios_password_enc' in (adminDetail.body as Record<string, unknown>)).toBe(false);
    expect('bios_password' in (adminDetail.body as Record<string, unknown>)).toBe(false);

    // COORD does NOT have any of the 4 price keys or bios_password_enc in detail OR list
    const coordDetail = await request(server)
      .get(`/api/v1/equipment/${eqId}`)
      .set('Cookie', coordUser.cookie);
    expect(coordDetail.status).toBe(200);
    expectNoSensitiveKeys(coordDetail.body as Record<string, unknown>);

    const coordList = await request(server)
      .get('/api/v1/equipment')
      .set('Cookie', coordUser.cookie);
    expect(coordList.status).toBe(200);
    const listItem = (coordList.body as Page<EquipmentListItemDto>).items.find(
      (i) => i.id === eqId,
    ) as unknown as Record<string, unknown>;
    expect(listItem).toBeDefined();
    expectNoSensitiveKeys(listItem);
  });

  it('GET /equipment/{id}/bios-password enforces view_sensitive & scope, returns verbatim password, and writes exact BIOS_PASSWORD_VIEWED audit row', async () => {
    const server = testApp.app.getHttpServer();
    const { id: eqId } = await createFreshSensitiveEq('SN-SENS-BIOS-VIEW-001');

    const maxBeforeDenied = await getMaxAuditId(testApp.db);

    // COORD -> 403
    const coordBios = await request(server)
      .get(`/api/v1/equipment/${eqId}/bios-password`)
      .set('Cookie', coordUser.cookie);
    expect(coordBios.status).toBe(403);

    // Out-of-scope viewer WITH equipment.view_sensitive -> 404
    const hcmBios = await request(server)
      .get(`/api/v1/equipment/${eqId}/bios-password`)
      .set('Cookie', hcmSensitiveViewer.cookie);
    expect(hcmBios.status).toBe(404);

    // Neither denied request writes any audit_log row
    expect(await getAuditRowsAfter(testApp.db, maxBeforeDenied)).toEqual([]);

    // ADMIN on WEB -> 200 with exact verbatim password "'abc "
    const maxBeforeAdminView = await getMaxAuditId(testApp.db);
    const adminBios = await request(server)
      .get(`/api/v1/equipment/${eqId}/bios-password`)
      .set('Cookie', adminUser.cookie);
    expect(adminBios.status).toBe(200);
    expect(adminBios.body).toEqual({ bios_password: "'abc " });

    // Exactly 1 new audit row across entire audit_log: BIOS_PASSWORD_VIEWED with null old/new
    const added = await getAuditRowsAfter(testApp.db, maxBeforeAdminView);
    expect(normalizeAuditRows(added)).toEqual([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'BIOS_PASSWORD_VIEWED',
        old_value: null,
        new_value: null,
      },
    ]);
    expect(added[0]?.user_id).toBe(adminUser.id);
  });

  it('masks all 4 price fields as *** for COORD in both GET /equipment/{id}/log and GET /audit, while ADMIN sees exact values (Fix 5)', async () => {
    const server = testApp.app.getHttpServer();
    const { id: eqId, serialNo } = await createFreshSensitiveEq('SN-SENS-MASK-001');

    const maxBeforeUpdate = await getMaxAuditId(testApp.db);

    // ADMIN updates ALL 4 prices (preserving bios_password by omitting it)
    const upd = await request(server)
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
      });
    expect(upd.status).toBe(200);

    // Exact 4 new audit rows across entire audit_log
    const addedAfterUpdate = await getAuditRowsAfter(testApp.db, maxBeforeUpdate);
    expect(normalizeAuditRows(addedAfterUpdate)).toEqual(
      normalizeAuditRows([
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
    );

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
    const coordEqLog = await request(server)
      .get(`/api/v1/equipment/${eqId}/log?page_size=200`)
      .set('Cookie', coordUser.cookie);
    expect(coordEqLog.status).toBe(200);
    expect(
      normalizeAuditRows((coordEqLog.body as Page<AuditLogDto>).items.filter(isPriceRow)),
    ).toEqual(expectedMaskedPriceLogs);

    // ADMIN GET /equipment/{id}/log -> ALL 4 prices show exact values
    const adminEqLog = await request(server)
      .get(`/api/v1/equipment/${eqId}/log?page_size=200`)
      .set('Cookie', adminUser.cookie);
    expect(adminEqLog.status).toBe(200);
    expect(
      normalizeAuditRows((adminEqLog.body as Page<AuditLogDto>).items.filter(isPriceRow)),
    ).toEqual(expectedRealPriceLogs);

    // GET /audit -> ALL 4 prices masked for COORD, exact values for ADMIN
    const coordAudit = await request(server)
      .get(`/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`)
      .set('Cookie', coordUser.cookie);
    expect(coordAudit.status).toBe(200);
    expect(
      normalizeAuditRows((coordAudit.body as Page<AuditLogDto>).items.filter(isPriceRow)),
    ).toEqual(expectedMaskedPriceLogs);

    const adminAudit = await request(server)
      .get(`/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`)
      .set('Cookie', adminUser.cookie);
    expect(adminAudit.status).toBe(200);
    expect(
      normalizeAuditRows((adminAudit.body as Page<AuditLogDto>).items.filter(isPriceRow)),
    ).toEqual(expectedRealPriceLogs);
  });

  it('Fix 4 (việc 35): binds client_type at login across independent WEB/APP sessions for the same account, ignoring opposite X-VPM-Client headers on reads, writes, BIOS, /log, and /audit', async () => {
    const server = testApp.app.getHttpServer();
    const { id: eqId, serialNo } = await createFreshSensitiveEq('SN-SENS-APP-001');

    // Login the SAME ADMIN account independently:
    //  1) adminUser (already logged in with no header -> WEB)
    //  2) explicitWebSession (login with X-VPM-Client: web -> WEB)
    //  3) appSession (login with X-VPM-Client: app -> APP)
    const loginSession = async (headerValue?: string) => {
      const req = request(server).post('/api/v1/auth/login');
      if (headerValue !== undefined) {
        req.set('X-VPM-Client', headerValue);
      }
      const res = await awaitSensitiveRequest(
        'Test login',
        req.send({ username: adminUser.username, password: adminUser.password }),
      );
      expect(res.status).toBe(200);
      const { cookiePair } = extractSessionCookie(res.headers['set-cookie']);
      const csrfToken = (res.body as { user: { csrf_token: string } }).user.csrf_token;
      return { cookie: cookiePair, csrfToken };
    };

    const explicitWebSession = await loginSession('web');
    const appSession = await loginSession('app');

    // Update prices from WEB session while sending opposite header (X-VPM-Client: app):
    // must still succeed as WEB, return prices, and record audit source='WEB' with both old & new price values.
    const updatedPrices = {
      list_price: 110000,
      sales_price: 95000,
      settlement_price: 88000,
      cost_price: 72000,
    };
    const maxBeforeWebPut = await getMaxAuditId(testApp.db);
    const upd = await request(server)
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
      });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject(updatedPrices);
    const webPutAudits = await getAuditRowsAfter(testApp.db, maxBeforeWebPut);
    expect(webPutAudits.length).toBeGreaterThanOrEqual(4);
    expect(webPutAudits.every((r) => r.source === 'WEB')).toBe(true);

    // Row 1 of matrix: WEB sessions (no header at login AND explicit 'web' at login),
    // tested BOTH with opposite header ('app') AND with header omitted.
    for (const webSess of [adminUser, explicitWebSession]) {
      for (const reqHdr of ['app', undefined]) {
        const listReq = request(server).get('/api/v1/equipment').set('Cookie', webSess.cookie);
        if (reqHdr !== undefined) listReq.set('X-VPM-Client', reqHdr);
        const listRes = await listReq;
        expect(listRes.status).toBe(200);
        const listItem = (listRes.body as Page<EquipmentListItemDto>).items.find(
          (i) => i.id === eqId,
        );
        expect(listItem).toMatchObject(updatedPrices);

        const detailReq = request(server)
          .get(`/api/v1/equipment/${eqId}`)
          .set('Cookie', webSess.cookie);
        if (reqHdr !== undefined) detailReq.set('X-VPM-Client', reqHdr);
        const detailRes = await detailReq;
        expect(detailRes.status).toBe(200);
        expect(detailRes.body).toMatchObject(updatedPrices);

        const biosReq = request(server)
          .get(`/api/v1/equipment/${eqId}/bios-password`)
          .set('Cookie', webSess.cookie);
        if (reqHdr !== undefined) biosReq.set('X-VPM-Client', reqHdr);
        const biosRes = await biosReq;
        expect(biosRes.status).toBe(200);
        expect((biosRes.body as { bios_password: string | null }).bios_password).toBe("'abc ");

        for (const auditPath of [
          `/api/v1/equipment/${eqId}/log?page_size=200`,
          `/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`,
        ]) {
          const auditReq = request(server).get(auditPath).set('Cookie', webSess.cookie);
          if (reqHdr !== undefined) auditReq.set('X-VPM-Client', reqHdr);
          const auditRes = await auditReq;
          expect(auditRes.status).toBe(200);
          const priceRows = (auditRes.body as Page<AuditLogDto>).items.filter(
            (r) =>
              r.entity === 'equipment' &&
              r.field !== null &&
              (EQUIPMENT_SENSITIVE_FIELDS as readonly string[]).includes(r.field),
          );
          expect(priceRows.length).toBe(8);
          expect(priceRows.some((r) => r.new_value === '95000' && r.old_value === '90000.25')).toBe(
            true,
          );
          expect(priceRows.some((r) => r.old_value === null && r.new_value === '90000.25')).toBe(
            true,
          );
        }
      }
    }

    // Row 2 of matrix: APP session (logged in with X-VPM-Client: app),
    // tested BOTH with opposite header ('web') AND with header omitted.
    const expectedMaskedPriceLogs = normalizeAuditRows(
      EQUIPMENT_SENSITIVE_FIELDS.flatMap((field) => {
        const row = { entity: 'equipment', entity_id: String(eqId), field, new_value: '***' };
        return [
          { ...row, old_value: null },
          { ...row, old_value: '***' },
        ];
      }),
    );

    for (const reqHdr of ['web', undefined]) {
      const listReq = request(server).get('/api/v1/equipment').set('Cookie', appSession.cookie);
      if (reqHdr !== undefined) listReq.set('X-VPM-Client', reqHdr);
      const appList = await listReq;
      expect(appList.status).toBe(200);
      const appListItem = (appList.body as Page<EquipmentListItemDto>).items.find(
        (i) => i.id === eqId,
      ) as unknown as Record<string, unknown>;
      expect(appListItem).toBeDefined();
      expectNoSensitiveKeys(appListItem);

      const detailReq = request(server)
        .get(`/api/v1/equipment/${eqId}`)
        .set('Cookie', appSession.cookie);
      if (reqHdr !== undefined) detailReq.set('X-VPM-Client', reqHdr);
      const appDetail = await detailReq;
      expect(appDetail.status).toBe(200);
      expectNoSensitiveKeys(appDetail.body as Record<string, unknown>);

      for (const auditPath of [
        `/api/v1/equipment/${eqId}/log?page_size=200`,
        `/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`,
      ]) {
        const auditReq = request(server).get(auditPath).set('Cookie', appSession.cookie);
        if (reqHdr !== undefined) auditReq.set('X-VPM-Client', reqHdr);
        const appAuditRes = await auditReq;
        expect(appAuditRes.status).toBe(200);
        const appPriceLogs = (appAuditRes.body as Page<AuditLogDto>).items.filter(
          (r) =>
            r.entity === 'equipment' &&
            r.field !== null &&
            (EQUIPMENT_SENSITIVE_FIELDS as readonly string[]).includes(r.field),
        );
        expect(normalizeAuditRows(appPriceLogs)).toEqual(expectedMaskedPriceLogs);
      }

      // GET /equipment/{id}/bios-password from APP -> 403 FORBIDDEN (0 new audit rows)
      const maxBeforeAppBios = await getMaxAuditId(testApp.db);
      const biosReq = request(server)
        .get(`/api/v1/equipment/${eqId}/bios-password`)
        .set('Cookie', appSession.cookie);
      if (reqHdr !== undefined) biosReq.set('X-VPM-Client', reqHdr);
      const appBios = await biosReq;
      expect(appBios.status).toBe(403);
      expect(appBios.body).toMatchObject({ code: 'FORBIDDEN' });
      expect(await getAuditRowsAfter(testApp.db, maxBeforeAppBios)).toEqual([]);
    }

    // Row 3 of matrix: WEB user lacking equipment.view_sensitive (COORD / nonSensitiveMgr)
    // tested with 'app', 'web', and omitted header: always WEB source, no price keys, BIOS 403, masked logs.
    for (const reqHdr of ['app', 'web', undefined]) {
      const listReq = request(server).get('/api/v1/equipment').set('Cookie', coordUser.cookie);
      if (reqHdr !== undefined) listReq.set('X-VPM-Client', reqHdr);
      const listRes = await listReq;
      expect(listRes.status).toBe(200);
      const item = (listRes.body as Page<EquipmentListItemDto>).items.find(
        (i) => i.id === eqId,
      ) as unknown as Record<string, unknown>;
      expect(item).toBeDefined();
      expectNoSensitiveKeys(item);

      const detailReq = request(server)
        .get(`/api/v1/equipment/${eqId}`)
        .set('Cookie', coordUser.cookie);
      if (reqHdr !== undefined) detailReq.set('X-VPM-Client', reqHdr);
      const detailRes = await detailReq;
      expect(detailRes.status).toBe(200);
      expectNoSensitiveKeys(detailRes.body as Record<string, unknown>);

      const biosReq = request(server)
        .get(`/api/v1/equipment/${eqId}/bios-password`)
        .set('Cookie', coordUser.cookie);
      if (reqHdr !== undefined) biosReq.set('X-VPM-Client', reqHdr);
      const biosRes = await biosReq;
      expect(biosRes.status).toBe(403);

      for (const auditPath of [
        `/api/v1/equipment/${eqId}/log?page_size=200`,
        `/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`,
      ]) {
        const resReq = request(server).get(auditPath).set('Cookie', coordUser.cookie);
        if (reqHdr !== undefined) resReq.set('X-VPM-Client', reqHdr);
        const res = await resReq;
        expect(res.status).toBe(200);
        const priceRows = (res.body as Page<AuditLogDto>).items.filter(
          (r) =>
            r.entity === 'equipment' &&
            r.field !== null &&
            (EQUIPMENT_SENSITIVE_FIELDS as readonly string[]).includes(r.field),
        );
        expect(normalizeAuditRows(priceRows)).toEqual(expectedMaskedPriceLogs);
      }

      // Non-sensitive WEB write with opposite 'app' header still logs source='WEB'
      const maxBeforeNonSensWrite = await getMaxAuditId(testApp.db);
      const nonSensReq = request(server)
        .post('/api/v1/equipment')
        .set('Cookie', nonSensitiveMgr.cookie)
        .set('X-CSRF-Token', nonSensitiveMgr.csrfToken);
      if (reqHdr !== undefined) nonSensReq.set('X-VPM-Client', reqHdr);
      const nonSensWrite = await nonSensReq.send({
        serial_no: `SN-NONSENS-WEB-${reqHdr ?? 'none'}`,
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
      });
      expect(nonSensWrite.status).toBe(201);
      const nonSensAudits = await getAuditRowsAfter(testApp.db, maxBeforeNonSensWrite);
      expect(nonSensAudits.length).toBeGreaterThan(0);
      expect(nonSensAudits.every((r) => r.source === 'WEB')).toBe(true);
    }

    // POST /equipment from WEB sending opposite X-VPM-Client: app with price & BIOS -> 201, source='WEB'
    const maxBeforeWebPost = await getMaxAuditId(testApp.db);
    const webPostWithAppHdr = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .set('X-VPM-Client', 'app')
      .send({
        serial_no: 'SN-WEB-OPP-HDR-1',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        sales_price: 55000,
        bios_password: 'web-secret-value',
      });
    expect(webPostWithAppHdr.status).toBe(201);
    expect((webPostWithAppHdr.body as EquipmentDetailDto).sales_price).toBe(55000);
    const webPostAudits = await getAuditRowsAfter(testApp.db, maxBeforeWebPost);
    expect(webPostAudits.length).toBeGreaterThan(0);
    expect(webPostAudits.every((r) => r.source === 'WEB')).toBe(true);

    // POST /equipment from APP (with X-VPM-Client: web AND omitted) sending price or bios_password (including null) -> 403 (0 new audit rows)
    const maxBeforeAppPostDeny = await getMaxAuditId(testApp.db);
    for (const reqHdr of ['web', undefined]) {
      for (const payload of [
        { serial_no: `SN-APP-DENY-P-${reqHdr ?? 'none'}`, sales_price: 100 },
        { serial_no: `SN-APP-DENY-PN-${reqHdr ?? 'none'}`, list_price: null },
        { serial_no: `SN-APP-DENY-B-${reqHdr ?? 'none'}`, bios_password: 'secret' },
        { serial_no: `SN-APP-DENY-BN-${reqHdr ?? 'none'}`, bios_password: null },
      ]) {
        const req = request(server)
          .post('/api/v1/equipment')
          .set('Cookie', appSession.cookie)
          .set('X-CSRF-Token', appSession.csrfToken);
        if (reqHdr !== undefined) req.set('X-VPM-Client', reqHdr);
        const res = await req.send({
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          ...payload,
        });
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
      }
    }
    expect(await getAuditRowsAfter(testApp.db, maxBeforeAppPostDeny)).toEqual([]);

    // POST /equipment from APP (with opposite X-VPM-Client: web) omitting price & bios -> 201, response omits price/BIOS keys, DB has NULLs, audit source='APP'
    const maxBeforeAppPostOk = await getMaxAuditId(testApp.db);
    const appPostOk = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', appSession.cookie)
      .set('X-CSRF-Token', appSession.csrfToken)
      .set('X-VPM-Client', 'web')
      .send({
        serial_no: 'SN-APP-OK-1',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
      });
    expect(appPostOk.status).toBe(201);
    expectNoSensitiveKeys(appPostOk.body as Record<string, unknown>);
    const appCreatedId = (appPostOk.body as EquipmentDetailDto).id;

    const [appCreatedRow] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, appCreatedId))
      .limit(1);
    expect(appCreatedRow?.list_price).toBeNull();
    expect(appCreatedRow?.sales_price).toBeNull();
    expect(appCreatedRow?.settlement_price).toBeNull();
    expect(appCreatedRow?.cost_price).toBeNull();
    expect(appCreatedRow?.bios_password_enc).toBeNull();
    const appPostAudits = await getAuditRowsAfter(testApp.db, maxBeforeAppPostOk);
    expect(appPostAudits.every((r) => r.source === 'APP')).toBe(true);
    expect(normalizeAuditRows(appPostAudits)).toEqual(
      normalizeAuditRows([
        {
          entity: 'equipment',
          entity_id: String(appCreatedId),
          field: 'serial_no',
          old_value: null,
          new_value: 'SN-APP-OK-1',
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
    );

    // PUT /equipment/{id} from APP (with opposite X-VPM-Client: web AND omitted) sending price or bios_password (including null) -> 403 (0 new audit rows)
    const maxBeforeAppPutDeny = await getMaxAuditId(testApp.db);
    for (const reqHdr of ['web', undefined]) {
      const appPutPriceReq = request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', appSession.cookie)
        .set('X-CSRF-Token', appSession.csrfToken);
      if (reqHdr !== undefined) appPutPriceReq.set('X-VPM-Client', reqHdr);
      const appPutPrice = await appPutPriceReq.send({
        serial_no: serialNo,
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        list_price: null,
      });
      expect(appPutPrice.status).toBe(403);

      const appPutBiosReq = request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', appSession.cookie)
        .set('X-CSRF-Token', appSession.csrfToken);
      if (reqHdr !== undefined) appPutBiosReq.set('X-VPM-Client', reqHdr);
      const appPutBios = await appPutBiosReq.send({
        serial_no: serialNo,
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        bios_password: null,
      });
      expect(appPutBios.status).toBe(403);
    }
    expect(await getAuditRowsAfter(testApp.db, maxBeforeAppPutDeny)).toEqual([]);

    // PUT /equipment/{id} from APP (with opposite X-VPM-Client: web) omitting price & bios -> 200, preserves DB values, exact 1 audit row with source='APP'
    const maxBeforeAppPutSafe = await getMaxAuditId(testApp.db);
    const appPutSafe = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', appSession.cookie)
      .set('X-CSRF-Token', appSession.csrfToken)
      .set('X-VPM-Client', 'web')
      .send({
        serial_no: serialNo,
        equipment_type: 'I60XL',
        model: 'Updated From App',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
      });
    expect(appPutSafe.status).toBe(200);
    expectNoSensitiveKeys(appPutSafe.body as Record<string, unknown>);
    const appPutAudits = await getAuditRowsAfter(testApp.db, maxBeforeAppPutSafe);
    expect(appPutAudits.every((r) => r.source === 'APP')).toBe(true);
    expect(normalizeAuditRows(appPutAudits)).toEqual([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'model',
        old_value: null,
        new_value: 'Updated From App',
      },
    ]);

    const [rowAfterAppPut] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    expect(rowAfterAppPut).toMatchObject(updatedPrices);
    expect(rowAfterAppPut?.bios_password_enc).not.toBeNull();

    // Unchanged PUT /equipment/{id} from APP (omitting header) -> 200, omits price/BIOS keys, 0 new audit rows, DB preserved
    const maxBeforeAppPutNoop = await getMaxAuditId(testApp.db);
    const appPutNoop = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', appSession.cookie)
      .set('X-CSRF-Token', appSession.csrfToken)
      .send({
        serial_no: serialNo,
        equipment_type: 'I60XL',
        model: 'Updated From App',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
      });
    expect(appPutNoop.status).toBe(200);
    expectNoSensitiveKeys(appPutNoop.body as Record<string, unknown>);
    expect(await getAuditRowsAfter(testApp.db, maxBeforeAppPutNoop)).toEqual([]);

    const [rowAfterAppNoop] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    expect(rowAfterAppNoop).toMatchObject(updatedPrices);
    expect(rowAfterAppNoop?.bios_password_enc).not.toBeNull();
  });

  it('Điểm 2 & Fix 9: equipment.manage without view_sensitive preserves prices/BIOS when omitted and gets 403 even when sending null', async () => {
    const server = testApp.app.getHttpServer();
    const { id: eqId, serialNo } = await createFreshSensitiveEq('SN-SENS-NOSENS-001');

    // PUT without price fields or bios_password -> 200, preserves existing prices + BIOS, exact 1 audit row
    const maxBeforeSafePut = await getMaxAuditId(testApp.db);
    const safePut = await request(server)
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
      });
    expect(safePut.status).toBe(200);
    expectNoSensitiveKeys(safePut.body as Record<string, unknown>);
    expect(normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeSafePut))).toEqual([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'model',
        old_value: null,
        new_value: 'Updated By Non-Sensitive Mgr',
      },
    ]);

    // Read directly from DB: prices and bios_password_enc are intact!
    const [dbRow] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    expect(dbRow?.list_price).toBe(100000.5);
    expect(dbRow?.sales_price).toBe(90000.25);
    expect(dbRow?.settlement_price).toBe(85000);
    expect(dbRow?.cost_price).toBe(70000);
    expect(dbRow?.bios_password_enc).not.toBeNull();

    // PUT sending sales_price (number OR null) or bios_password (string OR null) -> 403 (0 audit rows)
    const maxBeforeDenied = await getMaxAuditId(testApp.db);
    for (const extra of [
      { sales_price: 123 },
      { sales_price: null },
      { bios_password: 'hack' },
      { bios_password: null },
    ]) {
      const res = await request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', nonSensitiveMgr.cookie)
        .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          ...extra,
        });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
    }

    // POST sending price (number OR null) or bios_password (string OR null) -> 403 (0 audit rows)
    for (const [idx, extra] of [
      { sales_price: 500 },
      { sales_price: null },
      { bios_password: 'abc' },
      { bios_password: null },
    ].entries()) {
      const res = await request(server)
        .post('/api/v1/equipment')
        .set('Cookie', nonSensitiveMgr.cookie)
        .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
        .send({
          serial_no: `SN-NOSENS-POST-${idx}`,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          ...extra,
        });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(await getAuditRowsAfter(testApp.db, maxBeforeDenied)).toEqual([]);

    // POST omitting prices & bios_password -> 201 with NULLs in DB and no sensitive keys in response
    const postOk = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', nonSensitiveMgr.cookie)
      .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
      .send({
        serial_no: 'SN-NOSENS-POST-OK',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
      });
    expect(postOk.status).toBe(201);
    expectNoSensitiveKeys(postOk.body as Record<string, unknown>);
    const createdId = (postOk.body as EquipmentDetailDto).id;
    const [createdRow] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, createdId))
      .limit(1);
    expect(createdRow?.list_price).toBeNull();
    expect(createdRow?.sales_price).toBeNull();
    expect(createdRow?.settlement_price).toBeNull();
    expect(createdRow?.cost_price).toBeNull();
    expect(createdRow?.bios_password_enc).toBeNull();
  });

  it('handles bios_password omit, change, clear by null and empty string with exact audit_log and zero plaintext/ciphertext leakage (Fix 5 & Fix 9)', async () => {
    const server = testApp.app.getHttpServer();
    const {
      id: eqId,
      serialNo,
      initialBiosCipherHex,
    } = await createFreshSensitiveEq('SN-SENS-BIOS-LIFECYCLE-001');

    // Omitting bios_password keeps "'abc " intact; omitting prices by ADMIN clears them (Điểm 3)
    const maxBeforeOmit = await getMaxAuditId(testApp.db);
    const omitRes = await request(server)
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
      });
    expect(omitRes.status).toBe(200);
    expect(omitRes.body).toMatchObject({
      has_bios_password: true,
      list_price: null,
      sales_price: null,
      settlement_price: null,
      cost_price: null,
    });

    expect(normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeOmit))).toEqual(
      normalizeAuditRows([
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'model',
          old_value: null,
          new_value: 'Keep BIOS',
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'list_price',
          old_value: '100000.5',
          new_value: null,
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'sales_price',
          old_value: '90000.25',
          new_value: null,
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'settlement_price',
          old_value: '85000',
          new_value: null,
        },
        {
          entity: 'equipment',
          entity_id: String(eqId),
          field: 'cost_price',
          old_value: '70000',
          new_value: null,
        },
      ]),
    );

    const maxBeforeViewStill = await getMaxAuditId(testApp.db);
    const biosStillThere = await request(server)
      .get(`/api/v1/equipment/${eqId}/bios-password`)
      .set('Cookie', adminUser.cookie);
    expect(biosStillThere.status).toBe(200);
    expect(biosStillThere.body).toEqual({ bios_password: "'abc " });
    expect(normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeViewStill))).toEqual([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'BIOS_PASSWORD_VIEWED',
        old_value: null,
        new_value: null,
      },
    ]);

    // Changing bios_password -> exact 1 row across entire audit_log: old='***', new='***'
    const maxBeforeChange = await getMaxAuditId(testApp.db);
    const changeBios = await request(server)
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
      });
    expect(changeBios.status).toBe(200);

    const [changedRow] = await testApp.db
      .select({ bios_password_enc: equipment.bios_password_enc })
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    const changedCipherHex = changedRow!.bios_password_enc!.toString('hex');

    expect(normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeChange))).toEqual([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'bios_password_enc',
        old_value: '***',
        new_value: '***',
      },
    ]);

    // Sending exact same bios_password writes 0 audit rows across entire audit_log
    const maxBeforeSame = await getMaxAuditId(testApp.db);
    const sameBios = await request(server)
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
      });
    expect(sameBios.status).toBe(200);
    expect(await getAuditRowsAfter(testApp.db, maxBeforeSame)).toEqual([]);

    // Clearing bios_password via null -> exact 1 row across entire audit_log: old='***', new=null
    const maxBeforeClearNull = await getMaxAuditId(testApp.db);
    const clearNull = await request(server)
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
      });
    expect(clearNull.status).toBe(200);
    expect(clearNull.body).toMatchObject({ has_bios_password: false });

    expect(normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeClearNull))).toEqual([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'bios_password_enc',
        old_value: '***',
        new_value: null,
      },
    ]);

    // Set BIOS again, then clear with empty string '' -> exact set + clear rows (Fix 9)
    const maxBeforeReSet = await getMaxAuditId(testApp.db);
    const setAgain = await request(server)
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
      });
    expect(setAgain.status).toBe(200);
    expect(setAgain.body).toMatchObject({ has_bios_password: true });

    const [reSetRow] = await testApp.db
      .select({ bios_password_enc: equipment.bios_password_enc })
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    const reSetCipherHex = reSetRow!.bios_password_enc!.toString('hex');

    expect(normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeReSet))).toEqual([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'bios_password_enc',
        old_value: null,
        new_value: '***',
      },
    ]);

    const maxBeforeClearEmpty = await getMaxAuditId(testApp.db);
    const clearEmpty = await request(server)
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
      });
    expect(clearEmpty.status).toBe(200);
    expect(clearEmpty.body).toMatchObject({ has_bios_password: false });

    expect(normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeClearEmpty))).toEqual([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'bios_password_enc',
        old_value: '***',
        new_value: null,
      },
    ]);

    const maxBeforeViewCleared = await getMaxAuditId(testApp.db);
    const biosCleared = await request(server)
      .get(`/api/v1/equipment/${eqId}/bios-password`)
      .set('Cookie', adminUser.cookie);
    expect(biosCleared.status).toBe(200);
    expect(biosCleared.body).toEqual({ bios_password: null });
    expect(normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeViewCleared))).toEqual([
      {
        entity: 'equipment',
        entity_id: String(eqId),
        field: 'BIOS_PASSWORD_VIEWED',
        old_value: null,
        new_value: null,
      },
    ]);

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
          expect(col).not.toContain(secret);
        }
      }
    }
  });
});
