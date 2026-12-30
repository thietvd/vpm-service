import { and, asc, eq, gt, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { BranchesService } from '../../src/modules/m2-customers/branches.service.js';
import { CustomersService } from '../../src/modules/m2-customers/customers.service.js';
import { branches } from '../../src/modules/m2-customers/schema.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';

describe('M2 Customers and Branches (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let engUser: LoggedInTestUser;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();
    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.cust.admin',
      full_name: 'Admin M2',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.cust.coord',
      full_name: 'Coord M2',
      roleCodes: ['COORD'],
      stationIds: [hn.id],
    });
    engUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.cust.eng',
      full_name: 'Eng M2',
      roleCodes: ['ENG'],
      stationIds: [hn.id],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('normalizes leading quotes/spaces on create, writes audit_log, and validates strict schema', async () => {
    const server = testApp.app.getHttpServer();

    // Missing register_address -> 400
    const missingAddrRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'No Address Bank',
      });
    expect(missingAddrRes.status).toBe(400);
    expectSafe(
      Object.is((missingAddrRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'missingAddrRes.body.code must match the expected value (value withheld)',
    );

    // Unknown bank_account field (D25) -> 400 (zod strict)
    const extraFieldRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Bank D25',
        register_address: '100 Duong A',
        bank_account: '123456789',
      });
    expect(extraFieldRes.status).toBe(400);
    expectSafe(
      Object.is((extraFieldRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'extraFieldRes.body.code must match the expected value (value withheld)',
    );

    // Valid create with leading single quote and spaces
    const createRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: "'TPBank Test ",
        alias: "  ''TPB ",
        register_address: " '57 Ly Thuong Kiet ",
        email: 'contact@example.com',
        level: 'VIP',
      });
    expect(createRes.status).toBe(201);
    const created = createRes.body as {
      id: number;
      name: string;
      alias: string | null;
      register_address: string;
      email: string | null;
      level: string | null;
      active: boolean;
    };
    expectSafeEqual(
      {
        name: created.name,
        alias: created.alias,
        register_address: created.register_address,
        email: created.email,
        level: created.level,
        active: created.active,
      },
      {
        name: 'TPBank Test',
        alias: 'TPB',
        register_address: '57 Ly Thuong Kiet',
        email: 'contact@example.com',
        level: 'VIP',
        active: true,
      },
      'created customer response must match expected fields',
    );
    customerId = created.id;

    // Verify audit_log written
    const logs = await testApp.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'customer'), eq(auditLog.entity_id, String(customerId))));
    expect(logs.some((l) => l.field === 'name' && l.new_value === 'TPBank Test')).toBe(true);
  });

  it('searches customers case-insensitively with escaped LIKE wildcards and active filter', async () => {
    const server = testApp.app.getHttpServer();

    const create2 = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Other Bank',
        register_address: '200 Duong B',
        active: false,
      });
    expect(create2.status).toBe(201);

    // Search q=tpb matches TPBank Test / TPB
    const searchRes = await request(server)
      .get('/api/v1/customers?q=tpb')
      .set('Cookie', adminUser.cookie);
    expect(searchRes.status).toBe(200);
    const searchBody = searchRes.body as { total: number; items: Array<{ id: number }> };
    expect(searchBody.total).toBe(1);
    expect(searchBody.items[0]?.id).toBe(customerId);

    // Search q=% must NOT return all rows
    const wildcardRes = await request(server)
      .get('/api/v1/customers?q=%25')
      .set('Cookie', adminUser.cookie);
    expect(wildcardRes.status).toBe(200);
    expect((wildcardRes.body as { total: number }).total).toBe(0);

    // Search q=_ must match ONLY a customer whose name contains a literal underscore
    const underscoreCustRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Bank_Literal_Underscore',
        register_address: '300 Duong C',
      });
    expect(underscoreCustRes.status).toBe(201);
    const underscoreCustId = (underscoreCustRes.body as { id: number }).id;

    const underscoreSearch = await request(server)
      .get('/api/v1/customers?q=_')
      .set('Cookie', adminUser.cookie);
    expect(underscoreSearch.status).toBe(200);
    const underscoreBody = underscoreSearch.body as { total: number; items: Array<{ id: number }> };
    expect(underscoreBody.total).toBe(1);
    expect(underscoreBody.items[0]?.id).toBe(underscoreCustId);

    // Filter active=false
    const inactiveRes = await request(server)
      .get('/api/v1/customers?active=false')
      .set('Cookie', adminUser.cookie);
    expect(inactiveRes.status).toBe(200);
    expect((inactiveRes.body as { total: number; items: Array<{ name: string }> }).total).toBe(1);
    expectSafe(
      Object.is(
        (inactiveRes.body as { items: Array<{ name: string }> }).items[0]?.name,
        'Other Bank',
      ),
      'inactiveRes.body.items[0].name must match the expected value (value withheld)',
    );
  });

  it('enforces customer permissions: COORD can read, COORD cannot create/update, ENG gets 403', async () => {
    const server = testApp.app.getHttpServer();

    const coordList = await request(server)
      .get('/api/v1/customers')
      .set('Cookie', coordUser.cookie);
    expect(coordList.status).toBe(200);

    const coordGet = await request(server)
      .get(`/api/v1/customers/${customerId}`)
      .set('Cookie', coordUser.cookie);
    expect(coordGet.status).toBe(200);

    const coordCreate = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({ name: 'Blocked Bank', register_address: '123 Street' });
    expect(coordCreate.status).toBe(403);

    const coordUpdate = await request(server)
      .put(`/api/v1/customers/${customerId}`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: 'Blocked Edit',
        register_address: '123 Street',
        active: true,
        base_version: await versionOf(testApp.db, 'customer', customerId),
      });
    expect(coordUpdate.status).toBe(403);

    const engList = await request(server).get('/api/v1/customers').set('Cookie', engUser.cookie);
    expect(engList.status).toBe(403);

    // CUSTOMER_SIGNER gets 403 on customer, branch, and contact read endpoints
    const signerUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.cust.signer',
      full_name: 'Signer M2',
      customer_id: customerId,
      roleCodes: ['CUSTOMER_SIGNER'],
    });
    expect(
      (await request(server).get('/api/v1/customers').set('Cookie', signerUser.cookie)).status,
    ).toBe(403);
    expect(
      (
        await request(server)
          .get(`/api/v1/customers/${customerId}`)
          .set('Cookie', signerUser.cookie)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(server)
          .get(`/api/v1/customers/${customerId}/branches`)
          .set('Cookie', signerUser.cookie)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(server)
          .get(`/api/v1/customers/${customerId}/contacts`)
          .set('Cookie', signerUser.cookie)
      ).status,
    ).toBe(403);
  });

  it('updates customer and writes diff audit_log', async () => {
    const server = testApp.app.getHttpServer();

    const updateRes = await request(server)
      .put(`/api/v1/customers/${customerId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'TPBank Test',
        alias: 'TPBank',
        register_address: '57 Ly Thuong Kiet',
        email: 'contact@example.com',
        level: 'MEDIUM',
        active: true,
        base_version: await versionOf(testApp.db, 'customer', customerId),
      });
    expect(updateRes.status).toBe(200);
    expectSafe(
      Object.is((updateRes.body as { level: string; alias: string }).level, 'MEDIUM'),
      'updateRes.body.level must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is((updateRes.body as { alias: string }).alias, 'TPBank'),
      'updateRes.body.alias must match the expected value (value withheld)',
    );

    const logs = await testApp.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'customer'), eq(auditLog.entity_id, String(customerId))));
    expect(
      logs.some((l) => l.field === 'level' && l.old_value === 'VIP' && l.new_value === 'MEDIUM'),
    ).toBe(true);
  });

  it('validates and manages branches under a customer, including coordinates, type, and service helpers', async () => {
    const server = testApp.app.getHttpServer();

    // Invalid latitude 91 -> 400
    const badLatRes = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Ha Noi',
        type: 'ONSITE',
        latitude: 91,
        longitude: 105.8,
      });
    expect(badLatRes.status).toBe(400);

    // Invalid type 'XYZ' -> 400
    const badTypeRes = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Ha Noi',
        type: 'XYZ',
      });
    expect(badTypeRes.status).toBe(400);

    // COORD cannot create branch -> 403
    const coordCreateBranch = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({ name: 'CN Blocked', type: 'ONSITE' });
    expect(coordCreateBranch.status).toBe(403);

    // Valid create branch
    const createBranchRes = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: " 'CN Hoan Kiem ",
        address: '12 Hang Bai',
        type: 'ONSITE',
        cit_company: 'CIT Corp',
        latitude: 21.028511,
        longitude: 105.804817,
      });
    expect(createBranchRes.status).toBe(201);
    const branch = createBranchRes.body as {
      id: number;
      customer_id: number;
      name: string;
      type: string;
      latitude: number | null;
      longitude: number | null;
    };
    expectSafeMatch(
      branch,
      {
        customer_id: customerId,
        name: 'CN Hoan Kiem',
        type: 'ONSITE',
        latitude: 21.028511,
        longitude: 105.804817,
      },
      'branch must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(typeof branch.latitude, 'number'),
      'typeof branch.latitude must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(typeof branch.longitude, 'number'),
      'typeof branch.longitude must match the expected value (value withheld)',
    );

    // COORD can list branches (flat array)
    const coordBranches = await request(server)
      .get(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', coordUser.cookie);
    expect(coordBranches.status).toBe(200);
    expect(Array.isArray(coordBranches.body)).toBe(true);
    expectSafeEqual(
      (coordBranches.body as Array<{ id: number }>).map((b) => b.id),
      [branch.id],
      'coordBranches.body.map b must match the expected value (value withheld)',
    );

    // Update branch
    const updateBranchRes = await request(server)
      .put(`/api/v1/customers/${customerId}/branches/${branch.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Hoan Kiem Updated',
        address: '12 Hang Bai',
        type: 'OFFSITE',
        cit_company: 'CIT Corp',
        latitude: 21.028511,
        longitude: 105.804817,
        base_version: await versionOf(testApp.db, 'branch', branch.id),
      });
    expect(updateBranchRes.status).toBe(200);
    expectSafe(
      Object.is((updateBranchRes.body as { type: string }).type, 'OFFSITE'),
      'updateBranchRes.body.type must match the expected value (value withheld)',
    );

    // Service methods for downstream modules (Task 6, 7, 8)
    const customersService = testApp.app.get(CustomersService);
    const branchesService = testApp.app.get(BranchesService);
    expect(await customersService.exists(customerId)).toBe(true);
    expect(await customersService.exists(999_999)).toBe(false);
    expect(await branchesService.belongsTo(branch.id, customerId)).toBe(true);
    expect(await branchesService.belongsTo(branch.id, 999_999)).toBe(false);
  });

  it('D54: allows null/omitted branch.type on POST and PUT, rejects invalid type preserving old value', async () => {
    const server = testApp.app.getHttpServer();

    const getMaxAuditId = async (): Promise<number> => {
      const [row] = await testApp.db
        .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
        .from(auditLog);
      return row?.maxId ?? 0;
    };

    const getAuditAfter = async (afterId: number) =>
      testApp.db
        .select({
          entity: auditLog.entity,
          entity_id: auditLog.entity_id,
          field: auditLog.field,
          old_value: auditLog.old_value,
          new_value: auditLog.new_value,
        })
        .from(auditLog)
        .where(gt(auditLog.id, afterId))
        .orderBy(asc(auditLog.id));

    const custRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'D54 Customer', register_address: '10 Duong D54' });
    expect(custRes.status).toBe(201);
    const d54CustomerId = (custRes.body as { id: number }).id;

    // 1. POST CN A with type: null
    const auditBeforeA = await getMaxAuditId();
    const resA = await request(server)
      .post(`/api/v1/customers/${d54CustomerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'CN A', type: null });
    expect(resA.status).toBe(201);
    const branchA = resA.body as { id: number; name: string; type: string | null };
    expectSafe(
      Object.is(branchA.name, 'CN A'),
      'branchA.name must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(branchA.type, null),
      'branchA.type must match the expected value (value withheld)',
    );

    const [dbA] = await testApp.db.select().from(branches).where(eq(branches.id, branchA.id));
    expectSafe(
      Object.is(dbA?.type, null),
      'dbA.type must match the expected value (value withheld)',
    );

    expectSafeEqual(
      await getAuditAfter(auditBeforeA),
      [
        {
          entity: 'branch',
          entity_id: String(branchA.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(d54CustomerId),
        },
        {
          entity: 'branch',
          entity_id: String(branchA.id),
          field: 'name',
          old_value: null,
          new_value: 'CN A',
        },
      ],
      'creating branch with null type must audit customer_id and name only',
    );

    // 2. POST CN B omitting type
    const resB = await request(server)
      .post(`/api/v1/customers/${d54CustomerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'CN B' });
    expect(resB.status).toBe(201);
    const branchB = resB.body as { id: number; name: string; type: string | null };
    expectSafe(
      Object.is(branchB.name, 'CN B'),
      'branchB.name must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(branchB.type, null),
      'branchB.type must match the expected value (value withheld)',
    );

    const [dbB] = await testApp.db.select().from(branches).where(eq(branches.id, branchB.id));
    expectSafe(
      Object.is(dbB?.type, null),
      'dbB.type must match the expected value (value withheld)',
    );

    // GET list returns type: null for both
    const list1 = await request(server)
      .get(`/api/v1/customers/${d54CustomerId}/branches`)
      .set('Cookie', adminUser.cookie);
    expect(list1.status).toBe(200);
    expectSafeEqual(
      (list1.body as Array<{ name: string; type: string | null }>).map((b) => ({
        name: b.name,
        type: b.type,
      })),
      [
        { name: 'CN A', type: null },
        { name: 'CN B', type: null },
      ],
      'list1 branches must equal the expected name and type (body withheld)',
    );

    // Update both to ONSITE
    const upA1 = await request(server)
      .put(`/api/v1/customers/${d54CustomerId}/branches/${branchA.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN A',
        type: 'ONSITE',
        base_version: await versionOf(testApp.db, 'branch', branchA.id),
      });
    expect(upA1.status).toBe(200);
    expectSafe(
      Object.is((upA1.body as { type: string | null }).type, 'ONSITE'),
      'upA1.body.type must match the expected value (value withheld)',
    );

    const upB1 = await request(server)
      .put(`/api/v1/customers/${d54CustomerId}/branches/${branchB.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN B',
        type: 'ONSITE',
        base_version: await versionOf(testApp.db, 'branch', branchB.id),
      });
    expect(upB1.status).toBe(200);
    expectSafe(
      Object.is((upB1.body as { type: string | null }).type, 'ONSITE'),
      'upB1.body.type must match the expected value (value withheld)',
    );

    // Clear both back to null: CN A with type: null, CN B omitting type
    const auditBeforeClearA = await getMaxAuditId();
    const upA2 = await request(server)
      .put(`/api/v1/customers/${d54CustomerId}/branches/${branchA.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN A',
        type: null,
        base_version: await versionOf(testApp.db, 'branch', branchA.id),
      });
    expect(upA2.status).toBe(200);
    expectSafe(
      Object.is((upA2.body as { type: string | null }).type, null),
      'upA2.body.type must match the expected value (value withheld)',
    );
    expectSafeEqual(
      await getAuditAfter(auditBeforeClearA),
      [
        {
          entity: 'branch',
          entity_id: String(branchA.id),
          field: 'type',
          old_value: 'ONSITE',
          new_value: null,
        },
      ],
      'clearing branch type to null must audit ONSITE to null',
    );

    const upB2 = await request(server)
      .put(`/api/v1/customers/${d54CustomerId}/branches/${branchB.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'CN B', base_version: await versionOf(testApp.db, 'branch', branchB.id) });
    expect(upB2.status).toBe(200);
    expectSafe(
      Object.is((upB2.body as { type: string | null }).type, null),
      'upB2.body.type must match the expected value (value withheld)',
    );

    const list2 = await request(server)
      .get(`/api/v1/customers/${d54CustomerId}/branches`)
      .set('Cookie', adminUser.cookie);
    expect(list2.status).toBe(200);
    expectSafeEqual(
      (list2.body as Array<{ name: string; type: string | null }>).map((b) => ({
        name: b.name,
        type: b.type,
      })),
      [
        { name: 'CN A', type: null },
        { name: 'CN B', type: null },
      ],
      'list2 branches must equal the expected name and type (body withheld)',
    );

    const [dbACleared] = await testApp.db
      .select()
      .from(branches)
      .where(eq(branches.id, branchA.id));
    const [dbBCleared] = await testApp.db
      .select()
      .from(branches)
      .where(eq(branches.id, branchB.id));
    expectSafe(
      Object.is(dbACleared?.type, null),
      'dbACleared.type must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(dbBCleared?.type, null),
      'dbBCleared.type must match the expected value (value withheld)',
    );

    // 3. POST CN C with type: 'onsite', then PUT same name with type: 'XYZ' -> 400 VALIDATION_FAILED, keeps ONSITE
    const resC = await request(server)
      .post(`/api/v1/customers/${d54CustomerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'CN C', type: 'onsite' });
    expect(resC.status).toBe(201);
    const branchC = resC.body as { id: number; type: string | null };
    expectSafe(
      Object.is(branchC.type, 'ONSITE'),
      'branchC.type must match the expected value (value withheld)',
    );

    const auditBeforeBadC = await getMaxAuditId();
    const badUpC = await request(server)
      .put(`/api/v1/customers/${d54CustomerId}/branches/${branchC.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN C',
        type: 'XYZ',
        base_version: await versionOf(testApp.db, 'branch', branchC.id),
      });
    expect(badUpC.status).toBe(400);
    expectSafe(
      Object.is((badUpC.body as { code: string }).code, 'VALIDATION_FAILED'),
      'badUpC.body.code must match the expected value (value withheld)',
    );

    const [dbC] = await testApp.db.select().from(branches).where(eq(branches.id, branchC.id));
    expectSafe(
      Object.is(dbC?.type, 'ONSITE'),
      'dbC.type must match the expected value (value withheld)',
    );
    expectSafeEqual(
      await getAuditAfter(auditBeforeBadC),
      [],
      'invalid branch type update must write no audit rows',
    );
  });
});
