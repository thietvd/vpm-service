import type { ContactDto, EquipmentDetailDto, EquipmentListItemDto, Page } from '@vpm/shared';
import { and, eq, sql } from 'drizzle-orm';
import { readSheet } from 'read-excel-file/node';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { contacts } from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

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
    const [c] = await awaitSensitiveDb(
      'insert scope contact',
      testApp.db
        .insert(contacts)
        .values({
          customer_id: customerId,
          name: 'Scope Contact',
          gender: 'MALE',
          mobile_phone: '0900000111',
          created_at: now,
          updated_at: now,
        })
        .returning({ id: contacts.id }),
    );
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
    expectSafe(listIds.includes(eqHn1Id), 'listIds must match the expected value (value withheld)');
    expectSafe(
      !listIds.includes(eqHcmId),
      'listIds must match the expected value (value withheld)',
    );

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
      expectSafeMatch(
        res.body,
        { code: 'NOT_FOUND' },
        'res body must match the expected value (body withheld)',
      );
    }

    // Lookup for HCM machine -> KHONG_TIM_THAY
    const lkHcm = await request(server)
      .get('/api/v1/equipment/lookup?no_type=1&code=SN-SCOPE-HCM')
      .set('Cookie', coordHn.cookie);
    expect(lkHcm.status).toBe(200);
    expectSafeEqual(
      lkHcm.body,
      { result: 'KHONG_TIM_THAY', items: [] },
      'lkHcm body must equal the expected value (body withheld)',
    );

    // Lookup for HN-1 machine -> TIM_THAY
    const lkHn1 = await request(server)
      .get('/api/v1/equipment/lookup?no_type=1&code=SN-SCOPE-HN1')
      .set('Cookie', coordHn.cookie);
    expect(lkHn1.status).toBe(200);
    expectSafeMatch(
      lkHn1.body,
      { result: 'TIM_THAY' },
      'lkHn1 body must match the expected value (body withheld)',
    );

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
      .send({ contact_ids: [contactId], base_contact_ids: [] });
    expect(coordContactsHn.status).toBe(200);
    expectSafeEqual(
      (coordContactsHn.body as ContactDto[]).map((c) => c.id),
      [contactId],
      'coordContactsHn.body.map c must match the expected value (value withheld)',
    );

    const contactAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.entity, 'equipment_contact'), eq(auditLog.entity_id, String(eqHn1Id))),
      );
    expect(contactAudits.length).toBe(1);
    expectSafeEqual(
      contactAudits[0] && {
        entity: contactAudits[0].entity,
        entity_id: contactAudits[0].entity_id,
        field: contactAudits[0].field,
        old_value: contactAudits[0].old_value,
        new_value: contactAudits[0].new_value,
        user_id: contactAudits[0].user_id,
      },
      {
        entity: 'equipment_contact',
        entity_id: String(eqHn1Id),
        field: 'contact_id',
        old_value: null,
        new_value: String(contactId),
        user_id: coordHn.id,
      },
      'equipment_contact audit row must match HN link',
    );

    // COORD PUT /equipment/{id}/contacts for HCM -> 404
    const coordContactsHcm = await request(server)
      .put(`/api/v1/equipment/${eqHcmId}/contacts`)
      .set('Cookie', coordHn.cookie)
      .set('X-CSRF-Token', coordHn.csrfToken)
      .send({ contact_ids: [contactId], base_contact_ids: [] });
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
    expectSafeMatch(
      createHcm.body,
      { code: 'NOT_FOUND' },
      'createHcm body must match the expected value (body withheld)',
    );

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
        base_version: await versionOf(testApp.db, 'equipment', eqHn1Id),
      });
    expect(moveToHcm.status).toBe(404);
    expectSafeMatch(
      moveToHcm.body,
      { code: 'NOT_FOUND' },
      'moveToHcm body must match the expected value (body withheld)',
    );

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
        base_version: await versionOf(testApp.db, 'equipment', eqHcmId),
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
          base_version: await versionOf(testApp.db, 'equipment', eqHcmId),
        });
      expect(putRes.status).toBe(404);

      const contactsRes = await request(server)
        .put(`/api/v1/equipment/${eqHcmId}/contacts`)
        .set('Cookie', coordHn.cookie)
        .set('X-CSRF-Token', coordHn.csrfToken)
        .send({ contact_ids: [contactId], base_contact_ids: [] });
      expect(contactsRes.status).toBe(404);
    } finally {
      testApp.db.transaction = origTransaction;
    }

    const forUpdateQueries = capturedSql.filter(
      (q) => /from\s+"equipment"/i.test(q) && /for\s+update/i.test(q),
    );
    expect(forUpdateQueries.length).toBe(2);
    for (const q of forUpdateQueries) {
      expectSafe(
        /"station_id"\s+in\s*\(/i.test(q),
        'FOR UPDATE must filter by station (value withheld)',
      );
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

      const eqHcmVersion = await versionOf(testApp.db, 'equipment', eqHcmId);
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
            base_version: eqHcmVersion,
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
          .send({ contact_ids: [contactId], base_contact_ids: [] });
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

function binaryParser(res: request.Response, callback: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  res.on('end', () => callback(null, Buffer.concat(chunks)));
  res.on('error', (err: Error) => callback(err, Buffer.alloc(0)));
}

describe(
  'M3 Equipment station_id filter covers the station subtree (e2e)',
  { timeout: 20_000 },
  () => {
    const MISSING_STATION_ID = 999_999;

    let testApp: TestApp;
    let admin: LoggedInTestUser;
    let coordChild: LoggedInTestUser;
    let coordNoStation: LoggedInTestUser;
    let parentId: number;
    let childId: number;
    let grandchildId: number;
    let siblingId: number;
    let outsideId: number;

    beforeAll(async () => {
      testApp = await createTestApp();
      const server = testApp.app.getHttpServer();

      // parent -> child -> grandchild; parent -> sibling; outside is a separate root
      parentId = (await insertTestStation(testApp.db, { name: 'Tree Parent' })).id;
      childId = (await insertTestStation(testApp.db, { name: 'Tree Child', parent_id: parentId }))
        .id;
      grandchildId = (
        await insertTestStation(testApp.db, { name: 'Tree Grandchild', parent_id: childId })
      ).id;
      siblingId = (
        await insertTestStation(testApp.db, { name: 'Tree Sibling', parent_id: parentId })
      ).id;
      outsideId = (await insertTestStation(testApp.db, { name: 'Tree Outside' })).id;

      admin = await createAndLoginUser(testApp.db, server, {
        username: 'm3.tree.admin',
        all_stations: true,
        roleCodes: ['ADMIN'],
      });
      coordChild = await createAndLoginUser(testApp.db, server, {
        username: 'm3.tree.coord',
        roleCodes: ['COORD'],
        stationIds: [childId],
      });
      coordNoStation = await createAndLoginUser(testApp.db, server, {
        username: 'm3.tree.nostation',
        roleCodes: ['COORD'],
        stationIds: [],
      });

      const customer = await insertTestCustomer(testApp.db, { name: 'Tree Bank Test' });
      for (const [serialNo, stationId, equipmentType] of [
        ['TREE-1-PARENT', parentId, 'I60XL'],
        ['TREE-2-CHILD', childId, 'I60XL'],
        ['TREE-3-GRANDCHILD', grandchildId, 'H68VL'],
        ['TREE-4-SIBLING', siblingId, 'H68VL'],
        ['TREE-5-OUTSIDE', outsideId, 'H68VL'],
      ] as const) {
        const res = await request(server)
          .post('/api/v1/equipment')
          .set('Cookie', admin.cookie)
          .set('X-CSRF-Token', admin.csrfToken)
          .send({
            serial_no: serialNo,
            equipment_type: equipmentType,
            customer_id: customer.id,
            station_id: stationId,
          });
        expect(res.status).toBe(201);
      }
    });

    afterAll(async () => {
      await testApp.close();
    });

    async function listSerials(
      user: LoggedInTestUser,
      query: string,
    ): Promise<{ total: number; serials: string[] }> {
      const res = await request(testApp.app.getHttpServer())
        .get(`/api/v1/equipment?${query}`)
        .set('Cookie', user.cookie);
      expect(res.status).toBe(200);
      const page = res.body as Page<EquipmentListItemDto>;
      return { total: page.total, serials: page.items.map((item) => item.serial_no) };
    }

    async function exportSerials(user: LoggedInTestUser, query: string): Promise<string[]> {
      const res = await request(testApp.app.getHttpServer())
        .get(`/api/v1/equipment/export?${query}`)
        .set('Cookie', user.cookie)
        .buffer(true)
        .parse(binaryParser);
      expect(res.status).toBe(200);
      const [header, ...rows] = await readSheet(res.body as Buffer, { trim: false });
      const serialIdx = (header ?? []).indexOf('Số seri (S/N)');
      expect(serialIdx).toBeGreaterThanOrEqual(0);
      return rows.map((row) => String(row[serialIdx]));
    }

    it('list: parent station returns machines of parent, children and grandchildren with correct total and page 2', async () => {
      expectSafeEqual(
        await listSerials(admin, `station_id=${parentId}`),
        {
          total: 4,
          serials: ['TREE-1-PARENT', 'TREE-2-CHILD', 'TREE-3-GRANDCHILD', 'TREE-4-SIBLING'],
        },
        'await listSerials admin must match the expected value (value withheld)',
      );
      expectSafeEqual(
        await listSerials(admin, `station_id=${parentId}&page=2&page_size=3`),
        {
          total: 4,
          serials: ['TREE-4-SIBLING'],
        },
        'await listSerials admin must match the expected value (value withheld)',
      );
    });

    it('list: leaf station returns only its own machines, not siblings or ancestors', async () => {
      expectSafeEqual(
        await listSerials(admin, `station_id=${siblingId}`),
        {
          total: 1,
          serials: ['TREE-4-SIBLING'],
        },
        'await listSerials admin must match the expected value (value withheld)',
      );
      expectSafeEqual(
        await listSerials(admin, `station_id=${grandchildId}`),
        {
          total: 1,
          serials: ['TREE-3-GRANDCHILD'],
        },
        'await listSerials admin must match the expected value (value withheld)',
      );
    });

    it('list: caller scoped to a child station filtering by the parent sees only machines in own scope', async () => {
      expectSafeEqual(
        await listSerials(coordChild, `station_id=${parentId}`),
        {
          total: 2,
          serials: ['TREE-2-CHILD', 'TREE-3-GRANDCHILD'],
        },
        'await listSerials coordChild must match the expected value (value withheld)',
      );
    });

    it('list: station outside caller scope returns 0 rows', async () => {
      for (const stationId of [siblingId, outsideId]) {
        expectSafeEqual(
          await listSerials(coordChild, `station_id=${stationId}`),
          {
            total: 0,
            serials: [],
          },
          'await listSerials coordChild must match the expected value (value withheld)',
        );
      }
    });

    it('list: non-existent station returns 0 rows, even for all-stations callers', async () => {
      for (const user of [admin, coordChild]) {
        expectSafeEqual(
          await listSerials(user, `station_id=${MISSING_STATION_ID}`),
          {
            total: 0,
            serials: [],
          },
          'await listSerials user must match the expected value (value withheld)',
        );
      }
    });

    it('list: parent station combines with another filter', async () => {
      expectSafeEqual(
        await listSerials(admin, `station_id=${parentId}&equipment_type=H68VL`),
        {
          total: 2,
          serials: ['TREE-3-GRANDCHILD', 'TREE-4-SIBLING'],
        },
        'await listSerials admin must match the expected value (value withheld)',
      );
    });

    it('export: parent station returns the same machines as the list', async () => {
      const exported = await exportSerials(admin, `station_id=${parentId}`);
      expectSafeEqual(
        exported,
        ['TREE-1-PARENT', 'TREE-2-CHILD', 'TREE-3-GRANDCHILD', 'TREE-4-SIBLING'],
        'exported must match the expected value (value withheld)',
      );
      expectSafeEqual(
        exported,
        (await listSerials(admin, `station_id=${parentId}`)).serials,
        'exported must match the expected value (value withheld)',
      );
    });

    it('export: caller scoped to a child station filtering by the parent gets only machines in own scope', async () => {
      expectSafeEqual(
        await exportSerials(coordChild, `station_id=${parentId}`),
        ['TREE-2-CHILD', 'TREE-3-GRANDCHILD'],
        'await exportSerials coordChild must match the expected value (value withheld)',
      );
    });

    it('export: out-of-scope or non-existent station returns 0 rows', async () => {
      expectSafeEqual(
        await exportSerials(coordChild, `station_id=${outsideId}`),
        [],
        'await exportSerials coordChild must match the expected value (value withheld)',
      );
      expectSafeEqual(
        await exportSerials(admin, `station_id=${MISSING_STATION_ID}`),
        [],
        'await exportSerials admin must match the expected value (value withheld)',
      );
    });

    it('[Hồi quy] list and export: caller without any station gets 0 rows when filtering by the parent', async () => {
      expectSafeEqual(
        await listSerials(coordNoStation, `station_id=${parentId}`),
        {
          total: 0,
          serials: [],
        },
        'await listSerials coordNoStation must match the expected value (value withheld)',
      );
      expectSafeEqual(
        await exportSerials(coordNoStation, `station_id=${parentId}`),
        [],
        'await exportSerials coordNoStation must match the expected value (value withheld)',
      );
    });

    it('[Hồi quy] list and export: an empty station_id keeps the caller scope unchanged', async () => {
      const all = [
        'TREE-1-PARENT',
        'TREE-2-CHILD',
        'TREE-3-GRANDCHILD',
        'TREE-4-SIBLING',
        'TREE-5-OUTSIDE',
      ];
      const own = ['TREE-2-CHILD', 'TREE-3-GRANDCHILD'];
      for (const [user, serials] of [
        [admin, all],
        [coordChild, own],
        [coordNoStation, []],
      ] as const) {
        expectSafeEqual(
          await listSerials(user, 'station_id='),
          { total: serials.length, serials },
          'await listSerials user must match the expected value (value withheld)',
        );
        expectSafeEqual(
          await exportSerials(user, 'station_id='),
          serials,
          'await exportSerials user must match the expected value (value withheld)',
        );
      }
    });

    it('[Hồi quy] export: parent station combines with equipment_type', async () => {
      expectSafeEqual(
        await exportSerials(admin, `station_id=${parentId}&equipment_type=H68VL`),
        ['TREE-3-GRANDCHILD', 'TREE-4-SIBLING'],
        'await exportSerials admin must match the expected value (value withheld)',
      );
    });
  },
);
