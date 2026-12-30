import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createAdminUser, runCreateAdminCli } from '../../src/cli/create-admin.js';
import { AppLogger } from '../../src/common/mask-pii.js';
import { ADVISORY_LOCKS, extractRows } from '../../src/db/pg-utils.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import * as passwordModule from '../../src/modules/m1-platform/core/password.js';
import {
  auditLog,
  roles,
  userRoles,
  users,
  userSessions,
} from '../../src/modules/m1-platform/schema.js';
import {
  raceBlockerThenWaiterOnAdvisoryLock,
  raceWithAdvisoryLockBarrier,
} from '../helpers/advisory-race.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { extractSessionCookie } from '../helpers/test-user.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';

function hasNoPasswordHash(value: unknown): boolean {
  return value !== null && value !== undefined && !('password_hash' in Object(value));
}

describe(
  'M1 Users, Signer Rules, LAST_ADMIN, Scope, A1-A9 & CLI (e2e)',
  { timeout: 15_000 },
  () => {
    let testApp: TestApp;
    const capturedLogs: string[] = [];
    let adminUser: LoggedInTestUser;
    let coordUser: LoggedInTestUser;

    let hnId: number;
    let hn1Id: number;
    let hn1aId: number;
    let hcmId: number;

    beforeAll(async () => {
      const logger = new AppLogger('UsersE2ETest', {
        write: (line) => {
          capturedLogs.push(line);
        },
      });
      testApp = await createTestApp({ logger });
      const server = testApp.app.getHttpServer();

      const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
      const hn1 = await insertTestStation(testApp.db, {
        name: 'HN-1',
        type: 'BRANCH',
        parent_id: hn.id,
      });
      const hn1a = await insertTestStation(testApp.db, {
        name: 'HN-1a',
        type: 'BRANCH',
        parent_id: hn1.id,
      });
      const hcm = await insertTestStation(testApp.db, { name: 'HCM', type: 'OPT' });
      hnId = hn.id;
      hn1Id = hn1.id;
      hn1aId = hn1a.id;
      hcmId = hcm.id;

      adminUser = await createAndLoginUser(testApp.db, server, {
        username: 'users.admin.primary',
        full_name: 'Quản Trị Chính',
        all_stations: true,
        roleCodes: ['ADMIN'],
      });
      coordUser = await createAndLoginUser(testApp.db, server, {
        username: 'users.coord',
        full_name: 'Điều Phối HN',
        roleCodes: ['COORD'],
        stationIds: [hnId],
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      await testApp.close();
    });

    it('creates user with temp_password, forces password change, populates /me roles/permissions/stations, and never leaks password_hash or temp_password', async () => {
      const server = testApp.app.getHttpServer();

      const createRes = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: '  NV.KTV01 ',
          full_name: 'Nguyễn Kỹ Thuật',
          email: 'ktv01@example.com',
          phone: '0900000101',
          locale: 'vi',
          role_codes: ['COORD'],
          station_ids: [hn1Id],
          all_stations: false,
        });

      expect(createRes.status).toBe(201);
      const body = createRes.body as {
        user: Record<string, unknown> & { id: number; username: string };
        temp_password: string;
      };
      expect(typeof body.temp_password === 'string' && body.temp_password.length === 16).toBe(true);
      expect(hasNoPasswordHash(body.user)).toBe(true);
      const userRolesList = body.user['roles'];
      const userStationIds = body.user['station_ids'];
      expect(
        body.user['username'] === 'nv.ktv01' &&
          body.user['full_name'] === 'Nguyễn Kỹ Thuật' &&
          body.user['email'] === 'ktv01@example.com' &&
          body.user['phone'] === '0900000101' &&
          body.user['locale'] === 'vi' &&
          body.user['must_change_password'] === true &&
          body.user['locked'] === false &&
          body.user['all_stations'] === false &&
          Array.isArray(userRolesList) &&
          userRolesList.length === 1 &&
          userRolesList[0] === 'COORD' &&
          Array.isArray(userStationIds) &&
          userStationIds.length === 1 &&
          userStationIds[0] === hn1Id,
      ).toBe(true);
      expectSafe(
        typeof body.user['created_at'] === 'string' && /\+07:00$/.test(body.user['created_at']),
        'body.user[] must match the expected value (value withheld)',
      );

      // Login with temp_password
      const loginRes = await request(server)
        .post('/api/v1/auth/login')
        .send({ username: 'nv.ktv01', password: body.temp_password });
      expect(loginRes.status).toBe(200);
      const loginBody = loginRes.body as {
        user: {
          username: string;
          must_change_password: boolean;
          roles: string[];
          permissions: string[];
          stations: { all: boolean; ids: number[] };
        };
      };
      const expectedLoginStationIds = [hn1Id, hn1aId].sort((a, b) => a - b);
      expect(
        loginBody.user.username === 'nv.ktv01' &&
          loginBody.user.must_change_password === true &&
          Array.isArray(loginBody.user.roles) &&
          loginBody.user.roles.length === 1 &&
          loginBody.user.roles[0] === 'COORD' &&
          loginBody.user.stations.all === false &&
          Array.isArray(loginBody.user.stations.ids) &&
          loginBody.user.stations.ids.length === expectedLoginStationIds.length &&
          expectedLoginStationIds.every((id, idx) => loginBody.user.stations.ids[idx] === id),
      ).toBe(true);
      const expectedPermissions = [
        'team.view',
        'team.manage',
        'audit.view',
        'customer.view',
        'contact.manage',
        'equipment.view',
        'email.handle',
      ];
      expectSafeEqual(
        loginBody.user.permissions,
        expectedPermissions,
        'loginBody.user.permissions must match the expected value (value withheld)',
      );

      const { cookiePair } = extractSessionCookie(loginRes.headers['set-cookie']);

      // GET /me returns exact roles, permissions, inherited stations
      const meRes = await request(server).get('/api/v1/me').set('Cookie', cookiePair);
      expect(meRes.status).toBe(200);
      const me = meRes.body as typeof loginBody.user | null;
      const meMatches =
        isDeepStrictEqual(me?.roles, ['COORD']) &&
        isDeepStrictEqual(me?.permissions, expectedPermissions) &&
        me?.stations?.all === false &&
        isDeepStrictEqual(me.stations.ids, expectedLoginStationIds);
      expect(meMatches).toBe(true);

      // temp_password never appears in audit_log or application logs
      const userAudits = await testApp.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entity_id, String(body.user.id)))
        .orderBy(asc(auditLog.id));
      expect(userAudits.length).toBeGreaterThan(0);
      const pwAudit = userAudits.find((r) => r.field === 'password_hash');
      expect(pwAudit?.old_value === null && pwAudit.new_value === '***').toBe(true);
      expect(JSON.stringify(userAudits).includes(body.temp_password)).toBe(false);
      expect(capturedLogs.join('\n').includes(body.temp_password)).toBe(false);

      // Duplicate username -> 409 CONFLICT
      const dupRes = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'NV.KTV01',
          full_name: 'Duplicate',
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
        });
      expect(dupRes.status).toBe(409);
      expectSafeMatch(
        dupRes.body,
        { code: 'CONFLICT', details: { field: 'username' } },
        'dupRes body must match the expected value (body withheld)',
      );

      // A7: Internal user without CUSTOMER_SIGNER with all_stations=false and station_ids=[] -> 400 on POST and PUT
      const postNoStations = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'internal.nostation',
          full_name: 'Internal No Station',
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [],
          all_stations: false,
        });
      expect(postNoStations.status).toBe(400);
      expectSafeMatch(
        postNoStations.body,
        { code: 'VALIDATION_FAILED' },
        'postNoStations body must match the expected value (body withheld)',
      );

      const putNoStations = await request(server)
        .put(`/api/v1/users/${body.user.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: 'Nguyễn Kỹ Thuật',
          locale: 'vi',
          role_codes: ['COORD'],
          station_ids: [],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', body.user.id),
        });
      expect(putNoStations.status).toBe(400);
      expectSafeMatch(
        putNoStations.body,
        { code: 'VALIDATION_FAILED' },
        'putNoStations body must match the expected value (body withheld)',
      );
    });

    it('requires all_stations=true for every user holding ADMIN (422 ADMIN_REQUIRES_ALL_STATIONS)', async () => {
      const server = testApp.app.getHttpServer();
      const auditCount = async () => (await testApp.db.select().from(auditLog)).length;

      const before = await auditCount();
      const createLimited = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'admin.limited',
          full_name: 'Admin Limited',
          locale: 'vi',
          role_codes: ['ADMIN'],
          station_ids: [hnId],
          all_stations: false,
        });
      expect(createLimited.status).toBe(422);
      expectSafeMatch(
        createLimited.body,
        { code: 'ADMIN_REQUIRES_ALL_STATIONS' },
        'createLimited body must match the expected value (body withheld)',
      );
      const notCreated = await testApp.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, 'admin.limited'));
      expectSafeEqual(notCreated, [], 'rejected user create must leave no user row');
      expect(await auditCount()).toBe(before);

      const createGlobal = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'admin.global2',
          full_name: 'Admin Global Two',
          locale: 'vi',
          role_codes: ['ADMIN'],
          station_ids: [],
          all_stations: true,
        });
      expect(createGlobal.status).toBe(201);
      const adminId = (createGlobal.body as { user: { id: number } }).user.id;

      // Dropping all_stations while keeping ADMIN is rejected and changes nothing.
      const dropAll = await request(server)
        .put(`/api/v1/users/${adminId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: 'Admin Global Two',
          locale: 'vi',
          role_codes: ['ADMIN'],
          station_ids: [hnId],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', adminId),
        });
      expect(dropAll.status).toBe(422);
      expectSafeMatch(
        dropAll.body,
        { code: 'ADMIN_REQUIRES_ALL_STATIONS' },
        'dropAll body must match the expected value (body withheld)',
      );
      const [still] = await testApp.db
        .select({ all_stations: users.all_stations })
        .from(users)
        .where(eq(users.id, adminId));
      expect(still!.all_stations).toBe(true);

      // Promoting a station-scoped user to ADMIN without all_stations is rejected too.
      const eng = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'eng.promote',
          full_name: 'Eng Promote',
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
        })
        .expect(201);
      const engId = (eng.body as { user: { id: number } }).user.id;
      const promote = await request(server)
        .put(`/api/v1/users/${engId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: 'Eng Promote',
          locale: 'vi',
          role_codes: ['ENG', 'ADMIN'],
          station_ids: [hnId],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', engId),
        });
      expect(promote.status).toBe(422);
      expectSafeMatch(
        promote.body,
        { code: 'ADMIN_REQUIRES_ALL_STATIONS' },
        'promote body must match the expected value (body withheld)',
      );

      const promoteOk = await request(server)
        .put(`/api/v1/users/${engId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: 'Eng Promote',
          locale: 'vi',
          role_codes: ['ENG', 'ADMIN'],
          station_ids: [],
          all_stations: true,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', engId),
        });
      expect(promoteOk.status).toBe(200);

      // Leave adminUser as the only active ADMIN for the LAST_ADMIN tests below.
      for (const id of [adminId, engId]) {
        await request(server)
          .put(`/api/v1/users/${id}`)
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            full_name: id === adminId ? 'Admin Global Two' : 'Eng Promote',
            locale: 'vi',
            role_codes: ['ENG'],
            station_ids: [hnId],
            all_stations: false,
            locked: true,
            base_version: await versionOf(testApp.db, 'user', id),
          })
          .expect(200);
      }
    });

    it('enforces all CUSTOMER_SIGNER business rules (422)', async () => {
      const server = testApp.app.getHttpServer();

      const missingCustomer = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'signer.nocust',
          full_name: 'Signer No Customer',
          locale: 'vi',
          role_codes: ['CUSTOMER_SIGNER'],
          station_ids: [],
          all_stations: false,
        });
      expect(missingCustomer.status).toBe(422);
      expectSafeMatch(
        missingCustomer.body,
        { code: 'SIGNER_CUSTOMER_REQUIRED' },
        'missingCustomer body must match the expected value (body withheld)',
      );

      const withStations = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'signer.withst',
          full_name: 'Signer With Station',
          locale: 'vi',
          role_codes: ['CUSTOMER_SIGNER'],
          station_ids: [hnId],
          all_stations: false,
          customer_id: 10,
        });
      expect(withStations.status).toBe(422);
      expectSafeMatch(
        withStations.body,
        { code: 'SIGNER_NO_STATIONS' },
        'withStations body must match the expected value (body withheld)',
      );

      const withAllStations = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'signer.allst',
          full_name: 'Signer All Stations',
          locale: 'vi',
          role_codes: ['CUSTOMER_SIGNER'],
          station_ids: [],
          all_stations: true,
          customer_id: 10,
        });
      expect(withAllStations.status).toBe(422);
      expectSafeMatch(
        withAllStations.body,
        { code: 'SIGNER_NO_STATIONS' },
        'withAllStations body must match the expected value (body withheld)',
      );

      const multiRole = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'signer.combo',
          full_name: 'Signer Combo',
          locale: 'vi',
          role_codes: ['CUSTOMER_SIGNER', 'COORD'],
          station_ids: [],
          all_stations: false,
          customer_id: 10,
        });
      expect(multiRole.status).toBe(422);
      expectSafeMatch(
        multiRole.body,
        { code: 'SIGNER_ROLE_EXCLUSIVE' },
        'multiRole body must match the expected value (body withheld)',
      );

      const coordWithCust = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'coord.withcust',
          full_name: 'Coord With Customer',
          locale: 'vi',
          role_codes: ['COORD'],
          station_ids: [hnId],
          all_stations: false,
          customer_id: 10,
        });
      expect(coordWithCust.status).toBe(422);
      expectSafeMatch(
        coordWithCust.body,
        { code: 'CUSTOMER_ONLY_FOR_SIGNER' },
        'coordWithCust body must match the expected value (body withheld)',
      );

      const signerCust = await insertTestCustomer(testApp.db, { name: 'Signer Bank' });
      const validSigner = await request(server)
        .post('/api/v1/users')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          username: 'signer.valid',
          full_name: 'Bank Signer Valid',
          locale: 'vi',
          role_codes: ['CUSTOMER_SIGNER'],
          station_ids: [],
          all_stations: false,
          customer_id: signerCust.id,
        });
      expect(validSigner.status).toBe(201);
      expectSafeMatch(
        (validSigner.body as { user: Record<string, unknown> }).user,
        {
          roles: ['CUSTOMER_SIGNER'],
          customer_id: signerCust.id,
          station_ids: [],
          all_stations: false,
        },
        'validSigner body must match the expected value (body withheld)',
      );
    });

    it('revokes sessions on reset-password (with strict empty body A9) and lock, masks password_hash, and never leaks temp_password', async () => {
      const server = testApp.app.getHttpServer();

      const target = await createAndLoginUser(testApp.db, server, {
        username: 'users.reset.target',
        full_name: 'Target Reset',
        roleCodes: ['ENG'],
        stationIds: [hnId],
      });

      // A9: Extra keys in reset-password body -> 400 VALIDATION_FAILED without revoking session
      const badBodyReset = await request(server)
        .post(`/api/v1/users/${target.id}/reset-password`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({ extra: 1 });
      expect(badBodyReset.status).toBe(400);
      expectSafeMatch(
        badBodyReset.body,
        { code: 'VALIDATION_FAILED' },
        'badBodyReset body must match the expected value (body withheld)',
      );

      // Target's session is still valid after rejected reset
      expect((await request(server).get('/api/v1/me').set('Cookie', target.cookie)).status).toBe(
        200,
      );

      // Simulate temporary login lockout after session was created
      await testApp.db
        .update(users)
        .set({
          failed_login_count: 3,
          locked_until: new Date(Date.now() + 10 * 60_000),
        })
        .where(eq(users.id, target.id));

      // A9: Explicit empty JSON object {} -> 200
      const resetRes = await request(server)
        .post(`/api/v1/users/${target.id}/reset-password`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({});
      expect(resetRes.status).toBe(200);
      const { temp_password } = resetRes.body as { temp_password: string };
      expect(typeof temp_password === 'string' && temp_password.length === 16).toBe(true);

      // Old session immediately gets 401
      const oldSessionRes = await request(server).get('/api/v1/me').set('Cookie', target.cookie);
      expect(oldSessionRes.status).toBe(401);
      expectSafeMatch(
        oldSessionRes.body,
        { code: 'UNAUTHENTICATED' },
        'oldSessionRes body must match the expected value (body withheld)',
      );

      // DB flags updated and audit_log masked
      const [dbTarget] = await testApp.db
        .select()
        .from(users)
        .where(eq(users.id, target.id))
        .limit(1);
      expect(dbTarget?.must_change_password).toBe(true);
      expect(dbTarget?.failed_login_count).toBe(0);
      expectSafe(
        Object.is(dbTarget?.locked_until, null),
        'dbTarget.locked_until must match the expected value (value withheld)',
      );

      const audits = await testApp.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entity_id, String(target.id)))
        .orderBy(asc(auditLog.id));
      const pwAudit = audits.find((r) => r.field === 'password_hash');
      expect(pwAudit?.old_value === '***' && pwAudit.new_value === '***').toBe(true);
      expect(JSON.stringify(audits).includes(temp_password)).toBe(false);
      expect(capturedLogs.join('\n').includes(temp_password)).toBe(false);

      // Login again with new temp_password -> works, then lock user -> session revoked
      const relogin = await request(server)
        .post('/api/v1/auth/login')
        .send({ username: target.username, password: temp_password });
      expect(relogin.status).toBe(200);
      const newCookie = extractSessionCookie(relogin.headers['set-cookie']).cookiePair;

      const lockRes = await request(server)
        .put(`/api/v1/users/${target.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: 'Target Reset',
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
          locked: true,
          base_version: await versionOf(testApp.db, 'user', target.id),
        });
      expect(lockRes.status).toBe(200);
      expect(hasNoPasswordHash(lockRes.body)).toBe(true);
      expect((lockRes.body as { locked: boolean }).locked).toBe(true);

      const afterLockMe = await request(server).get('/api/v1/me').set('Cookie', newCookie);
      expect(afterLockMe.status).toBe(401);

      // A9: Sending no body at all to reset-password -> also 200
      const resetNoBody = await request(server)
        .post(`/api/v1/users/${target.id}/reset-password`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken);
      expect(resetNoBody.status).toBe(200);
    });

    it('blocks removing ADMIN role or locking the last active ADMIN (422 LAST_ADMIN) including under concurrent real ADMIN requests (A12)', async () => {
      const server = testApp.app.getHttpServer();

      const removeRoleRes = await request(server)
        .put(`/api/v1/users/${adminUser.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: adminUser.full_name,
          locale: 'vi',
          role_codes: ['COORD'],
          station_ids: [],
          all_stations: true,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', adminUser.id),
        });
      expect(removeRoleRes.status).toBe(422);
      expectSafeMatch(
        removeRoleRes.body,
        { code: 'LAST_ADMIN' },
        'removeRoleRes body must match the expected value (body withheld)',
      );

      const lockLastRes = await request(server)
        .put(`/api/v1/users/${adminUser.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: adminUser.full_name,
          locale: 'vi',
          role_codes: ['ADMIN'],
          station_ids: [],
          all_stations: true,
          locked: true,
          base_version: await versionOf(testApp.db, 'user', adminUser.id),
        });
      expect(lockLastRes.status).toBe(422);
      expectSafeMatch(
        lockLastRes.body,
        { code: 'LAST_ADMIN' },
        'lockLastRes body must match the expected value (body withheld)',
      );

      // Create a second real ADMIN; both concurrently attempt to self-demote so neither revokes the other's
      // permission before entering the transaction. Advisory lock serializes them: one gets 200, one gets 422.
      const secondAdmin = await createAndLoginUser(testApp.db, server, {
        username: 'users.admin.second',
        full_name: 'Quản Trị Phụ',
        all_stations: true,
        roleCodes: ['ADMIN'],
      });

      let survivingAdmin: LoggedInTestUser = adminUser;
      try {
        const adminUserVersion = await versionOf(testApp.db, 'user', adminUser.id);
        const secondAdminVersion = await versionOf(testApp.db, 'user', secondAdmin.id);
        const [res1, res2] = await raceWithAdvisoryLockBarrier(
          {
            db: testApp.db,
            lockKey: [1001, 0],
            checkSqlMarker: "r.code = 'admin'",
          },
          () =>
            request(server)
              .put(`/api/v1/users/${adminUser.id}`)
              .set('Cookie', adminUser.cookie)
              .set('X-CSRF-Token', adminUser.csrfToken)
              .send({
                full_name: adminUser.full_name,
                locale: 'vi',
                role_codes: ['COORD'],
                station_ids: [],
                all_stations: true,
                locked: false,
                base_version: adminUserVersion,
              }),
          () =>
            request(server)
              .put(`/api/v1/users/${secondAdmin.id}`)
              .set('Cookie', secondAdmin.cookie)
              .set('X-CSRF-Token', secondAdmin.csrfToken)
              .send({
                full_name: secondAdmin.full_name,
                locale: 'vi',
                role_codes: ['COORD'],
                station_ids: [],
                all_stations: true,
                locked: false,
                base_version: secondAdminVersion,
              }),
        );

        const statuses = [res1.status, res2.status].sort((a, b) => a - b);
        expect(statuses).toEqual([200, 422]);
        const rejected = res1.status === 422 ? res1 : res2;
        expectSafeMatch(
          rejected.body,
          { code: 'LAST_ADMIN' },
          'rejected body must match the expected value (body withheld)',
        );
        survivingAdmin = res1.status === 422 ? adminUser : secondAdmin;

        const [adminRole] = await testApp.db
          .select()
          .from(roles)
          .where(eq(roles.code, 'ADMIN'))
          .limit(1);
        const adminLinks = await testApp.db
          .select({ id: users.id })
          .from(users)
          .innerJoin(userRoles, eq(userRoles.user_id, users.id))
          .where(eq(userRoles.role_id, adminRole!.id));
        const adminRows = await testApp.db
          .select({ id: users.id, locked: users.locked })
          .from(users)
          .where(
            inArray(
              users.id,
              adminLinks.map((a) => a.id),
            ),
          );
        expect(adminRows.filter((u) => !u.locked).length).toBe(1);
      } finally {
        // Restore adminUser as sole active ADMIN for subsequent tests
        if (survivingAdmin.id !== adminUser.id) {
          await request(server)
            .put(`/api/v1/users/${adminUser.id}`)
            .set('Cookie', survivingAdmin.cookie)
            .set('X-CSRF-Token', survivingAdmin.csrfToken)
            .send({
              full_name: adminUser.full_name,
              locale: 'vi',
              role_codes: ['ADMIN'],
              station_ids: [],
              all_stations: true,
              locked: false,
              base_version: await versionOf(testApp.db, 'user', adminUser.id),
            });
        }
        await request(server)
          .put(`/api/v1/users/${secondAdmin.id}`)
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            full_name: secondAdmin.full_name,
            locale: 'vi',
            role_codes: ['COORD'],
            station_ids: [hnId],
            all_stations: false,
            locked: false,
            base_version: await versionOf(testApp.db, 'user', secondAdmin.id),
          });
      }
    });

    it('enforces A1 (block ADMIN takeover), A2 (role subset), A5 (no Argon2 on 403/404), A13 & B2 (404 out-of-scope station_id)', async () => {
      const server = testApp.app.getHttpServer();

      // COORD cannot access /users
      const coordGet = await request(server).get('/api/v1/users').set('Cookie', coordUser.cookie);
      expect(coordGet.status).toBe(403);
      expectSafeMatch(
        coordGet.body,
        { code: 'FORBIDDEN' },
        'coordGet body must match the expected value (body withheld)',
      );

      // Create custom roles:
      // - USER_MGR_LOCAL (user.manage only)
      // - SETTINGS_ROLE (settings.manage — caller does NOT have this permission)
      // - VIEWER_ROLE (no extra perms — subset of USER_MGR_LOCAL)
      for (const r of [
        {
          code: 'USER_MGR_LOCAL',
          name_vi: 'Quản lý người dùng trạm',
          name_en: 'Local User Manager',
          permissions: ['user.manage'],
        },
        {
          code: 'SETTINGS_ROLE',
          name_vi: 'Cấu hình',
          name_en: 'Settings Role',
          permissions: ['settings.manage'],
        },
        {
          code: 'ROLE_MGR_PEER',
          name_vi: 'Quản lý vai trò',
          name_en: 'Role Manager Peer',
          permissions: ['role.manage'],
        },
      ]) {
        const res = await request(server)
          .post('/api/v1/roles')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send(r);
        expect(res.status).toBe(201);
      }

      const localMgr = await createAndLoginUser(testApp.db, server, {
        username: 'users.local.mgr',
        full_name: 'Local Manager HN1',
        roleCodes: ['USER_MGR_LOCAL'],
        stationIds: [hn1Id],
      });
      const globalNonAdminMgr = await createAndLoginUser(testApp.db, server, {
        username: 'users.global.nonadmin',
        full_name: 'Global Non-Admin Manager',
        all_stations: true,
        roleCodes: ['USER_MGR_LOCAL'],
      });
      // An ADMIN user assigned directly to HN-1a (even inside localMgr's station tree!)
      const scopedAdmin = await createAndLoginUser(testApp.db, server, {
        username: 'users.admin.in.hn1a',
        full_name: 'Admin In HN1a',
        all_stations: false,
        roleCodes: ['ADMIN'],
        stationIds: [hn1aId],
      });
      const inScopeEng = await createAndLoginUser(testApp.db, server, {
        username: 'users.eng.hn1a',
        full_name: 'KTV Chi Nhánh 1a',
        roleCodes: ['ENG'],
        stationIds: [hn1aId],
      });
      // C3: Same-station user with custom role containing role.manage (which localMgr lacks)
      const sameStationHigherPerm = await createAndLoginUser(testApp.db, server, {
        username: 'users.rolemgr.hn1a',
        full_name: 'Role Manager HN1a',
        roleCodes: ['ROLE_MGR_PEER'],
        stationIds: [hn1aId],
      });
      const outScopeEng = await createAndLoginUser(testApp.db, server, {
        username: 'users.eng.hcm',
        full_name: 'KTV HCM',
        roleCodes: ['ENG'],
        stationIds: [hcmId],
      });

      // A1 + C3 + C5: Narrow-scope & global non-ADMIN managers NEVER see ADMINs or users with permissions outside caller's set; no password_hash in items
      const localList = await request(server).get('/api/v1/users').set('Cookie', localMgr.cookie);
      expect(localList.status).toBe(200);
      const localBody = localList.body as {
        total: number;
        items: Array<Record<string, unknown> & { id: number }>;
      };
      const localIds = localBody.items.map((u) => u.id);
      expectSafe(
        localIds.includes(localMgr.id),
        'localIds must match the expected value (value withheld)',
      );
      expectSafe(
        localIds.includes(inScopeEng.id),
        'localIds must match the expected value (value withheld)',
      );
      expectSafe(
        !localIds.includes(outScopeEng.id),
        'localIds must match the expected value (value withheld)',
      );
      expectSafe(
        !localIds.includes(adminUser.id),
        'localIds must match the expected value (value withheld)',
      );
      expectSafe(
        !localIds.includes(scopedAdmin.id),
        'localIds must match the expected value (value withheld)',
      );
      expectSafe(
        !localIds.includes(sameStationHigherPerm.id),
        'localIds must match the expected value (value withheld)',
      );
      expectSafe(
        !localIds.includes(coordUser.id),
        'localIds must match the expected value (value withheld)',
      );
      expect(localBody.total).toBe(localBody.items.length);
      for (const item of localBody.items) {
        expect(hasNoPasswordHash(item)).toBe(true);
      }

      const globalList = await request(server)
        .get('/api/v1/users')
        .set('Cookie', globalNonAdminMgr.cookie);
      expect(globalList.status).toBe(200);
      const globalItems = (
        globalList.body as { items: Array<Record<string, unknown> & { id: number }> }
      ).items;
      const globalIds = globalItems.map((u) => u.id);
      expectSafe(
        !globalIds.includes(adminUser.id),
        'globalIds must match the expected value (value withheld)',
      );
      expectSafe(
        !globalIds.includes(scopedAdmin.id),
        'globalIds must match the expected value (value withheld)',
      );
      expectSafe(
        !globalIds.includes(sameStationHigherPerm.id),
        'globalIds must match the expected value (value withheld)',
      );
      for (const item of globalItems) {
        expect(hasNoPasswordHash(item)).toBe(true);
      }

      // A1 + A5: Narrow-scope manager resetting/reading/editing ADMIN in scope -> 404 without calling hashPassword
      // Read before counting queries: the counts below must only cover the requests.
      const scopedAdminVersion = await versionOf(testApp.db, 'user', scopedAdmin.id);
      const sameStationHigherPermVersion = await versionOf(
        testApp.db,
        'user',
        sameStationHigherPerm.id,
      );
      const outScopeEngVersion = await versionOf(testApp.db, 'user', outScopeEng.id);
      const hashSpy = vi.spyOn(passwordModule, 'hashPassword');
      const queries = vi.spyOn(PgDialect.prototype, 'sqlToQuery');
      const queryCount = () => {
        const count = queries.mock.calls.length;
        queries.mockClear();
        return count;
      };
      expect(
        (
          await request(server)
            .get(`/api/v1/users/${scopedAdmin.id}`)
            .set('Cookie', localMgr.cookie)
        ).status,
      ).toBe(404);
      const adminGetCount = queryCount();
      expect(
        (
          await request(server)
            .put(`/api/v1/users/${scopedAdmin.id}`)
            .set('Cookie', localMgr.cookie)
            .set('X-CSRF-Token', localMgr.csrfToken)
            .send({
              full_name: 'Hijacked',
              locale: 'vi',
              role_codes: ['ENG'],
              station_ids: [hn1aId],
              all_stations: false,
              locked: false,
              base_version: scopedAdminVersion,
            })
        ).status,
      ).toBe(404);
      const adminPutCount = queryCount();
      expect(
        (
          await request(server)
            .post(`/api/v1/users/${scopedAdmin.id}/reset-password`)
            .set('Cookie', localMgr.cookie)
            .set('X-CSRF-Token', localMgr.csrfToken)
        ).status,
      ).toBe(404);
      const adminResetCount = queryCount();
      expect(adminGetCount).toBeGreaterThan(0);
      expect(hashSpy.mock.calls.length).toBe(0);

      // C3 + A5: Narrow-scope manager (lacking role.manage) targeting same-station user with role.manage -> 404 without Argon2
      expect(
        (
          await request(server)
            .get(`/api/v1/users/${sameStationHigherPerm.id}`)
            .set('Cookie', localMgr.cookie)
        ).status,
      ).toBe(404);
      expect(queryCount()).toBe(adminGetCount);
      expect(
        (
          await request(server)
            .put(`/api/v1/users/${sameStationHigherPerm.id}`)
            .set('Cookie', localMgr.cookie)
            .set('X-CSRF-Token', localMgr.csrfToken)
            .send({
              full_name: 'Hijack RoleMgr',
              locale: 'vi',
              role_codes: ['ENG'],
              station_ids: [hn1aId],
              all_stations: false,
              locked: false,
              base_version: sameStationHigherPermVersion,
            })
        ).status,
      ).toBe(404);
      expect(queryCount()).toBe(adminPutCount);
      expect(
        (
          await request(server)
            .post(`/api/v1/users/${sameStationHigherPerm.id}/reset-password`)
            .set('Cookie', localMgr.cookie)
            .set('X-CSRF-Token', localMgr.csrfToken)
        ).status,
      ).toBe(404);
      expect(queryCount()).toBe(adminResetCount);
      expect(hashSpy.mock.calls.length).toBe(0);

      // A13: Out-of-scope GET, PUT, reset-password -> 404 (no hashPassword)
      expect(
        (
          await request(server)
            .get(`/api/v1/users/${outScopeEng.id}`)
            .set('Cookie', localMgr.cookie)
        ).status,
      ).toBe(404);
      expect(queryCount()).toBe(adminGetCount);
      expect(
        (
          await request(server)
            .put(`/api/v1/users/${outScopeEng.id}`)
            .set('Cookie', localMgr.cookie)
            .set('X-CSRF-Token', localMgr.csrfToken)
            .send({
              full_name: 'Out Edit',
              locale: 'vi',
              role_codes: ['ENG'],
              station_ids: [hn1aId],
              all_stations: false,
              locked: false,
              base_version: outScopeEngVersion,
            })
        ).status,
      ).toBe(404);
      expect(queryCount()).toBe(adminPutCount);
      expect(
        (
          await request(server)
            .post(`/api/v1/users/${outScopeEng.id}/reset-password`)
            .set('Cookie', localMgr.cookie)
            .set('X-CSRF-Token', localMgr.csrfToken)
        ).status,
      ).toBe(404);
      expect(queryCount()).toBe(adminResetCount);
      queries.mockRestore();
      expect(hashSpy.mock.calls.length).toBe(0);

      // A13: Valid PUT /users in-scope -> 200
      const validInScopePut = await request(server)
        .put(`/api/v1/users/${inScopeEng.id}`)
        .set('Cookie', localMgr.cookie)
        .set('X-CSRF-Token', localMgr.csrfToken)
        .send({
          full_name: 'KTV Chi Nhánh 1a Updated',
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hn1aId],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', inScopeEng.id),
        });
      expect(validInScopePut.status).toBe(200);
      expectSafe(
        (validInScopePut.body as { full_name: string }).full_name === 'KTV Chi Nhánh 1a Updated',
        'PUT /users response must return the updated full_name',
      );

      // A13 + A5: Every 403 branch of narrow-scope caller (all_stations: true, ADMIN, CUSTOMER_SIGNER) + out-of-scope station 404
      const narrowBranches = [
        {
          payload: {
            username: 'narrow.allst',
            full_name: 'Narrow AllSt',
            locale: 'vi',
            role_codes: ['ENG'],
            station_ids: [],
            all_stations: true,
          },
          expected: 403,
        },
        {
          payload: {
            username: 'narrow.admin',
            full_name: 'Narrow Admin',
            locale: 'vi',
            role_codes: ['ADMIN'],
            station_ids: [hn1aId],
            all_stations: false,
          },
          expected: 403,
        },
        {
          payload: {
            username: 'narrow.signer',
            full_name: 'Narrow Signer',
            locale: 'vi',
            role_codes: ['CUSTOMER_SIGNER'],
            station_ids: [],
            all_stations: false,
            customer_id: 10,
          },
          expected: 403,
        },
        {
          payload: {
            username: 'narrow.outst',
            full_name: 'Narrow OutSt',
            locale: 'vi',
            role_codes: ['ENG'],
            station_ids: [hcmId],
            all_stations: false,
          },
          expected: 404,
        },
      ];
      for (const branch of narrowBranches) {
        const res = await request(server)
          .post('/api/v1/users')
          .set('Cookie', localMgr.cookie)
          .set('X-CSRF-Token', localMgr.csrfToken)
          .send(branch.payload);
        expect(res.status).toBe(branch.expected);
      }
      expect(hashSpy.mock.calls.length).toBe(0);

      // A2 + A5: Global non-ADMIN manager trying to grant ADMIN to self -> 403
      const selfAddAdmin = await request(server)
        .put(`/api/v1/users/${globalNonAdminMgr.id}`)
        .set('Cookie', globalNonAdminMgr.cookie)
        .set('X-CSRF-Token', globalNonAdminMgr.csrfToken)
        .send({
          full_name: globalNonAdminMgr.full_name,
          locale: 'vi',
          role_codes: ['USER_MGR_LOCAL', 'ADMIN'],
          station_ids: [],
          all_stations: true,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', globalNonAdminMgr.id),
        });
      expect(selfAddAdmin.status).toBe(403);
      expectSafeMatch(
        selfAddAdmin.body,
        { code: 'FORBIDDEN' },
        'selfAddAdmin body must match the expected value (body withheld)',
      );

      // A2 + A5: Non-ADMIN manager trying to assign SETTINGS_ROLE (has settings.manage which caller lacks) -> 403 without Argon2
      const postEscalateRole = await request(server)
        .post('/api/v1/users')
        .set('Cookie', globalNonAdminMgr.cookie)
        .set('X-CSRF-Token', globalNonAdminMgr.csrfToken)
        .send({
          username: 'escalate.settings',
          full_name: 'Escalate Settings',
          locale: 'vi',
          role_codes: ['SETTINGS_ROLE'],
          station_ids: [hn1aId],
          all_stations: false,
        });
      expect(postEscalateRole.status).toBe(403);
      expectSafeMatch(
        postEscalateRole.body,
        { code: 'FORBIDDEN' },
        'postEscalateRole body must match the expected value (body withheld)',
      );
      expect(hashSpy.mock.calls.length).toBe(0);

      const putEscalateRole = await request(server)
        .put(`/api/v1/users/${inScopeEng.id}`)
        .set('Cookie', globalNonAdminMgr.cookie)
        .set('X-CSRF-Token', globalNonAdminMgr.csrfToken)
        .send({
          full_name: 'KTV Chi Nhánh 1a Updated',
          locale: 'vi',
          role_codes: ['ENG', 'SETTINGS_ROLE'],
          station_ids: [hn1aId],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', inScopeEng.id),
        });
      expect(putEscalateRole.status).toBe(403);
      expectSafeMatch(
        putEscalateRole.body,
        { code: 'FORBIDDEN' },
        'putEscalateRole body must match the expected value (body withheld)',
      );

      // B2: GET /users?station_id=X with out-of-scope or non-existent station -> 404
      expect(
        (
          await request(server)
            .get(`/api/v1/users?station_id=${hcmId}`)
            .set('Cookie', localMgr.cookie)
        ).status,
      ).toBe(404);
      expect(
        (
          await request(server)
            .get('/api/v1/users?station_id=999999')
            .set('Cookie', adminUser.cookie)
        ).status,
      ).toBe(404);

      // A13 + C5: GET /users?station_id=HN finds user directly assigned to HN-1a (verifies total and items)
      const byHnSubtree = await request(server)
        .get(`/api/v1/users?station_id=${hnId}`)
        .set('Cookie', adminUser.cookie);
      expect(byHnSubtree.status).toBe(200);
      const hnSubBody = byHnSubtree.body as {
        total: number;
        items: Array<Record<string, unknown> & { id: number }>;
      };
      expectSafe(
        hnSubBody.items.map((u) => u.id).includes(inScopeEng.id),
        'hnSubBody.items.map u must match the expected value (value withheld)',
      );
      expectSafe(
        !hnSubBody.items.map((u) => u.id).includes(outScopeEng.id),
        'hnSubBody.items.map u must match the expected value (value withheld)',
      );
      expect(hnSubBody.total).toBe(hnSubBody.items.length);
      for (const item of hnSubBody.items) {
        expect(hasNoPasswordHash(item)).toBe(true);
      }

      // C5: GET /users?station_id=HCM returns exactly the single HCM user
      const byHcm = await request(server)
        .get(`/api/v1/users?station_id=${hcmId}`)
        .set('Cookie', adminUser.cookie);
      expect(byHcm.status).toBe(200);
      const hcmBody = byHcm.body as {
        total: number;
        items: Array<Record<string, unknown> & { id: number }>;
      };
      expect(hcmBody.total).toBe(1);
      expectSafeEqual(
        hcmBody.items.map((u) => u.id),
        [outScopeEng.id],
        'hcmBody.items.map u must match the expected value (value withheld)',
      );
      expect(hasNoPasswordHash(hcmBody.items[0])).toBe(true);

      // Query filters: q, role, locked, wildcard escape
      const byQuery = await request(server)
        .get('/api/v1/users?q=hn1a&role=ENG&locked=false')
        .set('Cookie', adminUser.cookie);
      expect(byQuery.status).toBe(200);
      expectSafeEqual(
        (byQuery.body as { items: Array<{ id: number }> }).items.map((u) => u.id),
        [inScopeEng.id],
        'byQuery.body.items.map u must match the expected value (value withheld)',
      );

      const pctQuery = await request(server)
        .get('/api/v1/users?q=%25')
        .set('Cookie', adminUser.cookie);
      expect(pctQuery.status).toBe(200);
      expect((pctQuery.body as { total: number }).total).toBe(0);

      // Cleanup scopedAdmin so only adminUser stays active ADMIN
      await request(server)
        .put(`/api/v1/users/${scopedAdmin.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: scopedAdmin.full_name,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hn1aId],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', scopedAdmin.id),
        });
    });

    it('rechecks C3 after hashing when the reset target gains a role while waiting for RBAC_ADMIN', async () => {
      const server = testApp.app.getHttpServer();
      await request(server)
        .post('/api/v1/roles')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          code: 'C3_LOCAL_MANAGER',
          name_vi: 'Quản lý C3',
          name_en: 'C3 Local Manager',
          permissions: ['user.manage'],
        })
        .expect(201);
      const manager = await createAndLoginUser(testApp.db, server, {
        username: 'c3.manager',
        roleCodes: ['C3_LOCAL_MANAGER'],
        stationIds: [hn1Id],
      });
      const target = await createAndLoginUser(testApp.db, server, {
        username: 'c3.target',
        roleCodes: ['ENG'],
        stationIds: [hn1Id],
      });
      const readPassword = async () => {
        const [row] = await testApp.db
          .select({ hash: users.password_hash })
          .from(users)
          .where(eq(users.id, target.id));
        return row!.hash;
      };
      const targetVersion = await versionOf(testApp.db, 'user', target.id);
      const before = await readPassword();
      // Only the role set changes. TEAM_LEAD adds team.view, absent from C3_LOCAL_MANAGER.
      const promote = () =>
        request(server)
          .put(`/api/v1/users/${target.id}`)
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            full_name: target.full_name,
            locale: 'vi',
            role_codes: ['ENG', 'TEAM_LEAD'],
            station_ids: [hn1Id],
            all_stations: false,
            locked: false,
            base_version: targetVersion,
          })
          .expect(200);
      const reset = () =>
        request(server)
          .post(`/api/v1/users/${target.id}/reset-password`)
          .set('Cookie', manager.cookie)
          .set('X-CSRF-Token', manager.csrfToken);
      const hash = passwordModule.hashPassword;
      const hashSpy = vi.spyOn(passwordModule, 'hashPassword');
      if (!process.env['TEST_DATABASE_URL']) {
        // PGlite has a single connection. Commit the promotion between hashing and the write tx.
        hashSpy.mockImplementationOnce(async (plain) => {
          const result = await hash(plain);
          await promote();
          return result;
        });
      }
      const response = process.env['TEST_DATABASE_URL']
        ? (
            await raceBlockerThenWaiterOnAdvisoryLock(
              { db: testApp.db, lockKey: ADVISORY_LOCKS.RBAC_ADMIN },
              promote,
              reset,
            )
          ).waiterResult
        : await reset();
      expect(hashSpy.mock.calls.length).toBe(1);
      expect(response.status).toBe(404);
      expectSafeMatch(
        response.body,
        { code: 'NOT_FOUND' },
        'response body must match the expected value (body withheld)',
      );
      expect((await readPassword()) === before).toBe(true);
      const audit = await testApp.db
        .select({ field: auditLog.field })
        .from(auditLog)
        .where(and(eq(auditLog.entity, 'user'), eq(auditLog.entity_id, String(target.id))));
      expectSafe(
        isDeepStrictEqual(audit, [{ field: 'roles' }]),
        'only the change of the roles may be audited',
      );
    });

    it.runIf(process.env['TEST_DATABASE_URL']).each(['lock', 'reset'])(
      'rejects %s if the caller expires while blocked on the target session (M4)',
      async (action) => {
        const server = testApp.app.getHttpServer();
        const target = await createAndLoginUser(testApp.db, server, {
          username: `m4.${action}`,
          roleCodes: ['ENG'],
          stationIds: [hn1Id],
        });
        const [caller] = await testApp.db
          .select({ expires: userSessions.expires_at })
          .from(userSessions)
          .where(eq(userSessions.user_id, adminUser.id));
        const targetVersion = await versionOf(testApp.db, 'user', target.id);
        const url = `/api/v1/users/${target.id}`;
        const write =
          action === 'reset'
            ? request(server).post(`${url}/reset-password`)
            : request(server)
                .put(url)
                .send({
                  full_name: target.full_name,
                  locale: 'vi',
                  role_codes: ['ENG'],
                  station_ids: [hn1Id],
                  all_stations: false,
                  locked: true,
                  base_version: targetVersion,
                });
        write.set('Cookie', adminUser.cookie).set('X-CSRF-Token', adminUser.csrfToken);
        const pending = await testApp.db.transaction(async (tx) => {
          // Hold only the row a concurrent logout would update.
          await tx
            .select({ id: userSessions.id })
            .from(userSessions)
            .where(eq(userSessions.user_id, target.id))
            .for('update');
          const response = Promise.resolve(write);
          // `vi.waitFor` retries whatever the callback throws, so a failed query is kept here and
          // rethrown after it: only "no waiter yet" is polled again.
          let pollError: Error | undefined;
          await vi.waitFor(
            async () => {
              let blocked: unknown;
              try {
                blocked = await tx.execute(sql`
                  SELECT 1 FROM pg_locks
                  WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
                  LIMIT 1
                `);
              } catch (err) {
                pollError = err instanceof Error ? err : new Error(String(err));
                return;
              }
              if (!extractRows(blocked).length) {
                throw new Error('Write never waited for the target session');
              }
            },
            { timeout: 5000, interval: 15 },
          );
          if (pollError) {
            throw pollError;
          }
          vi.spyOn(Date, 'now').mockReturnValue(caller!.expires.getTime() + 1);
          return { response };
        });
        const response = await pending.response;
        expect(response.status).toBe(401);
        expectSafeMatch(
          response.body,
          { code: 'UNAUTHENTICATED' },
          'response body must match the expected value (body withheld)',
        );
        const [state] = await testApp.db
          .select({
            locked: users.locked,
            mustChange: users.must_change_password,
            revoked: userSessions.revoked_at,
          })
          .from(users)
          .innerJoin(userSessions, eq(userSessions.user_id, users.id))
          .where(eq(users.id, target.id));
        expectSafeEqual(
          state,
          { locked: false, mustChange: false, revoked: null },
          'state must match the expected value (value withheld)',
        );
      },
    );

    it('serializes admin writes on RBAC_ADMIN lock: C2 caller lock/perm revoke and C1 PUT /roles vs POST /users (pg_locks barrier)', async () => {
      const server = testApp.app.getHttpServer();

      const roleRes = await request(server)
        .post('/api/v1/roles')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          code: 'C2_BARRIER_MGR',
          name_vi: 'Quản lý C2',
          name_en: 'C2 Barrier Manager',
          permissions: ['user.manage'],
        });
      expect(roleRes.status).toBe(201);
      const barrierRoleId = (roleRes.body as { id: number }).id;

      // Role R starts empty (subset of C2_BARRIER_MGR); PUT /roles will add settings.manage during C1 race
      const targetRoleRes = await request(server)
        .post('/api/v1/roles')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          code: 'C1_ESCALATING_ROLE',
          name_vi: 'Vai trò C1',
          name_en: 'C1 Escalating Role',
          permissions: [],
        });
      expect(targetRoleRes.status).toBe(201);
      const c1RoleId = (targetRoleRes.body as { id: number }).id;

      const mgr1 = await createAndLoginUser(testApp.db, server, {
        username: 'c2.mgr.lock',
        full_name: 'C2 Manager Lock',
        roleCodes: ['C2_BARRIER_MGR'],
        stationIds: [hn1Id],
      });
      const mgr2 = await createAndLoginUser(testApp.db, server, {
        username: 'c2.mgr.perm',
        full_name: 'C2 Manager Perm',
        roleCodes: ['C2_BARRIER_MGR'],
        stationIds: [hn1Id],
      });
      const mgrC1 = await createAndLoginUser(testApp.db, server, {
        username: 'c1.mgr.assign',
        full_name: 'C1 Manager Assign',
        roleCodes: ['C2_BARRIER_MGR'],
        stationIds: [hn1Id],
      });
      const victim = await createAndLoginUser(testApp.db, server, {
        username: 'c2.victim',
        full_name: 'C2 Victim Original',
        roleCodes: ['ENG'],
        stationIds: [hn1aId],
      });

      // C1: PUT /roles adds settings.manage to C1_ESCALATING_ROLE while mgrC1's POST /users assigning
      //     that role waits on RBAC_ADMIN -> waiter sees updated permissions and is rejected 403 (A2)
      const c1RoleVersion = await versionOf(testApp.db, 'role', c1RoleId);
      const c1Race = await raceBlockerThenWaiterOnAdvisoryLock(
        { db: testApp.db, lockKey: [1001, 0] },
        () =>
          request(server)
            .put(`/api/v1/roles/${c1RoleId}`)
            .set('Cookie', adminUser.cookie)
            .set('X-CSRF-Token', adminUser.csrfToken)
            .send({
              name_vi: 'Vai trò C1',
              name_en: 'C1 Escalating Role',
              permissions: ['settings.manage'],
              base_version: c1RoleVersion,
            }),
        () =>
          request(server)
            .post('/api/v1/users')
            .set('Cookie', mgrC1.cookie)
            .set('X-CSRF-Token', mgrC1.csrfToken)
            .send({
              username: 'c1.created.escalated',
              full_name: 'C1 Should Fail',
              locale: 'vi',
              role_codes: ['C1_ESCALATING_ROLE'],
              station_ids: [hn1aId],
              all_stations: false,
            }),
      );
      expect(c1Race.blockerResult.status).toBe(200);
      expect(c1Race.waiterResult.status).toBe(403);
      expectSafeMatch(
        c1Race.waiterResult.body,
        { code: 'FORBIDDEN' },
        'waiterResult body must match the expected value (body withheld)',
      );
      const [shouldNotExist] = await testApp.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, 'c1.created.escalated'))
        .limit(1);
      expect(shouldNotExist).toBeUndefined();

      // C2 (i): ADMIN locks mgr1 while mgr1's PUT /users/{self} waits on RBAC_ADMIN -> 401, stays locked
      const mgr1Version = await versionOf(testApp.db, 'user', mgr1.id);
      const lockRace = await raceBlockerThenWaiterOnAdvisoryLock(
        { db: testApp.db, lockKey: [1001, 0] },
        () =>
          request(server)
            .put(`/api/v1/users/${mgr1.id}`)
            .set('Cookie', adminUser.cookie)
            .set('X-CSRF-Token', adminUser.csrfToken)
            .send({
              full_name: mgr1.full_name,
              locale: 'vi',
              role_codes: ['C2_BARRIER_MGR'],
              station_ids: [hn1Id],
              all_stations: false,
              locked: true,
              base_version: mgr1Version,
            }),
        () =>
          request(server)
            .put(`/api/v1/users/${mgr1.id}`)
            .set('Cookie', mgr1.cookie)
            .set('X-CSRF-Token', mgr1.csrfToken)
            .send({
              full_name: 'Self Unlock Attempt',
              locale: 'vi',
              role_codes: ['C2_BARRIER_MGR'],
              station_ids: [hn1Id],
              all_stations: false,
              locked: false,
              base_version: mgr1Version,
            }),
      );
      expect(lockRace.blockerResult.status).toBe(200);
      expect(lockRace.waiterResult.status).toBe(401);
      expectSafeMatch(
        lockRace.waiterResult.body,
        { code: 'UNAUTHENTICATED' },
        'waiterResult body must match the expected value (body withheld)',
      );
      const [dbMgr1] = await testApp.db
        .select({ locked: users.locked, full_name: users.full_name })
        .from(users)
        .where(eq(users.id, mgr1.id))
        .limit(1);
      expectSafeEqual(
        dbMgr1,
        { locked: true, full_name: 'C2 Manager Lock' },
        'rejected self update must leave the locked manager unchanged',
      );

      // C2 (ii): ADMIN removes user.manage from C2_BARRIER_MGR while mgr2's PUT /users/{victim} waits on RBAC_ADMIN -> 403
      const barrierRoleVersion = await versionOf(testApp.db, 'role', barrierRoleId);
      const victimVersion = await versionOf(testApp.db, 'user', victim.id);
      const permRace = await raceBlockerThenWaiterOnAdvisoryLock(
        { db: testApp.db, lockKey: [1001, 0] },
        () =>
          request(server)
            .put(`/api/v1/roles/${barrierRoleId}`)
            .set('Cookie', adminUser.cookie)
            .set('X-CSRF-Token', adminUser.csrfToken)
            .send({
              name_vi: 'Quản lý C2',
              name_en: 'C2 Barrier Manager',
              permissions: [],
              base_version: barrierRoleVersion,
            }),
        () =>
          request(server)
            .put(`/api/v1/users/${victim.id}`)
            .set('Cookie', mgr2.cookie)
            .set('X-CSRF-Token', mgr2.csrfToken)
            .send({
              full_name: 'Tampered After Revoke',
              locale: 'vi',
              role_codes: ['ENG'],
              station_ids: [hn1aId],
              all_stations: false,
              locked: false,
              base_version: victimVersion,
            }),
      );
      expect(permRace.blockerResult.status).toBe(200);
      expect(permRace.waiterResult.status).toBe(403);
      expectSafeMatch(
        permRace.waiterResult.body,
        { code: 'FORBIDDEN' },
        'waiterResult body must match the expected value (body withheld)',
      );
      const [dbVictim] = await testApp.db
        .select({ full_name: users.full_name })
        .from(users)
        .where(eq(users.id, victim.id))
        .limit(1);
      expectSafe(
        dbVictim?.full_name === 'C2 Victim Original',
        'refused PUT /users must leave full_name unchanged',
      );
    });

    it('locks led, existing, and target teams in one ascending FOR SHARE query on PUT /users and enforces detach rules (#53 item 4)', async () => {
      const server = testApp.app.getHttpServer();

      const helperLead = await createAndLoginUser(testApp.db, server, {
        username: 'teamlock.helper.lead',
        full_name: 'Helper Lead',
        roleCodes: ['TEAM_LEAD'],
        stationIds: [hnId],
      });
      const subjectUser = await createAndLoginUser(testApp.db, server, {
        username: 'teamlock.subject',
        full_name: 'Team Lock Subject',
        roleCodes: ['TEAM_LEAD', 'ENG'],
        stationIds: [hnId],
      });

      // Create targetTeam FIRST (smaller id) and ledTeam SECOND (larger id led by subjectUser).
      const targetTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hnId,
          name: 'Team Lock Target (Lower ID)',
          lead_user_id: helperLead.id,
          active: true,
        });
      expect(targetTeamRes.status).toBe(201);
      const targetTeamId = (targetTeamRes.body as { id: number }).id;

      const ledTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hnId,
          name: 'Team Lock Led (Higher ID)',
          lead_user_id: subjectUser.id,
          active: true,
        });
      expect(ledTeamRes.status).toBe(201);
      const ledTeamId = (ledTeamRes.body as { id: number }).id;
      expect(ledTeamId).toBeGreaterThan(targetTeamId);

      const captureTeamQueries = async <T>(fn: () => Promise<T>) => {
        const queries: Array<{ sql: string; params: unknown[] }> = [];
        const origTransaction = testApp.db.transaction.bind(testApp.db);
        testApp.db.transaction = ((
          cb: (tx: typeof testApp.db) => Promise<unknown>,
          cfg?: unknown,
        ) =>
          origTransaction(async (tx) => {
            const session = (
              tx as unknown as {
                _: {
                  session: {
                    prepareQuery: (
                      query: { sql: string; params: unknown[] },
                      ...rest: unknown[]
                    ) => unknown;
                  };
                };
              }
            )._.session;
            const origPrepare = session.prepareQuery.bind(session);
            session.prepareQuery = (
              query: { sql: string; params: unknown[] },
              ...rest: unknown[]
            ) => {
              if (/\bfrom\s+"team"/i.test(query.sql)) {
                queries.push({ sql: query.sql, params: [...query.params] });
              }
              return origPrepare(query, ...rest);
            };
            return cb(tx);
          }, cfg as never)) as typeof testApp.db.transaction;
        try {
          const result = await fn();
          return { result, queries };
        } finally {
          testApp.db.transaction = origTransaction;
        }
      };

      // 1. PUT /users assigning subjectUser (who leads ledTeamId > targetTeamId) to targetTeamId:
      //    must issue ONE SELECT ... FROM "team" ... ORDER BY "team"."id" ASC FOR SHARE.
      const assignVersion = await versionOf(testApp.db, 'user', subjectUser.id);
      const assignCapture = await captureTeamQueries(() =>
        request(server)
          .put(`/api/v1/users/${subjectUser.id}`)
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            full_name: subjectUser.full_name,
            locale: 'vi',
            role_codes: ['TEAM_LEAD', 'ENG'],
            station_ids: [hnId],
            all_stations: false,
            team_id: targetTeamId,
            locked: false,
            base_version: assignVersion,
          }),
      );
      expect(assignCapture.result.status).toBe(200);
      expect((assignCapture.result.body as { team_id: number | null }).team_id).toBe(targetTeamId);
      const assignLockQueries = assignCapture.queries.filter((q) => /\bfor\s+share\b/i.test(q.sql));
      expect(assignLockQueries.length).toBe(1);
      const assignSql = assignLockQueries[0]!.sql;
      expectSafe(
        typeof assignSql === 'string' && /"lead_user_id"/i.test(assignSql),
        'assignSql must match the expected value (value withheld)',
      );
      expectSafe(
        typeof assignSql === 'string' && /"active"/i.test(assignSql),
        'assignSql must match the expected value (value withheld)',
      );
      expectSafe(
        typeof assignSql === 'string' && /\bor\b/i.test(assignSql),
        'assignSql must match the expected value (value withheld)',
      );
      expectSafe(
        typeof assignSql === 'string' && /order\s+by\s+"team"\."id"\s+asc/i.test(assignSql),
        'assignSql must match the expected value (value withheld)',
      );
      expectSafeEqual(
        assignLockQueries[0]!.params,
        expect.arrayContaining([subjectUser.id, targetTeamId]),
        'assignLockQueries[0] .params must match the expected value (value withheld)',
      );

      // 2. Preserve error precedence: lead rule (422 TEAM_LEAD_NOT_ELIGIBLE with details.team_ids)
      //    beats nonexistent target team (404 NOT_FOUND).
      const leadRuleFirst = await request(server)
        .put(`/api/v1/users/${subjectUser.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: subjectUser.full_name,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [hnId],
          all_stations: false,
          team_id: 999_999,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', subjectUser.id),
        });
      expect(leadRuleFirst.status).toBe(422);
      expectSafeMatch(
        leadRuleFirst.body,
        {
          code: 'TEAM_LEAD_NOT_ELIGIBLE',
          details: { team_ids: [ledTeamId] },
        },
        'leadRuleFirst body must match the expected value (body withheld)',
      );

      // 3. Omitting team_id keeps existing targetTeamId; passing team_id: null detaches
      //    and still locks existing team in the single FOR SHARE query.
      const omitTeamRes = await request(server)
        .put(`/api/v1/users/${subjectUser.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          full_name: 'Team Lock Subject Renamed',
          locale: 'vi',
          role_codes: ['TEAM_LEAD', 'ENG'],
          station_ids: [hnId],
          all_stations: false,
          locked: false,
          base_version: await versionOf(testApp.db, 'user', subjectUser.id),
        });
      expect(omitTeamRes.status).toBe(200);
      expect((omitTeamRes.body as { team_id: number | null }).team_id).toBe(targetTeamId);

      const detachVersion = await versionOf(testApp.db, 'user', subjectUser.id);
      const detachCapture = await captureTeamQueries(() =>
        request(server)
          .put(`/api/v1/users/${subjectUser.id}`)
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            full_name: 'Team Lock Subject Renamed',
            locale: 'vi',
            role_codes: ['TEAM_LEAD', 'ENG'],
            station_ids: [hnId],
            all_stations: false,
            team_id: null,
            locked: false,
            base_version: detachVersion,
          }),
      );
      expect(detachCapture.result.status).toBe(200);
      expectSafe(
        Object.is((detachCapture.result.body as { team_id: number | null }).team_id, null),
        'detachCapture.result.body.team_id must match the expected value (value withheld)',
      );
      const detachLockQueries = detachCapture.queries.filter((q) => /\bfor\s+share\b/i.test(q.sql));
      expect(detachLockQueries.length).toBe(1);
      expectSafe(
        typeof detachLockQueries[0]!.sql === 'string' &&
          /order\s+by\s+"team"\."id"\s+asc/i.test(detachLockQueries[0]!.sql),
        'detachLockQueries[0] .sql must match the expected value (value withheld)',
      );
      expectSafeEqual(
        detachLockQueries[0]!.params,
        expect.arrayContaining([subjectUser.id, targetTeamId]),
        'detachLockQueries[0] .params must match the expected value (value withheld)',
      );

      // 4. Detaching from an out-of-scope old team (active or inactive) by a narrow-scope manager
      //    still returns 422 TEAM_MEMBER_OUT_OF_SCOPE with details.user_ids and loads the old team.
      const hcmLead = await createAndLoginUser(testApp.db, server, {
        username: 'teamlock.hcm.lead',
        full_name: 'HCM Lead',
        roleCodes: ['TEAM_LEAD'],
        stationIds: [hcmId],
      });
      const hcmInactiveTeamRes = await request(server)
        .post('/api/v1/teams')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          station_id: hcmId,
          name: 'Team Lock HCM Inactive',
          lead_user_id: hcmLead.id,
          active: false,
        });
      expect(hcmInactiveTeamRes.status).toBe(201);
      const hcmInactiveTeamId = (hcmInactiveTeamRes.body as { id: number }).id;

      const scopedMgrRole = await request(server)
        .post('/api/v1/roles')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          code: 'TEAMLOCK_HN_MGR',
          name_vi: 'Quản lý khóa nhóm HN',
          name_en: 'Team Lock HN Manager',
          permissions: ['user.manage'],
        });
      expect(scopedMgrRole.status).toBe(201);

      const hnMgr = await createAndLoginUser(testApp.db, server, {
        username: 'teamlock.hn.mgr',
        roleCodes: ['TEAMLOCK_HN_MGR'],
        stationIds: [hnId],
      });
      const attachedEng = await createAndLoginUser(testApp.db, server, {
        username: 'teamlock.attached.eng',
        roleCodes: ['ENG'],
        stationIds: [hnId],
      });
      const attachedEngVersion = await versionOf(testApp.db, 'user', attachedEng.id);
      await testApp.db
        .update(users)
        .set({ team_id: hcmInactiveTeamId })
        .where(eq(users.id, attachedEng.id));

      const outScopeDetach = await captureTeamQueries(() =>
        request(server)
          .put(`/api/v1/users/${attachedEng.id}`)
          .set('Cookie', hnMgr.cookie)
          .set('X-CSRF-Token', hnMgr.csrfToken)
          .send({
            full_name: attachedEng.full_name,
            locale: 'vi',
            role_codes: ['ENG'],
            station_ids: [hnId],
            all_stations: false,
            team_id: null,
            locked: false,
            base_version: attachedEngVersion,
          }),
      );
      expect(outScopeDetach.result.status).toBe(422);
      expectSafeMatch(
        outScopeDetach.result.body,
        {
          code: 'TEAM_MEMBER_OUT_OF_SCOPE',
          details: { user_ids: [attachedEng.id] },
        },
        'result body must match the expected value (body withheld)',
      );
      const outScopeLockQueries = outScopeDetach.queries.filter((q) =>
        /\bfor\s+share\b/i.test(q.sql),
      );
      expect(outScopeLockQueries.length).toBe(1);
      expectSafeEqual(
        outScopeLockQueries[0]!.params,
        expect.arrayContaining([attachedEng.id, hcmInactiveTeamId]),
        'outScopeLockQueries[0] .params must match the expected value (value withheld)',
      );

      // Clean up attachedEng team_id
      await testApp.db.update(users).set({ team_id: null }).where(eq(users.id, attachedEng.id));

      // 5. POST /users without team_id skips querying "team" in validateTeamRulesForUserWrite.
      const postNoTeamCapture = await captureTeamQueries(() =>
        request(server)
          .post('/api/v1/users')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            username: 'teamlock.post.noteam',
            full_name: 'No Team Created',
            locale: 'vi',
            role_codes: ['ENG'],
            station_ids: [hnId],
            all_stations: false,
          }),
      );
      expect(postNoTeamCapture.result.status).toBe(201);
      expectSafeEqual(
        postNoTeamCapture.queries.filter((q) => /"station_id"/i.test(q.sql)),
        [],
        'create without team must not read station rows',
      );
      expectSafeEqual(
        postNoTeamCapture.queries.filter((q) => /\bfor\s+share\b/i.test(q.sql)),
        [],
        'create without team must not take a shared row lock',
      );
    });

    it('creates initial ADMIN via CLI (A8): verifies user_role, rejects missing DB config, rejects duplicate, and never leaks password_hash on DB error', async () => {
      const auditService = new AuditService();
      const created = await createAdminUser(testApp.db, auditService, {
        username: '  CLI.Admin ',
        fullName: 'Quản Trị CLI',
      });
      expectSafe(created.username === 'cli.admin', 'CLI must store the trimmed lowercase username');
      expect(typeof created.tempPassword === 'string' && created.tempPassword.length === 16).toBe(
        true,
      );

      const [dbUser] = await testApp.db
        .select()
        .from(users)
        .where(eq(users.id, created.userId))
        .limit(1);
      expect(
        dbUser?.username === 'cli.admin' &&
          dbUser.full_name === 'Quản Trị CLI' &&
          dbUser.all_stations === true &&
          dbUser.must_change_password === true &&
          dbUser.locked === false,
      ).toBe(true);

      // A8: Verify user_role actually links to ADMIN role
      const [adminRole] = await testApp.db
        .select()
        .from(roles)
        .where(eq(roles.code, 'ADMIN'))
        .limit(1);
      const assignedRoles = await testApp.db
        .select()
        .from(userRoles)
        .where(eq(userRoles.user_id, created.userId));
      expectSafeEqual(
        assignedRoles.map((r) => r.role_id),
        [adminRole!.id],
        'assignedRoles.map r must match the expected value (value withheld)',
      );

      const audits = await testApp.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entity_id, String(created.userId)))
        .orderBy(asc(auditLog.id));
      expect(audits.length).toBeGreaterThan(0);
      expect(audits.every((a) => a.source === 'SYSTEM' && a.user_id === null)).toBe(true);
      expect(JSON.stringify(audits).includes(created.tempPassword)).toBe(false);

      // Duplicate username fails without writing extra audit rows
      const beforeAuditCount = audits.length;
      let threw = false;
      try {
        await createAdminUser(testApp.db, auditService, {
          username: 'cli.admin',
          fullName: 'Duplicate CLI',
        });
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      const afterAudits = await testApp.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entity_id, String(created.userId)));
      expect(afterAudits.length).toBe(beforeAuditCount);

      // A8: CLI missing both DATABASE_URL and PGLITE_DIR -> non-zero exit, clear error, creates nothing
      let out1 = '';
      let err1 = '';
      const codeMissingDb = await runCreateAdminCli(
        ['--username', 'cli.nodb', '--full-name', 'No DB'],
        { NODE_ENV: 'development' },
        {
          stdout: (s) => {
            out1 += s;
          },
          stderr: (s) => {
            err1 += s;
          },
        },
      );
      expect(codeMissingDb).toBe(1);
      expectSafe(Object.is(out1, ''), 'out1 must match the expected value (value withheld)');
      expectSafe(
        typeof err1 === 'string' && /DATABASE_URL.*PGLITE_DIR/.test(err1),
        'err1 must match the expected value (value withheld)',
      );

      // A8: CLI invalid arguments -> non-zero exit
      let err2 = '';
      const codeBadArgs = await runCreateAdminCli(
        ['--unknown-flag', 'x'],
        { NODE_ENV: 'development', PGLITE_DIR: path.join(os.tmpdir(), 'unused-pglite-dir') },
        {
          stdout: () => {},
          stderr: (s) => {
            err2 += s;
          },
        },
      );
      expect(codeBadArgs).toBe(1);
      expect(err2.length).toBeGreaterThan(0);

      // A8: Simulated DB error containing raw password_hash -> never printed to stderr, prints fixed message + PG code
      const secretHashSentinel = '$argon2id$v=19$m=19456,t=2,p=1$SUPER_SECRET_HASH_SENTINEL_12345';
      let err3 = '';
      const codeDbErr = await runCreateAdminCli(
        ['--username', 'cli.dberr', '--full-name', 'DB Err'],
        { NODE_ENV: 'development', PGLITE_DIR: path.join(os.tmpdir(), 'unused-pglite-dir-2') },
        {
          stdout: () => {},
          stderr: (s) => {
            err3 += s;
          },
          createDbFn: () =>
            Promise.resolve({
              db: testApp.db,
              migrate: () => Promise.resolve(),
              close: () => Promise.resolve(),
              pendingMigrations: () => Promise.resolve(0),
              bossOptions: () => {
                throw new Error('bossOptions is not available in CLI test');
              },
              bossSenderOptions: () => {
                throw new Error('bossSenderOptions is not available in CLI test');
              },
            }),
          createAdminFn: () => {
            const dbErr = new Error(
              `Failed query: insert into "user" values ('cli.dberr', '${secretHashSentinel}')`,
            );
            (dbErr as Error & { cause?: unknown }).cause = { code: '23514' };
            return Promise.reject(dbErr);
          },
        },
      );
      expect(codeDbErr).toBe(1);
      expect(err3.includes(secretHashSentinel)).toBe(false);
      expect(err3.includes('23514')).toBe(true);

      // A8: End-to-end runCreateAdminCli with temporary PGLITE_DIR creates user cleanly
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpm-cli-admin-'));
      try {
        let outOk = '';
        let errOk = '';
        const codeOk = await runCreateAdminCli(
          ['--', '--username', 'cli.e2e', '--full-name', 'CLI E2E Admin'],
          { NODE_ENV: 'development', PGLITE_DIR: tmpDir },
          {
            stdout: (s) => {
              outOk += s;
            },
            stderr: (s) => {
              errOk += s;
            },
          },
        );
        expect(codeOk).toBe(0);
        expect(errOk.length === 0).toBe(true);
        expect(outOk.includes('cli.e2e')).toBe(true);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  },
);
