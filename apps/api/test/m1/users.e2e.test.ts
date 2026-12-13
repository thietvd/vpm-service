import { asc, eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminUser } from '../../src/cli/create-admin.js';
import { AppLogger } from '../../src/common/mask-pii.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { auditLog, roles, userRoles, users } from '../../src/modules/m1-platform/schema.js';
import { raceWithAdvisoryLockBarrier } from '../helpers/advisory-race.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { extractSessionCookie } from '../helpers/test-user.js';

describe('M1 Users, Signer Rules, LAST_ADMIN, Scope & CLI (e2e)', { timeout: 15_000 }, () => {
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
    expect(body.temp_password).toHaveLength(16);
    expect(body.user).not.toHaveProperty('password_hash');
    expect(body.user).toMatchObject({
      username: 'nv.ktv01',
      full_name: 'Nguyễn Kỹ Thuật',
      email: 'ktv01@example.com',
      phone: '0900000101',
      locale: 'vi',
      must_change_password: true,
      locked: false,
      all_stations: false,
      roles: ['COORD'],
      station_ids: [hn1Id],
    });
    expect(body.user['created_at']).toMatch(/\+07:00$/);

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
    expect(loginBody.user).toMatchObject({
      username: 'nv.ktv01',
      must_change_password: true,
      roles: ['COORD'],
      stations: {
        all: false,
        ids: [hn1Id, hn1aId].sort((a, b) => a - b),
      },
    });
    expect(loginBody.user.permissions).toEqual([
      'team.view',
      'team.manage',
      'audit.view',
      'customer.view',
      'contact.manage',
      'equipment.view',
    ]);

    const { cookiePair } = extractSessionCookie(loginRes.headers['set-cookie']);

    // GET /me returns exact roles, permissions, inherited stations
    const meRes = await request(server).get('/api/v1/me').set('Cookie', cookiePair);
    expect(meRes.status).toBe(200);
    expect(meRes.body).toMatchObject({
      roles: ['COORD'],
      permissions: [
        'team.view',
        'team.manage',
        'audit.view',
        'customer.view',
        'contact.manage',
        'equipment.view',
      ],
      stations: {
        all: false,
        ids: [hn1Id, hn1aId].sort((a, b) => a - b),
      },
    });

    // temp_password never appears in audit_log or application logs
    const userAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(body.user.id)))
      .orderBy(asc(auditLog.id));
    expect(userAudits.length).toBeGreaterThan(0);
    const pwAudit = userAudits.find((r) => r.field === 'password_hash');
    expect(pwAudit).toMatchObject({ old_value: null, new_value: '***' });
    expect(JSON.stringify(userAudits)).not.toContain(body.temp_password);
    expect(capturedLogs.join('\n')).not.toContain(body.temp_password);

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
    expect(dupRes.body).toMatchObject({ code: 'CONFLICT', details: { field: 'username' } });
  });

  it('enforces all CUSTOMER_SIGNER business rules (422)', async () => {
    const server = testApp.app.getHttpServer();

    // Missing customer_id -> SIGNER_CUSTOMER_REQUIRED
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
    expect(missingCustomer.body).toMatchObject({ code: 'SIGNER_CUSTOMER_REQUIRED' });

    // With station_ids -> SIGNER_NO_STATIONS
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
    expect(withStations.body).toMatchObject({ code: 'SIGNER_NO_STATIONS' });

    // With all_stations -> SIGNER_NO_STATIONS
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
    expect(withAllStations.body).toMatchObject({ code: 'SIGNER_NO_STATIONS' });

    // Combined with another role -> SIGNER_ROLE_EXCLUSIVE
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
    expect(multiRole.body).toMatchObject({ code: 'SIGNER_ROLE_EXCLUSIVE' });

    // Non-signer with customer_id -> CUSTOMER_ONLY_FOR_SIGNER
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
    expect(coordWithCust.body).toMatchObject({ code: 'CUSTOMER_ONLY_FOR_SIGNER' });

    // Valid CUSTOMER_SIGNER -> 201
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
        customer_id: 10,
      });
    expect(validSigner.status).toBe(201);
    expect((validSigner.body as { user: Record<string, unknown> }).user).toMatchObject({
      roles: ['CUSTOMER_SIGNER'],
      customer_id: 10,
      station_ids: [],
      all_stations: false,
    });
  });

  it('revokes sessions on reset-password and lock, masks password_hash in audit_log, and never leaks temp_password', async () => {
    const server = testApp.app.getHttpServer();

    const target = await createAndLoginUser(testApp.db, server, {
      username: 'users.reset.target',
      full_name: 'Target Reset',
      roleCodes: ['ENG'],
      stationIds: [hnId],
    });

    // Simulate temporary login lockout after session was created
    await testApp.db
      .update(users)
      .set({
        failed_login_count: 3,
        locked_until: new Date(Date.now() + 10 * 60_000),
      })
      .where(eq(users.id, target.id));

    // Reset password -> returns temp_password, clears lockout, revokes old session
    const resetRes = await request(server)
      .post(`/api/v1/users/${target.id}/reset-password`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken);
    expect(resetRes.status).toBe(200);
    const { temp_password } = resetRes.body as { temp_password: string };
    expect(temp_password).toHaveLength(16);

    // Old session immediately gets 401
    const oldSessionRes = await request(server).get('/api/v1/me').set('Cookie', target.cookie);
    expect(oldSessionRes.status).toBe(401);
    expect(oldSessionRes.body).toMatchObject({ code: 'UNAUTHENTICATED' });

    // DB flags updated and audit_log masked
    const [dbTarget] = await testApp.db
      .select()
      .from(users)
      .where(eq(users.id, target.id))
      .limit(1);
    expect(dbTarget?.must_change_password).toBe(true);
    expect(dbTarget?.failed_login_count).toBe(0);
    expect(dbTarget?.locked_until).toBeNull();

    const audits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(target.id)))
      .orderBy(asc(auditLog.id));
    const pwAudit = audits.find((r) => r.field === 'password_hash');
    expect(pwAudit).toMatchObject({ old_value: '***', new_value: '***' });
    expect(JSON.stringify(audits)).not.toContain(temp_password);
    expect(capturedLogs.join('\n')).not.toContain(temp_password);

    // Login again with new temp_password -> works (lockout cleared), then lock user -> session revoked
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
      });
    expect(lockRes.status).toBe(200);
    expect(lockRes.body).not.toHaveProperty('password_hash');
    expect((lockRes.body as { locked: boolean }).locked).toBe(true);

    const afterLockMe = await request(server).get('/api/v1/me').set('Cookie', newCookie);
    expect(afterLockMe.status).toBe(401);
  });

  it('blocks removing ADMIN role or locking the last active ADMIN (422 LAST_ADMIN) including under concurrent requests', async () => {
    const server = testApp.app.getHttpServer();

    // Currently adminUser is the only active ADMIN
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
      });
    expect(removeRoleRes.status).toBe(422);
    expect(removeRoleRes.body).toMatchObject({ code: 'LAST_ADMIN' });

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
      });
    expect(lockLastRes.status).toBe(422);
    expect(lockLastRes.body).toMatchObject({ code: 'LAST_ADMIN' });

    // Add a second active ADMIN and a non-ADMIN user manager (so neither concurrent request
    // loses permission mid-flight), then concurrently demote adminUser and lock secondAdmin.
    const mgrRoleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'USER_MGR_GLOBAL',
        name_vi: 'Quản lý tài khoản toàn hệ thống',
        name_en: 'Global User Manager',
        permissions: ['user.manage'],
      });
    expect(mgrRoleRes.status).toBe(201);

    const userMgr = await createAndLoginUser(testApp.db, server, {
      username: 'users.mgr.global',
      full_name: 'Global User Manager',
      all_stations: true,
      roleCodes: ['USER_MGR_GLOBAL'],
    });

    const secondAdmin = await createAndLoginUser(testApp.db, server, {
      username: 'users.admin.second',
      full_name: 'Quản Trị Phụ',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    try {
      const [res1, res2] = await raceWithAdvisoryLockBarrier(
        { checkSqlMarker: "r.code = 'admin'" },
        () =>
          request(server)
            .put(`/api/v1/users/${adminUser.id}`)
            .set('Cookie', userMgr.cookie)
            .set('X-CSRF-Token', userMgr.csrfToken)
            .send({
              full_name: adminUser.full_name,
              locale: 'vi',
              role_codes: ['COORD'],
              station_ids: [],
              all_stations: true,
              locked: false,
            }),
        () =>
          request(server)
            .put(`/api/v1/users/${secondAdmin.id}`)
            .set('Cookie', userMgr.cookie)
            .set('X-CSRF-Token', userMgr.csrfToken)
            .send({
              full_name: secondAdmin.full_name,
              locale: 'vi',
              role_codes: ['ADMIN'],
              station_ids: [],
              all_stations: true,
              locked: true,
            }),
      );

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 422]);
      const rejected = res1.status === 422 ? res1 : res2;
      expect(rejected.body).toMatchObject({ code: 'LAST_ADMIN' });

      // Confirm at least 1 active ADMIN remains in DB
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
      expect(adminRows.filter((u) => !u.locked)).toHaveLength(1);
    } finally {
      // Restore adminUser as active ADMIN for subsequent tests
      await request(server)
        .put(`/api/v1/users/${adminUser.id}`)
        .set('Cookie', userMgr.cookie)
        .set('X-CSRF-Token', userMgr.csrfToken)
        .send({
          full_name: adminUser.full_name,
          locale: 'vi',
          role_codes: ['ADMIN'],
          station_ids: [],
          all_stations: true,
          locked: false,
        });
    }
  });

  it('rejects COORD accessing /users with 403 and filters GET /users by query params and caller station scope in SQL', async () => {
    const server = testApp.app.getHttpServer();

    const coordGet = await request(server).get('/api/v1/users').set('Cookie', coordUser.cookie);
    expect(coordGet.status).toBe(403);
    expect(coordGet.body).toMatchObject({ code: 'FORBIDDEN' });

    // Create custom role with user.manage scoped to HN-1
    const roleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'USER_MGR_LOCAL',
        name_vi: 'Quản lý người dùng trạm',
        name_en: 'Local User Manager',
        permissions: ['user.manage'],
      });
    expect(roleRes.status).toBe(201);

    const localMgr = await createAndLoginUser(testApp.db, server, {
      username: 'users.local.mgr',
      full_name: 'Local Manager HN1',
      roleCodes: ['USER_MGR_LOCAL'],
      stationIds: [hn1Id],
    });
    const inScopeEng = await createAndLoginUser(testApp.db, server, {
      username: 'users.eng.hn1a',
      full_name: 'KTV Chi Nhánh 1a',
      roleCodes: ['ENG'],
      stationIds: [hn1aId],
    });
    const outScopeEng = await createAndLoginUser(testApp.db, server, {
      username: 'users.eng.hcm',
      full_name: 'KTV HCM',
      roleCodes: ['ENG'],
      stationIds: [hcmId],
    });

    // Station-scoped manager calling GET /users only sees users strictly inside [HN-1, HN-1a]
    const localList = await request(server).get('/api/v1/users').set('Cookie', localMgr.cookie);
    expect(localList.status).toBe(200);
    const localItems = localList.body as {
      total: number;
      items: Array<{ id: number; username: string }>;
    };
    const localIds = localItems.items.map((u) => u.id);
    expect(localIds).toContain(localMgr.id);
    expect(localIds).toContain(inScopeEng.id);
    expect(localIds).not.toContain(outScopeEng.id);
    expect(localIds).not.toContain(adminUser.id);
    expect(localIds).not.toContain(coordUser.id); // coordUser is assigned HN (parent, outside HN-1)
    expect(localItems.total).toBe(localItems.items.length);
    for (const item of localItems.items) {
      expect(item).not.toHaveProperty('password_hash');
    }

    // Station-scoped manager cannot GET/PUT/reset-password out-of-scope user -> 404
    expect(
      (await request(server).get(`/api/v1/users/${outScopeEng.id}`).set('Cookie', localMgr.cookie))
        .status,
    ).toBe(404);
    expect(
      (
        await request(server)
          .post(`/api/v1/users/${outScopeEng.id}/reset-password`)
          .set('Cookie', localMgr.cookie)
          .set('X-CSRF-Token', localMgr.csrfToken)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(server)
          .post('/api/v1/users')
          .set('Cookie', localMgr.cookie)
          .set('X-CSRF-Token', localMgr.csrfToken)
          .send({
            username: 'users.out.attempt',
            full_name: 'Out Attempt',
            locale: 'vi',
            role_codes: ['ENG'],
            station_ids: [hcmId],
            all_stations: false,
          })
      ).status,
    ).toBe(404);

    // Full admin filtering GET /users by q, role, station_id, locked
    const byQuery = await request(server)
      .get('/api/v1/users?q=hn1a&role=ENG&locked=false')
      .set('Cookie', adminUser.cookie);
    expect(byQuery.status).toBe(200);
    expect((byQuery.body as { items: Array<{ id: number }> }).items.map((u) => u.id)).toEqual([
      inScopeEng.id,
    ]);

    // Wildcard % in q is escaped (does not match everyone)
    const pctQuery = await request(server)
      .get('/api/v1/users?q=%25')
      .set('Cookie', adminUser.cookie);
    expect(pctQuery.status).toBe(200);
    expect((pctQuery.body as { total: number }).total).toBe(0);

    // Filter by station_id = HCM
    const byHcm = await request(server)
      .get(`/api/v1/users?station_id=${hcmId}`)
      .set('Cookie', adminUser.cookie);
    expect(byHcm.status).toBe(200);
    expect((byHcm.body as { items: Array<{ id: number }> }).items.map((u) => u.id)).toEqual([
      outScopeEng.id,
    ]);
  });

  it('creates initial ADMIN via createAdminUser CLI helper with SYSTEM audit and rejects duplicate username without changes', async () => {
    const auditService = new AuditService();
    const created = await createAdminUser(testApp.db, auditService, {
      username: '  CLI.Admin ',
      fullName: 'Quản Trị CLI',
    });
    expect(created.username).toBe('cli.admin');
    expect(created.tempPassword).toHaveLength(16);

    const [dbUser] = await testApp.db
      .select()
      .from(users)
      .where(eq(users.id, created.userId))
      .limit(1);
    expect(dbUser).toMatchObject({
      username: 'cli.admin',
      full_name: 'Quản Trị CLI',
      all_stations: true,
      must_change_password: true,
      locked: false,
    });

    const audits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(created.userId)))
      .orderBy(asc(auditLog.id));
    expect(audits.length).toBeGreaterThan(0);
    expect(audits.every((a) => a.source === 'SYSTEM' && a.user_id === null)).toBe(true);
    expect(JSON.stringify(audits)).not.toContain(created.tempPassword);

    // Duplicate username fails without writing extra audit rows
    const beforeAuditCount = audits.length;
    await expect(
      createAdminUser(testApp.db, auditService, {
        username: 'cli.admin',
        fullName: 'Duplicate CLI',
      }),
    ).rejects.toThrow();

    const afterAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(created.userId)));
    expect(afterAudits).toHaveLength(beforeAuditCount);
  });
});
