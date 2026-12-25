import { createHash } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/common/errors.js';
import { AppLogger } from '../../src/common/mask-pii.js';
import * as passwordModule from '../../src/modules/m1-platform/core/password.js';
import { WebSessionGuard } from '../../src/modules/m1-platform/core/web-session.guard.js';
import { roles, users } from '../../src/modules/m1-platform/schema.js';
import {
  assignRolesToUser,
  assignStationsToUser,
  createAndLoginUser,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { extractSessionCookie, insertTestUser } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  createCustomRole,
  getAuditRowsAfter,
  getMaxAuditId,
} from '../helpers/writer-verification.js';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

interface SessionCreds {
  cookie: string;
  csrfToken: string;
}

async function loginWithClient(
  server: ReturnType<TestApp['app']['getHttpServer']>,
  username: string,
  password: string,
  clientType?: 'WEB' | 'APP',
): Promise<SessionCreds> {
  const req = request(server).post('/api/v1/auth/login');
  if (clientType !== undefined) {
    req.set('X-VPM-Client', clientType === 'APP' ? 'app' : 'web');
  }
  const res = await awaitSensitiveRequest(
    `Login ${username} (${clientType ?? 'default'})`,
    req.send({ username, password }),
  );
  if (res.status !== 200) {
    throw new Error(`Login failed for ${username}: HTTP ${res.status}`);
  }
  const { cookiePair } = extractSessionCookie(res.headers['set-cookie']);
  const csrfToken = (res.body as { user: { csrf_token: string } }).user.csrf_token;
  return { cookie: cookiePair, csrfToken };
}

describe('M1 Web Session Boundary & Self-Reset Guard (#109)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  const capturedLogs: string[] = [];
  let stationId: number;

  let adminId: number;
  let adminUsername: string;
  let adminPassword: string;
  let adminWeb: SessionCreds;
  let adminApp: SessionCreds;

  let coordApp: LoggedInTestUser;
  let targetUser: LoggedInTestUser;
  let editableRole: { id: number; code: string };

  beforeAll(async () => {
    const logger = new AppLogger('WebSessionBoundaryTest', {
      write: (line) => {
        capturedLogs.push(line);
      },
    });
    testApp = await createTestApp({ logger });
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN Boundary', type: 'OPT' });
    stationId = hn.id;

    // Create one ADMIN user with both an active WEB session and an active APP session
    const admin = await insertTestUser(testApp.db, {
      username: 'boundary.admin',
      full_name: 'Boundary Admin',
      all_stations: true,
    });
    await assignRolesToUser(testApp.db, admin.id, ['ADMIN']);
    adminId = admin.id;
    adminUsername = admin.username;
    adminPassword = admin.password;

    adminWeb = await loginWithClient(server, adminUsername, adminPassword);
    adminApp = await loginWithClient(server, adminUsername, adminPassword, 'APP');

    // Non-privileged COORD on APP session (no user.manage, no role.manage)
    coordApp = await createAndLoginUser(testApp.db, server, {
      username: 'boundary.coord.app',
      full_name: 'Boundary Coord',
      roleCodes: ['COORD'],
      stationIds: [stationId],
      clientType: 'APP',
    });

    // Target user for PUT /users/:id and POST /users/:id/reset-password
    targetUser = await createAndLoginUser(testApp.db, server, {
      username: 'boundary.target',
      full_name: 'Boundary Target Original',
      roleCodes: ['ENG'],
      stationIds: [stationId],
    });

    editableRole = await createCustomRole(testApp.db, {
      code: 'BOUNDARY_EDIT_ROLE',
      nameVi: 'Vai trò gốc',
      nameEn: 'Original Role',
      permissions: ['equipment.view'],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('WebSessionGuard fails closed with 401 UNAUTHENTICATED when request lacks user or authSession', () => {
    const guard = new WebSessionGuard();
    const makeCtx = (req: Record<string, unknown>): ExecutionContext =>
      ({
        switchToHttp: () => ({
          getRequest: () => req,
        }),
      }) as unknown as ExecutionContext;

    for (const badReq of [
      {},
      { user: { id: 1, sessionId: 's1' } },
      {
        authSession: {
          sessionId: 's1',
          userId: 1,
          csrfToken: 'c',
          mustChangePassword: false,
          clientType: 'WEB',
        },
      },
    ]) {
      let caught: unknown;
      try {
        guard.canActivate(makeCtx(badReq));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expect((caught as ApiError).status).toBe(401);
      expect((caught as ApiError).code).toBe('UNAUTHENTICATED');
    }
  });

  it('rejects POST /users from an ADMIN APP session with 403 WEB_SESSION_REQUIRED, leaves data unchanged, and writes no audit log', async () => {
    const server = testApp.app.getHttpServer();
    const maxAuditBefore = await getMaxAuditId(testApp.db);

    // Even with spoofed X-VPM-Client: web header
    const createUserRes = await awaitSensitiveRequest(
      'APP POST /users',
      request(server)
        .post('/api/v1/users')
        .set('Cookie', adminApp.cookie)
        .set('X-CSRF-Token', adminApp.csrfToken)
        .set('X-VPM-Client', 'web')
        .send({
          username: 'app.blocked.user',
          full_name: 'Blocked User',
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [stationId],
          all_stations: false,
        }),
    );
    expect(createUserRes.status).toBe(403);
    expect(createUserRes.body).toMatchObject({ code: 'WEB_SESSION_REQUIRED' });

    const createdUserRows = await testApp.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, 'app.blocked.user'));
    expect(createdUserRows).toHaveLength(0);
    expect(await getAuditRowsAfter(testApp.db, maxAuditBefore)).toHaveLength(0);
  });

  it('rejects PUT /users/:id from an ADMIN APP session with 403 WEB_SESSION_REQUIRED, leaves data unchanged, and writes no audit log', async () => {
    const server = testApp.app.getHttpServer();
    const maxAuditBefore = await getMaxAuditId(testApp.db);

    const targetUserVersion = await versionOf(testApp.db, 'user', targetUser.id);
    const updateUserRes = await awaitSensitiveRequest(
      'APP PUT /users/:id',
      request(server)
        .put(`/api/v1/users/${targetUser.id}`)
        .set('Cookie', adminApp.cookie)
        .set('X-CSRF-Token', adminApp.csrfToken)
        .set('X-VPM-Client', 'web')
        .send({
          full_name: 'Tampered From App',
          email: null,
          phone: null,
          locale: 'en',
          role_codes: ['ADMIN'],
          station_ids: [],
          all_stations: true,
          locked: true,
          base_version: targetUserVersion,
        }),
    );
    expect(updateUserRes.status).toBe(403);
    expect(updateUserRes.body).toMatchObject({ code: 'WEB_SESSION_REQUIRED' });

    const targetAfterPut = await request(server)
      .get(`/api/v1/users/${targetUser.id}`)
      .set('Cookie', adminWeb.cookie);
    expect(targetAfterPut.status).toBe(200);
    expect(targetAfterPut.body).toMatchObject({
      id: targetUser.id,
      full_name: 'Boundary Target Original',
      locale: 'vi',
      roles: ['ENG'],
      station_ids: [stationId],
      locked: false,
      all_stations: false,
    });
    expect(await getAuditRowsAfter(testApp.db, maxAuditBefore)).toHaveLength(0);
  });

  it('rejects POST /users/:id/reset-password (other and self) from an ADMIN APP session with 403 WEB_SESSION_REQUIRED, leaves data unchanged, and writes no audit log', async () => {
    const server = testApp.app.getHttpServer();
    const [targetHashBeforeRow] = await testApp.db
      .select({
        password_hash: users.password_hash,
        must_change_password: users.must_change_password,
      })
      .from(users)
      .where(eq(users.id, targetUser.id));
    const targetHashDigestBefore = sha256(targetHashBeforeRow!.password_hash);

    const [adminHashBeforeRow] = await testApp.db
      .select({ password_hash: users.password_hash })
      .from(users)
      .where(eq(users.id, adminId));
    const adminHashDigestBefore = sha256(adminHashBeforeRow!.password_hash);

    const maxAuditBefore = await getMaxAuditId(testApp.db);

    // Another user
    const resetOtherRes = await awaitSensitiveRequest(
      'APP POST /users/:id/reset-password (other)',
      request(server)
        .post(`/api/v1/users/${targetUser.id}/reset-password`)
        .set('Cookie', adminApp.cookie)
        .set('X-CSRF-Token', adminApp.csrfToken)
        .set('X-VPM-Client', 'web')
        .send({}),
    );
    expect(resetOtherRes.status).toBe(403);
    expect(resetOtherRes.body).toMatchObject({ code: 'WEB_SESSION_REQUIRED' });

    const [targetHashAfterRow] = await testApp.db
      .select({
        password_hash: users.password_hash,
        must_change_password: users.must_change_password,
      })
      .from(users)
      .where(eq(users.id, targetUser.id));
    expect(sha256(targetHashAfterRow!.password_hash) === targetHashDigestBefore).toBe(true);
    expect(targetHashAfterRow?.must_change_password).toBe(
      targetHashBeforeRow?.must_change_password,
    );
    const targetMeStillOk = await awaitSensitiveRequest(
      'Target GET /me after blocked APP reset',
      request(server).get('/api/v1/me').set('Cookie', targetUser.cookie),
    );
    expect(targetMeStillOk.status).toBe(200);

    // Self from APP -> WEB_SESSION_REQUIRED (check order: A before B)
    const resetSelfFromAppRes = await awaitSensitiveRequest(
      'APP POST /users/:self/reset-password',
      request(server)
        .post(`/api/v1/users/${adminId}/reset-password`)
        .set('Cookie', adminApp.cookie)
        .set('X-CSRF-Token', adminApp.csrfToken)
        .send({}),
    );
    expect(resetSelfFromAppRes.status).toBe(403);
    expect(resetSelfFromAppRes.body).toMatchObject({ code: 'WEB_SESSION_REQUIRED' });

    const [adminHashAfterRow] = await testApp.db
      .select({ password_hash: users.password_hash })
      .from(users)
      .where(eq(users.id, adminId));
    expect(sha256(adminHashAfterRow!.password_hash) === adminHashDigestBefore).toBe(true);
    expect(await getAuditRowsAfter(testApp.db, maxAuditBefore)).toHaveLength(0);
  });

  it('rejects POST /roles from an ADMIN APP session with 403 WEB_SESSION_REQUIRED, leaves data unchanged, and writes no audit log', async () => {
    const server = testApp.app.getHttpServer();
    const maxAuditBefore = await getMaxAuditId(testApp.db);

    const createRoleRes = await awaitSensitiveRequest(
      'APP POST /roles',
      request(server)
        .post('/api/v1/roles')
        .set('Cookie', adminApp.cookie)
        .set('X-CSRF-Token', adminApp.csrfToken)
        .set('X-VPM-Client', 'web')
        .send({
          code: 'APP_BLOCKED_ROLE',
          name_vi: 'Không tạo được',
          name_en: 'Blocked Role',
          permissions: ['equipment.view'],
        }),
    );
    expect(createRoleRes.status).toBe(403);
    expect(createRoleRes.body).toMatchObject({ code: 'WEB_SESSION_REQUIRED' });

    const createdRoleRows = await testApp.db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.code, 'APP_BLOCKED_ROLE'));
    expect(createdRoleRows).toHaveLength(0);
    expect(await getAuditRowsAfter(testApp.db, maxAuditBefore)).toHaveLength(0);
  });

  it('rejects PUT /roles/:id from an ADMIN APP session with 403 WEB_SESSION_REQUIRED, leaves data unchanged, and writes no audit log', async () => {
    const server = testApp.app.getHttpServer();
    const maxAuditBefore = await getMaxAuditId(testApp.db);

    const editableRoleVersion = await versionOf(testApp.db, 'role', editableRole.id);
    const updateRoleRes = await awaitSensitiveRequest(
      'APP PUT /roles/:id',
      request(server)
        .put(`/api/v1/roles/${editableRole.id}`)
        .set('Cookie', adminApp.cookie)
        .set('X-CSRF-Token', adminApp.csrfToken)
        .set('X-VPM-Client', 'web')
        .send({
          name_vi: 'Đã bị sửa từ app',
          name_en: 'Tampered From App',
          permissions: ['user.manage'],
          base_version: editableRoleVersion,
        }),
    );
    expect(updateRoleRes.status).toBe(403);
    expect(updateRoleRes.body).toMatchObject({ code: 'WEB_SESSION_REQUIRED' });

    const rolesAfterPut = await request(server).get('/api/v1/roles').set('Cookie', adminWeb.cookie);
    expect(rolesAfterPut.status).toBe(200);
    const unchangedRole = (
      rolesAfterPut.body as Array<{
        id: number;
        name_vi: string;
        name_en: string;
        permissions: string[];
      }>
    ).find((r) => r.id === editableRole.id);
    expect(unchangedRole).toMatchObject({
      name_vi: 'Vai trò gốc',
      name_en: 'Original Role',
      permissions: ['equipment.view'],
    });
    expect(await getAuditRowsAfter(testApp.db, maxAuditBefore)).toHaveLength(0);
  });

  it('keeps GET /users, GET /users/:id, and GET /roles working on an ADMIN APP session', async () => {
    const server = testApp.app.getHttpServer();

    const listUsersRes = await request(server).get('/api/v1/users').set('Cookie', adminApp.cookie);
    expect(listUsersRes.status).toBe(200);
    expect((listUsersRes.body as { total: number }).total).toBeGreaterThan(0);

    const getUserRes = await request(server)
      .get(`/api/v1/users/${targetUser.id}`)
      .set('Cookie', adminApp.cookie);
    expect(getUserRes.status).toBe(200);
    expect(getUserRes.body).toMatchObject({ id: targetUser.id, username: targetUser.username });

    const listRolesRes = await request(server).get('/api/v1/roles').set('Cookie', adminApp.cookie);
    expect(listRolesRes.status).toBe(200);
    expect(Array.isArray(listRolesRes.body)).toBe(true);
  });

  it('still allows all 5 user/role write endpoints from an ADMIN WEB session (even with X-VPM-Client: app header)', async () => {
    const server = testApp.app.getHttpServer();

    // 1. POST /users
    const createUserRes = await awaitSensitiveRequest(
      'WEB POST /users',
      request(server)
        .post('/api/v1/users')
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .set('X-VPM-Client', 'app')
        .send({
          username: 'web.created.user',
          full_name: 'Web Created User',
          email: null,
          phone: null,
          locale: 'vi',
          role_codes: ['ENG'],
          station_ids: [stationId],
          all_stations: false,
        }),
    );
    expect(createUserRes.status).toBe(201);
    const createdBody = createUserRes.body as {
      user: { id: number; username: string };
      temp_password: string;
    };
    const createdUserId = createdBody.user.id;
    expect(
      typeof createdBody.temp_password === 'string' && createdBody.temp_password.length === 16,
    ).toBe(true);

    // 2. PUT /users/:id
    const updateUserRes = await request(server)
      .put(`/api/v1/users/${createdUserId}`)
      .set('Cookie', adminWeb.cookie)
      .set('X-CSRF-Token', adminWeb.csrfToken)
      .set('X-VPM-Client', 'app')
      .send({
        full_name: 'Web Updated User',
        email: null,
        phone: null,
        locale: 'en',
        role_codes: ['ENG'],
        station_ids: [stationId],
        all_stations: false,
        locked: false,
        base_version: await versionOf(testApp.db, 'user', createdUserId),
      });
    expect(updateUserRes.status).toBe(200);
    expect(updateUserRes.body).toMatchObject({ full_name: 'Web Updated User', locale: 'en' });

    // 3. POST /users/:id/reset-password for another user
    const resetRes = await awaitSensitiveRequest(
      'WEB POST /users/:id/reset-password (other)',
      request(server)
        .post(`/api/v1/users/${createdUserId}/reset-password`)
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .set('X-VPM-Client', 'app')
        .send({}),
    );
    expect(resetRes.status).toBe(200);
    const resetTempPw = (resetRes.body as { temp_password: string }).temp_password;
    expect(typeof resetTempPw === 'string' && resetTempPw.length === 16).toBe(true);

    // Verify new temp password works without printing the secret
    const loginNewRes = await awaitSensitiveRequest(
      'Login with reset temp password',
      request(server)
        .post('/api/v1/auth/login')
        .send({ username: 'web.created.user', password: resetTempPw }),
    );
    expect(loginNewRes.status).toBe(200);

    // 4. POST /roles
    const createRoleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminWeb.cookie)
      .set('X-CSRF-Token', adminWeb.csrfToken)
      .set('X-VPM-Client', 'app')
      .send({
        code: 'WEB_CREATED_ROLE',
        name_vi: 'Vai trò web',
        name_en: 'Web Role',
        permissions: ['equipment.view'],
      });
    expect(createRoleRes.status).toBe(201);
    const createdRoleId = (createRoleRes.body as { id: number }).id;

    // 5. PUT /roles/:id
    const updateRoleRes = await request(server)
      .put(`/api/v1/roles/${createdRoleId}`)
      .set('Cookie', adminWeb.cookie)
      .set('X-CSRF-Token', adminWeb.csrfToken)
      .set('X-VPM-Client', 'app')
      .send({
        name_vi: 'Vai trò web cập nhật',
        name_en: 'Web Role Updated',
        permissions: ['equipment.view', 'customer.view'],
        base_version: await versionOf(testApp.db, 'role', createdRoleId),
      });
    expect(updateRoleRes.status).toBe(200);
    expect(updateRoleRes.body).toMatchObject({
      id: createdRoleId,
      name_en: 'Web Role Updated',
      permissions: ['customer.view', 'equipment.view'],
    });

    // Never log temporary passwords
    const joinedLogs = capturedLogs.join('\n');
    expect(joinedLogs.includes(createdBody.temp_password)).toBe(false);
    expect(joinedLogs.includes(resetTempPw)).toBe(false);
  });

  it('blocks self reset-password from a WEB session with 403 SELF_RESET_FORBIDDEN without hashing, revoking sessions, auditing, or changing password', async () => {
    const server = testApp.app.getHttpServer();
    const [adminBefore] = await testApp.db
      .select({
        password_hash: users.password_hash,
        must_change_password: users.must_change_password,
      })
      .from(users)
      .where(eq(users.id, adminId));
    const hashDigestBefore = sha256(adminBefore!.password_hash);
    const maxAuditBefore = await getMaxAuditId(testApp.db);
    const hashSpy = vi.spyOn(passwordModule, 'hashPassword');

    // With {} body
    const resEmptyObj = await awaitSensitiveRequest(
      'WEB self reset-password ({})',
      request(server)
        .post(`/api/v1/users/${adminId}/reset-password`)
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .send({}),
    );
    expect(resEmptyObj.status).toBe(403);
    expect(resEmptyObj.body).toMatchObject({ code: 'SELF_RESET_FORBIDDEN' });

    // With no body
    const resNoBody = await awaitSensitiveRequest(
      'WEB self reset-password (no body)',
      request(server)
        .post(`/api/v1/users/${adminId}/reset-password`)
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken),
    );
    expect(resNoBody.status).toBe(403);
    expect(resNoBody.body).toMatchObject({ code: 'SELF_RESET_FORBIDDEN' });

    // No Argon2 slot consumed (never pass secret-bearing spy to toHaveBeenCalled*)
    expect(hashSpy.mock.calls.length).toBe(0);

    // DB state & audit unchanged
    const [adminAfter] = await testApp.db
      .select({
        password_hash: users.password_hash,
        must_change_password: users.must_change_password,
      })
      .from(users)
      .where(eq(users.id, adminId));
    expect(sha256(adminAfter!.password_hash) === hashDigestBefore).toBe(true);
    expect(adminAfter?.must_change_password).toBe(adminBefore?.must_change_password);
    expect(await getAuditRowsAfter(testApp.db, maxAuditBefore)).toHaveLength(0);

    // Existing WEB session still valid
    const meRes = await awaitSensitiveRequest(
      'Admin WEB GET /me after blocked self reset',
      request(server).get('/api/v1/me').set('Cookie', adminWeb.cookie),
    );
    expect(meRes.status).toBe(200);

    // Old password still logs in successfully
    const reloginRes = await awaitSensitiveRequest(
      'Re-login with unchanged old password',
      request(server)
        .post('/api/v1/auth/login')
        .send({ username: adminUsername, password: adminPassword }),
    );
    expect(reloginRes.status).toBe(200);

    // Also verify non-ADMIN custom role with user.manage gets SELF_RESET_FORBIDDEN (not 404)
    const userMgrRole = await createCustomRole(testApp.db, {
      code: 'BOUNDARY_USER_MGR',
      permissions: ['user.manage'],
    });
    const customMgr = await insertTestUser(testApp.db, {
      username: 'boundary.custom.mgr',
      full_name: 'Custom Manager',
    });
    await assignRolesToUser(testApp.db, customMgr.id, [userMgrRole.code]);
    await assignStationsToUser(testApp.db, customMgr.id, [stationId]);
    const customMgrWeb = await loginWithClient(server, customMgr.username, customMgr.password);

    const customSelfReset = await awaitSensitiveRequest(
      'Non-ADMIN user.manage WEB self reset-password',
      request(server)
        .post(`/api/v1/users/${customMgr.id}/reset-password`)
        .set('Cookie', customMgrWeb.cookie)
        .set('X-CSRF-Token', customMgrWeb.csrfToken)
        .send({}),
    );
    expect(customSelfReset.status).toBe(403);
    expect(customSelfReset.body).toMatchObject({ code: 'SELF_RESET_FORBIDDEN' });
  });

  it('keeps self password change via POST /auth/password working from an APP session', async () => {
    const server = testApp.app.getHttpServer();
    const appUser = await createAndLoginUser(testApp.db, server, {
      username: 'boundary.app.chpw',
      full_name: 'App Change Password User',
      roleCodes: ['ADMIN'],
      all_stations: true,
      clientType: 'APP',
    });

    const newPassword = 'AppChangedPass#2026';
    const chpwRes = await awaitSensitiveRequest(
      'APP POST /auth/password',
      request(server)
        .post('/api/v1/auth/password')
        .set('Cookie', appUser.cookie)
        .set('X-CSRF-Token', appUser.csrfToken)
        .send({
          current_password: appUser.password,
          new_password: newPassword,
        }),
    );
    expect(chpwRes.status).toBe(204);

    // APP session remains valid
    const meRes = await awaitSensitiveRequest(
      'APP GET /me after password change',
      request(server).get('/api/v1/me').set('Cookie', appUser.cookie),
    );
    expect(meRes.status).toBe(200);

    // Old password no longer works, new password works
    const oldLoginRes = await awaitSensitiveRequest(
      'Old password login after change',
      request(server)
        .post('/api/v1/auth/login')
        .send({ username: appUser.username, password: appUser.password }),
    );
    expect(oldLoginRes.status).toBe(401);

    const newLoginRes = await awaitSensitiveRequest(
      'New password login after change',
      request(server)
        .post('/api/v1/auth/login')
        .send({ username: appUser.username, password: newPassword }),
    );
    expect(newLoginRes.status).toBe(200);
  });

  it('returns 403 FORBIDDEN (not WEB_SESSION_REQUIRED or SELF_RESET_FORBIDDEN) when an unauthorized user calls write endpoints from an APP session', async () => {
    const server = testApp.app.getHttpServer();

    const editableRoleVersion = await versionOf(testApp.db, 'role', editableRole.id);
    const targetUserVersion = await versionOf(testApp.db, 'user', targetUser.id);
    const calls: Array<[string, PromiseLike<request.Response>]> = [
      [
        'Unauth APP POST /users',
        request(server)
          .post('/api/v1/users')
          .set('Cookie', coordApp.cookie)
          .set('X-CSRF-Token', coordApp.csrfToken)
          .send({
            username: 'unauth.app.user',
            full_name: 'Unauth',
            email: null,
            phone: null,
            locale: 'vi',
            role_codes: ['ENG'],
            station_ids: [stationId],
            all_stations: false,
          }),
      ],
      [
        'Unauth APP PUT /users/:id',
        request(server)
          .put(`/api/v1/users/${targetUser.id}`)
          .set('Cookie', coordApp.cookie)
          .set('X-CSRF-Token', coordApp.csrfToken)
          .send({
            full_name: 'Unauth Edit',
            email: null,
            phone: null,
            locale: 'vi',
            role_codes: ['ENG'],
            station_ids: [stationId],
            all_stations: false,
            locked: false,
            base_version: targetUserVersion,
          }),
      ],
      [
        'Unauth APP POST /users/:other/reset-password',
        request(server)
          .post(`/api/v1/users/${targetUser.id}/reset-password`)
          .set('Cookie', coordApp.cookie)
          .set('X-CSRF-Token', coordApp.csrfToken)
          .send({}),
      ],
      [
        'Unauth APP POST /users/:self/reset-password',
        request(server)
          .post(`/api/v1/users/${coordApp.id}/reset-password`)
          .set('Cookie', coordApp.cookie)
          .set('X-CSRF-Token', coordApp.csrfToken)
          .send({}),
      ],
      [
        'Unauth APP POST /roles',
        request(server)
          .post('/api/v1/roles')
          .set('Cookie', coordApp.cookie)
          .set('X-CSRF-Token', coordApp.csrfToken)
          .send({
            code: 'UNAUTH_APP_ROLE',
            name_vi: 'Không quyền',
            name_en: 'No Perm',
            permissions: [],
          }),
      ],
      [
        'Unauth APP PUT /roles/:id',
        request(server)
          .put(`/api/v1/roles/${editableRole.id}`)
          .set('Cookie', coordApp.cookie)
          .set('X-CSRF-Token', coordApp.csrfToken)
          .send({
            name_vi: 'Không quyền',
            name_en: 'No Perm',
            permissions: [],
            base_version: editableRoleVersion,
          }),
      ],
    ];

    for (const [label, reqPromise] of calls) {
      const res = await awaitSensitiveRequest(label, reqPromise);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
    }
  });
});
