import type { ContactDto, EquipmentDetailDto, EquipmentListItemDto, Page } from '@vpm/shared';
import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { contacts } from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('M3 Equipment Scope & RBAC (e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordHn: LoggedInTestUser;
  let eqManagerHn: LoggedInTestUser;
  let engHn: LoggedInTestUser;
  let stationHnId: number;
  let stationHn1Id: number;
  let stationHcmId: number;
  let customerId: number;
  let contactId: number;
  let eqHn1Id: number;
  let eqHcmId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN Root', type: 'OPT' });
    const hn1 = await insertTestStation(testApp.db, {
      name: 'HN-1 Child',
      type: 'BRANCH',
      parent_id: hn.id,
    });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM Root', type: 'OPT' });
    stationHnId = hn.id;
    stationHn1Id = hn1.id;
    stationHcmId = hcm.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm3.scope.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    // Create custom role with equipment.view + equipment.manage (narrow-scope manager)
    const roleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'EQ_MGR',
        name_vi: 'Quản lý thiết bị trạm',
        name_en: 'Station Equipment Manager',
        permissions: ['equipment.view', 'equipment.manage'],
      });
    expect(roleRes.status).toBe(201);

    coordHn = await createAndLoginUser(testApp.db, server, {
      username: 'm3.scope.coord',
      roleCodes: ['COORD'],
      stationIds: [stationHnId],
    });
    eqManagerHn = await createAndLoginUser(testApp.db, server, {
      username: 'm3.scope.eqmgr',
      roleCodes: ['EQ_MGR'],
      stationIds: [stationHnId],
    });
    engHn = await createAndLoginUser(testApp.db, server, {
      username: 'm3.scope.eng',
      roleCodes: ['ENG'],
      stationIds: [stationHnId],
    });

    const cust = await insertTestCustomer(testApp.db, { name: 'Scope Bank Test' });
    customerId = cust.id;
    const now = new Date();
    const [c] = await testApp.db
      .insert(contacts)
      .values({
        customer_id: customerId,
        name: 'Scope Contact',
        gender: 'MALE',
        mobile_phone: '0900000111',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: contacts.id });
    contactId = c!.id;

    // Machine in HN-1 (child of HN)
    const rHn1 = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-SCOPE-HN1',
        terminal_no: '01001',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHn1Id,
        equipment_status: 'IN_USE',
      });
    expect(rHn1.status).toBe(201);
    eqHn1Id = (rHn1.body as EquipmentDetailDto).id;

    // Machine in HCM (out of HN scope)
    const rHcm = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-SCOPE-HCM',
        terminal_no: '02002',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHcmId,
        equipment_status: 'IN_USE',
      });
    expect(rHcm.status).toBe(201);
    eqHcmId = (rHcm.body as EquipmentDetailDto).id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('COORD scoped to HN inherits HN-1, hides HCM across list/detail/sub-resources/lookup, and cannot POST equipment', async () => {
    const server = testApp.app.getHttpServer();

    // GET /equipment sees HN-1, excludes HCM
    const listRes = await request(server).get('/api/v1/equipment').set('Cookie', coordHn.cookie);
    expect(listRes.status).toBe(200);
    const listIds = (listRes.body as Page<EquipmentListItemDto>).items.map((i) => i.id);
    expect(listIds).toContain(eqHn1Id);
    expect(listIds).not.toContain(eqHcmId);

    // GET /equipment/<HN-1> -> 200; GET /equipment/<HCM> -> 404 (never 403)
    const hnDetail = await request(server)
      .get(`/api/v1/equipment/${eqHn1Id}`)
      .set('Cookie', coordHn.cookie);
    expect(hnDetail.status).toBe(200);

    for (const url of [
      `/api/v1/equipment/${eqHcmId}`,
      `/api/v1/equipment/${eqHcmId}/modules`,
      `/api/v1/equipment/${eqHcmId}/contacts`,
      `/api/v1/equipment/${eqHcmId}/log`,
      `/api/v1/equipment/${eqHcmId}/tickets`,
    ]) {
      const res = await request(server).get(url).set('Cookie', coordHn.cookie);
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    }

    // Lookup for HCM machine -> KHONG_TIM_THAY
    const lkHcm = await request(server)
      .get('/api/v1/equipment/lookup?no_type=1&code=SN-SCOPE-HCM')
      .set('Cookie', coordHn.cookie);
    expect(lkHcm.status).toBe(200);
    expect(lkHcm.body).toEqual({ result: 'KHONG_TIM_THAY', items: [] });

    // Lookup for HN-1 machine -> TIM_THAY
    const lkHn1 = await request(server)
      .get('/api/v1/equipment/lookup?no_type=1&code=SN-SCOPE-HN1')
      .set('Cookie', coordHn.cookie);
    expect(lkHn1.status).toBe(200);
    expect(lkHn1.body).toMatchObject({ result: 'TIM_THAY' });

    // COORD POST /equipment -> 403
    const coordPost = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', coordHn.cookie)
      .set('X-CSRF-Token', coordHn.csrfToken)
      .send({
        serial_no: 'SN-COORD-DENIED',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
      });
    expect(coordPost.status).toBe(403);

    // COORD PUT /equipment/{id}/contacts for HN-1 -> 200 with audit_log entity_id = equipment id
    const coordContactsHn = await request(server)
      .put(`/api/v1/equipment/${eqHn1Id}/contacts`)
      .set('Cookie', coordHn.cookie)
      .set('X-CSRF-Token', coordHn.csrfToken)
      .send({ contact_ids: [contactId] });
    expect(coordContactsHn.status).toBe(200);
    expect((coordContactsHn.body as ContactDto[]).map((c) => c.id)).toEqual([contactId]);

    const contactAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.entity, 'equipment_contact'), eq(auditLog.entity_id, String(eqHn1Id))),
      );
    expect(contactAudits).toHaveLength(1);
    expect(contactAudits[0]).toMatchObject({
      entity: 'equipment_contact',
      entity_id: String(eqHn1Id),
      field: 'contact_id',
      old_value: null,
      new_value: String(contactId),
      user_id: coordHn.id,
    });

    // COORD PUT /equipment/{id}/contacts for HCM -> 404
    const coordContactsHcm = await request(server)
      .put(`/api/v1/equipment/${eqHcmId}/contacts`)
      .set('Cookie', coordHn.cookie)
      .set('X-CSRF-Token', coordHn.csrfToken)
      .send({ contact_ids: [contactId] });
    expect(coordContactsHcm.status).toBe(404);
  });

  it('narrow-scope equipment.manage user cannot create in HCM, move HN-1 to HCM, or update HCM (all 404)', async () => {
    const server = testApp.app.getHttpServer();

    // Create in HCM -> 404
    const createHcm = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', eqManagerHn.cookie)
      .set('X-CSRF-Token', eqManagerHn.csrfToken)
      .send({
        serial_no: 'SN-MGR-HCM',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHcmId,
      });
    expect(createHcm.status).toBe(404);
    expect(createHcm.body).toMatchObject({ code: 'NOT_FOUND' });

    // Move HN-1 machine to HCM -> 404
    const moveToHcm = await request(server)
      .put(`/api/v1/equipment/${eqHn1Id}`)
      .set('Cookie', eqManagerHn.cookie)
      .set('X-CSRF-Token', eqManagerHn.csrfToken)
      .send({
        serial_no: 'SN-SCOPE-HN1',
        terminal_no: '01001',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHcmId,
        equipment_status: 'IN_USE',
      });
    expect(moveToHcm.status).toBe(404);
    expect(moveToHcm.body).toMatchObject({ code: 'NOT_FOUND' });

    // Update HCM machine -> 404
    const updateHcm = await request(server)
      .put(`/api/v1/equipment/${eqHcmId}`)
      .set('Cookie', eqManagerHn.cookie)
      .set('X-CSRF-Token', eqManagerHn.csrfToken)
      .send({
        serial_no: 'SN-SCOPE-HCM',
        terminal_no: '02002',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
      });
    expect(updateHcm.status).toBe(404);

    // ENG without equipment.view -> 403
    const engList = await request(server).get('/api/v1/equipment').set('Cookie', engHn.cookie);
    expect(engList.status).toBe(403);
    const engLookup = await request(server)
      .get('/api/v1/equipment/lookup?no_type=1&code=SN-SCOPE-HN1')
      .set('Cookie', engHn.cookie);
    expect(engLookup.status).toBe(403);
  });

  it('Fix 7: applies station scope inside SELECT ... FOR UPDATE on PUT /equipment/{id} and PUT /equipment/{id}/contacts', async () => {
    const server = testApp.app.getHttpServer();

    // Capture executed SQL via Drizzle's session.prepareQuery inside db.transaction (works on both PGlite and pg).
    const capturedSql: string[] = [];
    const origTransaction = testApp.db.transaction.bind(testApp.db);
    testApp.db.transaction = ((cb: (tx: typeof testApp.db) => Promise<unknown>, cfg?: unknown) =>
      origTransaction(async (tx) => {
        const session = (
          tx as unknown as {
            _: {
              session: { prepareQuery: (query: { sql: string }, ...rest: unknown[]) => unknown };
            };
          }
        )._.session;
        const origPrepare = session.prepareQuery.bind(session);
        session.prepareQuery = (query: { sql: string }, ...rest: unknown[]) => {
          capturedSql.push(query.sql);
          return origPrepare(query, ...rest);
        };
        return cb(tx);
      }, cfg as never)) as typeof testApp.db.transaction;

    try {
      const putRes = await request(server)
        .put(`/api/v1/equipment/${eqHcmId}`)
        .set('Cookie', eqManagerHn.cookie)
        .set('X-CSRF-Token', eqManagerHn.csrfToken)
        .send({
          serial_no: 'SN-SCOPE-HCM',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationHnId,
          equipment_status: 'IN_USE',
        });
      expect(putRes.status).toBe(404);

      const contactsRes = await request(server)
        .put(`/api/v1/equipment/${eqHcmId}/contacts`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({ contact_ids: [contactId] });
      expect(contactsRes.status).toBe(404);
    } finally {
      testApp.db.transaction = origTransaction;
    }

    const forUpdateQueries = capturedSql.filter(
      (q) => /from\s+"equipment"/i.test(q) && /for\s+update/i.test(q),
    );
    expect(forUpdateQueries.length).toBe(2);
    for (const q of forUpdateQueries) {
      expect(q).toMatch(/"station_id"\s+in\s*\(/i);
    }
  });

  it.skipIf(!process.env['TEST_DATABASE_URL'])(
    'Fix 7 (PostgreSQL): out-of-scope PUT returns 404 without waiting on a concurrent FOR UPDATE lock',
    async () => {
      const server = testApp.app.getHttpServer();

      let releaseLock!: () => void;
      const lockHeld = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      let lockAcquired!: () => void;
      const acquiredPromise = new Promise<void>((resolve) => {
        lockAcquired = resolve;
      });

      const holderPromise = testApp.db.transaction(async (tx) => {
        await tx
          .select({ id: equipment.id })
          .from(equipment)
          .where(eq(equipment.id, eqHcmId))
          .for('update');
        lockAcquired();
        await lockHeld;
      });

      await acquiredPromise;
      let putPromise: Promise<request.Response> | undefined;
      let contactsPromise: Promise<request.Response> | undefined;
      try {
        const start = Date.now();
        putPromise = request(server)
          .put(`/api/v1/equipment/${eqHcmId}`)
          .timeout(3000)
          .set('Cookie', eqManagerHn.cookie)
          .set('X-CSRF-Token', eqManagerHn.csrfToken)
          .send({
            serial_no: 'SN-SCOPE-HCM',
            equipment_type: 'I60XL',
            customer_id: customerId,
            station_id: stationHnId,
            equipment_status: 'IN_USE',
          });
        const res = await putPromise;
        expect(res.status).toBe(404);
        expect(Date.now() - start).toBeLessThan(2000);

        const startContacts = Date.now();
        contactsPromise = request(server)
          .put(`/api/v1/equipment/${eqHcmId}/contacts`)
          .timeout(3000)
          .set('Cookie', coordHn.cookie)
          .set('X-CSRF-Token', coordHn.csrfToken)
          .send({ contact_ids: [contactId] });
        const resContacts = await contactsPromise;
        expect(resContacts.status).toBe(404);
        expect(Date.now() - startContacts).toBeLessThan(2000);
        // Ensure sql import is used for typecheck cleanliness
        expect(sql`1`).toBeDefined();
      } finally {
        releaseLock();
        await Promise.allSettled([
          ...(putPromise ? [putPromise] : []),
          ...(contactsPromise ? [contactsPromise] : []),
          holderPromise,
        ]);
      }
    },
  );
});
