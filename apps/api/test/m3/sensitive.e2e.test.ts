import type { AuditLogDto, EquipmentDetailDto, EquipmentListItemDto, Page } from '@vpm/shared';
import { EQUIPMENT_SENSITIVE_FIELDS } from '@vpm/shared';
import { and, asc, eq } from 'drizzle-orm';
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

describe('M3 Sensitive Fields, BIOS Password & Masking (e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let nonSensitiveMgr: LoggedInTestUser;
  let hcmSensitiveViewer: LoggedInTestUser;
  let stationHnId: number;
  let stationHcmId: number;
  let customerId: number;
  let eqId: number;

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

    // ADMIN creates equipment with all 4 prices and verbatim BIOS password "'abc "
    const createRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-SENS-001',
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
    eqId = (createRes.body as EquipmentDetailDto).id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('exposes price fields only to equipment.view_sensitive and never exposes bios_password_enc', async () => {
    const server = testApp.app.getHttpServer();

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
    const coordDetailObj = coordDetail.body as Record<string, unknown>;
    for (const field of EQUIPMENT_SENSITIVE_FIELDS) {
      expect(field in coordDetailObj).toBe(false);
    }
    expect('bios_password_enc' in coordDetailObj).toBe(false);
    expect('bios_password' in coordDetailObj).toBe(false);

    const coordList = await request(server)
      .get('/api/v1/equipment')
      .set('Cookie', coordUser.cookie);
    expect(coordList.status).toBe(200);
    const listItem = (coordList.body as Page<EquipmentListItemDto>).items.find(
      (i) => i.id === eqId,
    ) as unknown as Record<string, unknown>;
    expect(listItem).toBeDefined();
    for (const field of EQUIPMENT_SENSITIVE_FIELDS) {
      expect(field in listItem).toBe(false);
    }
    expect('bios_password_enc' in listItem).toBe(false);
  });

  it('GET /equipment/{id}/bios-password enforces view_sensitive & scope, returns verbatim password, and logs BIOS_PASSWORD_VIEWED without secret', async () => {
    const server = testApp.app.getHttpServer();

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

    // ADMIN -> 200 with exact verbatim password "'abc "
    const adminBios = await request(server)
      .get(`/api/v1/equipment/${eqId}/bios-password`)
      .set('Cookie', adminUser.cookie);
    expect(adminBios.status).toBe(200);
    expect(adminBios.body).toEqual({ bios_password: "'abc " });

    // Audit log records BIOS_PASSWORD_VIEWED with null values and never stores plaintext
    const logs = await testApp.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'equipment'), eq(auditLog.entity_id, String(eqId))))
      .orderBy(asc(auditLog.id));
    expect(
      logs.some(
        (r) =>
          r.field === 'BIOS_PASSWORD_VIEWED' &&
          r.old_value === null &&
          r.new_value === null &&
          r.user_id === adminUser.id,
      ),
    ).toBe(true);
    for (const row of logs) {
      expect(row.old_value ?? '').not.toContain("'abc ");
      expect(row.new_value ?? '').not.toContain("'abc ");
    }
  });

  it('masks price changes as *** for COORD in both GET /equipment/{id}/log and GET /audit, while ADMIN sees real values', async () => {
    const server = testApp.app.getHttpServer();

    // ADMIN updates sales_price from 90000.25 -> 95000 (preserving bios_password by omitting it)
    const upd = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-SENS-001',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        list_price: 100000.5,
        sales_price: 95000,
        settlement_price: 85000,
        cost_price: 70000,
      });
    expect(upd.status).toBe(200);

    // COORD GET /equipment/{id}/log sees *** for sales_price
    const coordEqLog = await request(server)
      .get(`/api/v1/equipment/${eqId}/log?page_size=200`)
      .set('Cookie', coordUser.cookie);
    expect(coordEqLog.status).toBe(200);
    const coordSalesLogs = (coordEqLog.body as Page<AuditLogDto>).items.filter(
      (r) => r.entity === 'equipment' && r.field === 'sales_price',
    );
    expect(coordSalesLogs.length).toBeGreaterThanOrEqual(2);
    expect(coordSalesLogs.some((r) => r.old_value === '***' && r.new_value === '***')).toBe(true);
    // Creation row had old_value = null, new_value = '***' (null stays null)
    expect(coordSalesLogs.some((r) => r.old_value === null && r.new_value === '***')).toBe(true);

    // ADMIN GET /equipment/{id}/log sees real values
    const adminEqLog = await request(server)
      .get(`/api/v1/equipment/${eqId}/log?page_size=200`)
      .set('Cookie', adminUser.cookie);
    expect(adminEqLog.status).toBe(200);
    const adminSalesLogs = (adminEqLog.body as Page<AuditLogDto>).items.filter(
      (r) => r.entity === 'equipment' && r.field === 'sales_price',
    );
    expect(adminSalesLogs.some((r) => r.old_value === '90000.25' && r.new_value === '95000')).toBe(
      true,
    );

    // GET /audit also masks for COORD and shows real values for ADMIN
    const coordAudit = await request(server)
      .get(`/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`)
      .set('Cookie', coordUser.cookie);
    expect(coordAudit.status).toBe(200);
    const coordAuditSales = (coordAudit.body as Page<AuditLogDto>).items.filter(
      (r) => r.field === 'sales_price',
    );
    expect(coordAuditSales.some((r) => r.old_value === '***' && r.new_value === '***')).toBe(true);

    const adminAudit = await request(server)
      .get(`/api/v1/audit?entity=equipment&entity_id=${eqId}&page_size=200`)
      .set('Cookie', adminUser.cookie);
    expect(adminAudit.status).toBe(200);
    const adminAuditSales = (adminAudit.body as Page<AuditLogDto>).items.filter(
      (r) => r.field === 'sales_price',
    );
    expect(adminAuditSales.some((r) => r.old_value === '90000.25' && r.new_value === '95000')).toBe(
      true,
    );
  });

  it('Điểm 2: equipment.manage without view_sensitive preserves prices/BIOS when omitted and gets 403 when sending them', async () => {
    const server = testApp.app.getHttpServer();

    // PUT without price fields or bios_password -> 200 and preserves existing prices + BIOS in DB
    const safePut = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', nonSensitiveMgr.cookie)
      .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
      .send({
        serial_no: 'SN-SENS-001',
        equipment_type: 'I60XL',
        model: 'Updated By Non-Sensitive Mgr',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
      });
    expect(safePut.status).toBe(200);
    expect('sales_price' in (safePut.body as Record<string, unknown>)).toBe(false);

    // Read directly from DB: prices and bios_password_enc are intact!
    const [dbRow] = await testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, eqId))
      .limit(1);
    expect(dbRow?.list_price).toBe(100000.5);
    expect(dbRow?.sales_price).toBe(95000);
    expect(dbRow?.settlement_price).toBe(85000);
    expect(dbRow?.cost_price).toBe(70000);
    expect(dbRow?.bios_password_enc).not.toBeNull();

    // PUT sending sales_price -> 403
    const putWithPrice = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', nonSensitiveMgr.cookie)
      .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
      .send({
        serial_no: 'SN-SENS-001',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        sales_price: 123,
      });
    expect(putWithPrice.status).toBe(403);
    expect(putWithPrice.body).toMatchObject({ code: 'FORBIDDEN' });

    // PUT sending bios_password -> 403
    const putWithBios = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', nonSensitiveMgr.cookie)
      .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
      .send({
        serial_no: 'SN-SENS-001',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        bios_password: 'hack',
      });
    expect(putWithBios.status).toBe(403);
    expect(putWithBios.body).toMatchObject({ code: 'FORBIDDEN' });

    // POST sending sales_price -> 403
    const postWithPrice = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', nonSensitiveMgr.cookie)
      .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
      .send({
        serial_no: 'SN-NOSENS-POST-1',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        sales_price: 500,
      });
    expect(postWithPrice.status).toBe(403);

    // POST sending bios_password -> 403
    const postWithBios = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', nonSensitiveMgr.cookie)
      .set('X-CSRF-Token', nonSensitiveMgr.csrfToken)
      .send({
        serial_no: 'SN-NOSENS-POST-2',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        bios_password: 'abc',
      });
    expect(postWithBios.status).toBe(403);

    // POST omitting prices & bios_password -> 201 with NULLs in DB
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

  it('handles bios_password preservation on omit, change audit ***, and clearing on null/empty string', async () => {
    const server = testApp.app.getHttpServer();

    // Omitting bios_password keeps "'abc " intact
    const omitRes = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-SENS-001',
        equipment_type: 'I60XL',
        model: 'Keep BIOS',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
      });
    expect(omitRes.status).toBe(200);
    expect(omitRes.body).toMatchObject({
      has_bios_password: true,
      // ADMIN omitted prices on full-replacement PUT -> cleared to null (Điểm 3)
      list_price: null,
      sales_price: null,
      settlement_price: null,
      cost_price: null,
    });

    const biosStillThere = await request(server)
      .get(`/api/v1/equipment/${eqId}/bios-password`)
      .set('Cookie', adminUser.cookie);
    expect(biosStillThere.status).toBe(200);
    expect(biosStillThere.body).toEqual({ bios_password: "'abc " });

    // Changing bios_password writes audit_log field='bios_password_enc', old='***', new='***'
    const changeBios = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-SENS-001',
        equipment_type: 'I60XL',
        model: 'Keep BIOS',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        bios_password: 'new-secret-999',
      });
    expect(changeBios.status).toBe(200);

    const biosLogsAfterChange = await testApp.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'equipment'),
          eq(auditLog.entity_id, String(eqId)),
          eq(auditLog.field, 'bios_password_enc'),
        ),
      )
      .orderBy(asc(auditLog.id));
    expect(biosLogsAfterChange.some((r) => r.old_value === '***' && r.new_value === '***')).toBe(
      true,
    );

    // Sending the exact same bios_password writes 0 new bios_password_enc audit rows
    const sameBios = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-SENS-001',
        equipment_type: 'I60XL',
        model: 'Keep BIOS',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        bios_password: 'new-secret-999',
      });
    expect(sameBios.status).toBe(200);
    const biosLogsAfterSame = await testApp.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'equipment'),
          eq(auditLog.entity_id, String(eqId)),
          eq(auditLog.field, 'bios_password_enc'),
        ),
      );
    expect(biosLogsAfterSame).toHaveLength(biosLogsAfterChange.length);

    // Sending bios_password: null clears it -> has_bios_password: false
    const clearBios = await request(server)
      .put(`/api/v1/equipment/${eqId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-SENS-001',
        equipment_type: 'I60XL',
        model: 'Keep BIOS',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        bios_password: null,
      });
    expect(clearBios.status).toBe(200);
    expect(clearBios.body).toMatchObject({ has_bios_password: false });

    const biosCleared = await request(server)
      .get(`/api/v1/equipment/${eqId}/bios-password`)
      .set('Cookie', adminUser.cookie);
    expect(biosCleared.status).toBe(200);
    expect(biosCleared.body).toEqual({ bios_password: null });
  });
});
