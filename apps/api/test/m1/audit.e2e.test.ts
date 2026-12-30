import type { ExecutionContext } from '@nestjs/common';
import type { AuditLogDto, Page, Permission } from '@vpm/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeRejects, expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { testSender } from '../../../../packages/shared/test/fixtures/email-template.js';
import { AuditController } from '../../src/modules/m1-platform/audit.controller.js';
import type { AuthenticatedRequest } from '../../src/modules/m1-platform/core/auth.guard.js';
import { PermissionGuard } from '../../src/modules/m1-platform/core/permission.guard.js';
import { auditLog, rolePermissions } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { awaitSensitiveRequest, createCustomRole } from '../helpers/writer-verification.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Vitest prints source lines around a failed assertion, so sensitive synthetic values stay up here.
const SALES_PRICE_OLD = '100000';
const SALES_PRICE_NEW = '200000';
const COST_PRICE_NEW = '80000';
const SCOPE_SALES_PRICE = '555000';
const CUSTOMER_NOTIFY_CONFIG = '{"to":["bank@example.com"]}';
const TARGET_USER_EMAIL = 'target@example.com';
const TARGET_USER_PHONE = '0900000111';
const CREATED_EMAIL_USERNAME = 'api.created+01@example.com';
const CREATED_USER_EMAIL = 'api.contact@example.com';
const CREATED_USER_PHONE = '0900000666';

function formatVnYmd(vnDayIndex: number): string {
  const d = new Date(vnDayIndex * DAY_MS);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfVnDay(vnDayIndex: number): Date {
  return new Date(vnDayIndex * DAY_MS - VN_OFFSET_MS);
}

describe('M1 Audit Log API (e2e)', { timeout: 25_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let teamLeadUser: LoggedInTestUser;
  let engUser: LoggedInTestUser;
  let hnStationId: number;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN Audit', type: 'OPT' });
    hnStationId = hn.id;
    const cust = await insertTestCustomer(testApp.db, { name: 'Audit Test Bank' });
    customerId = cust.id;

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
      expectSafeMatch(
        res.body,
        { code: 'FORBIDDEN' },
        'res body must match the expected value (body withheld)',
      );
    }

    const tooBig = await request(server)
      .get('/api/v1/audit?page_size=201')
      .set('Cookie', adminUser.cookie);
    expect(tooBig.status).toBe(400);
    expectSafeMatch(
      tooBig.body,
      { code: 'VALIDATION_FAILED' },
      'tooBig body must match the expected value (body withheld)',
    );

    const badDate = await request(server)
      .get('/api/v1/audit?from=not-a-date')
      .set('Cookie', adminUser.cookie);
    expect(badDate.status).toBe(400);
    expectSafeMatch(
      badDate.body,
      { code: 'VALIDATION_FAILED' },
      'badDate body must match the expected value (body withheld)',
    );
  });

  it('returns station audit diffs filtered by entity/entity_id/user_id/from/to sorted by at DESC, id DESC', async () => {
    const server = testApp.app.getHttpServer();

    const otherAdmin = await createAndLoginUser(testApp.db, server, {
      username: 'audit.admin.other',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const hnVersionBefore = await versionOf(testApp.db, 'station', hnStationId);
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
        base_version: hnVersionBefore,
      });
    expect(updateRes.status).toBe(200);
    const hnVersionAfter = (updateRes.body as { version: number }).version;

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
        base_version: hnVersionAfter,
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
    expectSafeEqual(
      page.items.map((r) => r.id),
      expectedAdminRows.map((r) => Number(r.id)),
      'page.items.map r must match the expected value (value withheld)',
    );
    expect(page.items.every((r) => r.user_id === adminUser.id)).toBe(true);

    const nameRow = page.items.find((r) => r.field === 'name');
    expect(
      nameRow?.entity === 'station' &&
        nameRow.entity_id === String(hnStationId) &&
        nameRow.field === 'name' &&
        nameRow.old_value === 'HN Audit' &&
        nameRow.new_value === 'HN Audit Renamed' &&
        nameRow.user_id === adminUser.id,
    ).toBe(true);
    expectSafe(
      typeof nameRow?.at === 'string' && /\+07:00$/.test(nameRow?.at),
      'nameRow.at must match the expected value (value withheld)',
    );

    // Filter for otherAdmin returns ONLY otherAdmin's exact rows
    const otherRes = await request(server)
      .get(`/api/v1/audit?entity=station&entity_id=${hnStationId}&user_id=${otherAdmin.id}`)
      .set('Cookie', coordUser.cookie);
    expect(otherRes.status).toBe(200);
    const otherPage = otherRes.body as Page<AuditLogDto>;
    expect(otherPage.total).toBe(expectedOtherRows.length);
    expectSafeEqual(
      otherPage.items.map((r) => r.id),
      expectedOtherRows.map((r) => Number(r.id)),
      'otherPage.items.map r must match the expected value (value withheld)',
    );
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
        phone: TARGET_USER_PHONE,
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
        email: TARGET_USER_EMAIL,
        phone: null,
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [hnStationId],
        all_stations: false,
        locked: false,
        base_version: await versionOf(testApp.db, 'user', targetId),
      });
    expect(updatedUserRes.status).toBe(200);

    // Create a real equipment in HN so station-scoped viewers (COORD, PRICE_AUDITOR) see its audit rows
    const [hnEq] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'SN-AUDIT-MASK-HN',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hnStationId,
      })
      .returning({ id: equipment.id });
    const hnEqId = String(hnEq!.id);

    // Insert synthetic equipment price, equipment non-sensitive, and customer_config rows with distinct timestamps
    const t1 = new Date('2026-12-10T01:00:00Z');
    const t2 = new Date('2026-12-10T02:00:00Z');
    const t3 = new Date('2026-12-10T03:00:00Z');
    const t4 = new Date('2026-12-10T04:00:00Z');
    await awaitSensitiveDb(
      'insert equipment price and customer_config audit rows',
      testApp.db.insert(auditLog).values([
        {
          entity: 'equipment',
          entity_id: hnEqId,
          field: 'sales_price',
          old_value: SALES_PRICE_OLD,
          new_value: SALES_PRICE_NEW,
          user_id: adminUser.id,
          at: t1,
          source: 'WEB',
        },
        {
          entity: 'equipment',
          entity_id: hnEqId,
          field: 'cost_price',
          old_value: null,
          new_value: COST_PRICE_NEW,
          user_id: adminUser.id,
          at: t2,
          source: 'WEB',
        },
        {
          entity: 'equipment',
          entity_id: hnEqId,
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
          new_value: CUSTOMER_NOTIFY_CONFIG,
          user_id: adminUser.id,
          at: t4,
          source: 'WEB',
        },
      ]),
    );

    const dec10Range = 'from=2026-12-10&to=2026-12-10';

    // 1. Equipment audit: ADMIN sees real price, COORD sees '***' (null stays null) and unmasked model
    const adminEq = await request(server)
      .get(`/api/v1/audit?entity=equipment&entity_id=${hnEqId}&${dec10Range}`)
      .set('Cookie', adminUser.cookie);
    expect(adminEq.status).toBe(200);
    const adminEqItems = (adminEq.body as Page<AuditLogDto>).items;
    const adminSalesRow = adminEqItems.find((r) => r.field === 'sales_price');
    expectSafe(
      adminSalesRow?.old_value === SALES_PRICE_OLD && adminSalesRow.new_value === SALES_PRICE_NEW,
      'ADMIN must see real sales_price',
    );
    const adminCostRow = adminEqItems.find((r) => r.field === 'cost_price');
    expectSafe(
      adminCostRow?.old_value === null && adminCostRow.new_value === COST_PRICE_NEW,
      'ADMIN must see real cost_price',
    );

    const coordEq = await request(server)
      .get(`/api/v1/audit?entity=equipment&entity_id=${hnEqId}&${dec10Range}`)
      .set('Cookie', coordUser.cookie);
    expect(coordEq.status).toBe(200);
    const coordEqItems = (coordEq.body as Page<AuditLogDto>).items;
    const coordSalesRow = coordEqItems.find((r) => r.field === 'sales_price');
    expect(coordSalesRow?.old_value === '***' && coordSalesRow.new_value === '***').toBe(true);
    const coordCostRow = coordEqItems.find((r) => r.field === 'cost_price');
    expect(coordCostRow?.old_value === null && coordCostRow.new_value === '***').toBe(true);
    const coordModelRow = coordEqItems.find((r) => r.field === 'model');
    expect(coordModelRow?.old_value === 'H68N' && coordModelRow.new_value === 'H68VL').toBe(true);

    // Verify masking also holds on page 2 with page_size=2 (t1 sales_price is on page 2!)
    const coordEqPage2 = await request(server)
      .get(`/api/v1/audit?entity=equipment&entity_id=${hnEqId}&${dec10Range}&page=2&page_size=2`)
      .set('Cookie', coordUser.cookie);
    expect(coordEqPage2.status).toBe(200);
    const page2Body = coordEqPage2.body as Page<AuditLogDto>;
    expect(page2Body.total).toBe(3);
    expect(page2Body.items.length).toBe(1);
    const page2Row = page2Body.items[0];
    expect(
      page2Row?.field === 'sales_price' &&
        page2Row.old_value === '***' &&
        page2Row.new_value === '***',
    ).toBe(true);

    // 2. customer_config audit: ADMIN sees real JSON, COORD sees '***' (null stays null)
    const adminCfg = await request(server)
      .get(`/api/v1/audit?entity=customer_config&entity_id=9&${dec10Range}`)
      .set('Cookie', adminUser.cookie);
    expect(adminCfg.status).toBe(200);
    const adminCfgRow = (adminCfg.body as Page<AuditLogDto>).items[0];
    expectSafe(
      adminCfgRow?.old_value === null && adminCfgRow.new_value === CUSTOMER_NOTIFY_CONFIG,
      'ADMIN must see real customer_config',
    );

    const coordCfg = await request(server)
      .get(`/api/v1/audit?entity=customer_config&entity_id=9&${dec10Range}`)
      .set('Cookie', coordUser.cookie);
    expect(coordCfg.status).toBe(200);
    const coordCfgRow = (coordCfg.body as Page<AuditLogDto>).items[0];
    expect(coordCfgRow?.old_value === null && coordCfgRow.new_value === '***').toBe(true);

    // 3. user email/phone audit: ADMIN sees real values, COORD sees '***' with null preserved, full_name unmasked
    const adminUserAudit = await request(server)
      .get(`/api/v1/audit?entity=user&entity_id=${targetId}`)
      .set('Cookie', adminUser.cookie);
    expect(adminUserAudit.status).toBe(200);
    const adminUserItems = (adminUserAudit.body as Page<AuditLogDto>).items;
    const adminEmailRow = adminUserItems.find((r) => r.field === 'email');
    expectSafe(
      adminEmailRow?.old_value === null && adminEmailRow.new_value === TARGET_USER_EMAIL,
      'ADMIN must see real user email',
    );
    const adminPhoneRow = adminUserItems.find((r) => r.field === 'phone' && r.new_value === null);
    expectSafe(
      adminPhoneRow?.old_value === TARGET_USER_PHONE && adminPhoneRow.new_value === null,
      'ADMIN must see real user phone',
    );

    const coordUserAudit = await request(server)
      .get(`/api/v1/audit?entity=user&entity_id=${targetId}`)
      .set('Cookie', coordUser.cookie);
    expect(coordUserAudit.status).toBe(200);
    const coordUserItems = (coordUserAudit.body as Page<AuditLogDto>).items;
    const coordEmailRow = coordUserItems.find((r) => r.field === 'email');
    expect(coordEmailRow?.old_value === null && coordEmailRow.new_value === '***').toBe(true);
    const coordPhoneRow = coordUserItems.find((r) => r.field === 'phone' && r.new_value === null);
    expect(coordPhoneRow?.old_value === '***' && coordPhoneRow.new_value === null).toBe(true);
    const coordFullNameRow = coordUserItems.find(
      (r) => r.field === 'full_name' && r.old_value === 'Target Before',
    );
    expect(
      coordFullNameRow?.old_value === 'Target Before' &&
        coordFullNameRow.new_value === 'Target After',
    ).toBe(true);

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
      .get(`/api/v1/audit?entity=equipment&entity_id=${hnEqId}&${dec10Range}`)
      .set('Cookie', priceAuditor.cookie);
    expect(paEq.status).toBe(200);
    const paSalesRow = (paEq.body as Page<AuditLogDto>).items.find(
      (r) => r.field === 'sales_price',
    );
    expectSafe(
      paSalesRow?.old_value === SALES_PRICE_OLD && paSalesRow.new_value === SALES_PRICE_NEW,
      'PRICE_AUDITOR must see real sales_price',
    );

    const paCfg = await request(server)
      .get(`/api/v1/audit?entity=customer_config&entity_id=9&${dec10Range}`)
      .set('Cookie', priceAuditor.cookie);
    expect(paCfg.status).toBe(200);
    const paCfgRow = (paCfg.body as Page<AuditLogDto>).items[0];
    expect(paCfgRow?.old_value === null && paCfgRow.new_value === '***').toBe(true);

    const paUser = await request(server)
      .get(`/api/v1/audit?entity=user&entity_id=${targetId}`)
      .set('Cookie', priceAuditor.cookie);
    expect(paUser.status).toBe(200);
    const paEmailRow = (paUser.body as Page<AuditLogDto>).items.find((r) => r.field === 'email');
    expect(paEmailRow?.old_value === null && paEmailRow.new_value === '***').toBe(true);

    // 5. Date range filter (from/to) isolates the synthetic rows
    const rangeRes = await request(server)
      .get('/api/v1/audit?from=2026-12-10T01:30:00Z&to=2026-12-10T03:30:00Z')
      .set('Cookie', adminUser.cookie);
    expect(rangeRes.status).toBe(200);
    const rangeBody = rangeRes.body as Page<AuditLogDto>;
    expect(rangeBody.total).toBe(2);
    expectSafeEqual(
      rangeBody.items.map((r) => r.field),
      ['model', 'cost_price'],
      'rangeBody.items.map r must match the expected value (value withheld)',
    );
  });

  it('T01-12: masks email_template values for callers without email_template.manage, keeping null', async () => {
    const server = testApp.app.getHttpServer();
    const oldValue = JSON.stringify({ sender: [testSender('old')] });
    const newValue = JSON.stringify({ sender: [testSender('new')] });
    const base = {
      entity: 'email_template',
      entity_id: '12',
      user_id: null,
      source: 'SYSTEM',
    };
    await awaitSensitiveDb(
      'insert email_template audit rows',
      testApp.db.insert(auditLog).values([
        {
          ...base,
          field: 'condition',
          old_value: null,
          new_value: oldValue,
          at: new Date('2026-12-11T01:00:00Z'),
        },
        {
          ...base,
          field: 'condition',
          old_value: oldValue,
          new_value: newValue,
          at: new Date('2026-12-11T02:00:00Z'),
        },
      ]),
    );

    const valuesSeenBy = async (user: LoggedInTestUser) => {
      const res = await awaitSensitiveRequest(
        'GET /audit for email_template',
        request(server)
          .get('/api/v1/audit?entity=email_template&from=2026-12-11&to=2026-12-11')
          .set('Cookie', user.cookie),
      );
      expect(res.status).toBe(200);
      return (res.body as Page<AuditLogDto>).items.map((r) => [r.old_value, r.new_value]);
    };
    const sameValues = (seen: (string | null)[][], wanted: (string | null)[][]) =>
      JSON.stringify(seen) === JSON.stringify(wanted);

    // Newest first.
    expectSafe(
      sameValues(await valuesSeenBy(adminUser), [
        [oldValue, newValue],
        [null, oldValue],
      ]),
      'ADMIN must see the real email_template values',
    );
    expectSafe(
      sameValues(await valuesSeenBy(coordUser), [
        ['***', '***'],
        [null, '***'],
      ]),
      'COORD must see masked email_template values',
    );

    // #228 T01-09: only `email_template.manage` decides, not `customer.manage`.
    const viewerWith = async (code: string, permission: Permission) => {
      await createCustomRole(testApp.db, { code, permissions: ['audit.view', permission] });
      return createAndLoginUser(testApp.db, server, {
        username: `audit.${code.toLowerCase()}`,
        roleCodes: [code],
        stationIds: [hnStationId],
      });
    };
    const templateAuditor = await viewerWith('EMAIL_TEMPLATE_AUDITOR', 'email_template.manage');
    expectSafe(
      sameValues(await valuesSeenBy(templateAuditor), [
        [oldValue, newValue],
        [null, oldValue],
      ]),
      'T01-09: email_template.manage alone must show email_template values',
    );
    const customerAuditor = await viewerWith('CUSTOMER_AUDITOR', 'customer.manage');
    expectSafe(
      sameValues(await valuesSeenBy(customerAuditor), [
        ['***', '***'],
        [null, '***'],
      ]),
      'T01-09: customer.manage alone must not show email_template values',
    );
  });

  it('enforces default 30-day window, single bounds, +07:00 midnight microsecond inclusivity, 366-day max, and 422 AUDIT_RANGE_INVALID without affecting /equipment/:id/log', async () => {
    const server = testApp.app.getHttpServer();

    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const fixedNow = new Date('2026-08-15T23:59:59.900+07:00');
    vi.setSystemTime(fixedNow);
    try {
      // Fresh session created under fixedNow so idle/absolute expiry never depends on real wall clock
      const clockAdmin = await createAndLoginUser(testApp.db, server, {
        username: 'audit.admin.fixedclock',
        all_stations: true,
        roleCodes: ['ADMIN'],
      });

      // 1. Default 30-day window pinned just before +07:00 midnight (2026-08-15 23:59:59.900+07:00)
      const todayVnDay = Math.floor((fixedNow.getTime() + VN_OFFSET_MS) / DAY_MS);
      const defaultStart = startOfVnDay(todayVnDay - 29);
      const beforeDefaultStart = new Date(defaultStart.getTime() - 1000);
      const todayYmd = formatVnYmd(todayVnDay);
      const nextDayStart = startOfVnDay(todayVnDay + 1);

      const defaultEntity = 'audit_range_default_test';
      await testApp.db.insert(auditLog).values([
        {
          entity: defaultEntity,
          entity_id: '1',
          field: 'before_window',
          old_value: null,
          new_value: 'excluded_old',
          user_id: clockAdmin.id,
          at: beforeDefaultStart,
          source: 'WEB',
        },
        {
          entity: defaultEntity,
          entity_id: '1',
          field: 'at_start',
          old_value: null,
          new_value: 'included_start',
          user_id: clockAdmin.id,
          at: defaultStart,
          source: 'WEB',
        },
        {
          entity: defaultEntity,
          entity_id: '1',
          field: 'after_window',
          old_value: null,
          new_value: 'excluded_future',
          user_id: clockAdmin.id,
          at: nextDayStart,
          source: 'WEB',
        },
      ]);
      // Insert microsecond row at today 23:59:59.999500+07:00
      await testApp.db.execute(sql`
        INSERT INTO "audit_log" ("entity", "entity_id", "field", "old_value", "new_value", "user_id", "at", "source")
        VALUES (
          ${defaultEntity},
          '1',
          'today_end_micro',
          NULL,
          'included_micro',
          ${clockAdmin.id},
          (${`${todayYmd}T23:59:59.999500+07:00`})::timestamptz,
          'WEB'
        )
      `);

      const defaultRes = await request(server)
        .get(`/api/v1/audit?entity=${defaultEntity}`)
        .set('Cookie', clockAdmin.cookie);
      expect(defaultRes.status).toBe(200);
      const defaultBody = defaultRes.body as Page<AuditLogDto>;
      expect(defaultBody.total).toBe(2);
      expectSafeEqual(
        defaultBody.items.map((r) => r.field),
        ['today_end_micro', 'at_start'],
        'defaultBody.items.map r must match the expected value (value withheld)',
      );

      // Crossing +07:00 midnight (+100ms -> 2026-08-16 00:00:00.000+07:00) shifts the 30-day window by 1 day
      vi.setSystemTime(new Date('2026-08-16T00:00:00.000+07:00'));
      const afterMidnightRes = await request(server)
        .get(`/api/v1/audit?entity=${defaultEntity}`)
        .set('Cookie', clockAdmin.cookie);
      expect(afterMidnightRes.status).toBe(200);
      const afterMidnightBody = afterMidnightRes.body as Page<AuditLogDto>;
      expect(afterMidnightBody.total).toBe(2);
      expectSafeEqual(
        afterMidnightBody.items.map((r) => r.field),
        ['after_window', 'today_end_micro'],
        'afterMidnightBody.items.map r must match the expected value (value withheld)',
      );

      // Restore fixedNow for remaining assertions in this test
      vi.setSystemTime(fixedNow);

      // 2. Date-only upper bound uses `< nextDay 00:00:00+07:00` (includes 23:59:59.999500+07:00, excludes next midnight)
      const boundaryEntity = 'audit_range_boundary_test';
      await testApp.db.execute(sql`
        INSERT INTO "audit_log" ("entity", "entity_id", "field", "old_value", "new_value", "user_id", "at", "source")
        VALUES
          (${boundaryEntity}, '1', 'prev_day_end', NULL, 'a', ${clockAdmin.id}, '2026-03-01T23:59:59.999500+07:00'::timestamptz, 'WEB'),
          (${boundaryEntity}, '1', 'day1_start', NULL, 'b', ${clockAdmin.id}, '2026-03-02T00:00:00.000000+07:00'::timestamptz, 'WEB'),
          (${boundaryEntity}, '1', 'day30_end_micro', NULL, 'c', ${clockAdmin.id}, '2026-03-31T23:59:59.999500+07:00'::timestamptz, 'WEB'),
          (${boundaryEntity}, '1', 'day31_start', NULL, 'd', ${clockAdmin.id}, '2026-04-01T00:00:00.000000+07:00'::timestamptz, 'WEB')
      `);

      // Only `from=2026-03-02` -> day 30 is 2026-03-31 (inclusive of .999500 microseconds, excludes 2026-04-01 00:00)
      const fromOnlyRes = await request(server)
        .get(`/api/v1/audit?entity=${boundaryEntity}&from=2026-03-02`)
        .set('Cookie', clockAdmin.cookie);
      expect(fromOnlyRes.status).toBe(200);
      expectSafeEqual(
        (fromOnlyRes.body as Page<AuditLogDto>).items.map((r) => r.field),
        ['day30_end_micro', 'day1_start'],
        'fromOnlyRes.body.items.map r must match the expected value (value withheld)',
      );

      // Only `to=2026-03-31` -> from is 2026-03-02 00:00+07:00 (excludes 2026-03-01 23:59:59.999500, includes 2026-03-31 23:59:59.999500)
      const toOnlyRes = await request(server)
        .get(`/api/v1/audit?entity=${boundaryEntity}&to=2026-03-31`)
        .set('Cookie', clockAdmin.cookie);
      expect(toOnlyRes.status).toBe(200);
      expectSafeEqual(
        (toOnlyRes.body as Page<AuditLogDto>).items.map((r) => r.field),
        ['day30_end_micro', 'day1_start'],
        'toOnlyRes.body.items.map r must match the expected value (value withheld)',
      );

      // 3. Exactly 366 calendar days -> 200; 367 calendar days -> 422 AUDIT_RANGE_INVALID (details.field = 'to')
      const ok366 = await awaitSensitiveRequest(
        'read the 366-day audit window',
        request(server)
          .get('/api/v1/audit?from=2026-01-01&to=2027-01-01')
          .set('Cookie', clockAdmin.cookie),
      );
      expect(ok366.status).toBe(200);

      const err367 = await request(server)
        .get('/api/v1/audit?from=2026-01-01&to=2027-01-02')
        .set('Cookie', clockAdmin.cookie);
      expect(err367.status).toBe(422);
      expectSafeMatch(
        err367.body,
        {
          code: 'AUDIT_RANGE_INVALID',
          details: { field: 'to' },
        },
        'err367 body must match the expected value (body withheld)',
      );

      // +07:00 midnight crossover: 366 UTC days but 367 VN calendar days -> 422
      const errVn367 = await request(server)
        .get('/api/v1/audit?from=2026-01-01T16:59:59Z&to=2027-01-01T17:00:00Z')
        .set('Cookie', clockAdmin.cookie);
      expect(errVn367.status).toBe(422);
      expectSafeMatch(
        errVn367.body,
        {
          code: 'AUDIT_RANGE_INVALID',
          details: { field: 'to' },
        },
        'errVn367 body must match the expected value (body withheld)',
      );

      // 4. Inverted bounds -> 422 AUDIT_RANGE_INVALID (details.field = 'to')
      for (const qs of [
        'from=2026-12-13&to=2026-12-12',
        'from=2026-12-12T10:00:00%2B07:00&to=2026-12-12T09:59:59%2B07:00',
        'from=2026-12-13T00:00:00%2B07:00&to=2026-12-12',
      ]) {
        const res = await request(server)
          .get(`/api/v1/audit?${qs}`)
          .set('Cookie', clockAdmin.cookie);
        expect(res.status, `expected 422 for ${qs}`).toBe(422);
        expectSafeMatch(
          res.body,
          {
            code: 'AUDIT_RANGE_INVALID',
            details: { field: 'to' },
          },
          'res body must match the expected value (body withheld)',
        );
      }

      // 5. Invalid syntax / calendar date / pagination remain 400 VALIDATION_FAILED
      for (const qs of ['from=2026-02-30', 'to=not-a-date', 'page=0', 'page_size=201']) {
        const res = await request(server)
          .get(`/api/v1/audit?${qs}`)
          .set('Cookie', clockAdmin.cookie);
        expect(res.status, `expected 400 for ${qs}`).toBe(400);
        expectSafeMatch(
          res.body,
          { code: 'VALIDATION_FAILED' },
          'res body must match the expected value (body withheld)',
        );
      }

      // 6. GET /equipment/:id/log is NOT restricted by the 30-day default window
      const [oldLogEq] = await testApp.db
        .insert(equipment)
        .values({
          serial_no: 'SN-AUDIT-OLD-LOG',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: hnStationId,
        })
        .returning({ id: equipment.id });
      const oldLogDate = startOfVnDay(todayVnDay - 90);
      await testApp.db.insert(auditLog).values({
        entity: 'equipment',
        entity_id: String(oldLogEq!.id),
        field: 'note',
        old_value: null,
        new_value: 'old-history-90d',
        user_id: clockAdmin.id,
        at: oldLogDate,
        source: 'WEB',
      });

      const auditDefaultOld = await request(server)
        .get(`/api/v1/audit?entity=equipment&entity_id=${oldLogEq!.id}`)
        .set('Cookie', clockAdmin.cookie);
      expect(auditDefaultOld.status).toBe(200);
      expect((auditDefaultOld.body as Page<AuditLogDto>).total).toBe(0);

      const eqLogOld = await request(server)
        .get(`/api/v1/equipment/${oldLogEq!.id}/log`)
        .set('Cookie', clockAdmin.cookie);
      expect(eqLogOld.status).toBe(200);
      const oldLogItems = (eqLogOld.body as Page<AuditLogDto>).items;
      expect(
        Array.isArray(oldLogItems) &&
          oldLogItems.some(
            (r) =>
              r?.entity === 'equipment' &&
              r?.entity_id === String(oldLogEq!.id) &&
              r?.field === 'note' &&
              r?.new_value === 'old-history-90d',
          ),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('filters equipment, equipment_module, and equipment_contact audit rows by current station scope in SQL before pagination (Part E)', async () => {
    const server = testApp.app.getHttpServer();

    const hnChild = await insertTestStation(testApp.db, {
      name: 'HN-Child Audit',
      type: 'BRANCH',
      parent_id: hnStationId,
    });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM Audit', type: 'OPT' });

    const allStationsCoord = await createAndLoginUser(testApp.db, server, {
      username: 'audit.coord.allstations',
      roleCodes: ['COORD'],
      all_stations: true,
    });
    const hcmCoord = await createAndLoginUser(testApp.db, server, {
      username: 'audit.coord.hcm',
      roleCodes: ['COORD'],
      stationIds: [hcm.id],
    });

    const basicAuditorRole = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'BASIC_AUDITOR',
        name_vi: 'Xem nhật ký cơ bản',
        name_en: 'Basic Auditor',
        permissions: ['audit.view'],
      });
    expect(basicAuditorRole.status).toBe(201);

    const noStationAuditor = await createAndLoginUser(testApp.db, server, {
      username: 'audit.nostation',
      roleCodes: ['BASIC_AUDITOR'],
      all_stations: false,
      stationIds: [],
    });
    const hnBasicAuditor = await createAndLoginUser(testApp.db, server, {
      username: 'audit.hn.basic',
      roleCodes: ['BASIC_AUDITOR'],
      all_stations: false,
      stationIds: [hnStationId],
    });

    const [eqHnChild] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'SN-SCOPE-AUDIT-HN-CHILD',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hnChild.id,
      })
      .returning({ id: equipment.id });

    const [eqHcm] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'SN-SCOPE-AUDIT-HCM',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hcm.id,
      })
      .returning({ id: equipment.id });

    const hnChildEqId = String(eqHnChild!.id);
    const hcmEqId = String(eqHcm!.id);
    const missingEqId = '999999';
    const nonNumericEqId = 'not-a-number';

    // Fixed isolated date: 2026-06-15.
    // Out-of-scope (HCM / missing / non-numeric) rows are placed at NEWER timestamps than in-scope rows,
    // so filtering AFTER LIMIT/OFFSET would return an empty page 1 and fail immediately.
    await awaitSensitiveDb(
      'insert station-scope equipment audit rows',
      testApp.db.insert(auditLog).values([
        // In-scope (HN child) — older timestamps (01:00..04:00Z)
        {
          entity: 'equipment',
          entity_id: hnChildEqId,
          field: 'sales_price',
          old_value: null,
          new_value: SCOPE_SALES_PRICE,
          user_id: adminUser.id,
          at: new Date('2026-06-15T01:00:00Z'),
          source: 'WEB',
        },
        {
          entity: 'equipment_module',
          entity_id: hnChildEqId,
          field: 'sparepart_code',
          old_value: null,
          new_value: 'SP-HN-01',
          user_id: adminUser.id,
          at: new Date('2026-06-15T02:00:00Z'),
          source: 'WEB',
        },
        {
          entity: 'equipment_contact',
          entity_id: hnChildEqId,
          field: 'contact_id',
          old_value: null,
          new_value: '11',
          user_id: adminUser.id,
          at: new Date('2026-06-15T03:00:00Z'),
          source: 'WEB',
        },
        // Non-equipment entity with the EXACT SAME entity_id as eqHcm (collision test!)
        {
          entity: 'station',
          entity_id: hcmEqId,
          field: 'name',
          old_value: 'Old Station',
          new_value: 'New Station',
          user_id: adminUser.id,
          at: new Date('2026-06-15T04:00:00Z'),
          source: 'WEB',
        },
        // Out-of-scope (HCM, missing, non-numeric) — NEWER timestamps (05:00..09:00Z)
        {
          entity: 'equipment',
          entity_id: hcmEqId,
          field: 'model',
          old_value: 'M1',
          new_value: 'M2',
          user_id: adminUser.id,
          at: new Date('2026-06-15T05:00:00Z'),
          source: 'WEB',
        },
        {
          entity: 'equipment_module',
          entity_id: hcmEqId,
          field: 'sparepart_code',
          old_value: null,
          new_value: 'SP-HCM-01',
          user_id: adminUser.id,
          at: new Date('2026-06-15T06:00:00Z'),
          source: 'WEB',
        },
        {
          entity: 'equipment_contact',
          entity_id: hcmEqId,
          field: 'contact_id',
          old_value: null,
          new_value: '22',
          user_id: adminUser.id,
          at: new Date('2026-06-15T07:00:00Z'),
          source: 'WEB',
        },
        {
          entity: 'equipment',
          entity_id: missingEqId,
          field: 'model',
          old_value: null,
          new_value: 'DELETED_EQ',
          user_id: adminUser.id,
          at: new Date('2026-06-15T08:00:00Z'),
          source: 'WEB',
        },
        {
          entity: 'equipment_module',
          entity_id: nonNumericEqId,
          field: 'sparepart_code',
          old_value: null,
          new_value: 'SP-NON-NUMERIC',
          user_id: adminUser.id,
          at: new Date('2026-06-15T09:00:00Z'),
          source: 'WEB',
        },
      ]),
    );

    const scopeRange = 'from=2026-06-15&to=2026-06-15';

    // 1. HN COORD without `entity` filter: sees 4 rows (3 HN-child + 1 station), exact COUNT, full page 1 & page 2
    const hnPage1 = await request(server)
      .get(`/api/v1/audit?${scopeRange}&page=1&page_size=2`)
      .set('Cookie', coordUser.cookie);
    expect(hnPage1.status).toBe(200);
    const hnPage1Body = hnPage1.body as Page<AuditLogDto>;
    expect(hnPage1Body.total).toBe(4);
    expect(hnPage1Body.items.length).toBe(2);
    expectSafeEqual(
      hnPage1Body.items.map((r) => `${r.entity}:${r.entity_id}`),
      [`station:${hcmEqId}`, `equipment_contact:${hnChildEqId}`],
      'hnPage1Body.items.map r must match the expected value (value withheld)',
    );

    const hnPage2 = await request(server)
      .get(`/api/v1/audit?${scopeRange}&page=2&page_size=2`)
      .set('Cookie', coordUser.cookie);
    expect(hnPage2.status).toBe(200);
    const hnPage2Body = hnPage2.body as Page<AuditLogDto>;
    expect(hnPage2Body.total).toBe(4);
    expect(hnPage2Body.items.length).toBe(2);
    expectSafeEqual(
      hnPage2Body.items.map((r) => `${r.entity}:${r.entity_id}`),
      [`equipment_module:${hnChildEqId}`, `equipment:${hnChildEqId}`],
      'hnPage2Body.items.map r must match the expected value (value withheld)',
    );
    // Price masking still enforced on page 2 with null preserved
    const hnPage2Sales = hnPage2Body.items[1];
    expect(
      hnPage2Sales?.entity === 'equipment' &&
        hnPage2Sales.field === 'sales_price' &&
        hnPage2Sales.old_value === null &&
        hnPage2Sales.new_value === '***',
    ).toBe(true);

    // 2. Custom role (audit.view only, no equipment.view_sensitive) scoped to HN: same scope + price masked
    const basicHnRes = await request(server)
      .get(`/api/v1/audit?${scopeRange}&page_size=50`)
      .set('Cookie', hnBasicAuditor.cookie);
    expect(basicHnRes.status).toBe(200);
    const basicHnBody = basicHnRes.body as Page<AuditLogDto>;
    expect(basicHnBody.total).toBe(4);
    const basicHnSalesRow = basicHnBody.items.find((r) => r.field === 'sales_price');
    expect(basicHnSalesRow?.old_value === null && basicHnSalesRow.new_value === '***').toBe(true);

    // 3. Direct entity_id filter WITHOUT entity when station & HCM equipment share the same id:
    //    HN COORD sees ONLY the non-equipment station row, never the HCM equipment rows
    const collisionRes = await request(server)
      .get(`/api/v1/audit?entity_id=${hcmEqId}&${scopeRange}`)
      .set('Cookie', coordUser.cookie);
    expect(collisionRes.status).toBe(200);
    const collisionBody = collisionRes.body as Page<AuditLogDto>;
    expect(collisionBody.total).toBe(1);
    expect(collisionBody.items.length).toBe(1);
    const collisionRow = collisionBody.items[0];
    expect(
      collisionRow?.entity === 'station' &&
        collisionRow.entity_id === hcmEqId &&
        collisionRow.new_value === 'New Station',
    ).toBe(true);

    // 4. Direct filter on out-of-scope, deleted, and non-numeric equipment entity_id -> 200 empty (no 500 cast error)
    for (const qs of [
      `entity=equipment&entity_id=${hcmEqId}`,
      `entity=equipment_module&entity_id=${hcmEqId}`,
      `entity=equipment_contact&entity_id=${hcmEqId}`,
      `entity=equipment&entity_id=${missingEqId}`,
      `entity=equipment_module&entity_id=${nonNumericEqId}`,
    ]) {
      const res = await request(server)
        .get(`/api/v1/audit?${qs}&${scopeRange}`)
        .set('Cookie', coordUser.cookie);
      expect(res.status, `expected 200 empty for ${qs}`).toBe(200);
      const emptyBody = res.body as Page<AuditLogDto>;
      expect(
        emptyBody.total === 0 &&
          Array.isArray(emptyBody.items) &&
          emptyBody.items.length === 0 &&
          Object.keys(emptyBody).length === 2,
      ).toBe(true);
    }

    // 5. User with NO stations sees ONLY non-equipment entities (station row), zero equipment* rows
    const noStationRes = await request(server)
      .get(`/api/v1/audit?${scopeRange}&page_size=50`)
      .set('Cookie', noStationAuditor.cookie);
    expect(noStationRes.status).toBe(200);
    const noStationBody = noStationRes.body as Page<AuditLogDto>;
    expect(noStationBody.total).toBe(1);
    expectSafeEqual(
      noStationBody.items.map((r) => `${r.entity}:${r.entity_id}`),
      [`station:${hcmEqId}`],
      'noStationBody.items.map r must match the expected value (value withheld)',
    );

    // 6. all_stations=true (non-ADMIN COORD) and ADMIN see all 9 rows including HCM, missing, and non-numeric
    for (const fullViewer of [allStationsCoord, adminUser]) {
      const res = await request(server)
        .get(`/api/v1/audit?${scopeRange}&page_size=50`)
        .set('Cookie', fullViewer.cookie);
      expect(res.status).toBe(200);
      const body = res.body as Page<AuditLogDto>;
      expect(body.total).toBe(9);
      expect(body.items.some((r) => r.entity_id === missingEqId)).toBe(true);
      expect(body.items.some((r) => r.entity_id === nonNumericEqId)).toBe(true);
      expect(body.items.some((r) => r.entity === 'equipment' && r.entity_id === hcmEqId)).toBe(
        true,
      );
      const priceRow = body.items.find((r) => r.field === 'sales_price');
      const expectedPriceVal = fullViewer === adminUser ? SCOPE_SALES_PRICE : '***';
      expectSafe(
        priceRow?.old_value === null && priceRow.new_value === expectedPriceVal,
        'sales_price visibility mismatch',
      );
    }

    // 7. Equipment transferred from HN to HCM: ALL historical audit rows move to HCM scope
    const [eqMoved] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'SN-SCOPE-AUDIT-MOVED',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hnStationId,
      })
      .returning({ id: equipment.id });
    const movedId = String(eqMoved!.id);
    const moveRange = 'from=2026-06-16&to=2026-06-16';
    await testApp.db.insert(auditLog).values([
      {
        entity: 'equipment',
        entity_id: movedId,
        field: 'model',
        old_value: 'OLD',
        new_value: 'BEFORE_MOVE',
        user_id: adminUser.id,
        at: new Date('2026-06-16T01:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'equipment_module',
        entity_id: movedId,
        field: 'sparepart_code',
        old_value: null,
        new_value: 'SP-MOVED',
        user_id: adminUser.id,
        at: new Date('2026-06-16T02:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'equipment_contact',
        entity_id: movedId,
        field: 'contact_id',
        old_value: null,
        new_value: '33',
        user_id: adminUser.id,
        at: new Date('2026-06-16T03:00:00Z'),
        source: 'WEB',
      },
    ]);

    // Before transfer: HN sees 3, HCM sees 0
    const hnBeforeMove = await request(server)
      .get(`/api/v1/audit?entity_id=${movedId}&${moveRange}`)
      .set('Cookie', coordUser.cookie);
    expect(hnBeforeMove.status).toBe(200);
    expect((hnBeforeMove.body as Page<AuditLogDto>).total).toBe(3);

    const hcmBeforeMove = await request(server)
      .get(`/api/v1/audit?entity_id=${movedId}&${moveRange}`)
      .set('Cookie', hcmCoord.cookie);
    expect(hcmBeforeMove.status).toBe(200);
    expect((hcmBeforeMove.body as Page<AuditLogDto>).total).toBe(0);

    // Transfer machine from HN to HCM via PUT /api/v1/equipment/:id
    const transferRes = await request(server)
      .put(`/api/v1/equipment/${eqMoved!.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-SCOPE-AUDIT-MOVED',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hcm.id,
        base_version: await versionOf(testApp.db, 'equipment', eqMoved!.id),
      });
    expect(transferRes.status).toBe(200);

    // After transfer: HN sees 0 of the historical rows, HCM sees all 3 historical rows (and the transfer row today)
    const hnAfterMove = await request(server)
      .get(`/api/v1/audit?entity_id=${movedId}&${moveRange}`)
      .set('Cookie', coordUser.cookie);
    expect(hnAfterMove.status).toBe(200);
    expect((hnAfterMove.body as Page<AuditLogDto>).total).toBe(0);

    const hcmAfterMove = await request(server)
      .get(`/api/v1/audit?entity_id=${movedId}&${moveRange}`)
      .set('Cookie', hcmCoord.cookie);
    expect(hcmAfterMove.status).toBe(200);
    expect((hcmAfterMove.body as Page<AuditLogDto>).total).toBe(3);
  });

  it('rejects AuditController.list with 401 UNAUTHENTICATED when req.user or req.authSession is missing', async () => {
    const controller = testApp.app.get(AuditController);
    const validQuery = { page: 1, page_size: 50 };

    await expectSafeRejects(
      controller.list(validQuery, {
        headers: {},
        user: { id: adminUser.id, sessionId: 'sess-missing-ctx' },
      } as AuthenticatedRequest),
      { status: 401, code: 'UNAUTHENTICATED' },
      'AuditController.list must reject missing req.authSession with 401 UNAUTHENTICATED',
    );

    await expectSafeRejects(
      controller.list(validQuery, {
        headers: {},
        authSession: {
          sessionId: 'sess-missing-user',
          userId: adminUser.id,
          csrfToken: 'csrf',
          mustChangePassword: false,
          clientType: 'WEB',
        },
      } as AuthenticatedRequest),
      { status: 401, code: 'UNAUTHENTICATED' },
      'AuditController.list must reject missing req.user with 401 UNAUTHENTICATED',
    );
  });

  it('masks email-shaped username per side when lacking user.manage (#53 item 6) across pages and filters without altering DTO or raw DB', async () => {
    const server = testApp.app.getHttpServer();

    // Custom roles: AUDIT_ONLY (audit.view only) and USER_AUDITOR (audit.view + user.manage)
    const auditOnlyRoleRes = await awaitSensitiveRequest(
      'Create AUDIT_ONLY role',
      request(server)
        .post('/api/v1/roles')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          code: 'USERNAME_AUDIT_ONLY',
          name_vi: 'Chỉ xem nhật ký',
          name_en: 'Audit Only',
          permissions: ['audit.view'],
        }),
    );
    expect(auditOnlyRoleRes.status).toBe(201);

    const userAuditorRoleRes = await awaitSensitiveRequest(
      'Create USER_AUDITOR role',
      request(server)
        .post('/api/v1/roles')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          code: 'USERNAME_USER_AUDITOR',
          name_vi: 'Xem nhật ký quản lý người dùng',
          name_en: 'User Auditor',
          permissions: ['audit.view', 'user.manage'],
        }),
    );
    expect(userAuditorRoleRes.status).toBe(201);

    const auditOnlyUser = await createAndLoginUser(testApp.db, server, {
      username: 'audit.username.only',
      roleCodes: ['USERNAME_AUDIT_ONLY'],
      stationIds: [hnStationId],
    });
    const userAuditor = await createAndLoginUser(testApp.db, server, {
      username: 'audit.username.manager',
      roleCodes: ['USERNAME_USER_AUDITOR'],
      stationIds: [hnStationId],
    });

    // Synthetic test values constructed cleanly so pre-commit real-email checks do not false-positive on test domains.
    const bangSubEmail = ['name!', 'sub.example.com'].join('@');
    const hashVnEmail = ['a#b', 'x.vn'].join('@');
    const spaceNotEmail = ['a b', 'x.vn'].join('@');
    const atPrefixNotEmail = ['', 'x.vn'].join('@');

    // Synthetic rows on an isolated date (2026-07-10) covering email-shaped & non-email username transitions + controls
    const isoDate = '2026-07-10';
    const usernameRange = `from=${isoDate}&to=${isoDate}`;
    const syntheticUserId = '777001';
    await awaitSensitiveDb(
      'insert synthetic user email and phone audit rows',
      testApp.db.insert(auditLog).values([
        // 1. email -> plain (oldest, lands on page 2)
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'username',
          old_value: 'legacy.mail@example.com',
          new_value: 'plain.after',
          user_id: adminUser.id,
          at: new Date('2026-07-10T01:00:00Z'),
          source: 'WEB',
        },
        // 2. plain -> email with '+' and uppercase
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'username',
          old_value: 'plain.before',
          new_value: 'User+Tag@Example.COM',
          user_id: adminUser.id,
          at: new Date('2026-07-10T02:00:00Z'),
          source: 'APP',
        },
        // 3. null -> email
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'username',
          old_value: null,
          new_value: 'created.mail@example.com',
          user_id: adminUser.id,
          at: new Date('2026-07-10T03:00:00Z'),
          source: 'WEB',
        },
        // 4. email -> null
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'username',
          old_value: 'removed.mail@example.com',
          new_value: null,
          user_id: adminUser.id,
          at: new Date('2026-07-10T04:00:00Z'),
          source: 'WEB',
        },
        // 5. plain -> plain
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'username',
          old_value: 'plain.one',
          new_value: 'plain.two',
          user_id: adminUser.id,
          at: new Date('2026-07-10T05:00:00Z'),
          source: 'WEB',
        },
        // 6. Special-char email (local with '!' + subdomain) -> non-email ('abc@')
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'username',
          old_value: bangSubEmail,
          new_value: 'abc@',
          user_id: adminUser.id,
          at: new Date('2026-07-10T05:10:00Z'),
          source: 'WEB',
        },
        // 7. Non-email (missing local part) -> special-char email (local with '#' + short TLD)
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'username',
          old_value: atPrefixNotEmail,
          new_value: hashVnEmail,
          user_id: adminUser.id,
          at: new Date('2026-07-10T05:20:00Z'),
          source: 'WEB',
        },
        // 8. Non-email containing whitespace -> plain
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'username',
          old_value: spaceNotEmail,
          new_value: 'plain.space',
          user_id: adminUser.id,
          at: new Date('2026-07-10T05:30:00Z'),
          source: 'WEB',
        },
        // 9. Control: user.full_name containing an email-like string must NOT be masked by username rule
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'full_name',
          old_value: 'old.name@example.com',
          new_value: 'new.name@example.com',
          user_id: adminUser.id,
          at: new Date('2026-07-10T06:00:00Z'),
          source: 'WEB',
        },
        // 10. Control: similar field name 'user_name' on entity 'user' must NOT be masked
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'user_name',
          old_value: 'sim.old@example.com',
          new_value: 'sim.new@example.com',
          user_id: adminUser.id,
          at: new Date('2026-07-10T07:00:00Z'),
          source: 'WEB',
        },
        // 11. Control: field 'username' on non-user entity must NOT be masked
        {
          entity: 'station',
          entity_id: String(hnStationId),
          field: 'username',
          old_value: 'station.old@example.com',
          new_value: 'station.new@example.com',
          user_id: adminUser.id,
          at: new Date('2026-07-10T08:00:00Z'),
          source: 'WEB',
        },
        // 12. Control: user.email and user.phone still masked as before
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'email',
          old_value: null,
          new_value: 'ctrl.email@example.com',
          user_id: adminUser.id,
          at: new Date('2026-07-10T09:00:00Z'),
          source: 'WEB',
        },
        {
          entity: 'user',
          entity_id: syntheticUserId,
          field: 'phone',
          old_value: '0900000555',
          new_value: null,
          user_id: adminUser.id,
          at: new Date('2026-07-10T10:00:00Z'),
          source: 'WEB',
        },
      ]),
    );

    const expectedMaskedUserRows = [
      { field: 'phone', old_value: '***', new_value: null, source: 'WEB' },
      { field: 'email', old_value: null, new_value: '***', source: 'WEB' },
      {
        field: 'user_name',
        old_value: 'sim.old@example.com',
        new_value: 'sim.new@example.com',
        source: 'WEB',
      },
      {
        field: 'full_name',
        old_value: 'old.name@example.com',
        new_value: 'new.name@example.com',
        source: 'WEB',
      },
      { field: 'username', old_value: spaceNotEmail, new_value: 'plain.space', source: 'WEB' },
      { field: 'username', old_value: atPrefixNotEmail, new_value: '***', source: 'WEB' },
      { field: 'username', old_value: '***', new_value: 'abc@', source: 'WEB' },
      { field: 'username', old_value: 'plain.one', new_value: 'plain.two', source: 'WEB' },
      { field: 'username', old_value: '***', new_value: null, source: 'WEB' },
      { field: 'username', old_value: null, new_value: '***', source: 'WEB' },
      { field: 'username', old_value: 'plain.before', new_value: '***', source: 'APP' },
      { field: 'username', old_value: '***', new_value: 'plain.after', source: 'WEB' },
    ];

    const expectedUnmaskedUserRows = [
      { field: 'phone', old_value: '0900000555', new_value: null, source: 'WEB' },
      { field: 'email', old_value: null, new_value: 'ctrl.email@example.com', source: 'WEB' },
      {
        field: 'user_name',
        old_value: 'sim.old@example.com',
        new_value: 'sim.new@example.com',
        source: 'WEB',
      },
      {
        field: 'full_name',
        old_value: 'old.name@example.com',
        new_value: 'new.name@example.com',
        source: 'WEB',
      },
      { field: 'username', old_value: spaceNotEmail, new_value: 'plain.space', source: 'WEB' },
      { field: 'username', old_value: atPrefixNotEmail, new_value: hashVnEmail, source: 'WEB' },
      { field: 'username', old_value: bangSubEmail, new_value: 'abc@', source: 'WEB' },
      { field: 'username', old_value: 'plain.one', new_value: 'plain.two', source: 'WEB' },
      { field: 'username', old_value: 'removed.mail@example.com', new_value: null, source: 'WEB' },
      { field: 'username', old_value: null, new_value: 'created.mail@example.com', source: 'WEB' },
      {
        field: 'username',
        old_value: 'plain.before',
        new_value: 'User+Tag@Example.COM',
        source: 'APP',
      },
      {
        field: 'username',
        old_value: 'legacy.mail@example.com',
        new_value: 'plain.after',
        source: 'WEB',
      },
    ];

    const expectedMaskedAllRows = [
      { entity: 'user', field: 'phone', old_value: '***', new_value: null, source: 'WEB' },
      { entity: 'user', field: 'email', old_value: null, new_value: '***', source: 'WEB' },
      {
        entity: 'station',
        field: 'username',
        old_value: 'station.old@example.com',
        new_value: 'station.new@example.com',
        source: 'WEB',
      },
      {
        entity: 'user',
        field: 'user_name',
        old_value: 'sim.old@example.com',
        new_value: 'sim.new@example.com',
        source: 'WEB',
      },
      {
        entity: 'user',
        field: 'full_name',
        old_value: 'old.name@example.com',
        new_value: 'new.name@example.com',
        source: 'WEB',
      },
      {
        entity: 'user',
        field: 'username',
        old_value: spaceNotEmail,
        new_value: 'plain.space',
        source: 'WEB',
      },
      {
        entity: 'user',
        field: 'username',
        old_value: atPrefixNotEmail,
        new_value: '***',
        source: 'WEB',
      },
      { entity: 'user', field: 'username', old_value: '***', new_value: 'abc@', source: 'WEB' },
      {
        entity: 'user',
        field: 'username',
        old_value: 'plain.one',
        new_value: 'plain.two',
        source: 'WEB',
      },
      { entity: 'user', field: 'username', old_value: '***', new_value: null, source: 'WEB' },
      { entity: 'user', field: 'username', old_value: null, new_value: '***', source: 'WEB' },
      {
        entity: 'user',
        field: 'username',
        old_value: 'plain.before',
        new_value: '***',
        source: 'APP',
      },
      {
        entity: 'user',
        field: 'username',
        old_value: '***',
        new_value: 'plain.after',
        source: 'WEB',
      },
    ];

    const matchesAuditRows = (
      actual: readonly AuditLogDto[],
      expected: ReadonlyArray<{
        entity?: string;
        field: string;
        old_value: string | null;
        new_value: string | null;
        source: string;
      }>,
    ): boolean =>
      actual.length === expected.length &&
      actual.every((row, idx) => {
        const exp = expected[idx]!;
        return (
          (exp.entity === undefined || row.entity === exp.entity) &&
          row.field === exp.field &&
          row.old_value === exp.old_value &&
          row.new_value === exp.new_value &&
          row.source === exp.source
        );
      });

    const hasAuditRow = (
      items: readonly AuditLogDto[],
      userId: number,
      field: string,
      oldValue: string | null,
      newValue: string | null,
    ): boolean => {
      const matching = items.filter(
        (r) => r.entity === 'user' && r.entity_id === String(userId) && r.field === field,
      );
      return (
        matching.length > 0 &&
        matching.every((r) => r.old_value === oldValue && r.new_value === newValue)
      );
    };

    // Check COORD & AUDIT_ONLY: masked per side, with entity=user filter, without entity filter, and across pages
    for (const viewer of [coordUser, auditOnlyUser]) {
      // With entity=user filter
      const filteredRes = await awaitSensitiveRequest(
        'GET /audit filtered user',
        request(server)
          .get(
            `/api/v1/audit?entity=user&entity_id=${syntheticUserId}&${usernameRange}&page_size=50`,
          )
          .set('Cookie', viewer.cookie),
      );
      expect(filteredRes.status).toBe(200);
      const filteredBody = filteredRes.body as Page<AuditLogDto>;
      expect(filteredBody.total).toBe(12);
      expect(matchesAuditRows(filteredBody.items, expectedMaskedUserRows)).toBe(true);

      // Page 2 with entity=user (page_size=7 -> page 2 has the 5 oldest username rows)
      const page2Filtered = await awaitSensitiveRequest(
        'GET /audit filtered user page 2',
        request(server)
          .get(
            `/api/v1/audit?entity=user&entity_id=${syntheticUserId}&${usernameRange}&page=2&page_size=7`,
          )
          .set('Cookie', viewer.cookie),
      );
      expect(page2Filtered.status).toBe(200);
      const page2Body = page2Filtered.body as Page<AuditLogDto>;
      expect(page2Body.total).toBe(12);
      expect(matchesAuditRows(page2Body.items, expectedMaskedUserRows.slice(7))).toBe(true);

      // Without entity filter (13 rows total including station.username): same page_size=7 across page 1 (0..6) & page 2 (7..12)
      const unfilteredP1 = await awaitSensitiveRequest(
        'GET /audit unfiltered page 1',
        request(server)
          .get(`/api/v1/audit?${usernameRange}&page=1&page_size=7`)
          .set('Cookie', viewer.cookie),
      );
      expect(unfilteredP1.status).toBe(200);
      const p1Body = unfilteredP1.body as Page<AuditLogDto>;
      expect(p1Body.total).toBe(13);
      expect(matchesAuditRows(p1Body.items, expectedMaskedAllRows.slice(0, 7))).toBe(true);

      const unfilteredP2 = await awaitSensitiveRequest(
        'GET /audit unfiltered page 2',
        request(server)
          .get(`/api/v1/audit?${usernameRange}&page=2&page_size=7`)
          .set('Cookie', viewer.cookie),
      );
      expect(unfilteredP2.status).toBe(200);
      const p2Body = unfilteredP2.body as Page<AuditLogDto>;
      expect(p2Body.total).toBe(13);
      expect(matchesAuditRows(p2Body.items, expectedMaskedAllRows.slice(7))).toBe(true);
    }

    // Check ADMIN & USER_AUDITOR (audit.view + user.manage): see real values across all pages
    for (const viewer of [adminUser, userAuditor]) {
      const res = await awaitSensitiveRequest(
        'GET /audit privileged user',
        request(server)
          .get(
            `/api/v1/audit?entity=user&entity_id=${syntheticUserId}&${usernameRange}&page_size=50`,
          )
          .set('Cookie', viewer.cookie),
      );
      expect(res.status).toBe(200);
      const body = res.body as Page<AuditLogDto>;
      expect(body.total).toBe(12);
      expect(matchesAuditRows(body.items, expectedUnmaskedUserRows)).toBe(true);
    }

    // Real user creation via POST /api/v1/users: email-shaped username + email + phone
    // (wrapped in awaitSensitiveRequest because response carries temp_password)
    const emailUserRes = await awaitSensitiveRequest(
      'Create email-username user',
      request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: CREATED_EMAIL_USERNAME,
          full_name: 'API Email Username User',
          email: CREATED_USER_EMAIL,
          phone: CREATED_USER_PHONE,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnStationId],
          all_stations: false,
        }),
    );
    expect(emailUserRes.status).toBe(201);
    const createdEmailUser = (
      emailUserRes.body as {
        user: { id: number; username: string; email: string | null; phone: string | null };
      }
    ).user;
    expectSafe(
      createdEmailUser.username === CREATED_EMAIL_USERNAME &&
        createdEmailUser.email === CREATED_USER_EMAIL &&
        createdEmailUser.phone === CREATED_USER_PHONE,
      'created email user must match input',
    );

    // User DTO from GET /api/v1/users/:id still returns real username/email/phone
    const getUserRes = await awaitSensitiveRequest(
      'GET created email-username user',
      request(server).get(`/api/v1/users/${createdEmailUser.id}`).set('Cookie', adminUser.cookie),
    );
    expect(getUserRes.status).toBe(200);
    const fetchedEmailUser = getUserRes.body as {
      username?: unknown;
      email?: unknown;
      phone?: unknown;
    };
    expectSafe(
      fetchedEmailUser.username === CREATED_EMAIL_USERNAME &&
        fetchedEmailUser.email === CREATED_USER_EMAIL &&
        fetchedEmailUser.phone === CREATED_USER_PHONE,
      'fetched email user must match input',
    );

    // Raw audit_log in DB still stores the real unmasked values
    const rawAuditRows = await testApp.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'user'), eq(auditLog.entity_id, String(createdEmailUser.id))));
    expectSafe(
      rawAuditRows.find((r) => r.field === 'username')?.new_value === CREATED_EMAIL_USERNAME &&
        rawAuditRows.find((r) => r.field === 'email')?.new_value === CREATED_USER_EMAIL &&
        rawAuditRows.find((r) => r.field === 'phone')?.new_value === CREATED_USER_PHONE,
      'raw audit_log must store real unmasked user values',
    );

    // COORD & AUDIT_ONLY see '***' for username, email, phone (null old_value preserved) and real full_name
    for (const viewer of [coordUser, auditOnlyUser]) {
      const res = await awaitSensitiveRequest(
        'GET /audit created email user (unprivileged)',
        request(server)
          .get(`/api/v1/audit?entity=user&entity_id=${createdEmailUser.id}`)
          .set('Cookie', viewer.cookie),
      );
      expect(res.status).toBe(200);
      const items = (res.body as Page<AuditLogDto>).items;
      expect(hasAuditRow(items, createdEmailUser.id, 'username', null, '***')).toBe(true);
      expect(hasAuditRow(items, createdEmailUser.id, 'email', null, '***')).toBe(true);
      expect(hasAuditRow(items, createdEmailUser.id, 'phone', null, '***')).toBe(true);
      expect(
        hasAuditRow(items, createdEmailUser.id, 'full_name', null, 'API Email Username User'),
      ).toBe(true);
    }

    // ADMIN & USER_AUDITOR see real username, email, phone
    for (const viewer of [adminUser, userAuditor]) {
      const res = await awaitSensitiveRequest(
        'GET /audit created email user (privileged)',
        request(server)
          .get(`/api/v1/audit?entity=user&entity_id=${createdEmailUser.id}`)
          .set('Cookie', viewer.cookie),
      );
      expect(res.status).toBe(200);
      const items = (res.body as Page<AuditLogDto>).items;
      expectSafe(
        hasAuditRow(items, createdEmailUser.id, 'username', null, CREATED_EMAIL_USERNAME),
        'privileged viewer must see real email-shaped username',
      );
      expectSafe(
        hasAuditRow(items, createdEmailUser.id, 'email', null, CREATED_USER_EMAIL),
        'privileged viewer must see real email',
      );
      expectSafe(
        hasAuditRow(items, createdEmailUser.id, 'phone', null, CREATED_USER_PHONE),
        'privileged viewer must see real phone',
      );
    }

    // Real user with plain username: COORD sees plain username unmasked while email/phone are masked
    const plainUserRes = await awaitSensitiveRequest(
      'Create plain-username user',
      request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'api.plain.username',
          full_name: 'API Plain Username User',
          email: 'plain.contact@example.com',
          phone: '0900000777',
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnStationId],
          all_stations: false,
        }),
    );
    expect(plainUserRes.status).toBe(201);
    const plainUserId = (plainUserRes.body as { user: { id: number } }).user.id;

    const coordPlainRes = await awaitSensitiveRequest(
      'GET /audit plain user',
      request(server)
        .get(`/api/v1/audit?entity=user&entity_id=${plainUserId}`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordPlainRes.status).toBe(200);
    const coordPlainItems = (coordPlainRes.body as Page<AuditLogDto>).items;
    expect(hasAuditRow(coordPlainItems, plainUserId, 'username', null, 'api.plain.username')).toBe(
      true,
    );
    expect(hasAuditRow(coordPlainItems, plainUserId, 'email', null, '***')).toBe(true);
    expect(hasAuditRow(coordPlainItems, plainUserId, 'phone', null, '***')).toBe(true);
  });

  it('requires audit.view_auth to view entity=auth audit rows, excluding them from COUNT and pagination before LIMIT/OFFSET (#116)', async () => {
    const server = testApp.app.getHttpServer();

    await createCustomRole(testApp.db, {
      code: 'AUTH_AUDITOR',
      nameVi: 'Kiểm toán xác thực',
      nameEn: 'Auth Auditor',
      permissions: ['audit.view', 'audit.view_auth'],
    });
    const authAuditor = await createAndLoginUser(testApp.db, server, {
      username: 'audit.auth.auditor',
      roleCodes: ['AUTH_AUDITOR'],
      stationIds: [hnStationId],
    });

    await createCustomRole(testApp.db, {
      code: 'AUTH_ONLY_NO_VIEW',
      nameVi: 'Chỉ có audit.view_auth',
      nameEn: 'Auth View Only',
      permissions: ['audit.view_auth'],
    });
    const authOnlyUser = await createAndLoginUser(testApp.db, server, {
      username: 'audit.auth.only',
      roleCodes: ['AUTH_ONLY_NO_VIEW'],
      stationIds: [hnStationId],
    });

    // Isolated date 2026-05-20 with auth rows interleaved between non-auth rows (DESC order: auth, station, auth, station, auth, station)
    await testApp.db.insert(auditLog).values([
      {
        entity: 'station',
        entity_id: String(hnStationId),
        field: 'auth_filter_note_1',
        old_value: null,
        new_value: 'v1',
        user_id: adminUser.id,
        at: new Date('2026-05-20T01:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'auth',
        entity_id: String(engUser.id),
        field: 'LOGIN_OK',
        old_value: null,
        new_value: null,
        user_id: engUser.id,
        at: new Date('2026-05-20T02:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'station',
        entity_id: String(hnStationId),
        field: 'auth_filter_note_2',
        old_value: null,
        new_value: 'v2',
        user_id: adminUser.id,
        at: new Date('2026-05-20T03:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'auth',
        entity_id: String(engUser.id),
        field: 'LOCKED',
        old_value: null,
        new_value: '2026-05-20T11:15:00+07:00',
        user_id: null,
        at: new Date('2026-05-20T04:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'station',
        entity_id: String(hnStationId),
        field: 'auth_filter_note_3',
        old_value: null,
        new_value: 'v3',
        user_id: adminUser.id,
        at: new Date('2026-05-20T05:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'auth',
        entity_id: String(engUser.id),
        field: 'LOGIN_FAIL',
        old_value: null,
        new_value: '1',
        user_id: null,
        at: new Date('2026-05-20T06:00:00Z'),
        source: 'WEB',
      },
    ]);

    const authRange = 'from=2026-05-20&to=2026-05-20';

    // 1. COORD (has audit.view, lacks audit.view_auth): auth rows excluded from COUNT and pagination before LIMIT/OFFSET
    const coordPage1 = await awaitSensitiveRequest(
      'GET /audit COORD page 1',
      request(server)
        .get(`/api/v1/audit?${authRange}&page=1&page_size=2`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordPage1.status).toBe(200);
    const coordPage1Body = coordPage1.body as Page<AuditLogDto>;
    expect(coordPage1Body.total).toBe(3);
    expect(coordPage1Body.items.length).toBe(2);
    expect(coordPage1Body.items.every((r) => r.entity !== 'auth')).toBe(true);
    expect(
      coordPage1Body.items[0]?.field === 'auth_filter_note_3' &&
        coordPage1Body.items[1]?.field === 'auth_filter_note_2',
    ).toBe(true);

    const coordPage2 = await awaitSensitiveRequest(
      'GET /audit COORD page 2',
      request(server)
        .get(`/api/v1/audit?${authRange}&page=2&page_size=2`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordPage2.status).toBe(200);
    const coordPage2Body = coordPage2.body as Page<AuditLogDto>;
    expect(coordPage2Body.total).toBe(3);
    expect(coordPage2Body.items.length).toBe(1);
    expect(coordPage2Body.items.every((r) => r.entity !== 'auth')).toBe(true);
    expect(coordPage2Body.items[0]?.field === 'auth_filter_note_1').toBe(true);

    // Filtering ?entity=auth without audit.view_auth returns empty page { total: 0, items: [] }, not 403
    const coordAuthOnly = await awaitSensitiveRequest(
      'GET /audit?entity=auth COORD',
      request(server).get(`/api/v1/audit?entity=auth&${authRange}`).set('Cookie', coordUser.cookie),
    );
    expect(coordAuthOnly.status).toBe(200);
    const coordAuthOnlyBody = coordAuthOnly.body as Page<AuditLogDto>;
    expect(coordAuthOnlyBody.total).toBe(0);
    expect(coordAuthOnlyBody.items.length).toBe(0);

    // 2. ADMIN & custom role AUTH_AUDITOR (audit.view + audit.view_auth, non-ADMIN): both see auth rows and total includes them
    for (const viewer of [adminUser, authAuditor]) {
      const allRes = await awaitSensitiveRequest(
        'GET /audit privileged auth viewer (all)',
        request(server).get(`/api/v1/audit?${authRange}&page_size=50`).set('Cookie', viewer.cookie),
      );
      expect(allRes.status).toBe(200);
      const allBody = allRes.body as Page<AuditLogDto>;
      expect(allBody.total).toBe(6);
      expect(allBody.items.filter((r) => r.entity === 'auth').length).toBe(3);

      const authRes = await awaitSensitiveRequest(
        'GET /audit?entity=auth privileged auth viewer',
        request(server).get(`/api/v1/audit?entity=auth&${authRange}`).set('Cookie', viewer.cookie),
      );
      expect(authRes.status).toBe(200);
      const authBody = authRes.body as Page<AuditLogDto>;
      expect(authBody.total).toBe(3);
      expect(authBody.items.length).toBe(3);
      expect(authBody.items.every((r) => r.entity === 'auth')).toBe(true);
    }

    // 3. Custom role with ONLY audit.view_auth (no audit.view): still 403 FORBIDDEN
    for (const qs of [authRange, `entity=auth&${authRange}`]) {
      const deniedRes = await awaitSensitiveRequest(
        'GET /audit auth-only role without audit.view',
        request(server).get(`/api/v1/audit?${qs}`).set('Cookie', authOnlyUser.cookie),
      );
      expect(deniedRes.status).toBe(403);
      expect((deniedRes.body as { code?: unknown }).code === 'FORBIDDEN').toBe(true);
    }

    // 4. Real failed login via POST /api/v1/auth/login produces a real LOGIN_FAIL row hidden from COORD and visible to ADMIN & AUTH_AUDITOR
    const realFailTarget = await createAndLoginUser(testApp.db, server, {
      username: 'audit.real.fail.target',
      roleCodes: ['ENG'],
      stationIds: [hnStationId],
    });
    const wrongLoginRes = await awaitSensitiveRequest(
      'POST /auth/login wrong password',
      request(server)
        .post('/api/v1/auth/login')
        .send({ username: realFailTarget.username, password: 'WrongPassword!123' }),
    );
    expect(wrongLoginRes.status).toBe(401);

    const coordRealFail = await awaitSensitiveRequest(
      'GET /audit real LOGIN_FAIL COORD',
      request(server)
        .get(`/api/v1/audit?entity=auth&entity_id=${realFailTarget.id}`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordRealFail.status).toBe(200);
    const coordRealFailBody = coordRealFail.body as Page<AuditLogDto>;
    expect(coordRealFailBody.total).toBe(0);
    expect(coordRealFailBody.items.length).toBe(0);

    for (const viewer of [adminUser, authAuditor]) {
      const privRealFail = await awaitSensitiveRequest(
        'GET /audit real LOGIN_FAIL privileged',
        request(server)
          .get(`/api/v1/audit?entity=auth&entity_id=${realFailTarget.id}`)
          .set('Cookie', viewer.cookie),
      );
      expect(privRealFail.status).toBe(200);
      const privRealFailBody = privRealFail.body as Page<AuditLogDto>;
      expect(privRealFailBody.total).toBe(2);
      expect(
        privRealFailBody.items.some(
          (r) => r.entity === 'auth' && r.field === 'LOGIN_FAIL' && r.new_value === '1',
        ),
      ).toBe(true);
    }

    // 5. User lock-state fields (failed_login_count, locked_until, locked) also require audit.view_auth (#112 G1)
    // Isolated date 2026-05-21 with 3 hidden user lock rows interleaved with 3 visible rows (DESC order)
    await testApp.db.insert(auditLog).values([
      {
        entity: 'user',
        entity_id: String(engUser.id),
        field: 'locale',
        old_value: 'vi',
        new_value: 'en',
        user_id: adminUser.id,
        at: new Date('2026-05-21T01:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'user',
        entity_id: String(engUser.id),
        field: 'failed_login_count',
        old_value: '4',
        new_value: '0',
        user_id: adminUser.id,
        at: new Date('2026-05-21T02:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'station',
        entity_id: String(hnStationId),
        field: 'locked',
        old_value: null,
        new_value: 'non_user_control',
        user_id: adminUser.id,
        at: new Date('2026-05-21T03:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'user',
        entity_id: String(engUser.id),
        field: 'locked_until',
        old_value: null,
        new_value: '2026-05-21T11:15:00+07:00',
        user_id: adminUser.id,
        at: new Date('2026-05-21T04:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'user',
        entity_id: String(engUser.id),
        field: 'full_name',
        old_value: 'Before Lock Test',
        new_value: 'After Lock Test',
        user_id: adminUser.id,
        at: new Date('2026-05-21T05:00:00Z'),
        source: 'WEB',
      },
      {
        entity: 'user',
        entity_id: String(engUser.id),
        field: 'locked',
        old_value: 'false',
        new_value: 'true',
        user_id: adminUser.id,
        at: new Date('2026-05-21T06:00:00Z'),
        source: 'WEB',
      },
    ]);

    const userLockRange = 'from=2026-05-21&to=2026-05-21';

    // COORD: hidden from COUNT and pagination before LIMIT/OFFSET; non-lock user fields and non-user locked field remain visible
    const coordLockP1 = await awaitSensitiveRequest(
      'GET /audit user lock filter COORD page 1',
      request(server)
        .get(`/api/v1/audit?${userLockRange}&page=1&page_size=2`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordLockP1.status).toBe(200);
    const coordLockP1Body = coordLockP1.body as Page<AuditLogDto>;
    expect(coordLockP1Body.total).toBe(3);
    expect(coordLockP1Body.items.length).toBe(2);
    expect(
      coordLockP1Body.items[0]?.entity === 'user' &&
        coordLockP1Body.items[0]?.field === 'full_name' &&
        coordLockP1Body.items[1]?.entity === 'station' &&
        coordLockP1Body.items[1]?.field === 'locked',
    ).toBe(true);

    const coordLockP2 = await awaitSensitiveRequest(
      'GET /audit user lock filter COORD page 2',
      request(server)
        .get(`/api/v1/audit?${userLockRange}&page=2&page_size=2`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordLockP2.status).toBe(200);
    const coordLockP2Body = coordLockP2.body as Page<AuditLogDto>;
    expect(coordLockP2Body.total).toBe(3);
    expect(coordLockP2Body.items.length).toBe(1);
    expect(
      coordLockP2Body.items[0]?.entity === 'user' && coordLockP2Body.items[0]?.field === 'locale',
    ).toBe(true);

    // COORD with ?entity=user only sees non-lock user fields
    const coordUserOnly = await awaitSensitiveRequest(
      'GET /audit?entity=user lock filter COORD',
      request(server)
        .get(`/api/v1/audit?entity=user&${userLockRange}&page_size=50`)
        .set('Cookie', coordUser.cookie),
    );
    expect(coordUserOnly.status).toBe(200);
    const coordUserOnlyBody = coordUserOnly.body as Page<AuditLogDto>;
    expect(coordUserOnlyBody.total).toBe(2);
    expect(coordUserOnlyBody.items.length).toBe(2);
    expect(
      coordUserOnlyBody.items[0]?.field === 'full_name' &&
        coordUserOnlyBody.items[1]?.field === 'locale',
    ).toBe(true);

    // ADMIN & AUTH_AUDITOR see all 6 rows (and all 5 user rows including failed_login_count, locked_until, locked)
    for (const viewer of [adminUser, authAuditor]) {
      const privAll = await awaitSensitiveRequest(
        'GET /audit user lock filter privileged (all)',
        request(server)
          .get(`/api/v1/audit?${userLockRange}&page_size=50`)
          .set('Cookie', viewer.cookie),
      );
      expect(privAll.status).toBe(200);
      const privAllBody = privAll.body as Page<AuditLogDto>;
      expect(privAllBody.total).toBe(6);
      expect(privAllBody.items.length).toBe(6);

      const privUser = await awaitSensitiveRequest(
        'GET /audit?entity=user lock filter privileged',
        request(server)
          .get(`/api/v1/audit?entity=user&${userLockRange}&page_size=50`)
          .set('Cookie', viewer.cookie),
      );
      expect(privUser.status).toBe(200);
      const privUserBody = privUser.body as Page<AuditLogDto>;
      expect(privUserBody.total).toBe(5);
      const userFields = new Set(privUserBody.items.map((r) => r.field));
      expect(
        userFields.has('locked') &&
          userFields.has('locked_until') &&
          userFields.has('failed_login_count') &&
          userFields.has('full_name') &&
          userFields.has('locale'),
      ).toBe(true);
    }
  });

  it('T03-03: revoking audit.view after PermissionGuard and before GET /audit transaction returns 403 FORBIDDEN without items or total', async () => {
    const server = testApp.app.getHttpServer();

    const role = await createCustomRole(testApp.db, {
      code: 'AUDIT_REVOKE_AFTER_GUARD',
      permissions: ['audit.view'],
    });
    const caller = await createAndLoginUser(testApp.db, server, {
      username: 'audit.revoke.after.guard',
      roleCodes: [role.code],
      stationIds: [hnStationId],
    });

    await testApp.db.insert(auditLog).values({
      entity: 'station',
      entity_id: String(hnStationId),
      field: 't03_03_probe',
      old_value: null,
      new_value: 'must_not_leak',
      user_id: adminUser.id,
      at: new Date(),
      source: 'WEB',
    });

    const { canActivate } = PermissionGuard.prototype as {
      canActivate: (this: PermissionGuard, context: ExecutionContext) => Promise<boolean>;
    };
    let revokedAfterGuard = false;
    const spy = vi
      .spyOn(PermissionGuard.prototype, 'canActivate')
      .mockImplementation(async function (this: PermissionGuard, context) {
        const allowed = await canActivate.call(this, context);
        if (allowed && context.getClass() === AuditController && !revokedAfterGuard) {
          await testApp.db
            .delete(rolePermissions)
            .where(
              and(
                eq(rolePermissions.role_id, role.id),
                eq(rolePermissions.permission, 'audit.view'),
              ),
            );
          revokedAfterGuard = true;
        }
        return allowed;
      });

    try {
      const res = await awaitSensitiveRequest(
        'GET /audit with audit.view revoked after guard',
        request(server).get('/api/v1/audit?entity=station').set('Cookie', caller.cookie),
      );
      const body = (res.body ?? {}) as Record<string, unknown>;
      expectSafe(
        revokedAfterGuard,
        'PermissionGuard must allow GET /audit once before revoking audit.view',
      );
      expectSafe(res.status === 403, 'GET /audit must return 403 after audit.view is revoked');
      expectSafe(body['code'] === 'FORBIDDEN', 'GET /audit error code must be FORBIDDEN');
      expectSafe(
        !('items' in body) && !('total' in body),
        '403 response body must not include items or total',
      );
    } finally {
      spy.mockRestore();
    }
  });
});
