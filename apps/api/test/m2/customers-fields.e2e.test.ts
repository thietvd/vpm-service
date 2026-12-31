import type { CustomerDto, Page } from '@vpm/shared';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { customers } from '../../src/modules/m2-customers/schema.js';
import { createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { errorOf, versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { getMaxAuditId } from '../helpers/writer-verification.js';

interface AuditRowProjection {
  entity: string;
  entity_id: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
}

describe('M2 Customers field coverage (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.custfields.admin',
      full_name: 'Admin Cust Fields',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    // Decoy customer stored first so a missing id filter on GET/PUT hits a different record.
    const decoyRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Decoy Customer Bank',
        alias: 'DECOY',
        register_address: '999 Duong Decoy',
        email: 'decoy.customer@example.com',
        level: 'VIP',
      });
    expect(decoyRes.status).toBe(201);
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function countCustomers(): Promise<number> {
    const [row] = await testApp.db.select({ total: sql<number>`COUNT(*)::int` }).from(customers);
    return row?.total ?? 0;
  }

  async function customerAuditRows(customerId: number, afterId = 0): Promise<AuditRowProjection[]> {
    return testApp.db
      .select({
        entity: auditLog.entity,
        entity_id: auditLog.entity_id,
        field: auditLog.field,
        old_value: auditLog.old_value,
        new_value: auditLog.new_value,
      })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'customer'),
          eq(auditLog.entity_id, String(customerId)),
          gt(auditLog.id, afterId),
        ),
      )
      .orderBy(asc(auditLog.field), asc(auditLog.id));
  }

  async function getCustomer(id: number): Promise<CustomerDto> {
    const res = await request(testApp.app.getHttpServer())
      .get(`/api/v1/customers/${id}`)
      .set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);
    return res.body as CustomerDto;
  }

  it('T376-01: POST stores level read back via GET and audits alias, register_address, email, and level', async () => {
    const server = testApp.app.getHttpServer();
    const auditBefore = await getMaxAuditId(testApp.db);

    const createRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Alpha Create Bank',
        alias: 'ACB Test',
        register_address: '100 Duong So 1',
        email: 'alpha.create@example.com',
        level: 'VIP',
      });
    expect(createRes.status).toBe(201);
    const createdId = (createRes.body as CustomerDto).id;

    const fetched = await getCustomer(createdId);
    expectSafe(fetched.name === 'Alpha Create Bank', 'GET customer name must match created value');
    expectSafe(fetched.alias === 'ACB Test', 'GET customer alias must match created value');
    expectSafe(
      fetched.register_address === '100 Duong So 1',
      'GET customer register_address must match created value',
    );
    expectSafe(
      fetched.email === 'alpha.create@example.com',
      'GET customer email must match created value',
    );
    expectSafe(fetched.level === 'VIP', 'GET customer level must match created VIP level');
    expectSafe(fetched.active === true, 'GET customer active must default to true');

    const rows = await customerAuditRows(createdId, auditBefore);
    expectSafeEqual(
      rows,
      [
        {
          entity: 'customer',
          entity_id: String(createdId),
          field: 'active',
          old_value: null,
          new_value: 'true',
        },
        {
          entity: 'customer',
          entity_id: String(createdId),
          field: 'alias',
          old_value: null,
          new_value: 'ACB Test',
        },
        {
          entity: 'customer',
          entity_id: String(createdId),
          field: 'email',
          old_value: null,
          new_value: 'alpha.create@example.com',
        },
        {
          entity: 'customer',
          entity_id: String(createdId),
          field: 'level',
          old_value: null,
          new_value: 'VIP',
        },
        {
          entity: 'customer',
          entity_id: String(createdId),
          field: 'name',
          old_value: null,
          new_value: 'Alpha Create Bank',
        },
        {
          entity: 'customer',
          entity_id: String(createdId),
          field: 'register_address',
          old_value: null,
          new_value: '100 Duong So 1',
        },
      ],
      'POST customer must write exact audit rows for active, alias, email, level, name, and register_address',
    );
  });

  it('T376-02: rejects missing name or register_address with 400 VALIDATION_FAILED and inserts no row', async () => {
    const server = testApp.app.getHttpServer();

    const countBeforeMissingName = await countCustomers();
    const auditBeforeMissingName = await getMaxAuditId(testApp.db);
    const missingNameRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        register_address: '12 Duong Missing Name',
      });
    expect(missingNameRes.status).toBe(400);
    expectSafeEqual(
      errorOf({ status: missingNameRes.status, body: missingNameRes.body as unknown }),
      { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
      'missing name must return 400 VALIDATION_FAILED',
    );
    expect(await countCustomers()).toBe(countBeforeMissingName);
    expect(await getMaxAuditId(testApp.db)).toBe(auditBeforeMissingName);

    const countBeforeMissingAddr = await countCustomers();
    const auditBeforeMissingAddr = await getMaxAuditId(testApp.db);
    const missingAddrRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Missing Address Bank',
      });
    expect(missingAddrRes.status).toBe(400);
    expectSafeEqual(
      errorOf({ status: missingAddrRes.status, body: missingAddrRes.body as unknown }),
      { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
      'missing register_address must return 400 VALIDATION_FAILED',
    );
    expect(await countCustomers()).toBe(countBeforeMissingAddr);
    expect(await getMaxAuditId(testApp.db)).toBe(auditBeforeMissingAddr);
  });

  it('T376-03: saves MEDIUM level and reads back MEDIUM via GET on create and update', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Medium Create Bank',
        register_address: '20 Duong Medium',
        level: 'MEDIUM',
      });
    expect(createRes.status).toBe(201);
    const createdId = (createRes.body as CustomerDto).id;

    const afterCreate = await getCustomer(createdId);
    expectSafe(afterCreate.level === 'MEDIUM', 'GET must return MEDIUM after POST');

    const vipRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Vip To Medium Bank',
        register_address: '21 Duong Medium',
        level: 'VIP',
      });
    expect(vipRes.status).toBe(201);
    const vipId = (vipRes.body as CustomerDto).id;

    const putRes = await request(server)
      .put(`/api/v1/customers/${vipId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Vip To Medium Bank',
        alias: null,
        register_address: '21 Duong Medium',
        email: null,
        level: 'MEDIUM',
        active: true,
        base_version: await versionOf(testApp.db, 'customer', vipId),
      });
    expect(putRes.status).toBe(200);

    const afterPut = await getCustomer(vipId);
    expectSafe(afterPut.level === 'MEDIUM', 'GET must return MEDIUM after PUT');
  });

  it('T376-04: accepts NORMAL and null levels on POST and PUT and rejects unknown level values', async () => {
    const server = testApp.app.getHttpServer();

    const normalRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Normal Level Bank',
        register_address: '30 Duong Normal',
        level: 'NORMAL',
      });
    expect(normalRes.status).toBe(201);
    const normalId = (normalRes.body as CustomerDto).id;
    expectSafe((await getCustomer(normalId)).level === 'NORMAL', 'GET must read back NORMAL');

    const nullRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Null Level Bank',
        register_address: '31 Duong Null',
        level: null,
      });
    expect(nullRes.status).toBe(201);
    const nullId = (nullRes.body as CustomerDto).id;
    expectSafe((await getCustomer(nullId)).level === null, 'GET must read back null level');

    const putNormalRes = await request(server)
      .put(`/api/v1/customers/${nullId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Null Level Bank',
        alias: null,
        register_address: '31 Duong Null',
        email: null,
        level: 'NORMAL',
        active: true,
        base_version: await versionOf(testApp.db, 'customer', nullId),
      });
    expect(putNormalRes.status).toBe(200);
    expectSafe((await getCustomer(nullId)).level === 'NORMAL', 'PUT must persist NORMAL level');

    const putNullRes = await request(server)
      .put(`/api/v1/customers/${nullId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Null Level Bank',
        alias: null,
        register_address: '31 Duong Null',
        email: null,
        level: null,
        active: true,
        base_version: await versionOf(testApp.db, 'customer', nullId),
      });
    expect(putNullRes.status).toBe(200);
    expectSafe((await getCustomer(nullId)).level === null, 'PUT must persist null level');

    const countBeforeInvalid = await countCustomers();
    const invalidPost = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Invalid Level Bank',
        register_address: '32 Duong Invalid',
        level: 'GOLD',
      });
    expect(invalidPost.status).toBe(400);
    expectSafeEqual(
      errorOf({ status: invalidPost.status, body: invalidPost.body as unknown }),
      { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
      'POST with unknown level must return 400 VALIDATION_FAILED',
    );
    expect(await countCustomers()).toBe(countBeforeInvalid);

    const invalidPut = await request(server)
      .put(`/api/v1/customers/${normalId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Normal Level Bank',
        alias: null,
        register_address: '30 Duong Normal',
        email: null,
        level: 'GOLD',
        active: true,
        base_version: await versionOf(testApp.db, 'customer', normalId),
      });
    expect(invalidPut.status).toBe(400);
    expectSafeEqual(
      errorOf({ status: invalidPut.status, body: invalidPut.body as unknown }),
      { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
      'PUT with unknown level must return 400 VALIDATION_FAILED',
    );
    expectSafe(
      (await getCustomer(normalId)).level === 'NORMAL',
      'rejected PUT must preserve existing NORMAL level',
    );
  });

  it('T376-05: editing only customer level writes exactly one audit row for level with old and new values', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Level Audit Bank',
        alias: 'LAB',
        register_address: '40 Duong Level Audit',
        email: 'level.audit@example.com',
        level: 'VIP',
      });
    expect(createRes.status).toBe(201);
    const id = (createRes.body as CustomerDto).id;

    const auditBefore = await getMaxAuditId(testApp.db);
    const putRes = await request(server)
      .put(`/api/v1/customers/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Level Audit Bank',
        alias: 'LAB',
        register_address: '40 Duong Level Audit',
        email: 'level.audit@example.com',
        level: 'NORMAL',
        active: true,
        base_version: await versionOf(testApp.db, 'customer', id),
      });
    expect(putRes.status).toBe(200);

    const fetched = await getCustomer(id);
    expectSafe(fetched.name === 'Level Audit Bank', 'unchanged name must stay intact');
    expectSafe(fetched.alias === 'LAB', 'unchanged alias must stay intact');
    expectSafe(
      fetched.register_address === '40 Duong Level Audit',
      'unchanged register_address must stay intact',
    );
    expectSafe(fetched.email === 'level.audit@example.com', 'unchanged email must stay intact');
    expectSafe(fetched.level === 'NORMAL', 'updated level must be NORMAL');
    expectSafe(fetched.active === true, 'unchanged active must stay true');

    const rows = await customerAuditRows(id, auditBefore);
    expectSafeEqual(
      rows,
      [
        {
          entity: 'customer',
          entity_id: String(id),
          field: 'level',
          old_value: 'VIP',
          new_value: 'NORMAL',
        },
      ],
      'editing only level must produce exactly one audit row for level from VIP to NORMAL',
    );
  });

  it('T376-06: editing alias, register_address, and email separately persists on GET and audits old and new values', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Other Fields Bank',
        alias: 'Alias Old',
        register_address: 'Addr Old 10',
        email: 'old.fields@example.com',
        level: 'VIP',
      });
    expect(createRes.status).toBe(201);
    const id = (createRes.body as CustomerDto).id;

    // 1. Edit only alias
    const auditBeforeAlias = await getMaxAuditId(testApp.db);
    const putAlias = await request(server)
      .put(`/api/v1/customers/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Other Fields Bank',
        alias: 'Alias New',
        register_address: 'Addr Old 10',
        email: 'old.fields@example.com',
        level: 'VIP',
        active: true,
        base_version: await versionOf(testApp.db, 'customer', id),
      });
    expect(putAlias.status).toBe(200);
    const afterAlias = await getCustomer(id);
    expectSafe(
      afterAlias.name === 'Other Fields Bank',
      'name must remain unchanged after alias edit',
    );
    expectSafe(afterAlias.alias === 'Alias New', 'GET must return updated alias');
    expectSafe(
      afterAlias.register_address === 'Addr Old 10',
      'register_address must remain unchanged after alias edit',
    );
    expectSafe(
      afterAlias.email === 'old.fields@example.com',
      'email must remain unchanged after alias edit',
    );
    expectSafe(afterAlias.level === 'VIP', 'level must remain unchanged after alias edit');
    expectSafeEqual(
      await customerAuditRows(id, auditBeforeAlias),
      [
        {
          entity: 'customer',
          entity_id: String(id),
          field: 'alias',
          old_value: 'Alias Old',
          new_value: 'Alias New',
        },
      ],
      'alias edit must write exactly one audit row with old and new alias',
    );

    // 2. Edit only register_address
    const auditBeforeAddr = await getMaxAuditId(testApp.db);
    const putAddr = await request(server)
      .put(`/api/v1/customers/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Other Fields Bank',
        alias: 'Alias New',
        register_address: 'Addr New 20',
        email: 'old.fields@example.com',
        level: 'VIP',
        active: true,
        base_version: await versionOf(testApp.db, 'customer', id),
      });
    expect(putAddr.status).toBe(200);
    const afterAddr = await getCustomer(id);
    expectSafe(
      afterAddr.name === 'Other Fields Bank',
      'name must remain unchanged after address edit',
    );
    expectSafe(afterAddr.alias === 'Alias New', 'alias must remain unchanged after address edit');
    expectSafe(
      afterAddr.register_address === 'Addr New 20',
      'GET must return updated register_address',
    );
    expectSafe(
      afterAddr.email === 'old.fields@example.com',
      'email must remain unchanged after address edit',
    );
    expectSafe(afterAddr.level === 'VIP', 'level must remain unchanged after address edit');
    expectSafeEqual(
      await customerAuditRows(id, auditBeforeAddr),
      [
        {
          entity: 'customer',
          entity_id: String(id),
          field: 'register_address',
          old_value: 'Addr Old 10',
          new_value: 'Addr New 20',
        },
      ],
      'register_address edit must write exactly one audit row with old and new address',
    );

    // 3. Edit only email
    const auditBeforeEmail = await getMaxAuditId(testApp.db);
    const putEmail = await request(server)
      .put(`/api/v1/customers/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Other Fields Bank',
        alias: 'Alias New',
        register_address: 'Addr New 20',
        email: 'new.fields@example.com',
        level: 'VIP',
        active: true,
        base_version: await versionOf(testApp.db, 'customer', id),
      });
    expect(putEmail.status).toBe(200);
    const afterEmail = await getCustomer(id);
    expectSafe(
      afterEmail.name === 'Other Fields Bank',
      'name must remain unchanged after email edit',
    );
    expectSafe(afterEmail.alias === 'Alias New', 'alias must remain unchanged after email edit');
    expectSafe(
      afterEmail.register_address === 'Addr New 20',
      'register_address must remain unchanged after email edit',
    );
    expectSafe(afterEmail.email === 'new.fields@example.com', 'GET must return updated email');
    expectSafe(afterEmail.level === 'VIP', 'level must remain unchanged after email edit');
    expectSafeEqual(
      await customerAuditRows(id, auditBeforeEmail),
      [
        {
          entity: 'customer',
          entity_id: String(id),
          field: 'email',
          old_value: 'old.fields@example.com',
          new_value: 'new.fields@example.com',
        },
      ],
      'email edit must write exactly one audit row with old and new email',
    );
  });

  it('T376-07: rejects bank_account on PUT and omits bank_account from POST, GET, and PUT responses', async () => {
    const server = testApp.app.getHttpServer();

    const postRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'No Bank Account Corp',
        register_address: '50 Duong D25',
      });
    expect(postRes.status).toBe(201);
    const postBody = postRes.body as Record<string, unknown>;
    expectSafe(
      !Object.hasOwn(postBody, 'bank_account'),
      'POST /customers response must not contain bank_account',
    );
    const id = postBody['id'] as number;

    const getDetailRes = await request(server)
      .get(`/api/v1/customers/${id}`)
      .set('Cookie', adminUser.cookie);
    expect(getDetailRes.status).toBe(200);
    expectSafe(
      !Object.hasOwn(getDetailRes.body as Record<string, unknown>, 'bank_account'),
      'GET /customers/:id response must not contain bank_account',
    );

    const getListRes = await request(server)
      .get('/api/v1/customers?page_size=200')
      .set('Cookie', adminUser.cookie);
    expect(getListRes.status).toBe(200);
    const listed = (getListRes.body as Page<Record<string, unknown>>).items.find(
      (item) => item['id'] === id,
    );
    expectSafe(listed !== undefined, 'created customer must appear in GET /customers list');
    expectSafe(
      !Object.hasOwn(listed as Record<string, unknown>, 'bank_account'),
      'GET /customers list item must not contain bank_account',
    );

    const auditBeforeBadPut = await getMaxAuditId(testApp.db);
    const badPutRes = await request(server)
      .put(`/api/v1/customers/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Should Not Save',
        alias: null,
        register_address: '50 Duong D25',
        email: null,
        level: null,
        active: true,
        bank_account: '9876543210',
        base_version: await versionOf(testApp.db, 'customer', id),
      });
    expect(badPutRes.status).toBe(400);
    expectSafeEqual(
      errorOf({ status: badPutRes.status, body: badPutRes.body as unknown }),
      { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
      'PUT with bank_account must return 400 VALIDATION_FAILED',
    );
    expectSafe(
      (await getCustomer(id)).name === 'No Bank Account Corp',
      'rejected PUT with bank_account must not modify customer',
    );
    expect(await getMaxAuditId(testApp.db)).toBe(auditBeforeBadPut);

    const validPutRes = await request(server)
      .put(`/api/v1/customers/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'No Bank Account Corp Updated',
        alias: null,
        register_address: '50 Duong D25',
        email: null,
        level: null,
        active: true,
        base_version: await versionOf(testApp.db, 'customer', id),
      });
    expect(validPutRes.status).toBe(200);
    expectSafe(
      !Object.hasOwn(validPutRes.body as Record<string, unknown>, 'bank_account'),
      'PUT /customers/:id response must not contain bank_account',
    );
  });

  it('T376-14: trims outer spaces and strips leading single quotes while keeping interior apostrophe on customer PUT', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Before Normalize Bank',
        register_address: '60 Duong Normalize',
      });
    expect(createRes.status).toBe(201);
    const id = (createRes.body as CustomerDto).id;

    const auditBefore = await getMaxAuditId(testApp.db);
    const putRes = await request(server)
      .put(`/api/v1/customers/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: "  ''Bank O'Connor  ",
        alias: null,
        register_address: '60 Duong Normalize',
        email: null,
        level: null,
        active: true,
        base_version: await versionOf(testApp.db, 'customer', id),
      });
    expect(putRes.status).toBe(200);
    expectSafe(
      (putRes.body as CustomerDto).name === "Bank O'Connor",
      'PUT response must return normalized customer name keeping interior apostrophe',
    );

    const fetched = await getCustomer(id);
    expectSafe(
      fetched.name === "Bank O'Connor",
      'GET must read back normalized customer name keeping interior apostrophe',
    );

    expectSafeEqual(
      await customerAuditRows(id, auditBefore),
      [
        {
          entity: 'customer',
          entity_id: String(id),
          field: 'name',
          old_value: 'Before Normalize Bank',
          new_value: "Bank O'Connor",
        },
      ],
      'customer PUT must audit the normalized name',
    );
  });
});
