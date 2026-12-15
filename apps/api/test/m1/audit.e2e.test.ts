import type { AuditLogDto, Page } from '@vpm/shared';
import { and, desc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('M1 Audit Log API (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let teamLeadUser: LoggedInTestUser;
  let engUser: LoggedInTestUser;
  let hnStationId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN Audit', type: 'OPT' });
    hnStationId = hn.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'audit.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'audit.coord',
      roleCodes: ['COORD'],
      stationIds: [hnStationId],
    });
    teamLeadUser = await createAndLoginUser(testApp.db, server, {
      username: 'audit.teamlead',
      roleCodes: ['TEAM_LEAD'],
      stationIds: [hnStationId],
    });
    engUser = await createAndLoginUser(testApp.db, server, {
      username: 'audit.eng',
      roleCodes: ['ENG'],
      stationIds: [hnStationId],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('enforces audit.view permission (ADMIN & COORD 200; ENG & TEAM_LEAD 403) and rejects page_size=201 with 400', async () => {
    const server = testApp.app.getHttpServer();

    const adminRes = await request(server).get('/api/v1/audit').set('Cookie', adminUser.cookie);
    expect(adminRes.status).toBe(200);

    const coordRes = await request(server).get('/api/v1/audit').set('Cookie', coordUser.cookie);
    expect(coordRes.status).toBe(200);

    for (const denied of [engUser, teamLeadUser]) {
      const res = await request(server).get('/api/v1/audit').set('Cookie', denied.cookie);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
    }

    const tooBig = await request(server)
      .get('/api/v1/audit?page_size=201')
      .set('Cookie', adminUser.cookie);
    expect(tooBig.status).toBe(400);
    expect(tooBig.body).toMatchObject({ code: 'VALIDATION_FAILED' });

    const badDate = await request(server)
      .get('/api/v1/audit?from=not-a-date')
      .set('Cookie', adminUser.cookie);
    expect(badDate.status).toBe(400);
    expect(badDate.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('returns station audit diffs filtered by entity/entity_id/user_id/from/to sorted by at DESC, id DESC', async () => {
    const server = testApp.app.getHttpServer();

    const otherAdmin = await createAndLoginUser(testApp.db, server, {
      username: 'audit.admin.other',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const updateRes = await request(server)
      .put(`/api/v1/stations/${hnStationId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        parent_id: null,
        name: 'HN Audit Renamed',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Hà Nội',
        active: true,
      });
    expect(updateRes.status).toBe(200);

    // Control rows: second actor updates the EXACT same station in the same time window (A7)
    const otherUpdateRes = await request(server)
      .put(`/api/v1/stations/${hnStationId}`)
      .set('Cookie', otherAdmin.cookie)
      .set('X-CSRF-Token', otherAdmin.csrfToken)
      .send({
        parent_id: null,
        name: 'HN Audit Renamed By Other',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Hà Nội',
        active: true,
      });
    expect(otherUpdateRes.status).toBe(200);

    const expectedAdminRows = await testApp.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'station'),
          eq(auditLog.entity_id, String(hnStationId)),
          eq(auditLog.user_id, adminUser.id),
        ),
      )
      .orderBy(desc(auditLog.at), desc(auditLog.id));
    const expectedOtherRows = await testApp.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'station'),
          eq(auditLog.entity_id, String(hnStationId)),
          eq(auditLog.user_id, otherAdmin.id),
        ),
      )
      .orderBy(desc(auditLog.at), desc(auditLog.id));
    expect(expectedAdminRows.length).toBeGreaterThanOrEqual(1);
    expect(expectedOtherRows.length).toBeGreaterThanOrEqual(1);

    const res = await request(server)
      .get(`/api/v1/audit?entity=station&entity_id=${hnStationId}&user_id=${adminUser.id}`)
      .set('Cookie', coordUser.cookie);
    expect(res.status).toBe(200);

    const page = res.body as Page<AuditLogDto>;
    expect(page.total).toBe(expectedAdminRows.length);
    expect(page.items.map((r) => r.id)).toEqual(expectedAdminRows.map((r) => Number(r.id)));
    expect(page.items.every((r) => r.user_id === adminUser.id)).toBe(true);

    const nameRow = page.items.find((r) => r.field === 'name');
    expect(nameRow).toMatchObject({
      entity: 'station',
      entity_id: String(hnStationId),
      field: 'name',
      old_value: 'HN Audit',
      new_value: 'HN Audit Renamed',
      user_id: adminUser.id,
    });
    expect(nameRow?.at).toMatch(/\+07:00$/);

    // Filter for otherAdmin returns ONLY otherAdmin's exact rows
    const otherRes = await request(server)
      .get(`/api/v1/audit?entity=station&entity_id=${hnStationId}&user_id=${otherAdmin.id}`)
      .set('Cookie', coordUser.cookie);
    expect(otherRes.status).toBe(200);
    const otherPage = otherRes.body as Page<AuditLogDto>;
    expect(otherPage.total).toBe(expectedOtherRows.length);
    expect(otherPage.items.map((r) => r.id)).toEqual(expectedOtherRows.map((r) => Number(r.id)));
    expect(otherPage.items.every((r) => r.user_id === otherAdmin.id)).toBe(true);

    // Ordering check: at DESC, then id DESC
    for (let i = 1; i < page.items.length; i += 1) {
      const prev = page.items[i - 1]!;
      const curr = page.items[i]!;
      const prevTs = Date.parse(prev.at);
      const currTs = Date.parse(curr.at);
      expect(prevTs >= currTs).toBe(true);
      if (prevTs === currTs) {
        expect(prev.id).toBeGreaterThan(curr.id);
      }
    }
  });

  it('masks sensitive equipment fields, customer_config, and user email/phone on the server across all pages while preserving null', async () => {
    const server = testApp.app.getHttpServer();

    // Create a user with null email and non-null phone, then update email & clear phone via PUT /users
    const createdUserRes = await request(server)
      .post('/api/v1/users')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        username: 'audit.masked.target',
        full_name: 'Target Before',
        email: null,
        phone: '0900000111',
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [hnStationId],
        all_stations: false,
      });
    expect(createdUserRes.status).toBe(201);
    const targetId = (createdUserRes.body as { user: { id: number } }).user.id;

    const updatedUserRes = await request(server)
      .put(`/api/v1/users/${targetId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        full_name: 'Target After',
        email: 'target@example.com',
        phone: null,
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [hnStationId],
        all_stations: false,
        locked: false,
      });
    expect(updatedUserRes.status).toBe(200);

    // Insert synthetic equipment price, equipment non-sensitive, and customer_config rows with distinct timestamps
    const t1 = new Date('2026-12-10T01:00:00Z');
    const t2 = new Date('2026-12-10T02:00:00Z');
    const t3 = new Date('2026-12-10T03:00:00Z');
    const t4 = new Date('2026-12-10T04:00:00Z');
    await testApp.db.insert(auditLog).values([
      {
        entity: 'equipment',
        entity_id: '501',
        field: 'sales_price',
        old_value: '100000',
        new_value: '200000',
        user_id: adminUser.id,
        at: t1,
        source: 'WEB',
      },
      {
        entity: 'equipment',
        entity_id: '501',
        field: 'cost_price',
        old_value: null,
        new_value: '80000',
        user_id: adminUser.id,
        at: t2,
        source: 'WEB',
      },
      {
        entity: 'equipment',
        entity_id: '501',
        field: 'model',
        old_value: 'H68N',
        new_value: 'H68VL',
        user_id: adminUser.id,
        at: t3,
        source: 'WEB',
      },
      {
        entity: 'customer_config',
        entity_id: '9',
        field: 'bank_notify_config',
        old_value: null,
        new_value: '{"to":["bank@example.com"]}',
        user_id: adminUser.id,
        at: t4,
        source: 'WEB',
      },
    ]);

    // 1. Equipment audit: ADMIN sees real price, COORD sees '***' (null stays null) and unmasked model
    const adminEq = await request(server)
      .get('/api/v1/audit?entity=equipment&entity_id=501')
      .set('Cookie', adminUser.cookie);
    expect(adminEq.status).toBe(200);
    const adminEqItems = (adminEq.body as Page<AuditLogDto>).items;
    expect(adminEqItems.find((r) => r.field === 'sales_price')).toMatchObject({
      old_value: '100000',
      new_value: '200000',
    });
    expect(adminEqItems.find((r) => r.field === 'cost_price')).toMatchObject({
      old_value: null,
      new_value: '80000',
    });

    const coordEq = await request(server)
      .get('/api/v1/audit?entity=equipment&entity_id=501')
      .set('Cookie', coordUser.cookie);
    expect(coordEq.status).toBe(200);
    const coordEqItems = (coordEq.body as Page<AuditLogDto>).items;
    expect(coordEqItems.find((r) => r.field === 'sales_price')).toMatchObject({
      old_value: '***',
      new_value: '***',
    });
    expect(coordEqItems.find((r) => r.field === 'cost_price')).toMatchObject({
      old_value: null,
      new_value: '***',
    });
    expect(coordEqItems.find((r) => r.field === 'model')).toMatchObject({
      old_value: 'H68N',
      new_value: 'H68VL',
    });

    // Verify masking also holds on page 2 with page_size=2 (t1 sales_price is on page 2!)
    const coordEqPage2 = await request(server)
      .get('/api/v1/audit?entity=equipment&entity_id=501&page=2&page_size=2')
      .set('Cookie', coordUser.cookie);
    expect(coordEqPage2.status).toBe(200);
    const page2Body = coordEqPage2.body as Page<AuditLogDto>;
    expect(page2Body.total).toBe(3);
    expect(page2Body.items).toHaveLength(1);
    expect(page2Body.items[0]).toMatchObject({
      field: 'sales_price',
      old_value: '***',
      new_value: '***',
    });

    // 2. customer_config audit: ADMIN sees real JSON, COORD sees '***' (null stays null)
    const adminCfg = await request(server)
      .get('/api/v1/audit?entity=customer_config&entity_id=9')
      .set('Cookie', adminUser.cookie);
    expect(adminCfg.status).toBe(200);
    expect((adminCfg.body as Page<AuditLogDto>).items[0]).toMatchObject({
      old_value: null,
      new_value: '{"to":["bank@example.com"]}',
    });

    const coordCfg = await request(server)
      .get('/api/v1/audit?entity=customer_config&entity_id=9')
      .set('Cookie', coordUser.cookie);
    expect(coordCfg.status).toBe(200);
    expect((coordCfg.body as Page<AuditLogDto>).items[0]).toMatchObject({
      old_value: null,
      new_value: '***',
    });

    // 3. user email/phone audit: ADMIN sees real values, COORD sees '***' with null preserved, full_name unmasked
    const adminUserAudit = await request(server)
      .get(`/api/v1/audit?entity=user&entity_id=${targetId}`)
      .set('Cookie', adminUser.cookie);
    expect(adminUserAudit.status).toBe(200);
    const adminUserItems = (adminUserAudit.body as Page<AuditLogDto>).items;
    expect(adminUserItems.find((r) => r.field === 'email')).toMatchObject({
      old_value: null,
      new_value: 'target@example.com',
    });
    expect(adminUserItems.find((r) => r.field === 'phone' && r.new_value === null)).toMatchObject({
      old_value: '0900000111',
      new_value: null,
    });

    const coordUserAudit = await request(server)
      .get(`/api/v1/audit?entity=user&entity_id=${targetId}`)
      .set('Cookie', coordUser.cookie);
    expect(coordUserAudit.status).toBe(200);
    const coordUserItems = (coordUserAudit.body as Page<AuditLogDto>).items;
    expect(coordUserItems.find((r) => r.field === 'email')).toMatchObject({
      old_value: null,
      new_value: '***',
    });
    expect(coordUserItems.find((r) => r.field === 'phone' && r.new_value === null)).toMatchObject({
      old_value: '***',
      new_value: null,
    });
    expect(
      coordUserItems.find((r) => r.field === 'full_name' && r.old_value === 'Target Before'),
    ).toMatchObject({
      old_value: 'Target Before',
      new_value: 'Target After',
    });

    // 4. Custom role with audit.view + equipment.view_sensitive only: sees real sales_price,
    //    still masked for customer_config and user email/phone
    const priceAuditorRole = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'PRICE_AUDITOR',
        name_vi: 'Kiểm toán giá',
        name_en: 'Price Auditor',
        permissions: ['audit.view', 'equipment.view_sensitive'],
      });
    expect(priceAuditorRole.status).toBe(201);

    const priceAuditor = await createAndLoginUser(testApp.db, server, {
      username: 'audit.price.auditor',
      roleCodes: ['PRICE_AUDITOR'],
      stationIds: [hnStationId],
    });

    const paEq = await request(server)
      .get('/api/v1/audit?entity=equipment&entity_id=501')
      .set('Cookie', priceAuditor.cookie);
    expect(paEq.status).toBe(200);
    expect(
      (paEq.body as Page<AuditLogDto>).items.find((r) => r.field === 'sales_price'),
    ).toMatchObject({
      old_value: '100000',
      new_value: '200000',
    });

    const paCfg = await request(server)
      .get('/api/v1/audit?entity=customer_config&entity_id=9')
      .set('Cookie', priceAuditor.cookie);
    expect(paCfg.status).toBe(200);
    expect((paCfg.body as Page<AuditLogDto>).items[0]).toMatchObject({
      old_value: null,
      new_value: '***',
    });

    const paUser = await request(server)
      .get(`/api/v1/audit?entity=user&entity_id=${targetId}`)
      .set('Cookie', priceAuditor.cookie);
    expect(paUser.status).toBe(200);
    expect((paUser.body as Page<AuditLogDto>).items.find((r) => r.field === 'email')).toMatchObject(
      {
        old_value: null,
        new_value: '***',
      },
    );

    // 5. Date range filter (from/to) isolates the synthetic rows
    const rangeRes = await request(server)
      .get('/api/v1/audit?from=2026-12-10T01:30:00Z&to=2026-12-10T03:30:00Z')
      .set('Cookie', adminUser.cookie);
    expect(rangeRes.status).toBe(200);
    const rangeBody = rangeRes.body as Page<AuditLogDto>;
    expect(rangeBody.total).toBe(2);
    expect(rangeBody.items.map((r) => r.field)).toEqual(['model', 'cost_price']);
  });
});
