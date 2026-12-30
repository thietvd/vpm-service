import { Controller, Get } from '@nestjs/common';
import { PERMISSIONS } from '@vpm/shared';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { parseAuditJson } from '../helpers/audit-json.js';
import { RequirePermission } from '../../src/modules/m1-platform/core/require-permission.js';
import { auditLog, rolePermissions, roles } from '../../src/modules/m1-platform/schema.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';

@Controller('test-rbac-probe')
class TestRbacProbeController {
  @RequirePermission('sla.manage')
  @Get('sla-only')
  slaOnly(): { ok: true } {
    return { ok: true };
  }

  @RequirePermission('sla.manage', 'audit.view')
  @Get('sla-or-audit')
  slaOrAudit(): { ok: true } {
    return { ok: true };
  }
}

describe('M1 Roles & Permissions (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let engUser: LoggedInTestUser;
  let signerUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp({
      controllers: [TestRbacProbeController],
    });
    const server = testApp.app.getHttpServer();
    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'roles.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'roles.coord',
      roleCodes: ['COORD'],
    });
    engUser = await createAndLoginUser(testApp.db, server, {
      username: 'roles.eng',
      roleCodes: ['ENG'],
    });
    const cust = await insertTestCustomer(testApp.db);
    signerUser = await createAndLoginUser(testApp.db, server, {
      username: 'roles.signer',
      customer_id: cust.id,
      roleCodes: ['CUSTOMER_SIGNER'],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('lists seeded roles with implicit ADMIN permissions (not stored in role_permission) and exact matrix 3.3 defaults', async () => {
    const res = await request(testApp.app.getHttpServer())
      .get('/api/v1/roles')
      .set('Cookie', adminUser.cookie);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const items = res.body as Array<{
      id: number;
      code: string;
      name_vi: string;
      name_en: string;
      permissions: string[];
      created_at: string;
      updated_at: string;
    }>;

    expectSafeEqual(
      items.map((r) => r.code),
      ['ADMIN', 'COORD', 'TEAM_LEAD', 'ENG', 'CUSTOMER_SIGNER'],
      'items.map r must match the expected value (value withheld)',
    );

    const byCode = new Map(items.map((r) => [r.code, r]));
    expectSafeEqual(
      byCode.get('ADMIN')?.permissions,
      [...PERMISSIONS],
      'byCode.get .permissions must match the expected value (value withheld)',
    );
    expectSafeEqual(
      byCode.get('COORD')?.permissions,
      [
        'team.view',
        'team.manage',
        'audit.view',
        'customer.view',
        'contact.manage',
        'equipment.view',
        'email.handle',
      ],
      'byCode.get .permissions must match the expected value (value withheld)',
    );
    expectSafeEqual(
      byCode.get('TEAM_LEAD')?.permissions,
      ['team.view'],
      'byCode.get .permissions must match the expected value (value withheld)',
    );
    expectSafeEqual(
      byCode.get('ENG')?.permissions,
      [],
      'byCode.get .permissions must match the expected value (value withheld)',
    );
    expectSafeEqual(
      byCode.get('CUSTOMER_SIGNER')?.permissions,
      [],
      'byCode.get .permissions must match the expected value (value withheld)',
    );
    const createdAt = byCode.get('ADMIN')?.created_at;
    expectSafe(
      typeof createdAt === 'string' && /\+07:00$/.test(createdAt),
      'byCode.get .created_at must match the expected value (value withheld)',
    );

    // Verify ADMIN has zero rows in role_permission table (implicit all permissions)
    const adminRole = byCode.get('ADMIN');
    expect(adminRole).toBeDefined();
    const adminPermRows = await testApp.db
      .select()
      .from(rolePermissions)
      .where(eq(rolePermissions.role_id, adminRole!.id));
    expectSafeEqual(adminPermRows, [], 'ADMIN must have no role_permission row');
  });

  it('rejects non-admin roles calling /roles endpoints with 403 FORBIDDEN', async () => {
    const server = testApp.app.getHttpServer();

    for (const user of [coordUser, engUser, signerUser]) {
      const getRes = await request(server).get('/api/v1/roles').set('Cookie', user.cookie);
      expect(getRes.status).toBe(403);
      expectSafeMatch(
        getRes.body,
        { code: 'FORBIDDEN' },
        'getRes body must match the expected value (body withheld)',
      );

      const postRes = await request(server)
        .post('/api/v1/roles')
        .set('Cookie', user.cookie)
        .set('X-CSRF-Token', user.csrfToken)
        .send({ code: 'NO_ACCESS', name_vi: 'A', name_en: 'A', permissions: [] });
      expect(postRes.status).toBe(403);
      expectSafeMatch(
        postRes.body,
        { code: 'FORBIDDEN' },
        'postRes body must match the expected value (body withheld)',
      );
    }
  });

  it('enforces @RequirePermission with OR semantics and evaluates permissions live from DB on every request', async () => {
    const server = testApp.app.getHttpServer();

    // Initially COORD has audit.view (passes OR route) but NOT sla.manage (fails sla-only)
    const beforeSla = await request(server)
      .get('/api/v1/test-rbac-probe/sla-only')
      .set('Cookie', coordUser.cookie);
    expect(beforeSla.status).toBe(403);
    expectSafeMatch(
      beforeSla.body,
      { code: 'FORBIDDEN' },
      'beforeSla body must match the expected value (body withheld)',
    );

    const beforeOr = await request(server)
      .get('/api/v1/test-rbac-probe/sla-or-audit')
      .set('Cookie', coordUser.cookie);
    expect(beforeOr.status).toBe(200);

    // ENG has neither permission
    const engOr = await request(server)
      .get('/api/v1/test-rbac-probe/sla-or-audit')
      .set('Cookie', engUser.cookie);
    expect(engOr.status).toBe(403);

    // ADMIN implicitly passes any @RequirePermission
    const adminSla = await request(server)
      .get('/api/v1/test-rbac-probe/sla-only')
      .set('Cookie', adminUser.cookie);
    expect(adminSla.status).toBe(200);

    // Find COORD role and add sla.manage
    const [coordRole] = await testApp.db
      .select()
      .from(roles)
      .where(eq(roles.code, 'COORD'))
      .limit(1);
    expect(coordRole).toBeDefined();

    const addRes = await request(server)
      .put(`/api/v1/roles/${coordRole!.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name_vi: 'Điều phối',
        name_en: 'Coordinator',
        permissions: [
          'customer.view',
          'contact.manage',
          'equipment.view',
          'team.view',
          'team.manage',
          'audit.view',
          'email.handle',
          'sla.manage',
        ],
        base_version: await versionOf(testApp.db, 'role', coordRole!.id),
      });
    expect(addRes.status).toBe(200);
    expectSafe(
      (addRes.body as { permissions: string[] }).permissions.includes('sla.manage'),
      'added permission must be returned (value withheld)',
    );

    // Without re-login, existing COORD session can now call sla-only!
    const afterAdd = await request(server)
      .get('/api/v1/test-rbac-probe/sla-only')
      .set('Cookie', coordUser.cookie);
    expect(afterAdd.status).toBe(200);
    expectSafeEqual(
      afterAdd.body,
      { ok: true },
      'afterAdd body must equal the expected value (body withheld)',
    );

    const expectedCoordBasePerms = [
      'team.view',
      'team.manage',
      'audit.view',
      'customer.view',
      'contact.manage',
      'equipment.view',
      'email.handle',
    ];
    // In the order of `PERMISSIONS`.
    const expectedCoordWithSlaPerms = [
      ...expectedCoordBasePerms.slice(0, -1),
      'sla.manage',
      'email.handle',
    ];

    // Audit log recorded adding sla.manage (non-null old_value/new_value with exact full arrays)
    const roleAuditsAfterAdd = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'role'))
      .orderBy(asc(auditLog.id));
    const addPermAudits = roleAuditsAfterAdd.filter(
      (row) => row.entity_id === String(coordRole!.id) && row.field === 'permissions',
    );
    expect(addPermAudits.length).toBe(1);
    const addPermAudit = addPermAudits[0]!;
    expectSafe(
      !Object.is(addPermAudit.old_value, null),
      'addPermAudit.old_value must match the expected value (value withheld)',
    );
    expectSafe(
      !Object.is(addPermAudit.new_value, null),
      'addPermAudit.new_value must match the expected value (value withheld)',
    );
    expectSafeEqual(
      parseAuditJson(addPermAudit.old_value),
      expectedCoordBasePerms,
      'role add-permission audit old_value must match base permissions',
    );
    expectSafeEqual(
      parseAuditJson(addPermAudit.new_value),
      expectedCoordWithSlaPerms,
      'role add-permission audit new_value must match updated permissions',
    );

    // Remove sla.manage again -> immediately denied on the same session
    const removeRes = await request(server)
      .put(`/api/v1/roles/${coordRole!.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name_vi: 'Điều phối',
        name_en: 'Coordinator',
        permissions: [
          'customer.view',
          'contact.manage',
          'equipment.view',
          'team.view',
          'team.manage',
          'audit.view',
          'email.handle',
        ],
        base_version: await versionOf(testApp.db, 'role', coordRole!.id),
      });
    expect(removeRes.status).toBe(200);

    // Audit log recorded exact second permissions row for removal (non-null old_value/new_value)
    const roleAuditsAfterRemove = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'role'))
      .orderBy(asc(auditLog.id));
    const permAudits = roleAuditsAfterRemove.filter(
      (row) => row.entity_id === String(coordRole!.id) && row.field === 'permissions',
    );
    expect(permAudits.length).toBe(2);
    const removePermAudit = permAudits[1]!;
    expectSafe(
      !Object.is(removePermAudit.old_value, null),
      'removePermAudit.old_value must match the expected value (value withheld)',
    );
    expectSafe(
      !Object.is(removePermAudit.new_value, null),
      'removePermAudit.new_value must match the expected value (value withheld)',
    );
    expectSafeEqual(
      parseAuditJson(removePermAudit.old_value),
      expectedCoordWithSlaPerms,
      'role remove-permission audit old_value must match prior permissions',
    );
    expectSafeEqual(
      parseAuditJson(removePermAudit.new_value),
      expectedCoordBasePerms,
      'role remove-permission audit new_value must match base permissions',
    );

    const afterRemove = await request(server)
      .get('/api/v1/test-rbac-probe/sla-only')
      .set('Cookie', coordUser.cookie);
    expect(afterRemove.status).toBe(403);
    expectSafeMatch(
      afterRemove.body,
      { code: 'FORBIDDEN' },
      'afterRemove body must match the expected value (body withheld)',
    );
  });

  it('rejects unknown permissions with 400 and protects ADMIN from modification with 422 ROLE_PROTECTED', async () => {
    const server = testApp.app.getHttpServer();

    const [adminRole] = await testApp.db
      .select()
      .from(roles)
      .where(eq(roles.code, 'ADMIN'))
      .limit(1);
    expect(adminRole).toBeDefined();

    const badPerm = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'CUSTOM_BAD_PERM',
        name_vi: 'Vai trò sai quyền',
        name_en: 'Bad Perm Role',
        permissions: ['x.y'],
      });
    expect(badPerm.status).toBe(400);
    expectSafeMatch(
      badPerm.body,
      { code: 'VALIDATION_FAILED' },
      'badPerm body must match the expected value (body withheld)',
    );

    const editAdmin = await request(server)
      .put(`/api/v1/roles/${adminRole!.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name_vi: 'Admin mới',
        name_en: 'New Admin',
        permissions: ['user.manage'],
        base_version: await versionOf(testApp.db, 'role', adminRole!.id),
      });
    expect(editAdmin.status).toBe(422);
    expectSafeMatch(
      editAdmin.body,
      { code: 'ROLE_PROTECTED' },
      'editAdmin body must match the expected value (body withheld)',
    );
  });

  it('creates custom role with audit_log, rejects duplicate code with 409, and rejects changing code on PUT', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'REPORT_VIEWER',
        name_vi: 'Xem báo cáo',
        name_en: 'Report Viewer',
        permissions: ['audit.view', 'equipment.view', 'audit.view'],
      });
    expect(createRes.status).toBe(201);
    expectSafeMatch(
      createRes.body,
      {
        code: 'REPORT_VIEWER',
        name_vi: 'Xem báo cáo',
        name_en: 'Report Viewer',
        permissions: ['audit.view', 'equipment.view'],
      },
      'createRes body must match the expected value (body withheld)',
    );
    const createdId = (createRes.body as { id: number }).id;

    // Duplicate code -> 409 CONFLICT with details.field = 'code'
    const dupRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'REPORT_VIEWER',
        name_vi: 'Trùng',
        name_en: 'Duplicate',
        permissions: [],
      });
    expect(dupRes.status).toBe(409);
    expectSafeMatch(
      dupRes.body,
      {
        code: 'CONFLICT',
        details: { field: 'code' },
      },
      'dupRes body must match the expected value (body withheld)',
    );

    // Attempting to send code on PUT -> 400 (strictObject)
    const putCodeRes = await request(server)
      .put(`/api/v1/roles/${createdId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'RENAMED',
        name_vi: 'Xem báo cáo 2',
        name_en: 'Report Viewer 2',
        permissions: [],
        base_version: await versionOf(testApp.db, 'role', createdId),
      });
    expect(putCodeRes.status).toBe(400);
    expectSafeMatch(
      putCodeRes.body,
      { code: 'VALIDATION_FAILED' },
      'putCodeRes body must match the expected value (body withheld)',
    );

    // Unknown id -> 404
    const notFoundRes = await request(server)
      .put('/api/v1/roles/999999')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name_vi: 'A',
        name_en: 'A',
        permissions: [],
        base_version: 1,
      });
    expect(notFoundRes.status).toBe(404);
    expectSafeMatch(
      notFoundRes.body,
      { code: 'NOT_FOUND' },
      'notFoundRes body must match the expected value (body withheld)',
    );

    // Audit log recorded creation
    const audits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'role'))
      .orderBy(asc(auditLog.id));
    expect(
      audits.some(
        (r) =>
          r.entity_id === String(createdId) &&
          r.field === 'code' &&
          r.new_value === 'REPORT_VIEWER',
      ),
    ).toBe(true);
  });

  it('prevents non-ADMIN role.manage callers from granting permissions they lack or editing their own role (A3)', async () => {
    const server = testApp.app.getHttpServer();

    // ADMIN creates a delegated role manager role with role.manage + audit.view only
    const delegatedRoleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'DELEGATED_ROLE_MGR',
        name_vi: 'Quản lý vai trò ủy quyền',
        name_en: 'Delegated Role Manager',
        permissions: ['role.manage', 'audit.view'],
      });
    expect(delegatedRoleRes.status).toBe(201);
    const delegatedRoleId = (delegatedRoleRes.body as { id: number }).id;

    const delegatedMgr = await createAndLoginUser(testApp.db, server, {
      username: 'roles.delegated.mgr',
      all_stations: true,
      roleCodes: ['DELEGATED_ROLE_MGR'],
    });

    // Cannot create a role with a permission caller does not hold (settings.manage) -> 403
    const createEscalate = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', delegatedMgr.cookie)
      .set('X-CSRF-Token', delegatedMgr.csrfToken)
      .send({
        code: 'ESCALATED_ROLE',
        name_vi: 'Leo thang',
        name_en: 'Escalated',
        permissions: ['audit.view', 'settings.manage'],
      });
    expect(createEscalate.status).toBe(403);
    expectSafeMatch(
      createEscalate.body,
      { code: 'FORBIDDEN' },
      'createEscalate body must match the expected value (body withheld)',
    );

    // CAN create a role whose permissions are a subset of caller's permissions -> 201
    const createSubset = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', delegatedMgr.cookie)
      .set('X-CSRF-Token', delegatedMgr.csrfToken)
      .send({
        code: 'SUBSET_AUDITOR',
        name_vi: 'Xem nhật ký',
        name_en: 'Subset Auditor',
        permissions: ['audit.view'],
      });
    expect(createSubset.status).toBe(201);
    const subsetRoleId = (createSubset.body as { id: number }).id;

    // Cannot PUT to add a permission caller does not hold (sla.manage) -> 403
    const putEscalate = await request(server)
      .put(`/api/v1/roles/${subsetRoleId}`)
      .set('Cookie', delegatedMgr.cookie)
      .set('X-CSRF-Token', delegatedMgr.csrfToken)
      .send({
        name_vi: 'Xem nhật ký',
        name_en: 'Subset Auditor',
        permissions: ['audit.view', 'sla.manage'],
        base_version: await versionOf(testApp.db, 'role', subsetRoleId),
      });
    expect(putEscalate.status).toBe(403);
    expectSafeMatch(
      putEscalate.body,
      { code: 'FORBIDDEN' },
      'putEscalate body must match the expected value (body withheld)',
    );

    // Cannot edit a role that the caller themselves currently holds -> 403
    const editOwnRole = await request(server)
      .put(`/api/v1/roles/${delegatedRoleId}`)
      .set('Cookie', delegatedMgr.cookie)
      .set('X-CSRF-Token', delegatedMgr.csrfToken)
      .send({
        name_vi: 'Đổi tên chính mình',
        name_en: 'Rename Own Role',
        permissions: ['role.manage', 'audit.view'],
        base_version: await versionOf(testApp.db, 'role', delegatedRoleId),
      });
    expect(editOwnRole.status).toBe(403);
    expectSafeMatch(
      editOwnRole.body,
      { code: 'FORBIDDEN' },
      'editOwnRole body must match the expected value (body withheld)',
    );
  });

  it('locks CUSTOMER_SIGNER permissions with 422 ROLE_PROTECTED (after 403 check) while allowing name updates', async () => {
    const server = testApp.app.getHttpServer();

    const [signerRole] = await testApp.db
      .select()
      .from(roles)
      .where(eq(roles.code, 'CUSTOMER_SIGNER'))
      .limit(1);
    expect(signerRole).toBeDefined();

    const auditsBefore = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'role'));

    // ADMIN trying to grant customer.view to CUSTOMER_SIGNER -> 422 ROLE_PROTECTED, no DB/audit change
    const addPermRes = await request(server)
      .put(`/api/v1/roles/${signerRole!.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name_vi: signerRole!.name_vi,
        name_en: signerRole!.name_en,
        permissions: ['customer.view'],
        base_version: await versionOf(testApp.db, 'role', signerRole!.id),
      });
    expect(addPermRes.status).toBe(422);
    expectSafeMatch(
      addPermRes.body,
      { code: 'ROLE_PROTECTED' },
      'addPermRes body must match the expected value (body withheld)',
    );

    const signerPermRows = await testApp.db
      .select()
      .from(rolePermissions)
      .where(eq(rolePermissions.role_id, signerRole!.id));
    expectSafeEqual(signerPermRows, [], 'CUSTOMER_SIGNER must have no role_permission row');

    const auditsAfterRejected = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'role'));
    expectSafe(
      auditsAfterRejected.length === auditsBefore.length,
      'rejected role update must not add an audit row',
    );

    // Non-ADMIN role.manage caller lacking customer.view gets 403 FORBIDDEN (checked before 422 ROLE_PROTECTED)
    const narrowRoleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'NARROW_ROLE_ADMIN',
        name_vi: 'Quản lý vai trò hẹp',
        name_en: 'Narrow Role Admin',
        permissions: ['role.manage'],
      });
    expect(narrowRoleRes.status).toBe(201);

    const narrowMgr = await createAndLoginUser(testApp.db, server, {
      username: 'roles.narrow.signer.test',
      all_stations: true,
      roleCodes: ['NARROW_ROLE_ADMIN'],
    });

    const forbiddenFirst = await request(server)
      .put(`/api/v1/roles/${signerRole!.id}`)
      .set('Cookie', narrowMgr.cookie)
      .set('X-CSRF-Token', narrowMgr.csrfToken)
      .send({
        name_vi: signerRole!.name_vi,
        name_en: signerRole!.name_en,
        permissions: ['customer.view'],
        base_version: await versionOf(testApp.db, 'role', signerRole!.id),
      });
    expect(forbiddenFirst.status).toBe(403);
    expectSafeMatch(
      forbiddenFirst.body,
      { code: 'FORBIDDEN' },
      'forbiddenFirst body must match the expected value (body withheld)',
    );

    // Updating only name_vi/name_en with permissions: [] succeeds with 200 and writes audit_log
    const renameRes = await request(server)
      .put(`/api/v1/roles/${signerRole!.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name_vi: 'Đại diện khách hàng ký',
        name_en: 'Customer Signer Updated',
        permissions: [],
        base_version: await versionOf(testApp.db, 'role', signerRole!.id),
      });
    expect(renameRes.status).toBe(200);
    expectSafeMatch(
      renameRes.body,
      {
        code: 'CUSTOMER_SIGNER',
        name_vi: 'Đại diện khách hàng ký',
        name_en: 'Customer Signer Updated',
        permissions: [],
      },
      'renameRes body must match the expected value (body withheld)',
    );

    const roleAuditsAfterRename = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'role'))
      .orderBy(asc(auditLog.id));
    expect(
      roleAuditsAfterRename.some(
        (r) =>
          r.entity_id === String(signerRole!.id) &&
          r.field === 'name_vi' &&
          r.new_value === 'Đại diện khách hàng ký',
      ),
    ).toBe(true);
  });
});
