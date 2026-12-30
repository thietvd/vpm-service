import { asc, eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, stations } from '../../src/modules/m1-platform/schema.js';
import { raceWithAdvisoryLockBarrier } from '../helpers/advisory-race.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('M1 Stations & Cycle Protection (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let signerUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();
    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'stations.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'stations.coord',
      roleCodes: ['COORD'],
    });
    const cust = await insertTestCustomer(testApp.db);
    signerUser = await createAndLoginUser(testApp.db, server, {
      username: 'stations.signer',
      customer_id: cust.id,
      roleCodes: ['CUSTOMER_SIGNER'],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('creates station hierarchy, rejects self-parent and descendant cycles with 422 STATION_CYCLE, and filters GET /stations by scope in SQL', async () => {
    const server = testApp.app.getHttpServer();

    // Create HN -> HN-1 -> HN-1a (inactive), and HCM
    const hnRes = await request(server)
      .post('/api/v1/stations')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'HN', type: 'OPT', province: 'Hà Nội', city: 'Hà Nội', active: true });
    expect(hnRes.status).toBe(201);
    const hnBody = hnRes.body as { id: number; created_at: string };
    expect(hnBody.created_at).toMatch(/\+07:00$/);
    const hnId = hnBody.id;

    const hn1Res = await request(server)
      .post('/api/v1/stations')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ parent_id: hnId, name: 'HN-1', type: 'BRANCH', active: true });
    expect(hn1Res.status).toBe(201);
    const hn1Id = (hn1Res.body as { id: number }).id;

    const hn1aRes = await request(server)
      .post('/api/v1/stations')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ parent_id: hn1Id, name: 'HN-1a', type: 'BRANCH', active: false });
    expect(hn1aRes.status).toBe(201);
    const hn1aId = (hn1aRes.body as { id: number }).id;

    const hcmRes = await request(server)
      .post('/api/v1/stations')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'HCM', type: 'OPT', province: 'TP.HCM', city: 'TP.HCM', active: true });
    expect(hcmRes.status).toBe(201);
    const hcmId = (hcmRes.body as { id: number }).id;

    // Missing parent -> 404
    const missingParent = await request(server)
      .post('/api/v1/stations')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ parent_id: 999_999, name: 'Orphan', type: 'OPT' });
    expect(missingParent.status).toBe(404);
    expect(missingParent.body).toMatchObject({ code: 'NOT_FOUND' });

    // Setting parent of HN to HN-1a -> 422 STATION_CYCLE
    const hnVersion = await versionOf(testApp.db, 'station', hnId);
    const cycleRes = await request(server)
      .put(`/api/v1/stations/${hnId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        parent_id: hn1aId,
        name: 'HN',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Hà Nội',
        active: true,
        base_version: hnVersion,
      });
    expect(cycleRes.status).toBe(422);
    expect(cycleRes.body).toMatchObject({ code: 'STATION_CYCLE' });

    // Self-parent -> 422 STATION_CYCLE
    const selfCycleRes = await request(server)
      .put(`/api/v1/stations/${hnId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        parent_id: hnId,
        name: 'HN',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Hà Nội',
        active: true,
        base_version: hnVersion,
      });
    expect(selfCycleRes.status).toBe(422);
    expect(selfCycleRes.body).toMatchObject({ code: 'STATION_CYCLE' });

    // Internal user scoped to HN-1 calls GET /stations -> only sees HN-1 and HN-1a (ordered by id ASC)
    const engHn1 = await createAndLoginUser(testApp.db, server, {
      username: 'stations.eng.hn1',
      roleCodes: ['ENG'],
      stationIds: [hn1Id],
    });
    const scopedGet = await request(server).get('/api/v1/stations').set('Cookie', engHn1.cookie);
    expect(scopedGet.status).toBe(200);
    expect((scopedGet.body as Array<{ id: number }>).map((s) => s.id)).toEqual(
      [hn1Id, hn1aId].sort((a, b) => a - b),
    );

    // CUSTOMER_SIGNER calling GET /stations -> 403 FORBIDDEN (not an internal user)
    const signerGet = await request(server)
      .get('/api/v1/stations')
      .set('Cookie', signerUser.cookie);
    expect(signerGet.status).toBe(403);
    expect(signerGet.body).toMatchObject({ code: 'FORBIDDEN' });

    // COORD calling POST /stations and PUT /stations -> 403 FORBIDDEN
    const coordPost = await request(server)
      .post('/api/v1/stations')
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({ name: 'DN', type: 'OPT' });
    expect(coordPost.status).toBe(403);
    expect(coordPost.body).toMatchObject({ code: 'FORBIDDEN' });

    const coordPut = await request(server)
      .put(`/api/v1/stations/${hcmId}`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({ parent_id: null, name: 'HCM-2', type: 'OPT', active: true, base_version: 1 });
    expect(coordPut.status).toBe(403);

    // Audit log has station entries
    const stationAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'station'))
      .orderBy(asc(auditLog.id));
    expect(stationAudits.some((r) => r.entity_id === String(hnId) && r.field === 'name')).toBe(
      true,
    );
  });

  it('enforces station scope on station.manage writes for non-all_stations callers', async () => {
    const server = testApp.app.getHttpServer();

    // Create a custom role with station.manage
    const roleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'STATION_ADMIN_LOCAL',
        name_vi: 'Quản lý trạm cục bộ',
        name_en: 'Local Station Admin',
        permissions: ['station.manage'],
      });
    expect(roleRes.status).toBe(201);

    const dnParent = await insertTestStation(testApp.db, { name: 'DN-Parent', type: 'OPT' });
    const dn = await insertTestStation(testApp.db, {
      name: 'DN-Scope',
      type: 'BRANCH',
      parent_id: dnParent.id,
    });
    const ct = await insertTestStation(testApp.db, { name: 'CT-OutOfScope', type: 'OPT' });

    const localMgr = await createAndLoginUser(testApp.db, server, {
      username: 'stations.local.mgr',
      roleCodes: ['STATION_ADMIN_LOCAL'],
      stationIds: [dn.id],
    });

    // A11: Can edit name/active of root-of-scope station when parent_id is unchanged (even though parent is out of scope)
    const dnVersion = await versionOf(testApp.db, 'station', dn.id);
    const editSameParent = await request(server)
      .put(`/api/v1/stations/${dn.id}`)
      .set('Cookie', localMgr.cookie)
      .set('X-CSRF-Token', localMgr.csrfToken)
      .send({
        parent_id: dnParent.id,
        name: 'DN-Scope-Renamed',
        type: 'BRANCH',
        province: 'Đà Nẵng',
        city: 'Đà Nẵng',
        active: true,
        base_version: dnVersion,
      });
    expect(editSameParent.status).toBe(200);
    expect((editSameParent.body as { name: string; parent_id: number }).name).toBe(
      'DN-Scope-Renamed',
    );
    expect((editSameParent.body as { name: string; parent_id: number }).parent_id).toBe(
      dnParent.id,
    );

    // Cannot create root station without all_stations
    const rootRes = await request(server)
      .post('/api/v1/stations')
      .set('Cookie', localMgr.cookie)
      .set('X-CSRF-Token', localMgr.csrfToken)
      .send({ parent_id: null, name: 'RootAttempt', type: 'OPT' });
    expect(rootRes.status).toBe(403);

    // Cannot create child under out-of-scope station -> 404
    const outCreate = await request(server)
      .post('/api/v1/stations')
      .set('Cookie', localMgr.cookie)
      .set('X-CSRF-Token', localMgr.csrfToken)
      .send({ parent_id: ct.id, name: 'ChildOut', type: 'BRANCH' });
    expect(outCreate.status).toBe(404);

    // Can create child under in-scope station -> 201
    const inCreate = await request(server)
      .post('/api/v1/stations')
      .set('Cookie', localMgr.cookie)
      .set('X-CSRF-Token', localMgr.csrfToken)
      .send({ parent_id: dn.id, name: 'DN-Child', type: 'BRANCH' });
    expect(inCreate.status).toBe(201);
    const dnChildId = (inCreate.body as { id: number }).id;

    // Cannot edit out-of-scope station -> 404
    const outPut = await request(server)
      .put(`/api/v1/stations/${ct.id}`)
      .set('Cookie', localMgr.cookie)
      .set('X-CSRF-Token', localMgr.csrfToken)
      .send({ parent_id: null, name: 'CT-Hacked', type: 'OPT', active: true, base_version: 1 });
    expect(outPut.status).toBe(404);

    // Cannot move in-scope station under out-of-scope parent -> 404
    const dnChildVersion = (inCreate.body as { version: number }).version;
    const moveOut = await request(server)
      .put(`/api/v1/stations/${dnChildId}`)
      .set('Cookie', localMgr.cookie)
      .set('X-CSRF-Token', localMgr.csrfToken)
      .send({
        parent_id: ct.id,
        name: 'DN-Child',
        type: 'BRANCH',
        active: true,
        base_version: dnChildVersion,
      });
    expect(moveOut.status).toBe(404);
  });

  it('prevents concurrent parent_id updates from forming a cycle (STATION_CYCLE under advisory lock barrier)', async () => {
    const server = testApp.app.getHttpServer();

    const stA = await insertTestStation(testApp.db, { name: 'Race-A', type: 'OPT' });
    const stB = await insertTestStation(testApp.db, { name: 'Race-B', type: 'OPT' });

    const stAVersion = await versionOf(testApp.db, 'station', stA.id);
    const stBVersion = await versionOf(testApp.db, 'station', stB.id);
    const [resA, resB] = await raceWithAdvisoryLockBarrier(
      {
        db: testApp.db,
        lockKey: [1001, 0],
        checkSqlMarker: 'recursive ancestors',
      },
      () =>
        request(server)
          .put(`/api/v1/stations/${stA.id}`)
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            parent_id: stB.id,
            name: 'Race-A',
            type: 'OPT',
            active: true,
            base_version: stAVersion,
          }),
      () =>
        request(server)
          .put(`/api/v1/stations/${stB.id}`)
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            parent_id: stA.id,
            name: 'Race-B',
            type: 'OPT',
            active: true,
            base_version: stBVersion,
          }),
    );

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 422]);
    const rejected = resA.status === 422 ? resA : resB;
    expect(rejected.body).toMatchObject({ code: 'STATION_CYCLE' });

    // Verify DB has NO cycle (at least one of A, B still has parent_id = null)
    const rows = await testApp.db
      .select({ id: stations.id, parent_id: stations.parent_id })
      .from(stations)
      .where(inArray(stations.id, [stA.id, stB.id]))
      .orderBy(asc(stations.id));
    expect(rows).toHaveLength(2);
    const parentIds = rows.map((r) => r.parent_id);
    expect(parentIds).toContain(null);
  });
});
